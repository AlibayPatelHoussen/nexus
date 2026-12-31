import { spawn, execFile, type ChildProcess } from 'child_process'
import { promisify } from 'util'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { logger } from '../utils/logger'
import { AppError } from '../utils/errors'
import { FFMPEG, FFPROBE, TRANSCODE_ROOT, hasFfmpeg } from './transcode'
import { sharedRun, slotLimiter } from '../utils/slots'

/*
 * A stream the browser does not play well, converted by the server.
 *
 * Some channels give sound but no picture, a picture but no sound, or nothing at all in a
 * browser: MPEG-2 or interlaced broadcast video passed on as it is, HEVC on a browser without
 * it, AC-3 sound, a bare MPEG-TS stream instead of a playlist… The player asks here:
 * - what the stream holds (ffprobe): no video at all is a radio, there is nothing to convert;
 * - otherwise ffmpeg converts it live to what every browser reads: progressive H.264 with a
 *   keyframe at the start of each segment, AAC sound, a short sliding HLS window.
 *   The video is always re-encoded: a stream that needs this is not helped by a mere repackaging.
 * ffmpeg never fetches a catalogue address itself: it reads the stream through the Nexus relay
 * (same checks and headers as the player), on the loopback address.
 * One conversion per stream, shared by its viewers, stopped when nobody reads it any more.
 */

const execFileAsync = promisify(execFile)

/** Seconds per segment: short, the picture comes sooner */
const SEGMENT = 2
/** Segments kept in the playlist */
const WINDOW = 10
/** Segments listed before it is given: a live playlist holds three at least (RFC 8216, 6.2.2); with two, some players
 *  ask for the next one before it is made, and give the stream up */
const ENOUGH = 3
const IDLE_MS = parseInt(process.env.IPTV_CONVERT_IDLE_MS || '30000', 10)
/** A live re-encode takes most of a CPU core for as long as it is watched */
const MAX_JOBS = parseInt(process.env.IPTV_CONVERT_MAX_JOBS || '2', 10)
const READY_MS = 45_000
const PROBE_TTL = 10 * 60_000

/** Why a stream is left with its sound only */
export type PictureReason = 'audio' | 'ffmpeg' | 'busy' | 'unreadable' | 'failed'
export interface PictureAnswer {
  /** Codecs found in the stream (null: none, or not read) */
  video: string | null
  audio: string | null
  /** The video is interlaced (broadcast video passed on as it is) */
  interlaced: boolean
  /** The video is the usual 8-bit 4:2:0 (what browsers decode) */
  plain: boolean
  /** The converted stream is ready at …/converted/index.m3u8 */
  convert: boolean
  reason: PictureReason | null
}

const self = () => (process.env.NEXUS_INTERNAL_URL || `http://127.0.0.1:${process.env.PORT || '3001'}`).replace(/\/+$/, '')
const inputUrl = (id: string, s: number, token: string) =>
  `${self()}/api/iptv/play/${encodeURIComponent(id)}/${s}/index.m3u8?token=${encodeURIComponent(token)}`

// ─── What the stream holds ────────────────────────────────────────────────────
interface Content { video: string | null; audio: string | null; interlaced: boolean; plain: boolean; flags: string[] }
const probes = new Map<string, { at: number; content: Content }>()

let picky: Promise<boolean> | null = null
/** Recent ffmpeg refuses HLS segments whose address has no known extension (the relay's have
 *  none) unless told not to be picky; older ones do not know the option. */
function knowsPicky(): Promise<boolean> {
  picky ??= execFileAsync(FFMPEG, ['-hide_banner', '-h', 'demuxer=hls'], { timeout: 5000 })
    .then(({ stdout }) => stdout.includes('extension_picky'), () => false)
  return picky
}

interface ProbeOut {
  streams?: { codec_type?: string; codec_name?: string; pix_fmt?: string; width?: number; height?: number; disposition?: { attached_pic?: number } }[]
  frames?: { media_type?: string; interlaced_frame?: number }[]
  format?: { format_name?: string }
}

/** What a stream read a moment ago holds, without reading it again (null: not known). */
export function knownContent(id: string, s: number): Pick<Content, 'video' | 'audio' | 'plain'> | null {
  const hit = probes.get(`${id}|${s}`)
  return hit && Date.now() - hit.at < PROBE_TTL ? hit.content : null
}

const probeRuns = new Map<string, Promise<Content>>()
const inProbeSlot = slotLimiter(3)
const probeFailures = new Map<string, { at: number; err: Error }>()

/** What a stream holds: one ffprobe per stream at a time, three streams at once, a failure kept 30 s. */
function probe(id: string, s: number, token: string): Promise<Content> {
  const key = `${id}|${s}`
  const hit = probes.get(key)
  if (hit && Date.now() - hit.at < PROBE_TTL) return Promise.resolve(hit.content)
  const failed = probeFailures.get(key)
  if (failed && Date.now() - failed.at < 30_000) return Promise.reject(failed.err)
  return sharedRun(probeRuns, key, () => inProbeSlot(() => probeNow(key, id, s, token)).catch((err: Error) => {
    if (probeFailures.size > 300) probeFailures.delete(probeFailures.keys().next().value as string)
    probeFailures.set(key, { at: Date.now(), err })
    throw err
  }))
}

async function probeNow(key: string, id: string, s: number, token: string): Promise<Content> {
  const run = async (flags: string[]) => {
    const { stdout } = await execFileAsync(FFPROBE, [
      '-v', 'error', ...flags, '-rw_timeout', '25000000',
      // A few frames are read too: a playlist does not say whether its video is interlaced, its frames do
      '-read_intervals', '%+#120',
      '-show_entries', 'stream=codec_type,codec_name,pix_fmt,width,height:stream_disposition=attached_pic:frame=media_type,interlaced_frame:format=format_name', '-of', 'json',
      inputUrl(id, s, token),
    ], { timeout: 40_000, maxBuffer: 4 * 1024 * 1024 })
    return JSON.parse(stdout) as ProbeOut
  }
  // The option is for HLS only: a stream that is not a playlist refuses it
  let flags = (await knowsPicky()) ? ['-extension_picky', '0'] : []
  let out: ProbeOut
  try {
    out = await run(flags)
  } catch (err) {
    if (!flags.length) throw err
    flags = []
    out = await run(flags)
  }
  // Kept for a playlist only: ffprobe 8 accepts the option for any stream, ffmpeg refuses it
  // for anything else (a bare MPEG-TS stream would never be converted)
  if (flags.length && !(out.format?.format_name ?? '').split(',').includes('hls')) flags = []
  const streams = out.streams ?? []
  // The largest picture (a playlist lists every quality); a cover image is not a picture
  const videos = streams.filter((st) => st.codec_type === 'video' && !st.disposition?.attached_pic)
    .sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0))
  const v = videos[0]
  const a = streams.find((st) => st.codec_type === 'audio')
  if (!v && !a) throw new Error('nothing readable in the stream')
  const content: Content = {
    video: v?.codec_name ?? null, audio: a?.codec_name ?? null, flags,
    interlaced: !!v && (out.frames ?? []).some((f) => f.media_type === 'video' && f.interlaced_frame === 1),
    plain: !v?.pix_fmt || v.pix_fmt === 'yuv420p' || v.pix_fmt === 'yuvj420p',
  }
  if (probes.size > 300) probes.delete(probes.keys().next().value as string)
  probes.set(key, { at: Date.now(), content })
  return content
}

// ─── Live conversion ──────────────────────────────────────────────────────────
interface LiveJob {
  key: string
  dir: string
  proc: ChildProcess | null
  /** ffmpeg ended by itself (the source stopped) */
  done: boolean
  failed: string | null
  stopped: boolean
  lastAccess: number
}
const jobs = new Map<string, LiveJob>()
const index = (job: { dir: string }) => path.join(job.dir, 'index.m3u8')

export function convertArgs(input: string, dir: string, flags: string[] = []): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    ...flags, '-rw_timeout', '30000000', '-fflags', '+genpts+discardcorrupt',
    '-i', input,
    '-sn', '-dn',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', '4M', '-bufsize', '8M',
    '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-level', '4.1',
    // Broadcast video is often interlaced; never upscale, 720p at most (live: it must keep up)
    '-vf', "yadif=0:-1:1,scale='min(1280,iw)':-2",
    '-force_key_frames', `expr:gte(t,n_forced*${SEGMENT})`, '-sc_threshold', '0',
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000', '-af', 'aresample=async=1',
    '-f', 'hls', '-hls_time', String(SEGMENT), '-hls_list_size', String(WINDOW), '-hls_delete_threshold', '6',
    '-hls_flags', 'delete_segments+independent_segments+temp_file+omit_endlist',
    '-hls_segment_filename', path.join(dir, 'seg%06d.ts'), index({ dir }),
  ]
}

function stop(job: LiveJob, reason: string) {
  if (jobs.get(job.key) === job) jobs.delete(job.key)
  job.stopped = true
  if (job.proc && job.proc.exitCode === null) {
    job.proc.kill('SIGKILL')
    logger.info(`IPTV conversion ${job.key} stopped (${reason})`)
  }
  fs.promises.rm(job.dir, { recursive: true, force: true }).catch(() => {})
}

/** Nothing is awaited before the job is registered: two viewers asking together share it. */
function start(key: string, input: string, content: Content): LiveJob {
  const dir = path.join(TRANSCODE_ROOT, `iptv-${crypto.randomBytes(8).toString('hex')}`)
  fs.mkdirSync(dir, { recursive: true })
  const job: LiveJob = { key, dir, proc: null, done: false, failed: null, stopped: false, lastAccess: Date.now() }
  jobs.set(key, job)
  const proc = spawn(FFMPEG, convertArgs(input, dir, content.flags), { stdio: ['ignore', 'ignore', 'pipe'] })
  job.proc = proc
  let stderr = ''
  proc.stderr?.on('data', (d) => { stderr = (stderr + String(d)).slice(-1500) })
  proc.on('error', (err) => { job.done = true; job.failed = err.message })
  proc.on('exit', (code) => {
    if (job.stopped) return
    job.done = true
    if (code !== 0) {
      job.failed = stderr.trim().split('\n').pop() || `ffmpeg exited with code ${code}`
      logger.warn(`IPTV conversion ${key} failed: ${job.failed}`)
    }
  })
  logger.info(`IPTV conversion ${key}: ${content.video}${content.interlaced ? ' interlaced' : ''} + ${content.audio ?? 'no sound'} → H.264 + AAC`)
  return job
}

/** The playlist once it lists enough to start (what there is when the source already ended). */
async function ready(job: LiveJob, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until && !job.stopped) {
    job.lastAccess = Date.now()
    const text = await fs.promises.readFile(index(job), 'utf8').catch(() => '')
    const segments = (text.match(/#EXTINF/g) ?? []).length
    if (segments >= ENOUGH || (job.done && !job.failed && segments >= 1)) return true
    if (job.failed || job.done) return false
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

/**
 * What stream `s` of channel `id` holds, and its conversion started. Answers once the converted
 * stream is ready to play.
 * `token`: a stream token, for ffmpeg to read the stream through the relay.
 * `launch` false: only what the stream holds (the player decides from it whether this browser
 * needs the conversion).
 */
export async function convertStream(id: string, s: number, token: string, launch = true): Promise<PictureAnswer> {
  const unknown = { video: null, audio: null, interlaced: false, plain: true }
  if (!(await hasFfmpeg())) return { ...unknown, convert: false, reason: 'ffmpeg' }
  let content: Content
  try {
    content = await probe(id, s, token)
  } catch (err) {
    const said = String((err as { stderr?: string }).stderr ?? '').trim().split('\n').pop()
    logger.debug(`IPTV conversion ${id}|${s}: stream not read (${said || (err as Error).message.split('\n')[0]})`)
    return { ...unknown, convert: false, reason: 'unreadable' }
  }
  const found = { video: content.video, audio: content.audio, interlaced: content.interlaced, plain: content.plain }
  if (!content.video) return { ...found, convert: false, reason: 'audio' }
  if (!launch) return { ...found, convert: false, reason: null }
  const key = `${id}|${s}`
  let job = jobs.get(key)
  if (job && (job.done || job.failed)) { stop(job, 'restarted'); job = undefined }
  if (!job) {
    if ([...jobs.values()].filter((j) => !j.done).length >= MAX_JOBS) return { ...found, convert: false, reason: 'busy' }
    job = start(key, inputUrl(id, s, token), content)
  }
  if (await ready(job, READY_MS)) return { ...found, convert: true, reason: null }
  stop(job, 'never started')
  probes.delete(key)
  return { ...found, convert: false, reason: 'failed' }
}

function jobOf(id: string, s: number): LiveJob {
  const job = jobs.get(`${id}|${s}`)
  // Stopped meanwhile (nobody was reading): the player asks for the conversion again
  if (!job) throw new AppError('Conversion arrêtée', 410)
  job.lastAccess = Date.now()
  return job
}

/** The converted playlist, its segments addressed with the viewer's stream token. */
export async function convertedPlaylist(id: string, s: number, token: string): Promise<string> {
  const job = jobOf(id, s)
  if (job.failed) throw new AppError('La conversion s’est arrêtée', 502)
  let text = await fs.promises.readFile(index(job), 'utf8').catch(() => '')
  if (!text) throw new AppError('Conversion pas encore prête', 503)
  // The source ended: the player must not wait for more
  if (job.done && !text.includes('#EXT-X-ENDLIST')) text = `${text.trimEnd()}\n#EXT-X-ENDLIST\n`
  return text.replace(/^(seg\d+\.ts)$/gm, `$1?token=${encodeURIComponent(token)}`)
}

/** A converted segment (null: unknown, or already dropped from the window). */
export function convertedSegment(id: string, s: number, name: string): string | null {
  if (!/^seg\d{6,}\.ts$/.test(name)) return null
  const file = path.join(jobOf(id, s).dir, name)
  return fs.existsSync(file) ? file : null
}

export const convertJobs = () => [...jobs.keys()]
/** Stops every conversion (tests, shutdown). */
export function stopConversions() {
  for (const job of [...jobs.values()]) stop(job, 'shutdown')
}

const reaper = setInterval(() => {
  const now = Date.now()
  for (const job of [...jobs.values()]) if (now - job.lastAccess > IDLE_MS) stop(job, 'nobody watching')
}, Math.min(5000, Math.max(500, IDLE_MS / 3)))
reaper.unref()
process.once('exit', () => { for (const job of jobs.values()) job.proc?.kill('SIGKILL') })

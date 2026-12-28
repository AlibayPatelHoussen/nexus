import { spawn } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { logger } from '../utils/logger'
import { sharedRun, slotLimiter } from '../utils/slots'
import { FFMPEG, hasFfmpeg, probe } from './transcode'

/*
 * Pictures of the scrub bar (like Jellyfin's « trickplay »): while the finger or the mouse moves
 * along a video's bar, the picture at that time shows above it. A video gets, once, sheets of
 * COLS × ROWS small pictures (one every `interval` s, 10 s or more so that a long film has at most
 * MAX_PICTURES), made by ffmpeg from the keyframes only (no full decoding: a film in a minute or
 * two, at a low CPU priority, one video at a time). Kept in cache/trickplay/<key>/ (key: the file's
 * path, size and date: a replaced file gets new ones); the cache cleaner trims them
 * (TRICKPLAY_CACHE_MAX_MB, TRICKPLAY_CACHE_UNUSED_DAYS).
 */

export const trickplayDir = () => process.env.TRICKPLAY_CACHE_DIR || path.resolve(__dirname, '../../cache/trickplay')
const COLS = 10
const ROWS = 10
const WIDTH = 240
const MIN_INTERVAL = 10
const MAX_PICTURES = 720
/** Shorter videos get none (nothing to look for) */
const MIN_DURATION = 60
const BUILD_MS = () => Number(process.env.TRICKPLAY_TIMEOUT_MS) || 20 * 60_000

export interface Trickplay {
  /** Seconds between two pictures; picture n shows time n × interval */
  interval: number
  count: number
  cols: number
  rows: number
  /** Width / height of a picture */
  aspect: number
  sheets: number
}

export type TrickplayState = { ready: true; info: Trickplay } | { ready: false; reason?: 'none' | 'failed' }

async function dirOf(file: string): Promise<string> {
  const st = await fs.promises.stat(file)
  const key = crypto.createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}`).digest('hex')
  return path.join(trickplayDir(), key)
}

async function readInfo(dir: string): Promise<Trickplay | null> {
  try {
    const info = JSON.parse(await fs.promises.readFile(path.join(dir, 'info.json'), 'utf8')) as Trickplay
    return Number.isFinite(info.interval) && Number.isInteger(info.sheets) && info.sheets >= 0 ? info : null
  } catch { return null }
}

const runs = new Map<string, Promise<Trickplay | null>>()
const inSlot = slotLimiter(Number(process.env.TRICKPLAY_PARALLEL) || 1)
/** Videos ffmpeg could not do (kept an hour: not tried again at each opening) */
const failed = new Map<string, number>()

/**
 * The pictures of a video, or their making started (in the background: the player asks again a
 * little later). Videos too short or without a picture get none.
 */
export async function trickplay(file: string): Promise<TrickplayState> {
  const dir = await dirOf(file)
  const info = await readInfo(dir)
  if (info) {
    if (info.sheets === 0) return { ready: false, reason: 'none' }
    // « Used »: the cache cleaner keeps the videos watched lately
    fs.promises.utimes(path.join(dir, 'info.json'), new Date(), new Date()).catch(() => {})
    return { ready: true, info }
  }
  const failedAt = failed.get(dir)
  if (failedAt && Date.now() - failedAt < 60 * 60_000) return { ready: false, reason: 'failed' }
  if (!(await hasFfmpeg())) return { ready: false, reason: 'none' }
  void sharedRun(runs, dir, () => inSlot(() => build(file, dir))).catch((err: Error) => {
    if (failed.size > 500) failed.delete(failed.keys().next().value as string)
    failed.set(dir, Date.now())
    logger.warn(`Scrub pictures not made for ${file}: ${err.message}`)
  })
  return { ready: false }
}

/** A sheet's JPEG (n from 1), null when there is none. */
export async function sheetFile(file: string, n: number): Promise<string | null> {
  if (!Number.isInteger(n) || n < 1 || n > 1000) return null
  const dir = await dirOf(file)
  const info = await readInfo(dir)
  if (!info || n > info.sheets) return null
  return path.join(dir, `${String(n).padStart(3, '0')}.jpg`)
}

async function build(file: string, dir: string): Promise<Trickplay | null> {
  const done = await readInfo(dir)
  if (done) return done
  const probed = await probe(file)
  const video = probed.streams.find((s) => s.codec_type === 'video' && s.width && s.height && !['mjpeg', 'png'].includes(s.codec_name ?? ''))
  const duration = Number(probed.format.duration)
  await fs.promises.mkdir(dir, { recursive: true })
  if (!video || !Number.isFinite(duration) || duration < MIN_DURATION) {
    // Nothing to show: said once, not tried again
    const none: Trickplay = { interval: 0, count: 0, cols: COLS, rows: ROWS, aspect: 16 / 9, sheets: 0 }
    await fs.promises.writeFile(path.join(dir, 'info.json'), JSON.stringify(none))
    return none
  }
  const interval = Math.max(MIN_INTERVAL, Math.ceil(duration / MAX_PICTURES))
  const tmp = `${dir}.tmp-${process.pid}`
  await fs.promises.rm(tmp, { recursive: true, force: true })
  await fs.promises.mkdir(tmp, { recursive: true })
  try {
    // 1. The pictures one by one. Keyframes only: no full decoding (fast, light), the nearest one stands
    // for each time; none after the last keyframe, so they are counted rather than worked out
    const one = path.join(tmp, 'one')
    await fs.promises.mkdir(one)
    await run([
      '-hide_banner', '-loglevel', 'error', '-nostdin',
      '-skip_frame', 'nokey', '-i', file,
      '-map', '0:v:0', '-an', '-sn', '-dn',
      '-vf', `fps=1/${interval}:eof_action=pass,scale=${WIDTH}:-2:flags=bilinear`,
      '-q:v', '4', '-f', 'image2', path.join(one, '%04d.jpg'),
    ])
    const count = (await fs.promises.readdir(one)).filter((n) => /^\d{4}\.jpg$/.test(n)).length
    if (!count) throw new Error('ffmpeg made no picture')
    // 2. Put together on sheets (small pictures read again: a second or two)
    await run([
      '-hide_banner', '-loglevel', 'error', '-nostdin',
      '-framerate', '1', '-i', path.join(one, '%04d.jpg'),
      '-vf', `tile=${COLS}x${ROWS}`, '-q:v', '6', '-f', 'image2', path.join(tmp, '%03d.jpg'),
    ])
    await fs.promises.rm(one, { recursive: true, force: true })
    const sheets = (await fs.promises.readdir(tmp)).filter((n) => /^\d{3}\.jpg$/.test(n)).length
    if (sheets !== Math.ceil(count / (COLS * ROWS))) throw new Error(`${sheets} sheet(s) for ${count} pictures`)
    const info: Trickplay = { interval, count, cols: COLS, rows: ROWS, aspect: (video.width ?? 16) / (video.height ?? 9), sheets }
    await fs.promises.writeFile(path.join(tmp, 'info.json'), JSON.stringify(info))
    // All at once: a sheet is never read half-written
    await fs.promises.rm(dir, { recursive: true, force: true })
    await fs.promises.rename(tmp, dir)
    return info
  } catch (err) {
    await fs.promises.rm(tmp, { recursive: true, force: true })
    throw err
  }
}

function run(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('nice', ['-n', '19', FFMPEG, ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    const timer = setTimeout(() => proc.kill('SIGKILL'), BUILD_MS())
    proc.stderr.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-1000) })
    proc.on('error', (e) => { clearTimeout(timer); reject(e) })
    proc.on('close', (code, signal) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(err.trim() || (signal ? `ffmpeg stopped (${signal})` : `ffmpeg exited with code ${code}`)))
    })
  })
}

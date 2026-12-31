import path from 'path'
import type { ProbeResult, ProbeStream } from '../transcode'

/*
 * What a television can play, and how a video reaches it. A television reads far more than a browser
 * (MKV, HEVC, Dolby sound): most files then go to it as they are, without any work for the server.
 * Each app says what its very device can decode (`caps`): the answer is never guessed from a model.
 */

/** The words an app may use in `caps` (anything else is ignored) */
const CONTAINERS = ['mp4', 'mkv', 'webm', 'ts', 'avi']
const VIDEO = ['h264', 'hevc', 'hevc10', 'vp8', 'vp9', 'vp910', 'av1', 'av110', 'mpeg2', 'mpeg4']
/** `aac6`: AAC with more than two channels */
const AUDIO = ['aac', 'aac6', 'mp3', 'mp2', 'ac3', 'eac3', 'dts', 'truehd', 'opus', 'vorbis', 'flac', 'pcm']

export interface TvCaps {
  containers: Set<string>
  video: Set<string>
  audio: Set<string>
  /** The largest picture it decodes (1080, 2160) */
  height: number
  /** HEVC inside a converted stream (HLS in MPEG-TS): Android's player, not Roku's */
  tsHevc: boolean
  /** It turns on the sound track asked in a file with several (an LG or a Samsung before 2020 plays the first one) */
  tracks: boolean
}

const words = (raw: unknown, known: string[], least: string[]): Set<string> => {
  const said = Array.isArray(raw) ? raw.filter((w): w is string => typeof w === 'string' && known.includes(w)) : []
  return new Set([...least, ...said])
}

/** What the app said, on top of what every television of the last fifteen years plays. */
export function readCaps(raw: unknown): TvCaps {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const height = Number(c.height)
  return {
    containers: words(c.containers, CONTAINERS, ['mp4']),
    video: words(c.video, VIDEO, ['h264']),
    audio: words(c.audio, AUDIO, ['aac', 'mp3']),
    height: Number.isFinite(height) ? Math.min(Math.max(height, 480), 4320) : 1080,
    tsHevc: c.tsHevc === true,
    tracks: c.tracks !== false,
  }
}

/** « mkv », « mp4 »… (ffprobe says the same for MKV and WebM: the name decides) */
export function containerOf(p: ProbeResult, file: string): string {
  const names = (p.format.format_name ?? '').split(',')
  const ext = path.extname(file).toLowerCase()
  if (names.includes('matroska')) return ext === '.webm' ? 'webm' : 'mkv'
  if (names.includes('mp4') || names.includes('mov')) return 'mp4'
  if (names.includes('mpegts')) return 'ts'
  return names[0] || ext.slice(1)
}

/** « h264 », « hevc10 »…: the codec with its depth (null: a form no television reads, such as 4:4:4) */
export function videoWord(v: ProbeStream): string | null {
  const name = { mpeg2video: 'mpeg2' }[v.codec_name ?? ''] ?? v.codec_name ?? ''
  const pix = v.pix_fmt ?? 'yuv420p'
  if (['yuv420p', 'yuvj420p', 'nv12'].includes(pix)) return name
  if (['yuv420p10le', 'yuv420p10', 'p010le'].includes(pix)) return name === 'h264' ? null : `${name}10`
  return null
}

export function audioWord(a: ProbeStream): string {
  const name = a.codec_name ?? ''
  if (name === 'aac') return (a.channels ?? 2) > 2 ? 'aac6' : 'aac'
  if (name.startsWith('pcm_')) return 'pcm'
  return name === 'dca' ? 'dts' : name
}

/** « 1080 » for a 1920 × 800 film: the size of the screen it fills */
export const screenHeight = (v: ProbeStream): number => Math.max(v.height ?? 0, Math.round((v.width ?? 0) * 9 / 16))

export const MODES = ['direct', 'remux', 'transcode'] as const
export type TvMode = typeof MODES[number]

export interface TvDecision {
  /** `direct`: the file itself · `remux`: the same picture in an HLS stream · `transcode`: made again */
  mode: TvMode
  /** The sound goes into the stream as it is */
  audioCopy: boolean
  duration: number | null
  container: string
  height: number
}

/** Sounds an HLS stream carries as they are */
const IN_STREAM = ['aac', 'aac6', 'mp3', 'ac3', 'eac3']

/**
 * How the video goes to this television, with the sound track `audio`. `failed`: the ways it already
 * tried without success (a device says it decodes a codec, then refuses a profile): the next one is
 * given; null when none is left.
 */
export function decideTv(p: ProbeResult, file: string, caps: TvCaps, audio = 0, failed: TvMode[] = []): TvDecision | null {
  const v = p.streams.find((s) => s.codec_type === 'video')
  const audios = p.streams.filter((s) => s.codec_type === 'audio')
  const a = audios[audio] ?? audios[0]
  const heard = caps.tracks || !a || a === audios[0]
  const seconds = Number(p.format.duration)
  const container = containerOf(p, file)
  const sound = a ? audioWord(a) : null
  const base = {
    container, height: v ? screenHeight(v) : 0,
    duration: Number.isFinite(seconds) && seconds > 0 ? seconds : null,
    audioCopy: !!sound && IN_STREAM.includes(sound) && caps.audio.has(sound),
  }
  const word = v ? videoWord(v) : null
  // (a little above: 1088 lines, a 2.39 film slightly wider than the screen)
  const seen = !!word && caps.video.has(word) && base.height <= caps.height * 1.05
  const can: Record<TvMode, boolean> = {
    direct: caps.containers.has(container) && (!v || seen) && (!sound || caps.audio.has(sound)) && heard,
    remux: seen && (word === 'h264' || (caps.tsHevc && (word === 'hevc' || word === 'hevc10'))),
    transcode: !!v,
  }
  const mode = MODES.find((m) => can[m] && !failed.includes(m))
  return mode ? { ...base, mode } : null
}

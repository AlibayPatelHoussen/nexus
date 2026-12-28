import { isAxiosError } from 'axios'
import { api } from './api'
import { useAuthStore } from '@/stores/authStore'
import { withStreamToken } from './streamToken'

export type PlayMode = 'direct' | 'remux' | 'transcode'

/** A sound track of the video (a film kept with its French and original sound) */
export interface AudioTrack {
  /** Position among the file's sound tracks */
  index:    number
  label:    string
  /** ISO 639-1 (« fr », « en ») when known */
  lang:     string | null
  /** The one a player takes by itself */
  default:  boolean
  channels: number | null
}

export interface PlayInfo {
  mode:     PlayMode
  duration: number | null
  video:    string | null
  audio:    string | null
  reason:   string
  ffmpeg:   boolean
  audioTracks?: AudioTrack[]
}

export interface TranscodeSession {
  id:       string
  mode:     Exclude<PlayMode, 'direct'>
  /** Timeline start of the stream (0 when the playlist holds the whole film) */
  start:    number
  /** Position asked for (resume / seek): the player seeks there */
  at?:      number
  /** Whole-film playlist converted on demand */
  vod?:     boolean
  duration: number | null
  playlist: string
}

export interface TranscodeStatus { ready: boolean; done: boolean; failed: string | null; percent: number | null }

/** A remux is played once complete (the whole film is then in the player). */
export async function getTranscodeStatus(id: string): Promise<TranscodeStatus> {
  const { data } = await api.get<{ success: boolean; data: TranscodeStatus }>(`/files/transcode/${encodeURIComponent(id)}/status`)
  return data.data
}

/** WebM is played directly only by browsers that really support it. */
function webmFlag(): '1' | '0' {
  try {
    return document.createElement('video').canPlayType('video/webm; codecs="vp9, opus"') === 'probably' ? '1' : '0'
  } catch { return '0' }
}

/** Ask the server whether this file can be streamed as-is or must be converted. */
export async function getPlayInfo(path: string): Promise<PlayInfo> {
  const { data } = await api.get<{ success: boolean; data: PlayInfo }>('/files/play-info', { params: { path, webm: webmFlag() } })
  return data.data
}

/** Why the server cannot read this file, when it is the file's fault (null: something else went wrong). */
export function unreadable(err: unknown): string | null {
  const status = isAxiosError(err) ? err.response?.status : undefined
  if (status === 404) return 'Le fichier est introuvable sur le serveur : le disque des médias est-il bien branché ?'
  if (status === 403) return 'Nexus n’a pas le droit de lire ce fichier.'
  return null
}

/** Start an on-the-fly conversion (HLS) at `start` seconds, with the sound track `audio`. */
export async function startTranscode(path: string, start: number, audio = 0): Promise<TranscodeSession> {
  const { data } = await api.post<{ success: boolean; data: TranscodeSession }>(
    '/files/transcode', {}, { params: { path, start: Math.max(0, Math.floor(start)), webm: webmFlag(), ...(audio > 0 ? { audio } : {}) } },
  )
  return data.data
}

/** Stop a conversion now (player closed, seek elsewhere). Survives page unload. */
export function stopTranscode(id: string): void {
  const token = useAuthStore.getState().accessToken
  fetch(`/api/files/transcode/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    keepalive: true,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  }).catch(() => {})
}

/** A subtitle the player can show (a file next to the video, or a text track inside it) */
export interface SubtitleTrack {
  id:      string
  label:   string
  lang:    string | null
  /** Shown without asking (« .default » file, forced or default track of a foreign-language film) */
  default: boolean
  forced:  boolean
}

export async function getSubtitles(path: string): Promise<SubtitleTrack[]> {
  const { data } = await api.get<{ success: boolean; data: SubtitleTrack[] }>('/files/subtitles', { params: { path } })
  return data.data
}

/** Pictures of the player's bar (one every `interval` s, on sheets of cols × rows): made once per video */
export interface Trickplay { interval: number; count: number; cols: number; rows: number; aspect: number; sheets: number }
export type TrickplayState = { ready: true; info: Trickplay } | { ready: false; reason?: 'none' | 'failed' }

export async function getTrickplay(path: string): Promise<TrickplayState> {
  const { data } = await api.get<{ success: boolean; data: TrickplayState }>('/files/trickplay', { params: { path } })
  return data.data
}

export function trickplaySheetUrl(path: string, n: number, streamToken: string): string {
  return withStreamToken(`/api/files/trickplay/sheet?${new URLSearchParams({ path, n: String(n) })}`, streamToken)
}

/** WebVTT of a track; `offset`: start of the converted stream in the film (its cues move that much earlier) */
export function subtitleUrl(path: string, track: string, streamToken: string, offset = 0): string {
  const q = new URLSearchParams({ path, track })
  if (offset > 0) q.set('offset', String(Math.round(offset * 1000) / 1000))
  return withStreamToken(`/api/files/subtitle?${q}`, streamToken)
}

import crypto from 'crypto'
import type { JwtPayload } from '../../middleware/auth'
import { AppError, NotFoundError, ValidationError } from '../../utils/errors'
import { openToRead } from '../../utils/sendFile'
import { AuthService } from '../auth'
import type { FilmVersion } from '../filmVersions'
import { MediaService } from '../media'
import { audioTracks, langCodes, listSubtitles, subtitleVtt, type AudioTrack, type SubtitleTrack } from '../subtitles'
import { hasFfmpeg, probe, startJob, type ProbeResult } from '../transcode'
import { trickplay } from '../trickplay'
import { audioWord, containerOf, decideTv, MODES, type TvCaps, type TvDecision, type TvMode } from './caps'
import { asSound, asSubtitleChoice, asText, KEYS, readChoices, saveChoice, type Sound } from './choices'
import {
  channelsLabel, episodeAfter, episodeVersion, pickAudio, pickSubtitle, regularEpisodes, RESUME_FROM, soundOf, versionLanguage,
  wantedVersions, watchState,
} from './pick'
import { previewSize, shaped } from './pictures'
import { episodeCode } from './texts'

/*
 * « Lecture » on a television: which file, which sound, which subtitles, how it reaches the screen and from where.
 * What this television can play is known since its start (services/tv/device.ts). The app says what was pressed and
 * the moment it is at; it gets an address and what to write on the player. It calls again for every change
 * (another language, a stream that would not play, an address too old).
 */

export const TV_TYPES = ['film', 'serie', 'anime', 'youtube']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)

export interface PlayRequest {
  id: string
  episodeId: string | null
  /** From the beginning, whatever was watched */
  restart: boolean
  /** Where the television is in the film (a change while playing); null: where it was left */
  position: number | null
  /** « a:1 », « v:<id> », « s:off », « s:f:Film.fr.srt »: a line of the panel */
  choose: string | null
  /** The file playing now (a film with several): stays the same unless another is chosen */
  version: string | null
  /** What plays now (`key` of the last answer): the same one again says so, without a new address */
  key: string | null
  /** The ways this file did not play here */
  failed: TvMode[]
}

export function readPlay(body: unknown): PlayRequest {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  if (!isId(b.id)) throw new ValidationError('id is invalid')
  if (b.episodeId != null && !isId(b.episodeId)) throw new ValidationError('episodeId is invalid')
  if (b.choose != null && (typeof b.choose !== 'string' || !/^(a:\d{1,2}|v:[0-9a-f-]{36}|s:(off|f:[^/\\\0]{1,255}|e:\d{1,3}))$/i.test(b.choose))) {
    throw new ValidationError('choose is invalid')
  }
  const position = b.position == null ? null : Number(b.position)
  return {
    id: b.id, episodeId: isId(b.episodeId) ? b.episodeId : null, restart: b.restart === true,
    position: position !== null && Number.isFinite(position) ? Math.max(0, position) : null,
    choose: typeof b.choose === 'string' ? b.choose : null,
    version: isId(b.version) ? b.version : null, key: typeof b.key === 'string' ? b.key : null,
    failed: MODES.filter((m) => Array.isArray(b.failed) && b.failed.includes(m)),
  }
}

export type Detail = NonNullable<Awaited<ReturnType<typeof MediaService.getById>>>
export interface EpisodeOf { id: string; season: number | null; episodeNumber: number; title: string | null; filePath: string; duration: number | null; versions?: FilmVersion[] }
export const episodesOf = (item: Detail): EpisodeOf[] => (item as { episodes?: EpisodeOf[] }).episodes ?? []
const versionsIn = (item: Detail, ep: EpisodeOf | null): FilmVersion[] => ep ? ep.versions ?? [] : (item as { versions?: FilmVersion[] }).versions ?? []

/** « S1, É4 · Le sentier » (a name that only says the number again is left out) */
export function episodeTitle(ep: Pick<EpisodeOf, 'season' | 'episodeNumber' | 'title'>): string {
  const title = ep.title?.trim()
  const named = title && !/^(épisode|episode|ep\.?|é)\s*\d+$/i.test(title)
  return named ? `${episodeCode(ep.season, ep.episodeNumber)} · ${title}` : episodeCode(ep.season, ep.episodeNumber)
}

interface Read { version: FilmVersion | null; file: string; info: ProbeResult | null; tracks: AudioTrack[]; audio: number; decision: TvDecision | null }

/** A file as this television would play it. */
async function read(file: string, version: FilmVersion | null, r: Pick<PlayRequest, 'choose' | 'failed'>, caps: TvCaps, sound: Sound | null, track: string | null): Promise<Read> {
  let info: ProbeResult | null = null
  try { info = (await hasFfmpeg()) ? await probe(file) : null } catch { /* a file ffprobe cannot read: the television tries it as it is */ }
  if (!info) {
    const container = containerOf({ format: {}, streams: [] }, file)
    const left = r.failed.includes('direct') ? null : { mode: 'direct' as const, audioCopy: false, duration: version?.duration ?? null, container, height: 0 }
    return { version, file, info, tracks: [], audio: 0, decision: left }
  }
  const tracks = audioTracks(info)
  const audios = info.streams.filter((s) => s.codec_type === 'audio')
  const readable = (i: number) => !!audios[i] && caps.audio.has(audioWord(audios[i]))
  let audio = r.choose?.startsWith('a:') ? Math.min(Number(r.choose.slice(2)), Math.max(0, tracks.length - 1)) : pickAudio(tracks, sound, track)
  // The same language twice (« Français » in DTS then in Dolby): the one the television reads by itself
  if (!r.choose?.startsWith('a:') && tracks[audio] && tracks[audio].label !== track && !readable(audio)) {
    audio = tracks.find((t) => t.lang === tracks[audio].lang && readable(t.index))?.index ?? audio
  }
  return { version, file, info, tracks, audio, decision: decideTv(info, file, caps, audio, r.failed) }
}

/** What the person changed in the panel, kept for the next time. */
async function keepChoice(userId: string, item: Detail, choose: string, now: Read, subtitles: SubtitleTrack[]): Promise<void> {
  const [kind, value] = [choose[0], choose.slice(2)]
  // A sound is one of this file's: the file is kept with it, else the next time would open the version in that language
  if ((kind === 'v' || kind === 'a') && now.version) {
    if (item.type === 'film') await saveChoice(userId, KEYS.version(item.id), now.version.id)
    else await saveChoice(userId, KEYS.language(item.id), versionLanguage(now.version))
  }
  if (kind === 'a') {
    const track = now.tracks[now.audio]
    if (!track) return
    await saveChoice(userId, KEYS.sound, soundOf(track))
    await saveChoice(userId, KEYS.track(item.id), track.label)
  } else if (kind === 's') {
    const track = subtitles.find((t) => t.id === value)
    if (value !== 'off' && !track) throw new NotFoundError('Subtitle')
    await saveChoice(userId, KEYS.subtitles(now.file, soundOf(now.tracks[now.audio])), track ? { lang: track.lang, label: track.label } : { off: true })
  }
}

export interface PanelItem { id: string; label: string; note: string | null; on: boolean }
export interface PanelSection { title: string; items: PanelItem[] }

function panelOf(item: Detail, versions: FilmVersion[], now: Read, subtitles: SubtitleTrack[], subtitle: string | null): PanelSection[] {
  const out: PanelSection[] = []
  if (versions.length > 1) {
    out.push({
      title: 'Version',
      items: versions.map((v) => ({ id: `v:${v.id}`, label: v.label || 'Autre fichier', note: null, on: v.id === (now.version?.id ?? item.id) })),
    })
  }
  if (now.tracks.length > 1) {
    out.push({
      title: 'Langue',
      items: now.tracks.map((t) => ({
        id: `a:${t.index}`, label: t.label, on: t.index === now.audio,
        note: [t.lang ? (t.lang === 'fr' ? 'VF' : 'VO') : null, (t.channels ?? 0) > 2 ? channelsLabel(t.channels) : null].filter(Boolean).join(' · ') || null,
      })),
    })
  }
  if (subtitles.length) {
    out.push({
      title: 'Sous-titres',
      items: [{ id: 's:off', label: 'Désactivés', note: null, on: !subtitle },
        ...subtitles.map((t) => ({ id: `s:${t.id}`, label: t.label, note: null, on: t.id === subtitle }))],
    })
  }
  return out
}

/** The pictures of the bar; `ready: false`: being made (the first time a video is opened), ask again later. */
export async function previewsOf(file: string, token: string) {
  const state = await trickplay(file).catch(() => null)
  if (!state?.ready) return { ready: false as const }
  const { interval, count, aspect } = state.info
  return { ready: true as const, interval, count, ...previewSize(aspect), url: `/api/tv/preview?path=${encodeURIComponent(file)}&token=${token}&i=` }
}

const CANNOT = () => new AppError('Cette vidéo ne peut pas être lue sur cette télévision.', 422, true, 'CANNOT_PLAY')

/** The file played: the one chosen now, the one playing, else what suits this television and this person. */
export async function fileFor(user: JwtPayload, item: Detail, ep: EpisodeOf | null, caps: TvCaps, r: Pick<PlayRequest, 'choose' | 'version' | 'failed'>) {
  const versions = versionsIn(item, ep)
  const kept = await readChoices(user.userId, [KEYS.sound, KEYS.track(item.id), KEYS.version(item.id), KEYS.language(item.id)])
  const sound = asSound(kept[KEYS.sound])
  const asked = r.choose?.startsWith('v:') ? r.choose.slice(2).toLowerCase() : r.version
  const pinned = asked ? versions.find((v) => v.id === asked) : undefined
  if (r.choose?.startsWith('v:') && !pinned) throw new NotFoundError('Version')
  let pool: (FilmVersion | null)[] = [null]
  if (pinned) pool = [pinned]
  else if (versions.length && ep) pool = [episodeVersion(versions, asText(kept[KEYS.language(item.id)]), sound) ?? null]
  else if (versions.length) pool = wantedVersions(versions, asText(kept[KEYS.version(item.id)]), sound).slice(0, 6)
  const main = ep ? ep.filePath : item.filePath as string
  const reads = await Promise.all(pool.map((v) => read(v?.filePath ?? main, v, r, caps, sound, asText(kept[KEYS.track(item.id)]))))
  // As it is rather than converted; then the order given (the best picture first)
  const rank = (x: Read) => (x.decision ? MODES.indexOf(x.decision.mode) : MODES.length)
  return { versions, now: reads.reduce((best, x) => (rank(x) < rank(best) ? x : best)) }
}

/** The title and its episode (the one asked, else the one « Lecture » opens). */
export async function titleToPlay(userId: string, id: string, episodeId: string | null): Promise<{ item: Detail; episodes: EpisodeOf[]; ep: EpisodeOf | null }> {
  const item = await MediaService.getById(id)
  if (!item || !TV_TYPES.includes(item.type)) throw new NotFoundError('Media')
  const episodes = episodesOf(item)
  if (item.type !== 'serie' && item.type !== 'anime') return { item, episodes, ep: null }
  const ep = episodeId
    ? episodes.find((e) => e.id === episodeId || e.versions?.some((v) => v.id === episodeId))
    : watchState(episodes, await MediaService.getEpisodesProgress(userId, item.id)).next?.episode ?? regularEpisodes(episodes)[0]
  if (!ep) throw new NotFoundError('Episode')
  return { item, episodes, ep }
}

export async function play(user: JwtPayload, r: PlayRequest, caps: TvCaps) {
  const { item, episodes, ep } = await titleToPlay(user.userId, r.id, r.episodeId)
  const { versions, now } = await fileFor(user, item, ep, caps, r)
  await (await openToRead(now.file)).handle.close()
  if (!now.decision) throw CANNOT()
  if (now.decision.mode !== 'direct' && !(await hasFfmpeg())) throw CANNOT()

  // ── Subtitles, for the language heard
  const subtitles = await listSubtitles(now.file).catch(() => [])
  if (r.choose) await keepChoice(user.userId, item, r.choose, now, subtitles)
  const heard = now.tracks[now.audio]
  const subsKey = KEYS.subtitles(now.file, soundOf(heard))
  const subtitle = pickSubtitle(subtitles, asSubtitleChoice((await readChoices(user.userId, [subsKey]))[subsKey]), heard?.lang ?? null)
  // A track inside a big file takes a while to come out: started now
  if (subtitle?.startsWith('e:')) void subtitleVtt(now.file, subtitle).catch(() => {})

  // ── From where
  const { mode, duration, audioCopy, container } = now.decision
  let position = r.position
  if (r.restart) position = 0
  else if (position === null) {
    const p = await MediaService.getProgress(user.userId, item.id, ep?.id)
    position = p && !p.completed && Number(p.progress) > RESUME_FROM ? Number(p.progress) : 0
  }
  if (duration) position = Math.min(position, Math.max(0, duration - 5))

  // ── The address
  const key = crypto.createHash('sha1').update([now.file, mode, mode === 'direct' ? '' : now.audio].join('|')).digest('hex').slice(0, 20)
  const same = r.key === key
  const token = encodeURIComponent(AuthService.generateStreamToken(user))
  let url: string | null = null
  let offset = 0
  let conversion: string | null = null
  if (!same && mode === 'direct') url = `/api/files/stream?path=${encodeURIComponent(now.file)}&token=${token}`
  else if (!same && mode !== 'direct') {
    const job = await startJob(user.userId, now.file, mode, position, duration, audioCopy, now.audio)
    conversion = job.id
    offset = job.start
    url = `/api/files/transcode/${job.id}/index.m3u8?token=${token}`
  }

  const after = ep ? episodeAfter(episodes, ep.id) : null
  return {
    key, same, mode, url, format: mode === 'direct' ? container : 'hls',
    position: Math.round(position * 10) / 10, offset, duration, conversion,
    /** `conversion` is ready when this says so (`ready`, with `percent` meanwhile); stopped with DELETE on the same address */
    status: conversion ? `/api/files/transcode/${conversion}/status?token=${token}` : null,
    over: ep ? item.title as string : item.type === 'youtube' ? item.channel as string | null ?? '' : '',
    title: ep ? episodeTitle(ep) : item.title as string,
    /** The sound track to turn on in the file (it is the only one in a converted stream) */
    audio: mode === 'direct' && heard ? { index: now.audio, langs: langCodes(heard.lang), count: now.tracks.length } : null,
    version: now.version?.id ?? null,
    panel: panelOf(item, versions, now, subtitles, subtitle),
    hint: ep ? 'Gardé pour tous les épisodes de la série.' : item.type === 'film' ? 'Gardé pour ce film.' : null,
    cues: subtitle ? `/api/tv/cues?path=${encodeURIComponent(now.file)}&track=${encodeURIComponent(subtitle)}` : null,
    previews: await previewsOf(now.file, token),
    previewsUrl: `/api/tv/previews?path=${encodeURIComponent(now.file)}`,
    next: after ? { episodeId: after.id, label: episodeTitle(after) } : null,
    save: { id: item.id as string, episodeId: ep?.id ?? null },
    art: { back: shaped(item.backdropPath, 'back'), logo: shaped(item.logoPath, 'logo') },
  }
}

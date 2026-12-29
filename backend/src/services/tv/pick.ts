import type { FilmVersion } from '../filmVersions'
import type { AudioTrack, SubtitleTrack } from '../subtitles'
import type { Sound, SubtitleChoice } from './choices'

/*
 * What a television plays when nothing is asked: the same answers as the web (frontend/src/components/
 * media/filmVersions.ts, watchState.ts and pages/player/subtitleChoice.ts), given by the server since
 * the television's apps do not decide anything.
 */

// ─── Episodes ─────────────────────────────────────────────────────────────────
export interface EpisodeOrder { id: string; season: number | null; episodeNumber: number }
export interface EpisodeRow { episodeId: string; progress: number; duration: number | null; completed: boolean }

const seasonOf = (e: EpisodeOrder) => e.season ?? 1
const inOrder = (a: EpisodeOrder, b: EpisodeOrder) => seasonOf(a) - seasonOf(b) || a.episodeNumber - b.episodeNumber

/** In watching order, the specials (« Saison 0 ») aside */
export function regularEpisodes<E extends EpisodeOrder>(episodes: E[]): E[] {
  const regular = episodes.filter((e) => seasonOf(e) !== 0).sort(inOrder)
  return regular.length ? regular : [...episodes].sort(inOrder)
}

export interface Watched<E> {
  watched: Set<string>
  /** Where « Lecture » goes: the episode being watched, else the one after the furthest watched */
  next: { episode: E; resume: boolean } | null
  started: boolean
}

/** Where an account is in a series, from its progress (most recent first). */
export function watchState<E extends EpisodeOrder>(episodes: E[], rows: EpisodeRow[]): Watched<E> {
  const byId = new Map(episodes.map((e) => [e.id, e]))
  const watched = new Set(rows.filter((r) => r.completed && byId.has(r.episodeId)).map((r) => r.episodeId))
  const list = regularEpisodes(episodes)
  const latest = rows.find((r) => byId.has(r.episodeId))
  let next: Watched<E>['next'] = null
  if (latest && !latest.completed) next = { episode: byId.get(latest.episodeId)!, resume: latest.progress > RESUME_FROM }
  else {
    const furthest = list.reduce((last, e, i) => (watched.has(e.id) ? i : last), -1)
    const after = list.slice(furthest + 1).find((e) => !watched.has(e.id)) ?? list.find((e) => !watched.has(e.id))
    const p = after && rows.find((r) => r.episodeId === after.id)
    if (after) next = { episode: after, resume: !!p && !p.completed && p.progress > RESUME_FROM }
  }
  return { watched, next, started: rows.some((r) => byId.has(r.episodeId)) }
}

/** The episode after this one: a special is followed by the next special, never by the first episode */
export function episodeAfter<E extends EpisodeOrder>(episodes: E[], id: string): E | null {
  const current = episodes.find((e) => e.id === id)
  if (!current) return null
  const same = episodes.filter((e) => (seasonOf(e) === 0) === (seasonOf(current) === 0)).sort(inOrder)
  return same[same.findIndex((e) => e.id === id) + 1] ?? null
}

/** Under this many seconds, a film starts again from the beginning */
export const RESUME_FROM = 30

// ─── Versions ─────────────────────────────────────────────────────────────────
/**
 * The versions a film may play, the best first: the one chosen before, alone; else those with the
 * sound wanted (French when nothing was said) — each one's picture then says which.
 */
export function wantedVersions(versions: FilmVersion[], chosen: string | null, sound: Sound | null): FilmVersion[] {
  const kept = chosen ? versions.find((v) => v.id === chosen) : undefined
  if (kept) return [kept]
  const hears = (v: FilmVersion) => v.audio === 'multi' || v.audio === (sound ?? 'fr')
  const pool = versions.some(hears) ? versions.filter(hears) : versions
  return [...pool].sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || Number(b.audio === 'multi') - Number(a.audio === 'multi'))
}

/** What a version is called in a series' choice: its language (« VF »), else its label */
export const versionLanguage = (v: Pick<FilmVersion, 'languages' | 'label'>): string => v.languages ?? v.label

/** An episode's version: in the series' language, else with the sound wanted. */
export function episodeVersion(versions: FilmVersion[], language: string | null, sound: Sound | null): FilmVersion | undefined {
  return (language ? versions.find((v) => versionLanguage(v) === language) : undefined) ?? wantedVersions(versions, null, sound)[0]
}

// ─── Sound and subtitles ──────────────────────────────────────────────────────
export const soundOf = (track: AudioTrack | undefined): Sound => (track?.lang === 'fr' ? 'fr' : 'vo')

/** The sound track: the title's own choice, else the sound listened to (French or original), else the file's. */
export function pickAudio(tracks: AudioTrack[], sound: Sound | null, chosen: string | null = null): number {
  const own = tracks.find((t) => t.default)?.index ?? 0
  if (tracks.length < 2) return own
  const same = chosen ? tracks.find((t) => t.label === chosen) : undefined
  if (same) return same.index
  if (!sound) return own
  const match = sound === 'fr'
    ? tracks.find((t) => t.lang === 'fr')
    : tracks.find((t) => t.lang && t.lang !== 'fr') ?? tracks.find((t) => t.lang !== 'fr')
  return match?.index ?? own
}

/**
 * The subtitles shown: the folder's choice, else what the file asks for. With several sound tracks,
 * `heard` is the language heard: in French, only the forced ones (signs, another language spoken);
 * in another language, French subtitles.
 */
export function pickSubtitle(tracks: SubtitleTrack[], choice: SubtitleChoice | null, heard: string | null): string | null {
  if (choice && 'off' in choice) return null
  if (choice) {
    const same = tracks.find((t) => t.label === choice.label)
      ?? tracks.find((t) => t.lang === choice.lang && !t.forced)
      ?? tracks.find((t) => t.lang === choice.lang)
    if (same) return same.id
  }
  if (heard === 'fr') return tracks.find((t) => t.forced && (t.lang === 'fr' || !t.lang))?.id ?? null
  if (heard) {
    return (tracks.find((t) => t.default && !t.forced) ?? tracks.find((t) => t.lang === 'fr' && !t.forced)
      ?? tracks.find((t) => t.default))?.id ?? null
  }
  return (tracks.find((t) => t.default && !t.forced) ?? tracks.find((t) => t.default))?.id ?? null
}

/** « Mono », « Stéréo », « 5.1 »… */
export function channelsLabel(n: number | null): string | null {
  if (!n) return null
  return ({ 1: 'Mono', 2: 'Stéréo', 6: '5.1', 8: '7.1' } as Record<number, string>)[n] ?? `${n} canaux`
}

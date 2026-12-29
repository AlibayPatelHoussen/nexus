import type { JwtPayload } from '../../middleware/auth'
import { query } from '../../config/database'
import { NotFoundError, ValidationError } from '../../utils/errors'
import type { FilmVersion } from '../filmVersions'
import { MediaService } from '../media'
import type { TvCaps } from './caps'
import { asSound, asText, KEYS, readChoices, saveChoice } from './choices'
import { mediaCard, sameGenre, type Kind, type Shelf, type TvCard } from './pages'
import { episodeVersion, RESUME_FROM, versionLanguage, watchState, type EpisodeRow } from './pick'
import { episodesOf, fileFor, TV_TYPES, type Detail, type EpisodeOf, type PanelItem } from './play'
import { shaped } from './pictures'
import { episodeCode, leftText, lengthText, seasonName } from './texts'

/** A title's page on a television: what « Lecture » does, its versions, its seasons, the episodes of one of them. */

export interface TvEpisode {
  id: string
  /** « Épisode 4 · 43 min », « En cours · Épisode 4 · 43 min » */
  line: string
  title: string
  still: string | null
  watched: boolean
  progress: number | null
}
export interface TvTab { id: string; label: string }
export interface TvTitle {
  card: TvCard & { full: string }
  favorite: boolean
  /** Null: nothing to play (a series without an episode) */
  play: { label: string; sub: string | null; episodeId: string | null; progress: number | null } | null
  /** « Depuis le début », when something is in progress */
  restart: boolean
  versions: { label: string; title: string; options: PanelItem[]; hint: string } | null
  tabs: TvTab[]
  tab: string | null
  episodes: TvEpisode[]
  /** The episode to stand on when the list opens */
  focus: string | null
  shelves: Shelf[]
}

/** A season longer than this is cut into pieces (an anime of a thousand episodes in one season) */
const LONG_SEASON = 60
const PIECE = 50

interface Tab extends TvTab { episodes: EpisodeOf[] }
/** The seasons, the specials last; the long ones in pieces */
export function tabsOf(episodes: EpisodeOf[]): Tab[] {
  const seasons = new Map<number, EpisodeOf[]>()
  for (const e of [...episodes].sort((a, b) => a.episodeNumber - b.episodeNumber)) {
    const s = e.season ?? 1
    seasons.set(s, [...(seasons.get(s) ?? []), e])
  }
  const list = [...seasons].sort((a, b) => Number(a[0] === 0) - Number(b[0] === 0) || a[0] - b[0])
  return list.flatMap(([season, eps]): Tab[] => {
    if (eps.length <= LONG_SEASON) return [{ id: String(season), label: seasonName(season), episodes: eps }]
    const pieces: Tab[] = []
    for (let i = 0; i < eps.length; i += PIECE) {
      const part = eps.slice(i, i + PIECE)
      const range = `${part[0].episodeNumber} à ${part[part.length - 1].episodeNumber}`
      pieces.push({ id: `${season}-${i}`, label: list.length > 1 ? `${seasonName(season)} · ${range}` : `Épisodes ${range}`, episodes: part })
    }
    return pieces
  })
}

/** Where a title is for an account: rows of its progress, most recent first */
const rowsOf = async (userId: string, item: Detail): Promise<EpisodeRow[]> => {
  const rows = await MediaService.getEpisodesProgress(userId, item.id)
  return rows.map((r) => ({ episodeId: r.episodeId, progress: Number(r.progress), duration: r.duration == null ? null : Number(r.duration), completed: r.completed }))
}
const part = (r: Pick<EpisodeRow, 'progress' | 'duration'>) => (r.duration ? Math.min(1, Math.round((r.progress / r.duration) * 1000) / 1000) : null)

function episodeCard(e: EpisodeOf & { thumbnailPath?: string | null }, row: EpisodeRow | undefined): TvEpisode {
  const doing = !!row && !row.completed && row.progress > RESUME_FROM
  const name = e.title?.trim()
  const number = `${e.season === 0 ? 'Spécial' : 'Épisode'} ${e.episodeNumber}`
  return {
    id: e.id, title: name || number, still: shaped(e.thumbnailPath, 'episode'), watched: !!row?.completed, progress: doing ? part(row) : null,
    line: [doing ? 'En cours' : null, number, lengthText(e.duration ?? row?.duration)].filter(Boolean).join(' · '),
  }
}

/** The version « Lecture » opens and the others: a film's files, a series' languages. */
async function versionsOf(user: JwtPayload, item: Detail, ep: EpisodeOf | null, caps: TvCaps): Promise<TvTitle['versions']> {
  const languages = (item as { versionLanguages?: { label: string; episodes: number }[] }).versionLanguages
  if (languages) {
    const kept = await readChoices(user.userId, [KEYS.sound, KEYS.language(item.id)])
    const chosen = asText(kept[KEYS.language(item.id)])
    const now = ep?.versions ? episodeVersion(ep.versions, chosen, asSound(kept[KEYS.sound])) : undefined
    const label = now ? versionLanguage(now) : chosen ?? languages[0].label
    return {
      label, title: 'Langue de la série', hint: 'Gardé pour tous les épisodes de la série.',
      options: languages.map((l) => ({ id: `l:${l.label}`, label: l.label, note: `${l.episodes} épisode${l.episodes > 1 ? 's' : ''}`, on: l.label === label })),
    }
  }
  const files = (item as { versions?: FilmVersion[] }).versions
  if (item.type !== 'film' || !files || files.length < 2) return null
  const { now } = await fileFor(user, item, null, caps, { choose: null, version: null, failed: [] })
  const on = now.version ?? files[0]
  return {
    label: on.languages ?? on.quality ?? 'Version', title: 'Version', hint: 'Gardé pour ce film.',
    options: files.map((v) => ({ id: `v:${v.id}`, label: v.label || 'Autre fichier', note: lengthText(v.duration), on: v.id === on.id })),
  }
}

const cardOf = async (id: string) => {
  const { rows } = await query<Parameters<typeof mediaCard>[0]>(
    `SELECT m.*, (SELECT COUNT(DISTINCT COALESCE(e.season, 1)) FROM episodes e WHERE e.media_item_id = m.id AND COALESCE(e.season, 1) <> 0)::int AS seasons
       FROM media_items m WHERE m.id = $1`, [id])
  return rows[0]
}

export async function titlePage(user: JwtPayload, id: string, caps: TvCaps): Promise<TvTitle> {
  const item = await MediaService.getById(id)
  if (!item || !TV_TYPES.includes(item.type)) throw new NotFoundError('Media')
  const row = await cardOf(item.id)
  const card = { ...mediaCard(row), full: (row.overview ?? '').trim() }
  const { rows: fav } = await query('SELECT 1 FROM favorites WHERE user_id = $1 AND media_item_id = $2', [user.userId, item.id])
  const base = { card, favorite: fav.length > 0, shelves: await sameGenre(item.id, item.type as Kind, row.genres?.[0]) }

  if (item.type !== 'serie' && item.type !== 'anime') {
    const p = await MediaService.getProgress(user.userId, item.id)
    const seen = p ? { progress: Number(p.progress), duration: p.duration == null ? null : Number(p.duration) } : null
    const doing = !!p && !p.completed && !!seen && seen.progress > RESUME_FROM
    return {
      ...base, tabs: [], tab: null, episodes: [], focus: null, restart: doing, versions: await versionsOf(user, item, null, caps),
      play: {
        label: doing ? 'Reprendre' : p?.completed ? 'Revoir' : 'Lecture', episodeId: null,
        sub: doing ? leftText(seen.progress, seen.duration) : null, progress: doing ? part(seen) : null,
      },
    }
  }

  const episodes = episodesOf(item)
  const rows = await rowsOf(user.userId, item)
  const state = watchState(episodes, rows)
  const tabs = tabsOf(episodes)
  const first = tabs[0]?.episodes[0] ?? null
  const to = state.next?.episode ?? first
  const resume = !!state.next?.resume
  const at = to ? rows.find((r) => r.episodeId === to.id) : undefined
  const tab = tabs.find((t) => t.episodes.some((e) => e.id === to?.id)) ?? tabs[0]
  const verb = resume ? 'Reprendre' : state.next ? 'Lecture' : 'Revoir'
  return {
    ...base, restart: resume, versions: to ? await versionsOf(user, item, to, caps) : null,
    play: to ? {
      label: `${verb} · ${episodeCode(to.season, to.episodeNumber)}`, episodeId: to.id,
      sub: resume && at ? leftText(at.progress, at.duration) : null, progress: resume && at ? part(at) : null,
    } : null,
    tabs: tabs.map(({ id: tabId, label }) => ({ id: tabId, label })), tab: tab?.id ?? null,
    episodes: tab ? tab.episodes.map((e) => episodeCard(e, rows.find((r) => r.episodeId === e.id))) : [], focus: to?.id ?? null,
  }
}

/** The seasons and the episodes of one: the tab asked, or the one that holds an episode (the list over the player). */
export async function season(userId: string, id: string, asked: { tab?: unknown; around?: unknown }): Promise<Pick<TvTitle, 'tabs' | 'tab' | 'episodes'>> {
  const item = await MediaService.getById(id)
  if (!item || !TV_TYPES.includes(item.type)) throw new NotFoundError('Media')
  const tabs = tabsOf(episodesOf(item))
  const tab = asked.tab !== undefined ? tabs.find((t) => t.id === asked.tab) : tabs.find((t) => t.episodes.some((e) => e.id === asked.around)) ?? tabs[0]
  if (!tab) throw new NotFoundError('Season')
  const rows = await rowsOf(userId, item)
  return {
    tabs: tabs.map(({ id: tabId, label }) => ({ id: tabId, label })), tab: tab.id,
    episodes: tab.episodes.map((e) => episodeCard(e, rows.find((r) => r.episodeId === e.id))),
  }
}

/** « VF » pressed on the title's page: the film's file, the series' language, kept for the next times. */
export async function chooseVersion(userId: string, id: string, choose: unknown): Promise<void> {
  const item = await MediaService.getById(id)
  if (!item || !TV_TYPES.includes(item.type)) throw new NotFoundError('Media')
  if (typeof choose === 'string' && choose.startsWith('v:')) {
    const version = (item as { versions?: FilmVersion[] }).versions?.find((v) => v.id === choose.slice(2))
    if (!version) throw new NotFoundError('Version')
    await saveChoice(userId, KEYS.version(item.id), version.id)
  } else if (typeof choose === 'string' && choose.startsWith('l:')) {
    const language = (item as { versionLanguages?: { label: string }[] }).versionLanguages?.find((l) => l.label === choose.slice(2))
    if (!language) throw new NotFoundError('Version')
    await saveChoice(userId, KEYS.language(item.id), language.label)
  } else throw new ValidationError('choose is invalid')
}

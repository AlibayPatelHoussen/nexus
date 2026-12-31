import { query } from '../../config/database'
import type { JwtPayload } from '../../middleware/auth'
import { NotFoundError, ValidationError } from '../../utils/errors'
import { searchSql } from '../../utils/search'
import { facets, favorites as channelFavorites, listChannels, recentChannels, summary, type IptvChannel } from '../iptv'
import { proxied } from '../images'
import { MediaService } from '../media'
import { RESUME_FROM } from './pick'
import { shaped } from './pictures'
import { categoryName, channelLine, countryName, episodeCode, factsText, leftText, plural, ratingText, shortText } from './texts'

/*
 * The pages of the televisions' app (app-tv/), ready to be drawn: shelves of cards, with the very words and
 * the very pictures to show. The apps know how to draw a shelf and move in it, nothing else: a new shelf, another
 * order, a corrected word reach every television without installing anything.
 */

export type Kind = 'film' | 'serie' | 'anime' | 'youtube'
export const LIBRARIES = {
  films:   { type: 'film',    label: 'Films',   all: 'Tous les films' },
  series:  { type: 'serie',   label: 'Séries',  all: 'Toutes les séries' },
  animes:  { type: 'anime',   label: 'Animes',  all: 'Tous les animes' },
  youtube: { type: 'youtube', label: 'YouTube', all: 'Toutes les vidéos' },
} as const satisfies Record<string, { type: Kind; label: string; all: string }>
export type Library = keyof typeof LIBRARIES
const isLibrary = (v: unknown): v is Library => typeof v === 'string' && Object.hasOwn(LIBRARIES, v)

// ─── Cards ────────────────────────────────────────────────────────────────────
export interface TvCard {
  id: string
  /** What a press opens: the title's page, the player at once, a channel, the whole list */
  act: 'title' | 'play' | 'channel' | 'list'
  type: Kind | 'channel' | 'list'
  title: string
  /** Under the title, in the card: « S1, É4 · 24 min restantes » */
  sub: string | null
  facts: string
  rating: string | null
  overview: string
  poster: string | null
  wide: string | null
  back: string | null
  logo: string | null
  /** 0 to 1 (null: nothing in progress) */
  progress: number | null
  episodeId: string | null
}
export interface ChannelCard { id: string; act: 'channel'; type: 'channel'; title: string; sub: string; logo: string | null; status: IptvChannel['status']; favorite: boolean }

/** `more`: what « Tout voir », at its end, opens (the parameters of /api/tv/list) */
export interface Shelf {
  /** Of channels: also what to say (`from`) when one of them is opened, to have the others under the player */
  id: string
  title: string
  flag?: string
  /** `poster` 2:3 · `wide` 16:9 with its words inside · `video` 16:9 with its words under · `channel` a logo on a plate */
  style: 'poster' | 'wide' | 'video' | 'channel'
  items: (TvCard | ChannelCard)[]
  more?: string
}

interface MediaRow {
  id: string; type: Kind; title: string; genres: string[] | null; year: number | null; rating: string | null
  imdb_rating: string | null; imdb_votes: number | null; duration: number | null; channel: string | null; overview: string | null
  poster_path: string | null; backdrop_path: string | null; hero_backdrop_path: string | null; key_art_path: string | null; logo_path: string | null
  seasons: number | null
}
const CARD_COLS = `m.id, m.type, m.title, m.genres, m.year, m.rating, m.imdb_rating, m.imdb_votes, m.duration, m.channel, m.overview,
  m.poster_path, m.backdrop_path, m.hero_backdrop_path, m.key_art_path, m.logo_path,
  CASE WHEN m.type IN ('serie', 'anime') THEN
    (SELECT COUNT(DISTINCT COALESCE(e.season, 1)) FROM episodes e WHERE e.media_item_id = m.id AND COALESCE(e.season, 1) <> 0)::int END AS seasons`

const best = (r: Pick<MediaRow, 'imdb_rating' | 'rating'>) => Number(r.imdb_rating ?? r.rating ?? 0) || null

export function mediaCard(r: MediaRow): TvCard {
  const wide = r.backdrop_path ? proxied('media', r.id, 'backdrop', r.backdrop_path) : proxied('media', r.id, 'poster', r.poster_path)
  const video = r.type === 'youtube'
  return {
    id: r.id, act: video ? 'play' : 'title', type: r.type, title: r.title,
    sub: video ? factsText({ type: r.type, channel: r.channel, duration: r.duration }) : null,
    facts: factsText({ type: r.type, year: r.year, genres: r.genres, duration: r.duration, seasons: r.seasons, channel: r.channel }),
    rating: ratingText(best(r)), overview: shortText(r.overview),
    poster: shaped(proxied('media', r.id, 'poster', r.poster_path), 'poster'),
    wide: shaped(wide, 'wide'), back: shaped(wide, 'back'),
    logo: shaped(proxied('media', r.id, 'logo', r.logo_path), 'logo'),
    progress: null, episodeId: null,
  }
}

export const channelCard = (c: IptvChannel): ChannelCard => ({
  id: c.id, act: 'channel', type: 'channel', title: c.name, sub: channelLine(c), logo: shaped(c.logo, 'channel'), status: c.status, favorite: c.favorite,
})

/** « Reprendre »: one card per title, the latest watched first; a press plays it. */
export async function continueCards(userId: string, type: Kind | null, limit = 20): Promise<TvCard[]> {
  type Row = MediaRow & { progress: number; watched: number | null; episode_id: string | null; season: number | null; episode_number: number | null; still: string | null }
  const { rows } = await query<Row>(
    `SELECT ${CARD_COLS}, t.progress, t.watched, t.episode_id, t.season, t.episode_number, t.still FROM (
       SELECT DISTINCT ON (w.media_item_id) w.media_item_id, w.progress, w.duration AS watched, w.episode_id, w.updated_at,
              e.season, e.episode_number, e.thumbnail_path AS still
         FROM watch_history w LEFT JOIN episodes e ON e.id = w.episode_id
        WHERE w.user_id = $1 AND NOT w.completed AND w.progress > ${RESUME_FROM} AND NOT w.dismissed
        ORDER BY w.media_item_id, w.updated_at DESC) t
       JOIN media_items m ON m.id = t.media_item_id
      WHERE m.type = ANY($2::text[]) ORDER BY t.updated_at DESC LIMIT $3`,
    [userId, type ? [type] : ['film', 'serie', 'anime', 'youtube'], limit])
  return rows.map((r) => {
    const code = r.episode_number != null ? episodeCode(r.season, r.episode_number) : null
    const card = mediaCard(r)
    // A title without a wide picture of its own: the one of the episode
    if (!r.backdrop_path && r.episode_id && r.still) card.wide = shaped(proxied('episode', r.episode_id, 'thumb', r.still), 'wide')
    return {
      ...card, act: 'play' as const, episodeId: r.episode_id,
      sub: [code, leftText(r.progress, r.watched)].filter(Boolean).join(' · ') || null,
      progress: r.watched ? Math.min(1, Math.round((r.progress / r.watched) * 1000) / 1000) : null,
    }
  })
}

const favoriteRows = async (userId: string, types: Kind[]): Promise<MediaRow[]> => (await query<MediaRow>(
  `SELECT ${CARD_COLS} FROM favorites f JOIN media_items m ON m.id = f.media_item_id
    WHERE f.user_id = $1 AND m.type = ANY($2::text[]) ORDER BY f.created_at DESC LIMIT 200`, [userId, types])).rows

/** Cards on a shelf at most (« Tout voir » opens the rest) */
const ON_SHELF = 20
/** Titles read to make a library's shelves */
const CATALOGUE = 600

const newest = async (type: Kind, limit: number): Promise<MediaRow[]> => (await query<MediaRow>(
  `SELECT ${CARD_COLS} FROM media_items m WHERE m.type = $1 AND m.version_of IS NULL ORDER BY m.created_at DESC LIMIT $2`, [type, limit])).rows

const listParams = (o: Record<string, string>) => new URLSearchParams(o).toString()

/** IMDb's weighted rating, like the web's « Top 10 » (a 9 given by ten people is not a 9) */
const score = (r: MediaRow) => {
  const v = r.imdb_votes ?? 0, m = 25_000
  return (v / (v + m)) * Number(r.imdb_rating ?? 0) + (m / (v + m)) * 7.0
}
export function topTen(rows: MediaRow[]): MediaRow[] {
  const rated = rows.filter((r) => r.imdb_rating != null)
  if (rated.length >= 3) return [...rated].sort((a, b) => score(b) - score(a)).slice(0, 10)
  return rows.filter((r) => Number(r.rating) > 0).sort((a, b) => Number(b.rating) - Number(a.rating)).slice(0, 10)
}

// ─── Start ────────────────────────────────────────────────────────────────────
interface Access { media: boolean; iptv: boolean }
export const accessOf = (user: JwtPayload): Access => ({ media: user.canMedia !== false, iptv: user.canIptv !== false })

/** The menu on the left: only what this account has and what this server holds. */
export async function menuOf(user: JwtPayload): Promise<{ id: string; label: string }[]> {
  const can = accessOf(user)
  const held = new Set<string>()
  if (can.media) {
    const { rows } = await query<{ type: string }>('SELECT DISTINCT type FROM media_items WHERE version_of IS NULL')
    for (const r of rows) held.add(r.type)
  }
  const out = [{ id: 'recherche', label: 'Recherche' }]
  if (can.media) out.push({ id: 'accueil', label: 'Accueil' })
  for (const [id, lib] of Object.entries(LIBRARIES)) if (held.has(lib.type)) out.push({ id, label: lib.label })
  if (can.media) out.push({ id: 'liste', label: 'Ma liste' })
  if (can.iptv) out.push({ id: 'iptv', label: 'IPTV' })
  out.push({ id: 'reglages', label: 'Réglages' })
  return out
}

/** In the search field while nothing is typed: what this account finds there (`searchPage`). */
export function searchHint(user: JwtPayload): string {
  const can = accessOf(user)
  return !can.media ? 'Nom de la chaîne…' : can.iptv ? 'Film, série, chaîne…' : 'Film, série, anime…'
}

// ─── Pages ────────────────────────────────────────────────────────────────────
export interface TvFilter { id: 'category' | 'country'; label: string; options: { label: string; note: string; flag?: string; more: string }[] }
export interface TvPage {
  /** `home`: a large picture and what it announces · `browse`: the top tells about the card looked at · `iptv` */
  style: 'home' | 'browse' | 'iptv'
  title: string
  /** `favorite`: in « Ma liste » already */
  hero: (TvCard & { favorite: boolean })[]
  shelves: Shelf[]
  filters: TvFilter[]
  /** Said instead of the shelves when there is none */
  empty: { title: string; message: string } | null
}
const page = (p: Partial<TvPage> & Pick<TvPage, 'style' | 'title'>): TvPage => ({ hero: [], filters: [], shelves: [], empty: null, ...p })
const shelf = (s: Shelf): Shelf[] => (s.items.length ? [s] : [])

/** Titles of the billboard: a few of each kind in turn, those with a wide picture only. */
async function heroCards(userId: string, kinds: Kind[], count: number): Promise<TvPage['hero']> {
  const drawn = await Promise.all(kinds.map((k) => MediaService.getFeatured(k, count)))
  const ids: string[] = []
  for (let i = 0; i < count; i++) for (const list of drawn) if (list[i]?.backdropPath) ids.push(list[i].id as string)
  const kept = ids.slice(0, count)
  if (!kept.length) return []
  const { rows } = await query<MediaRow & { favorite: boolean }>(
    `SELECT ${CARD_COLS}, EXISTS (SELECT 1 FROM favorites f WHERE f.user_id = $2 AND f.media_item_id = m.id) AS favorite
       FROM media_items m WHERE m.id = ANY($1::uuid[])`, [kept, userId])
  return kept.flatMap((id) => {
    const r = rows.find((x) => x.id === id)
    if (!r) return []
    const wide = proxied('media', r.id, 'herobackdrop', r.hero_backdrop_path) ?? proxied('media', r.id, 'backdrop', r.backdrop_path)
    return [{ ...mediaCard(r), back: shaped(wide, 'hero'), favorite: r.favorite }]
  })
}

async function home(user: JwtPayload): Promise<TvPage> {
  const can = accessOf(user)
  const [hero, resume, mine, films, series, animes, videos, channels] = await Promise.all([
    heroCards(user.userId, ['film', 'serie', 'anime'], 5), continueCards(user.userId, null), favoriteRows(user.userId, ['film', 'serie', 'anime']),
    newest('film', ON_SHELF), newest('serie', ON_SHELF), newest('anime', ON_SHELF), newest('youtube', ON_SHELF),
    can.iptv ? recentChannels(user.userId, 12) : [],
  ])
  const shelves = [
    ...shelf({ id: 'reprendre', title: 'Reprendre', style: 'wide', items: resume }),
    ...shelf({ id: 'liste', title: 'Ma liste', style: 'poster', items: mine.slice(0, ON_SHELF).map(mediaCard) }),
    ...shelf({ id: 'films', title: 'Films ajoutés récemment', style: 'poster', items: films.map(mediaCard), more: listParams({ of: 'films' }) }),
    ...shelf({ id: 'series', title: 'Séries ajoutées récemment', style: 'poster', items: series.map(mediaCard), more: listParams({ of: 'series' }) }),
    ...shelf({ id: 'animes', title: 'Animes ajoutés récemment', style: 'poster', items: animes.map(mediaCard), more: listParams({ of: 'animes' }) }),
    ...shelf({ id: 'recentes', title: 'Chaînes regardées récemment', style: 'channel', items: channels.map(channelCard) }),
    ...shelf({ id: 'youtube', title: 'YouTube', style: 'video', items: videos.map(mediaCard), more: listParams({ of: 'youtube' }) }),
  ]
  return page({
    style: 'home', title: 'Accueil', hero, shelves,
    empty: shelves.length ? null : { title: 'Rien à regarder pour l’instant', message: 'Les films et les séries ajoutés à Nexus apparaîtront ici.' },
  })
}

/** Most common first; the genres of a single title or two are left to the whole list */
function genresOf(rows: MediaRow[], most = 8): string[] {
  const count = new Map<string, number>()
  for (const r of rows) for (const g of r.genres ?? []) count.set(g, (count.get(g) ?? 0) + 1)
  return [...count].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr')).slice(0, most).map(([g]) => g)
}

async function library(user: JwtPayload, id: Exclude<Library, 'youtube'>): Promise<TvPage> {
  const { type, label } = LIBRARIES[id]
  const [rows, resume, mine] = await Promise.all([newest(type, CATALOGUE), continueCards(user.userId, type), favoriteRows(user.userId, [type])])
  const top = topTen(rows)
  return page({
    style: 'browse', title: label,
    shelves: [
      ...shelf({ id: 'reprendre', title: 'Reprendre', style: 'wide', items: resume }),
      ...shelf({ id: 'recents', title: 'Ajouts récents', style: 'poster', items: rows.slice(0, ON_SHELF).map(mediaCard), more: listParams({ of: id }) }),
      ...(top.length >= 3 ? shelf({ id: 'top', title: 'Top 10', style: 'poster', items: top.map(mediaCard) }) : []),
      ...shelf({ id: 'liste', title: 'Ma liste', style: 'poster', items: mine.slice(0, ON_SHELF).map(mediaCard) }),
      ...genresOf(rows).flatMap((genre) => shelf({
        id: `genre:${genre}`, title: genre, style: 'poster', more: listParams({ of: id, genre }),
        items: rows.filter((r) => r.genres?.includes(genre)).slice(0, ON_SHELF).map(mediaCard),
      })),
    ],
    empty: rows.length ? null : { title: 'Rien ici pour l’instant', message: `${label} : ce que tu ajoutes à Nexus apparaîtra ici.` },
  })
}

const OTHERS = 'Autres vidéos'
async function youtube(user: JwtPayload): Promise<TvPage> {
  const [rows, resume] = await Promise.all([newest('youtube', CATALOGUE), continueCards(user.userId, 'youtube')])
  const by = new Map<string, MediaRow[]>()
  for (const r of rows) by.set(r.channel || OTHERS, [...(by.get(r.channel || OTHERS) ?? []), r])
  const channels = [...by].sort((a, b) => Number(a[0] === OTHERS) - Number(b[0] === OTHERS) || a[0].localeCompare(b[0], 'fr'))
  return page({
    style: 'browse', title: 'YouTube',
    shelves: [
      ...shelf({ id: 'reprendre', title: 'Reprendre', style: 'wide', items: resume }),
      ...shelf({ id: 'recents', title: 'Ajouts récents', style: 'video', items: rows.slice(0, ON_SHELF).map(mediaCard), more: listParams({ of: 'youtube' }) }),
      // One shelf per channel (a single channel is already « Ajouts récents »)
      ...(channels.length > 1 ? channels.slice(0, 20).flatMap(([name, list]) => shelf({
        id: `chaine:${name}`, title: name, style: 'video', items: list.slice(0, ON_SHELF).map(mediaCard),
        ...(name === OTHERS ? {} : { more: listParams({ of: 'youtube', genre: name }) }),
      })) : []),
    ],
    empty: rows.length ? null : { title: 'Aucune vidéo', message: 'Les vidéos téléchargées dans Nexus apparaîtront ici.' },
  })
}

async function myList(user: JwtPayload): Promise<TvPage> {
  const can = accessOf(user)
  const [rows, channels] = await Promise.all([
    favoriteRows(user.userId, ['film', 'serie', 'anime', 'youtube']), can.iptv ? channelFavorites(user.userId) : [],
  ])
  const shelves = [
    ...Object.entries(LIBRARIES).flatMap(([id, lib]) => shelf({
      id, title: lib.label, style: lib.type === 'youtube' ? 'video' : 'poster', items: rows.filter((r) => r.type === lib.type).map(mediaCard),
    })),
    ...shelf({ id: 'favoris', title: 'Chaînes favorites', style: 'channel', items: channels.map(channelCard) }),
  ]
  return page({
    style: 'browse', title: 'Ma liste', shelves,
    empty: shelves.length ? null : { title: 'Ta liste est vide', message: 'Ajoute un film ou une série avec le bouton + de sa page : tu les retrouveras ici, et dans Nexus sur ton téléphone.' },
  })
}

const flagOf = (code: string) => `/api/images/flag/${code.toLowerCase()}`

async function iptv(user: JwtPayload): Promise<TvPage> {
  const [data, all] = await Promise.all([summary(user.userId), facets()])
  const priority = new Map(data.priority.map((p, i) => [p.code, i]))
  const countries = [...all.countries].filter((c) => c.count > 0)
    .sort((a, b) => (priority.get(a.code) ?? 99) - (priority.get(b.code) ?? 99) || countryName(a.code, a.name).localeCompare(countryName(b.code, b.name), 'fr'))
  const options = {
    category: all.categories.filter((c) => c.count > 0).map((c) => ({ label: categoryName(c.id, c.name), note: plural(c.count, 'chaîne'), more: listParams({ of: 'iptv', category: c.id }) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'fr')),
    country: countries.map((c) => ({ label: countryName(c.code, c.name), note: plural(c.count, 'chaîne'), flag: flagOf(c.code), more: listParams({ of: 'iptv', country: c.code }) })),
  }
  return page({
    style: 'iptv', title: 'IPTV',
    filters: [
      ...(options.category.length ? [{ id: 'category' as const, label: 'Catégories', options: options.category }] : []),
      ...(options.country.length ? [{ id: 'country' as const, label: 'Pays', options: options.country }] : []),
    ],
    shelves: [
      ...shelf({ id: 'recentes', title: 'Récemment regardées', style: 'channel', items: data.recent.map(channelCard) }),
      ...shelf({ id: 'favoris', title: 'Favoris', style: 'channel', items: data.favorites.map(channelCard) }),
      ...data.priority.flatMap((p) => shelf({
        id: `country=${p.code}`, title: countryName(p.code, p.name), flag: flagOf(p.code), style: 'channel',
        items: p.items.map(channelCard), ...(p.count > p.items.length ? { more: listParams({ of: 'iptv', country: p.code }) } : {}),
      })),
    ],
    empty: data.total ? null : { title: 'Aucune chaîne', message: 'Le catalogue des chaînes n’est pas encore chargé : réessaie dans un moment.' },
  })
}

export async function pageOf(user: JwtPayload, id: string): Promise<TvPage> {
  if (id === 'iptv') return iptv(user)
  if (id === 'accueil') return home(user)
  if (id === 'liste') return myList(user)
  if (id === 'youtube') return youtube(user)
  if (id === 'films' || id === 'series' || id === 'animes') return library(user, id)
  throw new NotFoundError('Page')
}
/** What each page needs of the account */
export const needOf = (id: string): keyof Access => (id === 'iptv' ? 'iptv' : 'media')

// ─── A whole list, page by page ───────────────────────────────────────────────
export interface TvList { id: string; title: string; sub: string; style: Shelf['style']; items: Shelf['items']; total: number; next: number | null }
const PER_PAGE = 60
const text = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 80) : '')

export async function listOf(user: JwtPayload, q: Record<string, unknown>): Promise<TvList> {
  const n = Math.min(Math.max(Math.trunc(Number(q.page)) || 1, 1), 500)
  if (q.of === 'iptv') {
    const country = text(q.country), category = text(q.category)
    const { items, total } = await listChannels(user.userId, { country: country || undefined, category: category || undefined, page: n, limit: PER_PAGE })
    const all = await facets()
    const title = country ? countryName(country, all.countries.find((c) => c.code === country)?.name)
      : category ? categoryName(category, all.categories.find((c) => c.id === category)?.name) : 'Toutes les chaînes'
    const id = country ? `country=${country}` : category ? `category=${category}` : 'chaines'
    return { id, title, sub: plural(total, 'chaîne'), style: 'channel', items: items.map(channelCard), total, next: n * PER_PAGE < total ? n + 1 : null }
  }
  if (!isLibrary(q.of)) throw new ValidationError('of is invalid')
  const lib = LIBRARIES[q.of]
  const genre = text(q.genre)
  // (a YouTube « genre » is the channel)
  const only = !genre ? '' : lib.type === 'youtube' ? 'AND m.channel = $2' : 'AND $2 = ANY(m.genres)'
  const params = genre ? [lib.type, genre] : [lib.type]
  const [{ rows }, count] = await Promise.all([
    query<MediaRow>(`SELECT ${CARD_COLS} FROM media_items m WHERE m.type = $1 AND m.version_of IS NULL ${only}
      ORDER BY m.created_at DESC, m.id LIMIT ${PER_PAGE} OFFSET ${(n - 1) * PER_PAGE}`, params),
    query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM media_items m WHERE m.type = $1 AND m.version_of IS NULL ${only}`, params),
  ])
  const total = count.rows[0].n
  const nouns: Record<Kind, [string, string]> = { film: ['film', 'films'], serie: ['série', 'séries'], anime: ['anime', 'animes'], youtube: ['vidéo', 'vidéos'] }
  return {
    id: q.of, title: genre || lib.all, sub: plural(total, ...nouns[lib.type]), style: lib.type === 'youtube' ? 'video' : 'poster',
    items: rows.map(mediaCard), total, next: n * PER_PAGE < total ? n + 1 : null,
  }
}

// ─── Search ───────────────────────────────────────────────────────────────────
/** Typed or said to the remote control: films, series, animes, videos, channels. */
export async function searchPage(user: JwtPayload, typed: string): Promise<{ shelves: Shelf[]; empty: string | null }> {
  const q = typed.trim().slice(0, 100)
  const can = accessOf(user)
  if (!q) {
    // Nothing typed yet: something to look at
    const [rows, channels] = await Promise.all([can.media ? newestOfAll(12) : [], !can.media && can.iptv ? recentChannels(user.userId, 12) : []])
    return { empty: null, shelves: [
      ...shelf({ id: 'nouveautes', title: 'Ajouts récents', style: 'poster', items: rows.map(mediaCard) }),
      ...shelf({ id: 'recentes', title: 'Récemment regardées', style: 'channel', items: channels.map(channelCard) }),
    ] }
  }
  const find = async (types: Kind[], limit: number) => {
    const params: unknown[] = [types]
    const s = searchSql(['m.title', 'm.original_title'], q, params, true)
    return (await query<MediaRow>(`SELECT ${CARD_COLS} FROM media_items m WHERE m.type = ANY($1::text[]) AND m.version_of IS NULL AND ${s.where}
      ORDER BY ${s.order}COALESCE(m.imdb_votes, m.vote_count, 0) DESC, m.title LIMIT ${limit}`, params)).rows
  }
  const [titles, videos, channels] = await Promise.all([
    can.media ? find(['film', 'serie', 'anime'], 30) : [], can.media ? find(['youtube'], 20) : [],
    can.iptv ? listChannels(user.userId, { q, limit: 30 }).then((r) => r.items) : [],
  ])
  const shelves = [
    ...shelf({ id: 'titres', title: 'Films et séries', style: 'poster', items: titles.map(mediaCard) }),
    ...shelf({ id: 'chaines', title: 'Chaînes', style: 'channel', items: channels.map(channelCard) }),
    ...shelf({ id: 'videos', title: 'YouTube', style: 'video', items: videos.map(mediaCard) }),
  ]
  return { shelves, empty: shelves.length ? null : `Aucun résultat pour « ${q} »` }
}
const newestOfAll = async (limit: number) => (await query<MediaRow>(
  `SELECT ${CARD_COLS} FROM media_items m WHERE m.type IN ('film', 'serie', 'anime') AND m.version_of IS NULL AND m.poster_path IS NOT NULL
    ORDER BY m.created_at DESC LIMIT $1`, [limit])).rows

/** « Du même genre », under a title: the best rated first */
export async function sameGenre(id: string, type: Kind, genre: string | undefined): Promise<Shelf[]> {
  if (!genre) return []
  const { rows } = await query<MediaRow>(
    `SELECT ${CARD_COLS} FROM media_items m WHERE m.type = $1 AND m.version_of IS NULL AND m.id <> $2 AND $3 = ANY(m.genres)
      ORDER BY COALESCE(m.imdb_rating, m.rating) DESC NULLS LAST, m.created_at DESC LIMIT ${ON_SHELF}`, [type, id, genre])
  return rows.length >= 2 ? shelf({ id: 'genre', title: 'Du même genre', style: 'poster', items: rows.map(mediaCard) }) : []
}

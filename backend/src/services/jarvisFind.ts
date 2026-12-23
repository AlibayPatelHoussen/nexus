import { query } from '../config/database'
import { searchSql } from '../utils/search'
import { collect, isTorrent, type Kind, type Source } from './downloadScripts'
import { libraryTarget, sameName } from './libraryDownload'

/**
 * « Télécharge l'épisode 2 de One Piece » in one call for Jarvis: Nexus finds the title, not the model
 * (a small local model mixes the search / details / download steps up and makes ids up).
 *
 * 1. The library first: a series, an anime or a manga there by that name → the site its files came
 *    from (`libraryTarget`, the other sites next), and the job goes next to its files.
 * 2. Else the download sites of the kinds asked: the same name (accents, punctuation, spaces aside, else
 *    the name plus words), the kind asked first, the kind's preferred site first, the latest year; torrents
 *    only for a film. The other works by that name are told with the answer, to ask again with
 *    `type` / `annee`.
 */

export interface Found {
  /** Download id of the chosen title (a search result of its site) */
  id: string
  /** That search result (title, poster, torrent versions…) */
  hit: Record<string, unknown>
  /** Library title it belongs to: the job goes next to its files */
  media?: string
  /** What was chosen, and the other works by that name */
  note: string
}

export interface FindOptions {
  type?: unknown
  annee?: unknown
  /** saison / episodes given: a series or an anime */
  episodes?: boolean
  /** chapitres given: a manga */
  chapters?: boolean
  timeoutMs: number
}

export const SITE_NAME: Record<Source, string> = {
  anisama: 'anime-sama', comics: 'comics-tracker', scanmanga: 'scan-manga', movix: 'movix', films: 'tiprov',
  oxtorrent: 'OxTorrent', torrent911: 'Torrent911', youtube: 'YouTube',
}
const KIND_NAME: Record<Kind, string> = { anime: 'anime', serie: 'série', film: 'film', manga: 'manga', youtube: 'vidéo YouTube' }

/** The sites of each kind, preferred first (movix files animes with its series) */
const SITES: Record<Kind, Source[]> = {
  anime: ['anisama', 'movix'],
  serie: ['movix'],
  film: ['movix', 'films', 'oxtorrent', 'torrent911'],
  manga: ['anisama', 'scanmanga', 'comics'],
  youtube: ['youtube'],
}
/** The kinds a site's results may stand for (a movix « serie » can be the anime asked) */
const STANDS_FOR: Partial<Record<Kind, Kind[]>> = { anime: ['anime', 'serie'] }

/** « anime », « série », « films », « scans »… → a kind, null when not given. */
export function kindOf(v: unknown): Kind | null {
  const t = typeof v === 'string' ? v.trim().toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '') : ''
  if (!t || /^(tout|tous|all)$/.test(t)) return null
  const map: Record<string, Kind> = {
    film: 'film', films: 'film', movie: 'film',
    serie: 'serie', series: 'serie', show: 'serie',
    anime: 'anime', animes: 'anime',
    manga: 'manga', mangas: 'manga', scan: 'manga', scans: 'manga', webtoon: 'manga', webtoons: 'manga',
    comic: 'manga', comics: 'manga', bd: 'manga',
    youtube: 'youtube', video: 'youtube', videos: 'youtube',
  }
  return map[t] ?? null
}

/** The kinds to look for, in the order they are preferred. */
export function wantedKinds(opts: Pick<FindOptions, 'type' | 'episodes' | 'chapters'>): Kind[] {
  const kind = kindOf(opts.type)
  if (kind) return [kind]
  if (opts.chapters) return ['manga']
  if (opts.episodes) return ['anime', 'serie']
  return ['film', 'anime', 'serie', 'manga']
}

const yearOf = (v: unknown): number | null => {
  const n = Number(typeof v === 'string' ? v.trim() : v)
  return Number.isInteger(n) && n > 1800 && n < 2200 ? n : null
}
const label = (r: Record<string, unknown>, kind: Kind) =>
  `${String(r.title)} (${[KIND_NAME[kind], yearOf(r.year), SITE_NAME[r.source as Source] ?? r.source].filter(Boolean).join(', ')})`

const DB_TYPES: Partial<Record<Kind, string[]>> = { anime: ['anime'], serie: ['serie'], manga: ['manga', 'webtoon'] }

/** A library title by that name, on a site (its own site first). */
async function fromLibrary(q: string, kinds: Kind[], year: number | null): Promise<Found | null> {
  const types = kinds.flatMap((k) => DB_TYPES[k] ?? [])
  if (!types.length) return null
  const params: unknown[] = []
  const match = searchSql(['m.title', 'm.original_title'], q, params, true)
  params.push(types)
  const { rows } = await query<{ id: string; type: string; title: string; original_title: string | null; year: number | null }>(
    `SELECT m.id, m.type, m.title, m.original_title, m.year FROM media_items m
     WHERE ${match.where} AND m.version_of IS NULL AND m.type = ANY($${params.length}) LIMIT 20`, params)
  const kindRank = (type: string) => kinds.indexOf(type === 'webtoon' ? 'manga' : type as Kind)
  const same = rows
    .filter((r) => Math.max(sameName(q, r.title), r.original_title ? sameName(q, r.original_title) : 0) === 2)
    .filter((r) => !year || r.year === year)
    .sort((a, b) => kindRank(a.type) - kindRank(b.type) || (b.year ?? 0) - (a.year ?? 0))
  for (const media of same.slice(0, 2)) {
    const found = await libraryOnSite(media.id)
    if (found) return found
  }
  return null
}

/** A library title (its id) on the site its files came from, else on its other sites (torrents aside). */
export async function libraryOnSite(mediaId: string): Promise<Found | null> {
  const first = await libraryTarget(mediaId)
  const tried = [first]
  for (const source of first.sources) {
    if (tried.some((t) => t.source === source) || isTorrent(source)) continue
    if (tried.some((t) => t.result)) break
    tried.push(await libraryTarget(mediaId, source))
  }
  const target = tried.find((t) => t.result && !isTorrent(t.source))
  if (!target?.result) return null
  const hit = target.result
  return { id: String(hit.id), hit, media: mediaId, note: `Titre de la bibliothèque, téléchargé depuis ${SITE_NAME[target.source]}.` }
}

/**
 * The title to download for these words, or a sentence for the model when nothing fits
 * (it tells the user, or asks again with other words).
 */
export async function findTitle(q: string, opts: FindOptions): Promise<Found | string> {
  const kinds = wantedKinds(opts)
  const year = yearOf(opts.annee)
  const own = await fromLibrary(q, kinds, year)
  if (own) return own

  const sources = [...new Set(kinds.flatMap((k) => SITES[k]))]
  const results = (await Promise.all(sources.map(async (source) => {
    try {
      const { events } = await collect(source, ['--search', q], opts.timeoutMs)
      return events.filter((e) => e.type === 'result' && typeof e.id === 'string') as Record<string, unknown>[]
    } catch { return [] }
  }))).flat()

  // Each result as the kind asked it stands for (a movix series for an anime), by name
  const candidates = results.flatMap((r) => {
    const own = r.kind as Kind
    const source = r.source as Source
    const kind = kinds.includes(own) && SITES[own].includes(source)
      ? own
      : kinds.find((k) => STANDS_FOR[k]?.includes(own) && SITES[k].includes(source))
    if (!kind || (isTorrent(String(r.source)) && kind !== 'film')) return []
    const name = Math.max(sameName(q, String(r.title ?? '')), r.original_title ? sameName(q, String(r.original_title)) : 0)
    return name ? [{ r, kind, name, year: yearOf(r.year) }] : []
  })
  if (!candidates.length) {
    return `Rien trouvé pour « ${q} »${kinds.length === 1 ? ` (${KIND_NAME[kinds[0]]})` : ''} sur ${sources.map((s) => SITE_NAME[s]).join(', ')}. `
      + 'Vérifie l’orthographe avec l’utilisateur, ou réessaie avec le titre original.'
  }
  const best = Math.max(...candidates.map((c) => c.name))
  let pool = candidates.filter((c) => c.name === best).sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind)
    || SITES[a.kind].indexOf(a.r.source as Source) - SITES[b.kind].indexOf(b.r.source as Source)
    || (b.year ?? 0) - (a.year ?? 0))
  if (year) {
    const thatYear = pool.filter((c) => c.year === year)
    if (!thatYear.length) {
      return `« ${q} » existe, mais pas en ${year} : ${pool.slice(0, 5).map((c) => label(c.r, c.kind)).join(', ')}. Redemande avec la bonne année (annee) ou sans.`
    }
    pool = thatYear
  }
  const chosen = pool[0]
  // Other works by that name: another kind, or another year (the same work on another site is not one)
  const others = pool.slice(1).filter((c) => c.kind !== chosen.kind || (c.year && chosen.year && c.year !== chosen.year))
  const seen = new Set<string>()
  const more = others.filter((c) => {
    const k = `${c.kind}:${c.year ?? ''}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  }).slice(0, 3)
  const note = `Choisi : ${label(chosen.r, chosen.kind)}.`
    + (more.length ? ` Autres titres du même nom : ${more.map((c) => label(c.r, c.kind)).join(', ')} — si ce n’est pas le bon, redemande avec type et annee.` : '')
  return { id: String(chosen.r.id), hit: chosen.r, note }
}

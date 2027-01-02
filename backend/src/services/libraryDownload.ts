import fs from 'fs/promises'
import path from 'path'
import { query } from '../config/database'
import { logger } from '../utils/logger'
import { NotFoundError, ValidationError } from '../utils/errors'
import { collect, parseSourceId, type ScriptEvent, type Source } from './downloadScripts'
import { SEARCH_TIMEOUT, getDetails, libraryShowFor, withImages } from './downloads'
import { originsOf } from './downloadFiles'
import { describeEpisodeVersion } from './episodeVersions'
import { comicsHint } from './comics'

/**
 * « Télécharger » on a series, an anime or a manga of the library: the same title on
 * each download site. The site its files came from opens first (the latest download
 * whose files are in its folder, else what its folder's .nexus.json says); the others
 * can be chosen in the sheet. The title is looked up by its TMDB id where the site
 * gives one, else by its name (same name, never another title that merely came first).
 * The episodes / chapters already in the library — downloaded from any site, or put there
 * by hand — go with it (season, number, languages; number, versions): the sheet shows them
 * as downloaded whatever the site.
 */

type LibraryKind = 'serie' | 'anime' | 'manga'

/** The sites that have this kind (anime-sama: animes and scans only; movix: every TMDB series, animes included;
 *  scan-manga: mangas and webtoons; *  comics-tracker: comics, first for a comic of the library). */
export const SITES_FOR: Record<LibraryKind, Source[]> = {
  serie: ['movix', 'oxtorrent', 'torrent911'],
  anime: ['anisama', 'movix', 'oxtorrent', 'torrent911'],
  manga: ['anisama', 'scanmanga', 'comics'],
}
const sitesFor = (media: { kind: LibraryKind; origin: string | null }): Source[] =>
  media.kind === 'manga' && media.origin === 'comics' ? ['comics', 'anisama'] : SITES_FOR[media.kind]

const SITE_NAME: Partial<Record<Source, string>> = {
  anisama: 'anime-sama', comics: 'comics-tracker', scanmanga: 'scan-manga', movix: 'movix', oxtorrent: 'OxTorrent', torrent911: 'Torrent911',
}

/** One episode of the library: its languages (« VF », « VOSTFR »); none known = every language. */
export interface LibraryEpisode { season: number; episode: number; langs: string[] }
/** One chapter of the library: the versions it is there in (« VF », « VF Noir et blanc »); none known = any version. */
export interface LibraryChapter { n: number; versions: string[] }

export interface LibraryTarget {
  sources: Source[]
  source: Source
  /** What the download sheet opens (a search result of that site), null when the title is not there */
  result: Record<string, unknown> | null
  error?: string
  library: LibraryEpisode[]
  /** A manga's */
  chapters: LibraryChapter[]
}

interface MediaRow {
  id: string; type: string; title: string; original_title: string | null; year: number | null
  tmdb_id: number | null; tmdb_kind: string | null; file_path: string; origin: string | null
}

export const norm = (t: string) => t.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

/** The same title by its name: equal once accents / punctuation / spaces are ignored (« Journey’s » = « Journeys »),
 *  else one name is the other plus words. */
export function sameName(a: string, b: string): 0 | 1 | 2 {
  const x = norm(a), y = norm(b)
  if (!x || !y) return 0
  if (x.replace(/ /g, '') === y.replace(/ /g, '')) return 2
  return x.startsWith(`${y} `) || y.startsWith(`${x} `) ? 1 : 0
}

async function loadMedia(mediaId: string): Promise<MediaRow & { kind: LibraryKind }> {
  if (!/^[0-9a-f-]{36}$/i.test(mediaId)) throw new NotFoundError('Titre')
  const { rows } = await query<MediaRow>(
    'SELECT id, type, title, original_title, year, tmdb_id, tmdb_kind, file_path, origin FROM media_items WHERE id = $1', [mediaId])
  const media = rows[0]
  if (!media) throw new NotFoundError('Titre')
  const kind = media.type === 'webtoon' ? 'manga' : media.type
  if (kind !== 'anime' && kind !== 'manga' && kind !== 'serie') throw new ValidationError('Seuls les animes, séries et mangas ont des épisodes ou chapitres à télécharger')
  return { ...media, kind }
}

/**
 * The site the title's files came from: the latest download with a file in its folder
 * (before the renames for Jellyfin too), else its folder's .nexus.json, else null.
 */
export async function originOf(media: { file_path: string }, sources: Source[]): Promise<Source | null> {
  const { rows } = await query<{ source_script: Source }>(
    `WITH paths AS (
       SELECT $2::text AS p
       UNION SELECT from_path FROM media_renames
        WHERE undone_at IS NULL AND (to_path = $2 OR left(to_path, length($2) + 1) = $2 || '/'))
     SELECT d.source_script FROM downloads d
     WHERE d.source_script = ANY($1::text[]) AND EXISTS (
       SELECT 1 FROM jsonb_array_elements_text(COALESCE(d.progress->'files', '[]'::jsonb)) f, paths
        WHERE f = paths.p OR left(f, length(paths.p) + 1) = paths.p || '/')
     ORDER BY d.created_at DESC LIMIT 1`, [sources, media.file_path])
  if (rows[0]) return rows[0].source_script
  try {
    const hint = JSON.parse(await fs.readFile(path.join(media.file_path, '.nexus.json'), 'utf8')) as { source?: string; anime_sama?: unknown; comics?: unknown; scan_manga?: unknown }
    if (sources.includes(hint.source as Source)) return hint.source as Source
    if (hint.comics && sources.includes('comics')) return 'comics'
    if (hint.anime_sama && sources.includes('anisama')) return 'anisama'
    if (hint.scan_manga && sources.includes('scanmanga')) return 'scanmanga'
  } catch { /* no hint */ }
  return null
}

/** The episodes in the library (every version), with the languages their folders / names tell, else their download's
 *  (renamed for Jellyfin, « Season 01/Arcane S01E01.mp4 » says nothing of its language). */
export async function libraryEpisodes(media: { id: string; file_path: string }): Promise<LibraryEpisode[]> {
  const { rows } = await query<{ id: string; file_path: string; file_size: string | null; duration: number | null; version_of: string | null; season: number | null; episode_number: number }>(
    `SELECT id, file_path, file_size, duration, version_of, season, episode_number FROM episodes
     WHERE media_item_id = $1 AND episode_number IS NOT NULL ORDER BY season NULLS FIRST, episode_number`, [media.id])
  const named = new Map(rows.map((r) => [r.id, describeEpisodeVersion(r, media.file_path).languages]))
  const origins = await originsOf(media.id, rows.filter((r) => !named.get(r.id)).map((r) => r.file_path))
  const by = new Map<string, { season: number; episode: number; langs: Set<string>; unknown: boolean }>()
  for (const r of rows) {
    const season = r.season ?? 1
    const key = `${season}x${r.episode_number}`
    const ep = by.get(key) ?? { season, episode: r.episode_number, langs: new Set<string>(), unknown: false }
    by.set(key, ep)
    const lang = named.get(r.id) ?? origins.get(r.file_path)?.lang
    if (lang === 'MULTi') { ep.langs.add('VF'); ep.langs.add('VOSTFR') }
    else if (lang === 'VF' || lang === 'VOSTA') ep.langs.add(lang)
    else if (lang === 'VOSTFR' || lang === 'VO') ep.langs.add('VOSTFR')
    else ep.unknown = true     // nothing in its name: it may be either, it counts for both
  }
  return [...by.values()].map((e) => ({ season: e.season, episode: e.episode, langs: e.unknown ? [] : [...e.langs].sort() }))
}

/**
 * A series' details on a site, with the episodes the library has of it (`library`): the script only knows the files
 * it named itself, not those renamed for Jellyfin nor what another site brought.
 */
export async function detailsWithLibrary(id: unknown): Promise<Record<string, unknown>> {
  const data = await getDetails(id)
  const { source, kind } = parseSourceId(id)
  if (kind !== 'serie' && kind !== 'anime') return data
  const show = await libraryShowFor({ source, kind, title: String(data.title ?? '') }, String(id), null)
  const { rows } = await query<{ id: string; file_path: string }>('SELECT id, file_path FROM media_items WHERE id = $1', [show])
  return rows[0] ? { ...data, library: await libraryEpisodes(rows[0]) } : data
}

/** The chapters in the library, with the versions (folders) they are in. comics-tracker's titles are albums /
 *  issues (« Tome 1 », named so: chapters.title): not the chapters the other sites have. */
export async function libraryChapters(mediaId: string, source: Source): Promise<LibraryChapter[]> {
  const { rows } = await query<{ n: number; versions: (string | null)[] }>(
    `SELECT chapter_number::float8 AS n, array_agg(DISTINCT language) AS versions FROM chapters
     WHERE media_item_id = $1 AND (title IS NOT NULL) = $2 GROUP BY chapter_number ORDER BY chapter_number`, [mediaId, source === 'comics'])
  return rows.map((r) => ({ n: r.n, versions: r.versions.includes(null) ? [] : (r.versions as string[]).sort() }))
}

/** Not on that site, or the site did not answer: told in the sheet, which offers the other sites. */
class NotThere extends Error {}

const targets = new Map<string, { at: number; result: Record<string, unknown> }>()
const KEEP_MS = 10 * 60_000

/** The name its folder gives (« Breaking Bad (2008) [tmdbid-1396] », « Breaking_Bad », « Breaking.Bad.S01.MULTi… »). */
export function folderTitle(file: string): string {
  return path.basename(file).replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/[._]+/g, ' ')
    .split(/\b(?:S\d{1,2}(?:E\d+)?|Saison|Season|(?:19|20)\d{2}|\d{3,4}p|MULTi|VOSTFR|VOSTA|FRENCH|TRUEFRENCH|VFF?|INTEGRALE)\b/i)[0]
    .replace(/\s+/g, ' ').trim()
}

/** The names to look the title up by: the library's, its original title, its folder's. */
export function namesOf(media: Pick<MediaRow, 'title' | 'original_title' | 'file_path'>): string[] {
  const seen = new Set<string>()
  return [media.title, media.original_title, folderTitle(media.file_path)].filter((t): t is string => {
    const k = t ? norm(t) : ''
    if (k.length < 2 || seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** The best result for this title: same TMDB id, else the same name (exact first), same kind first, then the year. */
export function pickResult(results: ScriptEvent[], media: { names: string[]; year: number | null; tmdb_id: number | null; kind: LibraryKind }): ScriptEvent | null {
  const score = (e: ScriptEvent) => {
    const tmdb = media.tmdb_id != null && Number(e.tmdb_id) === media.tmdb_id
    const name = Math.max(0, ...media.names
      .flatMap((t) => [String(e.title ?? ''), String(e.original_title ?? '')].map((x) => sameName(t, x))))
    if (!tmdb && !name) return -1
    const year = media.year && Number(e.year) === media.year ? 1 : 0
    return (tmdb ? 100 : 0) + name * 10 + (e.kind === media.kind ? 4 : 0) + year
  }
  let best: ScriptEvent | null = null
  let bestScore = -1
  for (const e of results) {
    const s = score(e)
    if (s > bestScore) { best = e; bestScore = s }
  }
  return best
}

/** The title on one site (a search result of that site, as its sheet needs it), or why not. */
async function findOn(source: Source, media: MediaRow & { kind: LibraryKind }): Promise<Record<string, unknown>> {
  // movix's ids are TMDB's: no search needed when the library knows the series' id
  if (source === 'movix' && media.tmdb_id && media.tmdb_kind !== 'movie') {
    const id = `movix:tv:${media.tmdb_id}`
    try {
      const d = await getDetails(id)
      return { id, source, kind: 'serie', title: String(d.title || media.title), poster_url: d.poster_url ?? null, year: d.year ?? media.year }
    } catch (err) {
      logger.info(`Library download ${media.id}: ${id} — ${(err as Error).message}, search by name`)
    }
  }
  // A comic downloaded from comics-tracker says which title it is (its folder's .nexus.json)
  if (source === 'comics') {
    const hint = await comicsHint(media.file_path)
    if (hint) {
      try {
        const d = await getDetails(hint.id)
        return { id: hint.id, source, kind: 'manga', title: String(d.title || hint.title), poster_url: d.poster_url ?? null, langs: ['VF'] }
      } catch (err) {
        logger.info(`Library download ${media.id}: ${hint.id} — ${(err as Error).message}, search by name`)
      }
    }
  }
  // Series and animes: a site may file an anime with its series (movix, a torrent's « Séries »)
  const kinds = media.kind === 'manga' ? ['manga'] : ['serie', 'anime']
  const names = namesOf(media)
  let failed: string | null = null
  for (const name of names) {
    const { events, code } = await collect(source, ['--search', name], SEARCH_TIMEOUT())
    const results = events.filter((e) => e.type === 'result' && kinds.includes(String(e.kind)) && (source !== 'anisama' || e.kind === media.kind))
    const hit = pickResult(results, { names, year: media.year, tmdb_id: media.tmdb_id, kind: media.kind })
    if (hit) return withImages(hit as Record<string, unknown>)
    const err = events.find((e) => e.type === 'error')
    if (!results.length && (err || code !== 0)) failed = err ? String(err.message) : 'le site n’a pas répondu'
  }
  const site = SITE_NAME[source] ?? source
  throw new NotThere(failed ? `${site} : ${failed}` : `« ${media.title} » est introuvable sur ${site}`)
}

/** GET /api/downloads/media/:id/target?source= — no source: the site the files came from. */
export async function libraryTarget(mediaId: string, wanted?: unknown): Promise<LibraryTarget> {
  const media = await loadMedia(mediaId)
  const sources = sitesFor(media)
  if (wanted != null && wanted !== '' && !sources.includes(wanted as Source)) throw new ValidationError('Site invalide pour ce titre')
  const source = (wanted as Source | undefined) || (await originOf(media, sources)) || sources[0]
  const library = media.kind === 'manga' ? [] : await libraryEpisodes(media)
  const chapters = media.kind === 'manga' ? await libraryChapters(media.id, source) : []
  const key = `${media.id}:${source}`
  const kept = targets.get(key)
  if (kept && Date.now() - kept.at < KEEP_MS) return { sources, source, result: kept.result, library, chapters }
  try {
    const result = await findOn(source, media)
    for (const [k, v] of targets) if (Date.now() - v.at >= KEEP_MS) targets.delete(k)
    targets.set(key, { at: Date.now(), result })
    return { sources, source, result, library, chapters }
  } catch (err) {
    if (!(err instanceof NotThere)) logger.warn(`Library download ${media.id} on ${source}: ${(err as Error).message}`)
    return { sources, source, result: null, error: err instanceof NotThere ? err.message : 'Recherche impossible pour le moment', library, chapters }
  }
}

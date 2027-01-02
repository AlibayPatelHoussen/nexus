import fs from 'fs/promises'
import path from 'path'
import { query, withTransaction } from '../config/database'
import { ConflictError } from '../utils/errors'
import { isGone } from '../utils/fsErrors'
import { LANG_FOLDER, rootOf, TITLE_KINDS, type TitleKind } from '../utils/libraryFolders'
import { normTitle, sameTitle, titleGuesses, type TitleGuess } from '../utils/titleGuesses'
import { chapterVersion, findChapters } from './chapters'
import { comicsHint, type ComicsHint } from './comics'
import { enrichComicsSoon } from './comicsInfo'
import { logger } from '../utils/logger'
import axios from 'axios'
import { catalogueSynopsis, tagFr } from './frenchMeta'
import { groupFilmVersions, handOverVersions, languagesInName } from './filmVersions'
import { groupEpisodeVersions, handOverEpisodes } from './episodeVersions'
import { recallSeen } from './seenMemory'
import { missingTitles } from './missingTitles'

/** No online lookup may hold a scan (and every scan waiting behind it) longer than this. */
const HTTP_TIMEOUT = 20_000

const TMDB_KEY      = process.env.TMDB_API_KEY
const TMDB_BASE     = process.env.TMDB_BASE_URL     || 'https://api.themoviedb.org/3'
const TMDB_IMG      = process.env.TMDB_IMAGE_BASE_URL || 'https://image.tmdb.org/t/p'
const ANILIST_URL   = process.env.ANILIST_API_URL   || 'https://graphql.anilist.co'
const MANGADEX_URL  = process.env.MANGADEX_API_URL  || 'https://api.mangadex.org'
const MANGADEX_COVERS = process.env.MANGADEX_COVERS_URL || 'https://uploads.mangadex.org/covers'

const VIDEO_EXTS = ['.mp4', '.mkv', '.avi', '.mov', '.webm', '.m4v', '.flv']

interface TmdbResult {
  id?: number
  title?: string
  name?: string
  original_title?: string
  original_name?: string
  overview?: string
  poster_path?: string
  backdrop_path?: string
  genres?: { name: string }[]
  release_date?: string
  first_air_date?: string
  vote_average?: number
  vote_count?: number
  status?: string
  original_language?: string
  genre_ids?: number[]
  popularity?: number
}

/** Which TMDB catalogue a title is in: films or series. */
export type TmdbKind = 'movie' | 'tv'

interface MangaDexRelationship {
  type: string
  attributes?: { fileName?: string }
}

export interface MangaDexResult {
  id?: string
  coverUrl?: string
  attributes?: {
    title?: Record<string, string>
    altTitles?: Record<string, string>[]
    description?: Record<string, string>
    status?: string
    /** Language the work was first written in: ja, ko, zh, zh-hk… */
    originalLanguage?: string
    /** The last chapter of a finished work (« 80 »), else empty */
    lastChapter?: string | null
    year?: number | null
    tags?: { attributes?: { name?: Record<string, string> } }[]
  }
  relationships?: MangaDexRelationship[]
}

interface AniListResult {
  id?: number
  title?: { romaji?: string; english?: string; native?: string; french?: string }
  description?: string
  coverImage?: { large?: string; extraLarge?: string }
  bannerImage?: string
  genres?: string[]
  averageScore?: number
  status?: string
  startDate?: { year?: number }
  format?: string
  /** ISO country the work comes from: JP, KR, CN, TW… */
  countryOfOrigin?: string
  synonyms?: string[]
  popularity?: number
}

// ─── Parse chapter number from a folder / PDF name ───
// "Chapter 12", "ch.12.5", "Chapitre_3", "Vol 2 - 045" → 12, 12.5, 3, 2 …
export function parseChapterNumber(name: string): number {
  const explicit = name.match(/(?:ch(?:apter|apit(?:re)?)?)[.\s_-]*(\d+(?:[._]\d+)?)/i)
  const fallback = name.match(/(?:^|[^a-z])(\d+(?:\.\d+)?)(?:[^a-z]|$)/i)
  const rawNum   = explicit?.[1] ?? fallback?.[1] ?? '0'
  const num      = parseFloat(rawNum.replace('_', '.'))
  return Number.isFinite(num) ? num : 0
}

/** The name a chapter keeps when it says what it is (comics: « Tome 3 », « Numéro 22 », « One-shot »); null: « Chapitre N » */
export function chapterTitle(name: string): string | null {
  return /^(tome|numéro|numero|one-shot|intégrale|integrale)\b/i.test(name.trim()) ? name.trim().slice(0, 100) : null
}

// ─── TMDB search ─────────────────────────────────────
let warnedNoTmdbKey = false

/** True when a real TMDB API key is configured (not the .env.example placeholder). */
export function hasTmdbKey(): boolean {
  return !!TMDB_KEY && !/your_|_here|changeme|^x+$/i.test(TMDB_KEY)
}

/** This film or series is called that (its French title or its original one). */
const named = (r: TmdbResult, title: string) => [r.title, r.name, r.original_title, r.original_name].some((t) => sameTitle(t, title))
const yearOf = (r: TmdbResult) => parseInt((r.first_air_date ?? r.release_date ?? '').slice(0, 4)) || null

/**
 * The film or the series a name stands for (`titleGuesses`). Each reading is asked in turn, and the
 * first title called exactly that wins; without one, TMDB's best answer to the likeliest reading.
 * null: TMDB knows none; undefined: it did not answer (or there is no key).
 */
export async function searchTMDB(guesses: TitleGuess[], type: TmdbKind = 'movie'): Promise<TmdbResult | null | undefined> {
  if (!hasTmdbKey()) {
    if (!warnedNoTmdbKey) { logger.warn('TMDB_API_KEY missing: posters and synopsis cannot be fetched'); warnedNoTmdbKey = true }
    return undefined
  }
  const ask = async (title: string, year?: number) => {
    const params: Record<string, string | number> = { api_key: TMDB_KEY!, query: title.replace(/\s+[-–—:]\s+/g, ' '), language: 'fr-FR' }
    if (year) params[type === 'tv' ? 'first_air_date_year' : 'year'] = year
    const { data } = await axios.get(`${TMDB_BASE}/search/${type}`, { params, timeout: HTTP_TIMEOUT })
    return (data.results ?? []) as TmdbResult[]
  }
  try {
    let best: TmdbResult | undefined
    for (const g of guesses) {
      const results = await ask(g.title, g.year)
      const same = results.find((r) => named(r, g.title))
      if (same) return same
      // One word left by another reading (« The », « Les ») says nothing; the year of a series'
      // folder may be a season's
      const telling = g.title === guesses[0].title || g.title.includes(' ')
      if (telling && !(type === 'tv' && g.year)) best ??= results[0]
    }
    if (best || type === 'tv') return best ?? null
    // Released a year or two later elsewhere: that very title, about that year
    for (const { title, year } of guesses) {
      const near = year && (await ask(title)).find((r) => named(r, title) && Math.abs((yearOf(r) ?? 0) - year) <= 2)
      if (near) return near
    }
    return null
  } catch (err) {
    logger.warn(`TMDB search failed for "${guesses[0].title}": ${err}`)
    return undefined
  }
}

/** A row matched by name shows the title its file says (in French or in the original language). */
const fits = (guesses: TitleGuess[], row: { title?: string | null; original_title?: string | null; name?: string; original_name?: string }) =>
  guesses.some((g) => [row.title, row.name, row.original_title, row.original_name].some((t) => sameTitle(t, g.title)))

/** « Titre (Année) [tmdbid-N] » (Jellyfin's names, given by the renamer, or by hand): that very title */
const idInName = (name: string) => {
  const id = Number(name.match(/\[tmdbid-(\d+)\]/i)?.[1])
  return id ? { tmdb_id: id } : null
}

/**
 * Where titles were before Nexus renamed them (services/renamer.ts), by their path now. « Men (2022)
 * [tmdbid-N] » only repeats what had been found for « X-Men 2000 »: the first name says which film it is.
 */
async function firstPaths(type: 'film' | 'serie' | 'anime'): Promise<Map<string, string>> {
  const { rows } = await query<{ file_path: string; from_path: string }>(
    `SELECT DISTINCT ON (m.id) m.file_path, r.from_path
       FROM media_items m JOIN media_renames r ON r.media_item_id = m.id AND r.undone_at IS NULL
      WHERE m.type = $1::text
        -- (of a show: its folder, not its episodes)
        AND ($1::text = 'film' OR regexp_replace(r.from_path, '/[^/]*$', '') = regexp_replace(m.file_path, '/[^/]*$', ''))
      ORDER BY m.id, r.created_at, r.seq`, [type])
  return new Map(rows.map((r) => [r.file_path, r.from_path]))
}

/** The names a film's path gives it, the likeliest first: its own folder's, when it has one, then its file's */
const filmNames = (file: string, root: string): string[] => {
  const folder = path.dirname(file)
  return folder === path.resolve(root) || LANG_FOLDER.test(path.basename(folder)) ? [path.basename(file)] : [path.basename(folder), path.basename(file)]
}

/** A title turns out to be another film or series: nothing of the wrong one stays (pictures, IMDb rating, episodes' titles…). */
async function forgetMatch(id: string): Promise<void> {
  await query(
    `UPDATE media_items SET tmdb_id = NULL, imdb_id = NULL, original_title = NULL, overview = NULL, poster_path = NULL, backdrop_path = NULL,
       key_art_path = NULL, logo_path = NULL, hero_backdrop_path = NULL, artwork_checked_at = NULL, genres = NULL, year = NULL,
       rating = NULL, vote_count = NULL, imdb_rating = NULL, imdb_votes = NULL, imdb_checked_at = NULL, status = NULL, language = NULL
     WHERE id = $1`, [id])
  await query('UPDATE episodes SET title = NULL, overview = NULL, thumbnail_path = NULL, air_date = NULL WHERE media_item_id = $1', [id])
}
const nameChecked = (id: string) => query('UPDATE media_items SET meta_checked_at = NOW() WHERE id = $1', [id])

const TMDB_ANIMATION = 16

/**
 * Among TMDB search results: an animated series (or film) from the AniList year (± 1), and among
 * those the best known one (most votes): « Attack on Titan » (2013, thousands of votes),
 * never its spin-off « Attack on Titan: Chibi Theater » (2013 too, a handful of votes).
 */
export function pickAnimeResult(results: TmdbResult[], year?: number | null): TmdbResult | null {
  const animated = results.filter((r) => r.genre_ids?.includes(TMDB_ANIMATION))
  if (!animated.length) return null
  const close = year ? animated.filter((r) => { const y = yearOf(r); return y != null && Math.abs(y - year) <= 1 }) : []
  const pool = close.length ? close : animated
  const known = (r: TmdbResult) => (r.vote_count ?? 0) * 1000 + (r.popularity ?? 0)
  return pool.reduce((a, b) => (known(b) > known(a) ? b : a))
}

/**
 * The TMDB series of an anime, so it gets the same artwork as films and series
 * (a poster with its title, the title logo of the « À la une » billboard, key
 * art): AniList only has textless covers. Only animated series count (One Piece
 * the anime, never the 2023 live-action series), the closest to the AniList year.
 */
/**
 * Names to search TMDB with: AniList has one entry per season / movie (« Shingeki no
 * Kyojin: The Final Season », « Attack on Titan Season 3 Part 2 ») while TMDB has the
 * whole series, so each name is also tried without its subtitle and season / part tags.
 */
export function animeSearchNames(names: (string | null | undefined)[]): string[] {
  const out: string[] = []
  const add = (n: string) => { const t = n.replace(/\s+/g, ' ').trim(); if (t.length > 1 && !out.includes(t)) out.push(t) }
  const bare = (n: string) => n
    .replace(/\s*[:\-–—]\s+.*$/, '')                                                     // subtitle
    .replace(/\b(the\s+)?final\s+season\b.*$/i, '')
    .replace(/\b(season|saison|part|partie|cour)\s*\d+.*$/i, '')
    .replace(/\b(\d+(st|nd|rd|th)\s+season|s\d{1,2})\b.*$/i, '')
  const clean = names.filter((n): n is string => !!n?.trim())
  clean.forEach(add)
  clean.forEach((n) => add(bare(n)))
  return out
}

/**
 * kind 'movie': an anime film (« Your Name », AniList format MOVIE or only « Film » folders) is
 * looked up among TMDB films; a series search would find an unrelated animated series.
 */
export async function findAnimeOnTMDB(names: (string | null | undefined)[], year?: number | null, kind: TmdbKind = 'tv'): Promise<TmdbResult | null> {
  if (!hasTmdbKey()) return null
  for (const name of animeSearchNames(names)) {
    try {
      const { data } = await axios.get(`${TMDB_BASE}/search/${kind}`, { params: { api_key: TMDB_KEY!, query: name, language: 'fr-FR' }, timeout: HTTP_TIMEOUT })
      const hit = pickAnimeResult((data.results ?? []) as TmdbResult[], year)
      if (hit) return hit
    } catch (err) {
      logger.warn(`TMDB anime search failed for "${name}": ${err}`)
    }
  }
  return null
}

/** The TMDB series of an anime (its episodes' titles and pictures); none for an anime film. */
const animeSeries = (row: { tmdb_id?: number | null; tmdb_kind?: string | null }): number | null =>
  row.tmdb_id && row.tmdb_kind !== 'movie' ? row.tmdb_id : null

/**
 * Animes not linked to their TMDB series yet (scanned before the TMDB look-up existed,
 * or when it could not find them): looked up again by the background enrichment, so a
 * better search reaches the library without a new scan. The TMDB poster / backdrop
 * replace the previous ones; the artwork step then adds the logo and key art.
 */
export async function linkAnimesToTmdb(limit = 100): Promise<number> {
  if (!hasTmdbKey()) return 0
  // Only titles the scanner has matched on AniList (meta_checked_at): the TMDB search uses its title and year
  const { rows } = await query<{ id: string; title: string; file_path: string; year: number | null; tmdb_kind: string | null }>(
    `SELECT id, title, file_path, year, tmdb_kind FROM media_items
      WHERE type = 'anime' AND tmdb_id IS NULL AND meta_checked_at IS NOT NULL ORDER BY created_at DESC LIMIT $1`, [limit])
  let linked = 0
  for (const r of rows) {
    const folder = titleGuesses(path.basename(r.file_path)).map((g) => g.title)
    const tmdb = await findAnimeOnTMDB([...folder, r.title], r.year, r.tmdb_kind === 'movie' ? 'movie' : 'tv')
    if (!tmdb?.id) continue
    await query(
      `UPDATE media_items SET tmdb_id = $2,
         poster_path   = COALESCE($3, poster_path),
         backdrop_path = COALESCE($4, backdrop_path),
         overview      = COALESCE($5, overview),
         imdb_checked_at = NULL, artwork_checked_at = NULL
       WHERE id = $1 AND tmdb_id IS NULL`,
      [r.id, tmdb.id, tmdb.poster_path ? `${TMDB_IMG}/w500${tmdb.poster_path}` : null,
        tmdb.backdrop_path ? `${TMDB_IMG}/w1280${tmdb.backdrop_path}` : null, tmdb.overview?.trim() || null])
    linked++
    logger.info(`Anime « ${r.title} » linked to TMDB ${tmdb.id}`)
    // Its episodes get their titles and pictures at once
    if (r.tmdb_kind !== 'movie') await fillEpisodesFromTmdb(r.id, tmdb.id, { absolute: true })
  }
  return linked
}

async function getTMDBDetails(id: number, type: 'movie' | 'tv'): Promise<TmdbResult | null> {
  if (!hasTmdbKey()) return null
  try {
    const { data } = await axios.get(`${TMDB_BASE}/${type}/${id}`, {
      params: { api_key: TMDB_KEY, language: 'fr-FR' }, timeout: HTTP_TIMEOUT,
    })
    return data as TmdbResult
  } catch { return null }
}

// ─── Episodes ────────────────────────────────────────
export interface EpisodeInfo { season: number | null; episode: number | null }

/**
 * Extract season / episode numbers from a video file name and the folders
 * between the show root and the file (closest folder last).
 * Handles S01E02, s1.e2, 1x02, "Episode 5", "Épisode 05", "Ep 3", "E07",
 * and season folders like "Season 2", "Saison 02", "S03" or "Specials".
 */
export function parseEpisodeInfo(fileName: string, folders: string[] = []): EpisodeInfo {
  const name = path.basename(fileName, path.extname(fileName))

  const se = name.match(/(?:^|[^a-z0-9])s(\d{1,2})[\s._-]*e(\d{1,3})(?!\d)/i)
  if (se) return { season: parseInt(se[1]), episode: parseInt(se[2]) }

  const x = name.match(/(?:^|[^\d])(\d{1,2})x(\d{2,3})(?!\d)/i)
  if (x) return { season: parseInt(x[1]), episode: parseInt(x[2]) }

  let season: number | null = null
  for (const folder of [...folders].reverse()) {
    if (/^(specials?|sp[ée]ciaux|extras?)$/i.test(folder.trim())) { season = 0; break }
    const m = folder.match(/(?:^|[^a-z])(?:season|saison|s)[\s._-]*(\d{1,2})(?!\d)/i)
      ?? folder.match(/^\s*(\d{1,2})\s*$/)
    if (m) { season = parseInt(m[1]); break }
  }

  const ep = name.match(/(?:^|[^a-z])(?:[ée]pisode|ep|e)[\s._-]*(\d{1,3})(?!\d)/i)
  if (ep) return { season, episode: parseInt(ep[1]) }

  // Bare number, e.g. "05.mkv" or "Show - 12 [1080p].mkv": drop tags, codecs,
  // resolutions and audio specs first, then take the last remaining number
  const cleaned = name
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(?:[hx][ .]?26[45]|hevc|avc|\d{3,4}p|\d+bits?|(?:aac|ac3|eac3|ddp?|dts|truehd)[\d.]*|\d\.\d)\b/gi, ' ')
  const bare = [...cleaned.matchAll(/(?:^|[^\da-z])(\d{1,3})(?![\dp])/gi)]
    .map((m) => parseInt(m[1]))
    .filter((n) => n > 0 && n < 1000)
  return { season, episode: bare.length ? bare[bare.length - 1] : null }
}

/**
 * A yt-dlp intermediate file, not a video: the separate video / audio streams
 * (« Titre [id].f251.webm ») and the file being merged (« Titre [id].temp.mp4 »).
 */
export const isPartialDownload = (name: string) =>
  /\.f\d+(-[a-z0-9]+)?\.[a-z0-9]+$/i.test(name) || /\.temp\.[a-z0-9]+$/i.test(name) || /\.(part|ytdl)$/i.test(name)

/**
 * Recursively list video files under `root` (max depth 4, hidden folders / samples skipped).
 * `unread` gets the folders that could not be read: what they hold is unknown, not gone.
 */
async function listVideoFiles(root: string, unread: string[], depth = 0): Promise<string[]> {
  if (depth > 4) return []
  const out: string[] = []
  let entries: import('fs').Dirent[]
  try { entries = await fs.readdir(root, { withFileTypes: true }) } catch (err) { if (!isGone(err)) unread.push(root); return out }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const full = path.join(root, e.name)
    if (e.isDirectory()) out.push(...await listVideoFiles(full, unread, depth + 1))
    else if (e.isFile() && VIDEO_EXTS.includes(path.extname(e.name).toLowerCase())
      && !/(^|[^a-z])sample([^a-z]|$)/i.test(e.name) && !isPartialDownload(e.name)) out.push(full)
  }
  return out
}

interface TmdbEpisode {
  episode_number: number
  name?: string
  overview?: string
  still_path?: string | null
  air_date?: string | null
  runtime?: number | null
}

async function getTMDBSeason(tvId: number, season: number): Promise<TmdbEpisode[]> {
  if (!hasTmdbKey()) return []
  try {
    const { data } = await axios.get(`${TMDB_BASE}/tv/${tvId}/season/${season}`, {
      params: { api_key: TMDB_KEY, language: 'fr-FR' }, timeout: HTTP_TIMEOUT,
    })
    return (data.episodes as TmdbEpisode[]) || []
  } catch { return [] }
}

/** TMDB's episodes of one season onto the rows of `season`: by their number, or `from` + their place in it. */
async function applyTmdbEpisodes(mediaItemId: string, season: number, eps: TmdbEpisode[], from?: number): Promise<void> {
  const sorted = [...eps].sort((a, b) => a.episode_number - b.episode_number)
  for (const [i, ep] of sorted.entries()) {
    await query(
      `UPDATE episodes SET
         title          = COALESCE(NULLIF($4, ''), title),
         overview       = COALESCE(NULLIF($5, ''), overview),
         thumbnail_path = COALESCE($6, thumbnail_path),
         air_date       = COALESCE($7::date, air_date),
         duration       = COALESCE(duration, $8)
       WHERE media_item_id = $1 AND season = $2 AND episode_number = $3`,
      [
        mediaItemId, season, from == null ? ep.episode_number : from + i + 1,
        ep.name ?? null, ep.overview ?? null,
        ep.still_path ? `${TMDB_IMG}/w300${ep.still_path}` : null,
        ep.air_date || null,
        ep.runtime ? ep.runtime * 60 : null,
      ],
    )
  }
}

export interface TmdbFillOptions {
  /** Only the seasons with an episode still lacking its title or picture (quick scans: fewer TMDB calls) */
  onlyMissing?: boolean
  /**
   * Animes: episodes numbered from the very first one in a single season (« One Piece - 75 »,
   * anime-sama's « Saison 1 » holding two TMDB seasons) go on in TMDB's next seasons
   */
  absolute?: boolean
}

/**
 * Titles, synopsis, pictures (stills), air dates and runtimes of a show's episodes from its
 * TMDB series, season by season (series and animes alike).
 */
export async function fillEpisodesFromTmdb(mediaItemId: string, tmdbId: number, opts: TmdbFillOptions = {}): Promise<void> {
  if (!hasTmdbKey()) return
  const { rows } = await query<{ season: number; last: number; missing: boolean }>(
    `SELECT COALESCE(season, 1) AS season, MAX(episode_number) AS last,
            bool_or(thumbnail_path IS NULL OR title IS NULL) AS missing
       FROM episodes WHERE media_item_id = $1 GROUP BY 1 ORDER BY 1`, [mediaItemId])
  const onlyFirst = rows.every((r) => r.season <= 1)
  for (const r of rows) {
    if (opts.onlyMissing && !r.missing) continue
    const eps = await getTMDBSeason(tmdbId, r.season)
    await applyTmdbEpisodes(mediaItemId, r.season, eps)
    if (!opts.absolute || r.season !== 1 || !onlyFirst) continue
    // More episodes than TMDB's first season: the next seasons follow on, by their place
    let reached = eps.reduce((n, ep) => Math.max(n, ep.episode_number), 0)
    for (let s = 2; reached > 0 && reached < r.last && s <= 60; s++) {
      const next = await getTMDBSeason(tmdbId, s)
      if (!next.length) break
      await applyTmdbEpisodes(mediaItemId, 1, next, reached)
      reached += next.length
    }
  }
}

/**
 * Index every episode file of a show (series or anime). Existing episodes keep
 * their id (upsert on file_path) so watch progress survives rescans; episodes
 * whose file disappeared are removed, unless their folder could not be read or the
 * library's disk looks absent (`keep`). With a TMDB id, titles, synopsis,
 * thumbnails, air dates and runtimes are filled in per season.
 */
export async function scanShowEpisodes(
  showPath: string, mediaItemId: string, tmdbId?: number | null, opts: TmdbFillOptions & { keep?: boolean } = {},
): Promise<number> {
  const unread: string[] = []
  const files = (await listVideoFiles(showPath, unread)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  for (const dir of unread) MediaScanner.skipped(dir)

  const parsed = files.map((file) => {
    const folders = path.relative(showPath, path.dirname(file)).split(path.sep).filter((f) => f && f !== '.')
    const info = parseEpisodeInfo(path.basename(file), folders)
    // « VF/ » and « VOSTFR/ » (« Saison1 — VF »…) hold the same episodes: each language counts apart
    return { file, season: info.season ?? 1, episode: info.episode, lang: languagesInName(folders.join('/')) ?? '' }
  })

  // Files without a number get the next free number in their season (natural sort order)
  const used = new Map<string, Set<number>>()
  const key = (p: { season: number; lang: string }) => `${p.season}|${p.lang}`
  for (const p of parsed) if (p.episode != null) {
    if (!used.has(key(p))) used.set(key(p), new Set())
    used.get(key(p))!.add(p.episode)
  }
  for (const p of parsed) if (p.episode == null) {
    const set = used.get(key(p)) ?? new Set<number>()
    let n = 1
    while (set.has(n)) n++
    set.add(n); used.set(key(p), set)
    p.episode = n
  }

  const sizes = await Promise.all(parsed.map((p) => getFileSize(p.file)))

  let added = false
  await withTransaction(async (client) => {
    for (const [i, p] of parsed.entries()) {
      const { rows } = await client.query<{ added: boolean }>(
        `INSERT INTO episodes (media_item_id, season, episode_number, file_path, file_size)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (file_path) DO UPDATE SET
           media_item_id  = EXCLUDED.media_item_id,
           season         = EXCLUDED.season,
           episode_number = EXCLUDED.episode_number,
           file_size      = EXCLUDED.file_size
         RETURNING xmax = 0 AS added`,
        [mediaItemId, p.season, p.episode, p.file, sizes[i]],
      )
      added ||= !!rows[0]?.added
    }
    // An episode whose file went: its other version (VF / VOSTFR) keeps the users' progress
    const gone = opts.keep ? [] : (await client.query<{ id: string }>(
      `SELECT id FROM episodes WHERE media_item_id = $1 AND NOT (file_path = ANY($2::text[]))
          AND NOT EXISTS (SELECT 1 FROM unnest($3::text[]) AS dir WHERE starts_with(file_path, dir || '/'))`,
      [mediaItemId, parsed.map((p) => p.file), unread],
    )).rows.map((r) => r.id)
    await handOverEpisodes(gone, client)
    await client.query('DELETE FROM episodes WHERE id = ANY($1::uuid[])', [gone])
    // Same season and number in VF and in VOSTFR: one episode, two versions
    await groupEpisodeVersions(mediaItemId, client)
  })
  // Episodes seen before they were deleted (or whose file was moved, replaced): still « vu »
  if (added) await recallSeen(mediaItemId)

  if (tmdbId) await fillEpisodesFromTmdb(mediaItemId, tmdbId, opts)

  logger.info(`Episodes: ${parsed.length} file(s) for ${showPath}`)
  return parsed.length
}

// ─── AniList search ──────────────────────────────────
/**
 * The AniList entry of a title among its search results. AniList's own first result can be
 * a side work: « Your Name » gave a 2016 Suntory advert with the film's characters. A result
 * whose title (romaji, English, native or a synonym) is the searched one wins, the best known
 * of them (« Your Name. », hundreds of thousands of users); else AniList's first result.
 */
export function pickAniListResult(results: AniListResult[], search: string): AniListResult | null {
  if (!results.length) return null
  const want = normTitle(search)
  const names = (r: AniListResult) => [r.title?.romaji, r.title?.english, r.title?.native, ...(r.synonyms ?? [])]
  const exact = results.filter((r) => names(r).some((n) => !!n && normTitle(n) === want))
  if (!exact.length) return results[0]
  return exact.reduce((a, b) => ((b.popularity ?? 0) > (a.popularity ?? 0) ? b : a))
}

/** null: AniList knows none; undefined: it did not answer */
async function searchAniList(title: string, type: 'ANIME' | 'MANGA' = 'ANIME'): Promise<AniListResult | null | undefined> {
  const query_gql = `
    query ($search: String, $type: MediaType) {
      Page(perPage: 10) {
        media(search: $search, type: $type, sort: SEARCH_MATCH) {
          id title { romaji english native } synonyms popularity
          description coverImage { large extraLarge }
          bannerImage genres averageScore episodes
          status startDate { year } format countryOfOrigin
        }
      }
    }
  `
  try {
    const { data } = await axios.post(ANILIST_URL, {
      query: query_gql,
      variables: { search: title, type },
    }, { timeout: HTTP_TIMEOUT })
    return pickAniListResult((data.data?.Page?.media ?? []) as AniListResult[], title)
  } catch {
    return undefined
  }
}

/** An anime folder holding only films (« Film — VOSTFR », « Film2 — VF »), as anisama.py saves them. */
export async function isFilmFolder(animePath: string): Promise<boolean> {
  try {
    const dirs = (await fs.readdir(animePath, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    return dirs.length > 0 && dirs.every((d) => /^film\d*\b/i.test(d.name))
  } catch {
    return false
  }
}

// ─── Manga, manhwa, manhua, webtoon ──────────────────
/** When each known title without an origin was last looked up (quick scans) */
const originTried = new Map<string, number>()
/** comics: a comic from comics-tracker.net (its folder's .nexus.json says so, never looked up) */
export type MangaOrigin = 'manga' | 'manhwa' | 'manhua' | 'comics'
const ORIGIN_BY_LANGUAGE: Record<string, MangaOrigin> = { ja: 'manga', ko: 'manhwa', zh: 'manhua', 'zh-hk': 'manhua' }
const ORIGIN_BY_COUNTRY: Record<string, MangaOrigin> = { JP: 'manga', KR: 'manhwa', CN: 'manhua', TW: 'manhua', HK: 'manhua' }

/**
 * Where a title comes from and how it reads, from what the catalogues say (nothing is guessed
 * from its name): MangaDex's original language first, else AniList's country of origin.
 * `origin` null: neither says. A webtoon is a long vertical strip (MangaDex tags it so).
 */
export function mangaKind(mdx: Pick<MangaDexResult, 'attributes'> | null | undefined, anilist?: Pick<AniListResult, 'countryOfOrigin'> | null):
  { origin: MangaOrigin | null; webtoon: boolean } {
  const a = mdx?.attributes
  const tags = (a?.tags ?? []).map((t) => t.attributes?.name?.en?.toLowerCase() ?? '')
  const origin = ORIGIN_BY_LANGUAGE[(a?.originalLanguage ?? '').toLowerCase()]
    ?? ORIGIN_BY_COUNTRY[(anilist?.countryOfOrigin ?? '').toUpperCase()]
    // A work MangaDex knows in another language (a French or English comic) is filed with the manga
    ?? (a?.originalLanguage ? 'manga' : null)
  return { origin, webtoon: tags.includes('long strip') || tags.includes('web comic') }
}

// ─── MangaDex search ─────────────────────────────────
/** MangaDex descriptions are Markdown with a list of links at the end: keep the plain synopsis. */
export function cleanMangaDexText(text: string | null | undefined): string | null {
  if (!text) return null
  const body = text.split(/\n\s*(?:---|___|\*\*\*)\s*\n/)[0]
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')      // [label](url) → label
    .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, '$1')       // bold / italics
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return body || null
}

/**
 * How well a MangaDex entry matches the folder name (0–100), using its
 * main and alternative titles. An exact title always wins; otherwise the
 * closer the length, the better ("One Piece" must not pick a spin-off
 * like "One Piece: Ace's Story" just because it starts the same way).
 */
export function scoreMangaTitle(query: string, manga: Pick<MangaDexResult, 'attributes'>): number {
  const q = normTitle(query)
  if (!q) return 0
  const main = Object.values(manga.attributes?.title ?? {})
  const alt  = (manga.attributes?.altTitles ?? []).flatMap((a) => Object.values(a))
  let best = 0
  for (const [list, bonus] of [[main, 0], [alt, -2]] as const) {
    for (const raw of list) {
      const t = normTitle(raw)
      if (!t) continue
      const closeness = Math.min(q.length, t.length) / Math.max(q.length, t.length)   // 1 = same length
      let score = 0
      if (t === q)                       score = 100
      else if (t.startsWith(q + ' '))    score = 50 + 30 * closeness
      else if (q.startsWith(t + ' '))    score = 40 + 30 * closeness
      else if (t.includes(q))            score = 20 + 20 * closeness
      else if (q.includes(t))            score = 10 + 20 * closeness
      best = Math.max(best, score ? score + bonus : 0)
    }
  }
  return best
}

// Works made from another one: a fan-coloured version, a doujinshi, a one-shot, an anthology…
const DERIVED_TAGS = new Set(['doujinshi', 'fan colored', 'official colored', 'anthology', 'oneshot'])
const DERIVED_WORDS = /\b(fan ?colou?red|colou?red|couleurs?|doujin\w*|one ?shot|anthology|anthologie)\b/

/**
 * How well a MangaDex entry fits a manga folder: its title (scoreMangaTitle), minus 35 for a derived
 * work the folder does not ask for (« Boruto » gave « Kawaki's Childhood (Fan colored) », whose
 * alternative title is « Boruto »), and what the folder's chapters say: more chapters here than a
 * finished work has (−30), the same last chapter (+10).
 */
/** A work made from another one (fan-coloured version, doujinshi, one-shot, anthology); a one-shot counts
 *  only for a folder of more than one chapter */
export function derivedManga(manga: Pick<MangaDexResult, 'attributes'>, lastLocal = 2): boolean {
  const tags = (manga.attributes?.tags ?? []).map((t) => (t.attributes?.name?.en ?? '').toLowerCase())
  const titles = Object.values(manga.attributes?.title ?? {}).map(normTitle)
  return tags.some((t) => DERIVED_TAGS.has(t) && !(t === 'oneshot' && lastLocal <= 1)) || titles.some((t) => DERIVED_WORDS.test(t))
}

export function scoreManga(query: string, manga: Pick<MangaDexResult, 'attributes'>, lastLocal = 0): number {
  let score = scoreMangaTitle(query, manga)
  if (!score) return 0
  const q = normTitle(query)
  if (derivedManga(manga, lastLocal) && !DERIVED_WORDS.test(q)) score -= 50
  const last = parseFloat(manga.attributes?.lastChapter ?? '')
  if (lastLocal >= 5 && Number.isFinite(last) && last > 0) {
    if (lastLocal > last * 1.1 + 2) score -= 30
    else if (Math.abs(last - lastLocal) <= Math.max(1, lastLocal * 0.03)) score += 20
  }
  return score
}

/**
 * Best entry for a manga folder (`lastLocal`: its highest chapter number, 0 when unknown). Entries
 * within 5 points of each other are a tie: MangaDex's own relevance order wins (« Boruto: Naruto
 * Next Generations » before « Boruto: Two Blue Vortex », whose shorter title only scores a little more).
 */
export function pickManga(query: string | string[], results: MangaDexResult[], lastLocal = 0): MangaDexResult | null {
  // Several names (the folder's, and the ones anime-sama gives the work): the best one counts
  const names = (Array.isArray(query) ? query : [query]).filter((n) => normTitle(n))
  let best: MangaDexResult | null = null
  let bestScore = -Infinity
  let bestDerived = false
  for (const manga of results) {
    if (!names.some((n) => scoreMangaTitle(n, manga))) continue
    const score = Math.max(...names.map((n) => scoreManga(n, manga, lastLocal)))
    const derived = derivedManga(manga, lastLocal) && !names.some((n) => DERIVED_WORDS.test(normTitle(n)))
    // A derived work never wins a near tie against the work itself
    const near = Math.abs(score - bestScore) <= 5
    if (best === null || score > bestScore + 5 || (near && bestDerived && !derived)) {
      bestScore = score; best = manga; bestDerived = derived
    }
  }
  return best ?? results[0] ?? null
}

/** The names anime-sama gives the work (anisama.py keeps them next to the chapters, in .nexus.json) */
async function sourceNames(mangaPath: string): Promise<string[]> {
  try {
    const data = JSON.parse(await fs.readFile(path.join(mangaPath, '.nexus.json'), 'utf8'))
    const names = data?.anime_sama?.names
    return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string' && !!n.trim()).slice(0, 8) : []
  } catch { return [] }
}

/** The highest chapter number of a manga folder (0: none found) — what the right entry must have */
async function lastLocalChapter(mangaPath: string): Promise<number> {
  try {
    const nums = (await findChapters(mangaPath)).map((c) => parseChapterNumber(c.name)).filter((n) => n > 0 && n < 10_000)
    return nums.length ? Math.max(...nums) : 0
  } catch { return 0 }
}

/** An entry with the address of its cover */
function withCover(m: MangaDexResult): MangaDexResult {
  const cover = m.relationships?.find((r) => r.type === 'cover_art')
  return { ...m, coverUrl: cover?.attributes?.fileName ? `${MANGADEX_COVERS}/${m.id}/${cover.attributes.fileName}` : undefined }
}

/** MangaDex's answer for a title, in its relevance order (throws when it does not answer) */
export async function searchMangaDexAll(title: string): Promise<MangaDexResult[]> {
  const { data } = await axios.get(`${MANGADEX_URL}/manga`, {
    params: {
      title, limit: 25, 'includes[]': ['cover_art'],
      // Without it MangaDex sorts by latest upload: licensed series with no
      // chapter on the site (One Piece…) fall behind their spin-offs
      'order[relevance]': 'desc',
      'contentRating[]': ['safe', 'suggestive', 'erotica'],
    },
    timeout: HTTP_TIMEOUT,
  })
  return ((data.data ?? []) as MangaDexResult[]).map(withCover)
}

/** One MangaDex entry by its id (the title an admin chose); null when unknown */
export async function getMangaDex(id: string): Promise<MangaDexResult | null> {
  try {
    const { data } = await axios.get(`${MANGADEX_URL}/manga/${encodeURIComponent(id)}`, { params: { 'includes[]': ['cover_art'] }, timeout: HTTP_TIMEOUT })
    return data?.data ? withCover(data.data as MangaDexResult) : null
  } catch (err) {
    if ((err as { response?: { status?: number } }).response?.status === 404) return null
    throw err
  }
}

/**
 * The work for a manga folder: MangaDex is asked for the folder's name and, when anime-sama gave other
 * names for it (« Boruto » → « Boruto : Naruto Next Generations »), for those too (3 at most).
 */
async function searchMangaDex(title: string, lastLocal = 0, names: string[] = []): Promise<MangaDexResult | null> {
  const queries: string[] = []
  for (const n of [title, ...names]) {
    if (normTitle(n) && !queries.some((q) => normTitle(q) === normTitle(n))) queries.push(n)
  }
  try {
    const seen = new Set<string>()
    const results: MangaDexResult[] = []
    for (const q of queries.slice(0, 3)) {
      for (const m of await searchMangaDexAll(q)) {
        if (m.id && !seen.has(m.id)) { seen.add(m.id); results.push(m) }
      }
    }
    return pickManga(queries, results, lastLocal)
  } catch { return null }
}

/** What a manga's row takes from its MangaDex entry: French first (MangaDex's French, else anime-sama's synopsis, else English) */
export async function mangaFields(mdx: MangaDexResult | null, folderTitle: string) {
  // Manga, manhwa or manhua; webtoon or not. AniList is only asked when MangaDex does not say.
  let kind = mangaKind(mdx)
  if (!kind.origin) kind = { ...kind, origin: mangaKind(mdx, await searchAniList(folderTitle, 'MANGA') ?? null).origin }
  const a = mdx?.attributes
  const frTitle = a?.title?.fr || a?.altTitles?.find((t) => t.fr)?.fr
  const frOverview = cleanMangaDexText(a?.description?.fr)
    || await catalogueSynopsis(frTitle, folderTitle, a?.title?.en, a?.title?.['ja-ro'])
  return {
    title: frTitle || a?.title?.en || a?.title?.['ja-ro'] || folderTitle,
    originalTitle: a?.title?.ja || null,
    overview: frOverview || cleanMangaDexText(a?.description?.en) || null,
    frOverview: !!frOverview,
    poster: mdx?.coverUrl || null,
    genres: a?.tags?.map((t) => t.attributes?.name?.['en']).filter((n): n is string => !!n).map(tagFr) || [],
    status: a?.status || null,
    origin: kind.origin,
    webtoon: kind.webtoon,
    mangadexId: mdx?.id || null,
  }
}

// ─── File size ───────────────────────────────────────
async function getFileSize(filePath: string): Promise<number> {
  try {
    const stat = await fs.stat(filePath)
    return stat.size
  } catch { return 0 }
}

async function getDirSize(dirPath: string): Promise<number> {
  try {
    let total = 0
    const entries = await fs.readdir(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name)
      total += entry.isDirectory() ? await getDirSize(fullPath) : await getFileSize(fullPath)
    }
    return total
  } catch { return 0 }
}

// ─── SCANNER ─────────────────────────────────────────
/** Not the film itself: « sample.mkv », « Film-trailer.mp4 », « bande-annonce.mp4 », Jellyfin's « Film-deleted.mkv » */
const EXTRA_VIDEO = /(?:^|[\s._-])(?:sample|trailer|teaser|bande[\s._-]?annonce|featurette|making[\s._-]?of)(?:$|[\s._-])|-(?:deleted|interview|scene|extra|short|clip|behindthescenes|other)\.[a-z0-9]+$/i

/**
 * Hint written by the Downloads section next to what it downloaded: the
 * exact TMDB title, so "One Piece" (1999 anime) is not looked up again by
 * name and confused with another title (the 2023 series).
 *   series: <series folder>/.nexus.json   film: <folder>/.<file>.nexus.json
 */
async function readHint(file: string): Promise<{ tmdb_id: number; own: boolean } | null> {
  try {
    const h = JSON.parse(await fs.readFile(file, 'utf8')) as { tmdb_id?: unknown; source?: unknown }
    // `own`: written by Nexus when it renamed the folder (what it had found itself), not by a download
    return typeof h.tmdb_id === 'number' && h.tmdb_id > 0 ? { tmdb_id: h.tmdb_id, own: h.source === 'nexus' } : null
  } catch { return null }
}
export const hintFor = {
  serie: (seriePath: string) => path.join(seriePath, '.nexus.json'),
  film: (videoPath: string) => path.join(path.dirname(videoPath), `.${path.basename(videoPath)}.nexus.json`),
}

/** What the scan in progress (else the last one) met, told to whoever asked for it. */
export interface ScanReport {
  /** Titles whose file is not found, kept because the disk looks absent */
  kept: number
  /** Libraries with titles whose folder is missing, empty or unreadable */
  unreachable: TitleKind[]
  /** Folders and files that could not be read */
  failed: string[]
}
const newReport = (): ScanReport => ({ kept: 0, unreachable: [], failed: [] })

export class MediaScanner {
  private static running: string | null = null

  static report = newReport()

  /** Titles Nexus had renamed after a wrong match, put right by the scan: the renamer gives them their right name next. */
  static corrected: string[] = []
  private static afterCorrection: ((ids: string[]) => void) | null = null
  static onCorrected(fn: (ids: string[]) => void) { this.afterCorrection = fn }

  /** A folder or file the scan had to leave out. */
  static skipped(target: string, err?: unknown) {
    this.report.failed.push(target)
    logger.warn(`Scan: ${target} left out${err ? ` (${(err as Error).message})` : ': it could not be read'}`)
  }

  /** Runs `one` for each entry: one that fails (a folder Nexus may not read…) never stops the others. */
  private static async each<T>(entries: T[], pathOf: (entry: T) => string, one: (entry: T) => Promise<void>): Promise<void> {
    for (const entry of entries) {
      try { await one(entry) } catch (err) { this.skipped(pathOf(entry), err) }
    }
  }

  static isRunning(): string | null {
    return this.running
  }

  /** Run a scan, refusing to start while another one is in progress. */
  static async exclusive<T>(label: string, fn: () => Promise<T>): Promise<T> {
    if (this.running) throw new ConflictError(`A scan is already running (${this.running})`)
    this.running = label
    this.report = newReport()
    this.corrected = []
    try {
      return await fn()
    } finally {
      this.running = null
      this.lastDone.set(label, Date.now())
      if (this.corrected.length) this.afterCorrection?.(this.corrected)
    }
  }

  /** When each kind of scan last finished ('films', 'series', 'animes', 'manga', 'youtube', 'all'…). */
  static lastDone = new Map<string, number>()

  /**
   * Quick mode (automatic scans: a page opened, a chapter downloaded): titles already in
   * the library only get their episodes / chapters refreshed, without asking AniList /
   * MangaDex again (those were asked for every title at every scan). New titles are
   * still looked up. The « Analyser » button keeps the full scan.
   */
  static quick = false

  static quickly<T>(label: string, fn: () => Promise<T>): Promise<T> {
    return this.exclusive(label, async () => {
      this.quick = true
      try { return await fn() } finally { this.quick = false }
    })
  }

  static async scanFilms(): Promise<number> {
    const dir = rootOf('film')
    let count = 0

    try {
      const top = await fs.readdir(dir, { withFileTypes: true })
      const first = await firstPaths('film')
      // Language folders (/media/films/VF/Titre_2020.mp4, as movix.py saves them):
      // every video inside is its own film, the folder is not a title
      const entries: { name: string; fullPath: string; file: boolean; dir: boolean }[] = []
      for (const e of top) {
        if (e.name.startsWith('.')) continue
        const full = path.join(dir, e.name)
        if (e.isDirectory() && LANG_FOLDER.test(e.name)) {
          const inside = await fs.readdir(full, { withFileTypes: true }).catch((err: unknown) => { MediaScanner.skipped(full, err); return [] })
          for (const sub of inside) {
            if (!sub.name.startsWith('.')) entries.push({ name: sub.name, fullPath: path.join(full, sub.name), file: sub.isFile(), dir: sub.isDirectory() })
          }
        } else {
          entries.push({ name: e.name, fullPath: full, file: e.isFile(), dir: e.isDirectory() })
        }
      }

      await MediaScanner.each(entries, (e) => e.fullPath, async (entry) => {
        const fullPath = entry.fullPath

        const isVideoFile = entry.file && VIDEO_EXTS.includes(path.extname(entry.name).toLowerCase())
        const isDir       = entry.dir

        if (!isVideoFile && !isDir) return

        // A folder: every video in it (the versions of a film, « Titre (Année) - VF.mkv » beside
        // « Titre (Année) - 4K.mkv »), samples and trailers aside
        let videos = [fullPath]
        if (isDir) {
          const all = (await fs.readdir(fullPath))
            .filter((f) => !f.startsWith('.') && VIDEO_EXTS.includes(path.extname(f).toLowerCase()))
            .sort()
          const films = all.filter((f) => !EXTRA_VIDEO.test(f))
          videos = (films.length ? films : all).map((f) => path.join(fullPath, f))
          if (!videos.length) return
        }
        const folder = isDir ? titleGuesses(entry.name, 'film') : null

        for (const videoPath of videos) {
          // One video: the folder's name (a release folder names the film better than its file);
          // several: each file's own name, unless it is the folder's film (its versions)
          const own = titleGuesses(path.basename(videoPath), 'film')
          const sameFilm = !!folder && (videos.length === 1 || own.some((o) => sameTitle(o.title, folder[0].title)
            && !(o.year && folder[0].year && Math.abs(o.year - folder[0].year) > 2)))
          const folderYear = folder?.[0].year
          // Renamed by Nexus: what it was called before
          const before = first.get(videoPath)
          const names = before ? filmNames(before, dir) : [path.basename(videoPath), ...(sameFilm ? [entry.name] : [])]
          const guesses = before ? names.flatMap((n) => titleGuesses(n, 'film'))
            : sameFilm && folder ? folder
              : folderYear && !own.some((o) => o.year) ? [...own.map((o) => ({ ...o, year: folderYear })), ...own] : own
          const { title, year } = guesses[0]

          // Already indexed with metadata: only refresh size / scan date (no TMDB call)
          const existing = await query<{ id: string; poster_path: string | null; title: string; original_title: string | null; tmdb_id: number | null; meta_checked_at: Date | null }>(
            'SELECT id, poster_path, title, original_title, tmdb_id, meta_checked_at FROM media_items WHERE file_path = $1', [videoPath],
          )
          const row = existing.rows[0]
          const hint = (await readHint(hintFor.film(videoPath))) ?? names.map(idInName).find(Boolean) ?? null
          const hintDiffers = !!hint?.tmdb_id && row?.tmdb_id !== hint.tmdb_id
          // Found by an earlier, poorer reading of its name (« X-Men » was looked up as « Men ») and it
          // shows: looked up again, once
          const doubtful = !!row?.poster_path && !hint && !row.meta_checked_at && !fits(guesses, row)
          const refresh = async () => {
            await query('UPDATE media_items SET file_size = $1, last_scanned = NOW() WHERE id = $2', [await getFileSize(videoPath), row.id])
            count++
          }
          // (a row titled "VF" / "VOSTFR" comes from the old scan of a language folder: look it up again)
          if (row?.poster_path && !LANG_FOLDER.test(row.title) && !hintDiffers && !doubtful) { await refresh(); continue }

          const tmdb = hint?.tmdb_id ? null : await searchTMDB(guesses, 'movie')
          if (doubtful) {
            // Only for a film called exactly like the file: else what is there stays
            if (tmdb !== undefined) await nameChecked(row.id)
            if (!tmdb || tmdb.id === row.tmdb_id || !fits(guesses, tmdb)) { await refresh(); continue }
          }

          let details: TmdbResult | null = null
          const tmdbId = hint?.tmdb_id ?? tmdb?.id
          if (tmdbId) details = await getTMDBDetails(tmdbId, 'movie')

          const item = details || tmdb

          // Lookup failed (no key, network, rate limit): never overwrite existing data
          if (row && !item) {
            await query('UPDATE media_items SET last_scanned = NOW() WHERE id = $1', [row.id])
            count++
            continue
          }
          if (row?.tmdb_id && row.tmdb_id !== tmdbId) {
            await forgetMatch(row.id)
            if (before) MediaScanner.corrected.push(row.id)
            logger.info(`Film « ${row.title} » is « ${item?.title ?? title} » (${videoPath})`)
          }

          const { rows: [saved] } = await query<{ id: string }>(
            `INSERT INTO media_items
             (type, title, original_title, file_path, tmdb_id, overview,
              poster_path, backdrop_path, genres, year, rating, vote_count,
              status, language, file_size, last_scanned)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW())
             ON CONFLICT (file_path) DO UPDATE SET
               title          = EXCLUDED.title,
               original_title = COALESCE(EXCLUDED.original_title, media_items.original_title),
               tmdb_id        = COALESCE(EXCLUDED.tmdb_id,        media_items.tmdb_id),
               overview       = COALESCE(EXCLUDED.overview,       media_items.overview),
               poster_path    = COALESCE(EXCLUDED.poster_path,    media_items.poster_path),
               backdrop_path  = COALESCE(EXCLUDED.backdrop_path,  media_items.backdrop_path),
               genres         = CASE WHEN cardinality(EXCLUDED.genres) > 0 THEN EXCLUDED.genres ELSE media_items.genres END,
               year           = COALESCE(EXCLUDED.year,           media_items.year),
               rating         = COALESCE(EXCLUDED.rating,         media_items.rating),
               vote_count     = COALESCE(EXCLUDED.vote_count,     media_items.vote_count),
               status         = COALESCE(EXCLUDED.status,         media_items.status),
               language       = COALESCE(EXCLUDED.language,       media_items.language),
               file_size      = EXCLUDED.file_size,
               last_scanned   = NOW()
             RETURNING id`,
            [
              'film',
              item?.title || item?.name || title,
              item?.original_title || null,
              videoPath,
              // (the id given by the download / the folder, even when TMDB could not be asked)
              item?.id || tmdbId || null,
              item?.overview || null,
              item?.poster_path   ? `${TMDB_IMG}/w500${item.poster_path}`   : null,
              item?.backdrop_path ? `${TMDB_IMG}/w1280${item.backdrop_path}` : null,
              item?.genres?.map((g) => g.name) || [],
              item?.release_date ? parseInt(item.release_date.slice(0, 4)) : year || null,
              item?.vote_average || null,
              item?.vote_count || null,
              item?.status || null,
              item?.original_language || null,
              await getFileSize(videoPath),
            ],
          )
          if (!row) await recallSeen(saved.id)
          count++
          logger.info(`Scanned film: ${title}`)
        }
      })
    } catch (err) {
      MediaScanner.skipped(dir, err)
    }
    // The files of one film (same TMDB id) are one title with its versions
    await groupFilmVersions().catch((err: Error) => logger.error(`Film versions: ${err.message}`))
    await recallSeen()

    return count
  }

  static async scanSeries(): Promise<number> {
    const dir = rootOf('serie')
    let count = 0

    try {
      const series = await fs.readdir(dir, { withFileTypes: true })
      const { absent: keep } = await missingTitles('serie')
      const first = await firstPaths('serie')

      await MediaScanner.each(series.filter((e) => e.isDirectory()), (e) => path.join(dir, e.name), async (serieDir) => {
        const seriePath = path.join(dir, serieDir.name)
        // (renamed by Nexus: what its folder was called before)
        const firstPath = first.get(seriePath)
        const name = path.basename(firstPath ?? seriePath)
        const guesses = titleGuesses(name)
        const { title } = guesses[0]

        // Already indexed: keep metadata, but always refresh its episodes
        const existing = await query<{ id: string; title: string; original_title: string | null; tmdb_id: number | null; poster_path: string | null; meta_checked_at: Date | null }>(
          'SELECT id, title, original_title, tmdb_id, poster_path, meta_checked_at FROM media_items WHERE file_path = $1', [seriePath],
        )
        const said = await readHint(hintFor.serie(seriePath))
        const hint = said && !(firstPath && said.own) ? said : idInName(name)
        // Downloaded by Nexus (or named) with a TMDB id that differs from what was guessed by name: fix the title
        let right = existing.rows[0] && hint?.tmdb_id && existing.rows[0].tmdb_id !== hint.tmdb_id ? hint.tmdb_id : null
        // Found by an earlier, poorer reading of its name (« 9-1-1 » was looked up as « 1-1 ») and it
        // shows: looked up again, once, for a series called exactly like the folder
        const before = existing.rows[0]
        if (before?.poster_path && !hint && !before.meta_checked_at && !fits(guesses, before)) {
          const found = await searchTMDB(guesses, 'tv')
          if (found !== undefined) await nameChecked(before.id)
          if (found?.id && found.id !== before.tmdb_id && fits(guesses, found)) right = found.id
        }
        if (right) {
          const meta = await getTMDBDetails(right, 'tv')
          if (meta) {
            // (its pictures, its IMDb rating and its episodes' titles came from the wrong one)
            await forgetMatch(existing.rows[0].id)
            if (firstPath) MediaScanner.corrected.push(existing.rows[0].id)
            await query(
              `UPDATE media_items SET title = $2, original_title = $3, tmdb_id = $4, overview = $5, poster_path = $6,
                 backdrop_path = $7, genres = $8, year = $9, rating = $10, vote_count = $11, status = $12, language = $13
               WHERE id = $1`,
              [
                existing.rows[0].id, meta.name || title, meta.original_name || null, right, meta.overview || null,
                meta.poster_path ? `${TMDB_IMG}/w500${meta.poster_path}` : null,
                meta.backdrop_path ? `${TMDB_IMG}/w1280${meta.backdrop_path}` : null,
                meta.genres?.map((g) => g.name) || [],
                meta.first_air_date ? parseInt(meta.first_air_date.slice(0, 4)) : null,
                meta.vote_average || null, meta.vote_count || null, meta.status || null, meta.original_language || null,
              ],
            )
            existing.rows[0].tmdb_id = right
            existing.rows[0].poster_path = meta.poster_path ?? null
          }
        }
        if (existing.rows[0]) {
          const row = existing.rows[0]
          let tmdbId = row.tmdb_id
          // Metadata missing (e.g. an earlier lookup failed): try TMDB again, fill only what is empty
          if (!row.poster_path) {
            const found   = await searchTMDB(guesses, 'tv')
            const details = found?.id ? await getTMDBDetails(found.id, 'tv') : null
            const meta    = details || found
            if (meta) {
              tmdbId = meta.id ?? tmdbId
              await query(
                `UPDATE media_items SET
                   title          = COALESCE($2, title),
                   original_title = COALESCE(original_title, $3),
                   tmdb_id        = COALESCE(tmdb_id, $4),
                   overview       = COALESCE(overview, $5),
                   poster_path    = COALESCE(poster_path, $6),
                   backdrop_path  = COALESCE(backdrop_path, $7),
                   genres         = CASE WHEN cardinality(genres) > 0 THEN genres ELSE $8 END,
                   year           = COALESCE(year, $9),
                   rating         = COALESCE(rating, $10),
                   vote_count     = COALESCE(vote_count, $11),
                   status         = COALESCE(status, $12),
                   language       = COALESCE(language, $13)
                 WHERE id = $1`,
                [
                  row.id, meta.name || null, meta.original_name || null, meta.id || null, meta.overview || null,
                  meta.poster_path   ? `${TMDB_IMG}/w500${meta.poster_path}`   : null,
                  meta.backdrop_path ? `${TMDB_IMG}/w1280${meta.backdrop_path}` : null,
                  meta.genres?.map((g) => g.name) || [],
                  meta.first_air_date ? parseInt(meta.first_air_date.slice(0, 4)) : null,
                  meta.vote_average || null, meta.vote_count || null,
                  meta.status || null, meta.original_language || null,
                ],
              )
            }
          }
          await query('UPDATE media_items SET last_scanned = NOW() WHERE id = $1', [row.id])
          await scanShowEpisodes(seriePath, row.id, tmdbId, { onlyMissing: MediaScanner.quick, keep })
          return
        }

        const tmdb    = hint?.tmdb_id ? null : await searchTMDB(guesses, 'tv')
        const tvId    = hint?.tmdb_id ?? tmdb?.id
        const details = tvId ? await getTMDBDetails(tvId, 'tv') : null
        const item    = details || tmdb

        const { rows } = await query(
          `INSERT INTO media_items
           (type, title, original_title, file_path, tmdb_id, overview,
            poster_path, backdrop_path, genres, year, rating, vote_count, status, language, last_scanned)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW())
           RETURNING id`,
          [
            'serie', item?.name || title, item?.original_name || null, seriePath,
            item?.id || null, item?.overview || null,
            item?.poster_path   ? `${TMDB_IMG}/w500${item.poster_path}`   : null,
            item?.backdrop_path ? `${TMDB_IMG}/w1280${item.backdrop_path}` : null,
            item?.genres?.map((g) => g.name) || [],
            item?.first_air_date ? parseInt(item.first_air_date.slice(0, 4)) : null,
            item?.vote_average || null, item?.vote_count || null,
            item?.status || null, item?.original_language || null,
          ],
        )

        const mediaId = rows[0]?.id as string | undefined
        if (!mediaId) return

        await scanShowEpisodes(seriePath, mediaId, item?.id ?? null)
        count++
      })
    } catch (err) {
      MediaScanner.skipped(dir, err)
    }
    // (a title whose ids are only known now may be one that was deleted)
    await recallSeen()

    return count
  }

  static async scanAnimes(): Promise<number> {
    const dir = rootOf('anime')
    let count = 0

    try {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      const { absent: keep } = await missingTitles('anime')
      const first = await firstPaths('anime')

      await MediaScanner.each(entries.filter((e) => e.isDirectory()), (e) => path.join(dir, e.name), async (entry) => {
        const animePath = path.join(dir, entry.name)
        // (renamed by Nexus: what its folder was called before)
        const firstPath = first.get(animePath)
        const names = [...new Set(titleGuesses(path.basename(firstPath ?? animePath)).map((g) => g.title))]
        const [title] = names

        const known = (await query<{ id: string; meta_checked_at: Date | null; tmdb_id: number | null; tmdb_kind: string | null }>(
          'SELECT id, meta_checked_at, tmdb_id, tmdb_kind FROM media_items WHERE file_path = $1', [animePath])).rows[0]
        // A title not matched by the current AniList / TMDB look-up yet (migrations 016, 030) is looked up again, once
        if (MediaScanner.quick && known?.meta_checked_at) {
          await scanShowEpisodes(animePath, known.id, animeSeries(known), { onlyMissing: true, absolute: true, keep })
          count++
          return
        }

        let anilist: AniListResult | null | undefined
        for (const name of names) if ((anilist = await searchAniList(name, 'ANIME')) !== null) break
        // An anime film (« Your Name ») is looked up among TMDB films, a series among series
        const kind: TmdbKind = anilist?.format === 'MOVIE' || await isFilmFolder(animePath) ? 'movie' : 'tv'
        // The TMDB series / film (poster with the title, logo, key art), looked up once: the folder
        // name first (AniList may have matched a movie / OVA / one season of it)
        const tmdb = known?.tmdb_id ? null
          : await findAnimeOnTMDB([...names, anilist?.title?.english, anilist?.title?.romaji], anilist?.startDate?.year, kind)
        // French first: TMDB's French synopsis (asked in fr-FR, empty when it has none), else
        // anime-sama's, else AniList's English one
        const tmdbFr = tmdb ?? (known?.tmdb_id
          ? await getTMDBDetails(known.tmdb_id, known.tmdb_kind === 'movie' ? 'movie' : 'tv') : null)
        const frOverview = tmdbFr?.overview?.trim()
          || await catalogueSynopsis(title, anilist?.title?.romaji, anilist?.title?.english)
        const overview = frOverview || anilist?.description?.replace(/<[^>]*>/g, '').trim() || null
        // Looked up again and found: its title, year… replace the old ones, all of them
        const renewed = !!known && !known.meta_checked_at && !!(anilist || tmdb)

        const { rows } = await query(
          `INSERT INTO media_items
           (type, title, original_title, file_path, anilist_id, overview,
            poster_path, backdrop_path, genres, year, rating, status, tmdb_id, tmdb_kind, meta_checked_at, last_scanned)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$16,NOW(),NOW())
           ON CONFLICT (file_path) DO UPDATE SET
             title          = CASE WHEN $17::boolean THEN EXCLUDED.title ELSE media_items.title END,
             original_title = CASE WHEN $17::boolean THEN EXCLUDED.original_title ELSE media_items.original_title END,
             anilist_id     = CASE WHEN $17::boolean THEN EXCLUDED.anilist_id ELSE COALESCE(media_items.anilist_id, EXCLUDED.anilist_id) END,
             tmdb_id       = COALESCE(media_items.tmdb_id,       EXCLUDED.tmdb_id),
             tmdb_kind     = CASE WHEN media_items.tmdb_id IS NULL THEN EXCLUDED.tmdb_kind ELSE media_items.tmdb_kind END,
             -- (AniList did not answer: a title to look up again stays so)
             meta_checked_at = CASE WHEN $18::boolean OR media_items.meta_checked_at IS NOT NULL THEN NOW() END,
             -- a French synopsis replaces the English one stored by earlier scans
             overview      = CASE WHEN $15::boolean AND EXCLUDED.overview IS NOT NULL THEN EXCLUDED.overview
                                  ELSE COALESCE(media_items.overview, EXCLUDED.overview) END,
             -- A TMDB poster (with the title) replaces an AniList cover (textless)
             -- (a new match: its pictures replace those of the old one)
             poster_path   = CASE WHEN $17::boolean AND EXCLUDED.poster_path IS NOT NULL THEN EXCLUDED.poster_path
                                  WHEN EXCLUDED.poster_path LIKE $14 || '%' AND COALESCE(media_items.poster_path, '') NOT LIKE $14 || '%'
                                  THEN EXCLUDED.poster_path ELSE COALESCE(media_items.poster_path, EXCLUDED.poster_path) END,
             backdrop_path = CASE WHEN $17::boolean AND EXCLUDED.backdrop_path IS NOT NULL THEN EXCLUDED.backdrop_path
                                  WHEN EXCLUDED.backdrop_path LIKE $14 || '%' AND COALESCE(media_items.backdrop_path, '') NOT LIKE $14 || '%'
                                  THEN EXCLUDED.backdrop_path ELSE COALESCE(media_items.backdrop_path, EXCLUDED.backdrop_path) END,
             -- genres come from AniList (now in French): taken again when it answers
             genres        = CASE WHEN cardinality(EXCLUDED.genres) > 0 THEN EXCLUDED.genres ELSE media_items.genres END,
             year          = CASE WHEN $17::boolean THEN EXCLUDED.year ELSE COALESCE(media_items.year, EXCLUDED.year) END,
             rating        = CASE WHEN $17::boolean THEN EXCLUDED.rating ELSE COALESCE(media_items.rating, EXCLUDED.rating) END,
             status        = CASE WHEN $17::boolean THEN EXCLUDED.status ELSE COALESCE(media_items.status, EXCLUDED.status) END,
             last_scanned  = NOW()
           RETURNING id, tmdb_id, tmdb_kind`,
          [
            'anime',
            anilist?.title?.french || anilist?.title?.english || anilist?.title?.romaji || title,
            anilist?.title?.native || null,
            animePath,
            anilist?.id || null,
            overview,
            tmdb?.poster_path ? `${TMDB_IMG}/w500${tmdb.poster_path}` : anilist?.coverImage?.extraLarge || anilist?.coverImage?.large || null,
            tmdb?.backdrop_path ? `${TMDB_IMG}/w1280${tmdb.backdrop_path}` : anilist?.bannerImage || null,
            anilist?.genres?.map(tagFr) || [],
            anilist?.startDate?.year || (tmdb && yearOf(tmdb)) || null,
            anilist?.averageScore ? anilist.averageScore / 10 : null,
            anilist?.status || null,
            tmdb?.id || null,
            TMDB_IMG,
            !!frOverview,
            (tmdb?.id || kind === 'movie') ? kind : null,
            renewed,
            anilist !== undefined,
          ],
        )

        const mediaId = rows[0]?.id as string | undefined
        if (mediaId && firstPath && renewed) MediaScanner.corrected.push(mediaId)
        // Its TMDB series gives the episodes their titles and pictures, like a series'
        if (mediaId) await scanShowEpisodes(animePath, mediaId, animeSeries(rows[0]), { absolute: true, keep })
        count++
      })
    } catch (err) {
      MediaScanner.skipped(dir, err)
    }
    // (a title whose ids are only known now may be one that was deleted)
    await recallSeen()

    return count
  }

  static async scanManga(): Promise<number> {
    const dir = rootOf('manga')
    let count = 0

    try {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      const { absent: keep } = await missingTitles('manga')

      const folders = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      await MediaScanner.each(folders, (e) => path.join(dir, e.name), async (entry) => {
        const mangaPath = path.join(dir, entry.name)
        const names = [...new Set(titleGuesses(entry.name).map((g) => g.title))]
        const [title] = names

        const known = await query<{ origin: string | null; match_manual: boolean }>(
          'SELECT origin, match_manual FROM media_items WHERE file_path = $1', [mangaPath])
        // A title chosen by an admin (« Pas le bon titre ? ») is never looked up again
        if (MediaScanner.quick || known.rows[0]?.match_manual) {
          // A title from before the manhwa / webtoon pills is looked up once more for them
          // (at most every 6 hours while the catalogues do not answer)
          const again = known.rows[0] && !known.rows[0].match_manual && known.rows[0].origin == null
            && Date.now() - (originTried.get(mangaPath) ?? 0) > 6 * 3_600_000
          if (known.rows[0] && !again) {
            await MediaScanner.scanChapters(mangaPath, entry.name, keep)
            await query('UPDATE media_items SET file_size = $1, last_scanned = NOW() WHERE file_path = $2', [await getDirSize(mangaPath), mangaPath])
            count++
            return
          }
        }

        // A comic from comics-tracker: what its folder says (title, cover), never MangaDex
        const comic = await comicsHint(mangaPath)
        if (comic) {
          await MediaScanner.saveComic(mangaPath, comic)
          await MediaScanner.scanChapters(mangaPath, entry.name, keep)
          await query('UPDATE media_items SET file_size = $1 WHERE file_path = $2', [await getDirSize(mangaPath), mangaPath])
          count++
          return
        }

        originTried.set(mangaPath, Date.now())
        const [last, others] = [await lastLocalChapter(mangaPath), await sourceNames(mangaPath)]
        let mdx: MangaDexResult | null = null
        for (const name of names) if ((mdx = await searchMangaDex(name, last, others))) break
        const f = await mangaFields(mdx, title)

        await query(
          `INSERT INTO media_items
           (type, title, original_title, file_path, mangadex_id,
            overview, poster_path, genres, status, origin, webtoon, last_scanned)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$11,$12,NOW())
           ON CONFLICT (file_path) DO UPDATE SET
             -- A new match (better search) replaces a wrong one; when MangaDex
             -- does not answer ($5 null) the stored data is kept
             title          = CASE WHEN $5::text IS NULL THEN media_items.title ELSE EXCLUDED.title END,
             original_title = CASE WHEN $5::text IS NULL THEN media_items.original_title ELSE EXCLUDED.original_title END,
             -- a French synopsis replaces the English one stored by earlier scans
             overview       = CASE WHEN $10::boolean AND EXCLUDED.overview IS NOT NULL THEN EXCLUDED.overview
                                WHEN $5::text IS NULL OR media_items.mangadex_id IS NOT DISTINCT FROM $5::text
                                THEN COALESCE(media_items.overview, EXCLUDED.overview) ELSE EXCLUDED.overview END,
             poster_path    = CASE WHEN $5::text IS NULL OR media_items.mangadex_id IS NOT DISTINCT FROM $5::text
                                THEN COALESCE(media_items.poster_path, EXCLUDED.poster_path) ELSE EXCLUDED.poster_path END,
             -- genres come from MangaDex's tags (now in French): taken again when it answers
             genres         = CASE WHEN $5::text IS NOT NULL AND cardinality(EXCLUDED.genres) > 0 THEN EXCLUDED.genres
                                WHEN cardinality(media_items.genres) > 0 THEN media_items.genres ELSE EXCLUDED.genres END,
             status         = CASE WHEN $5::text IS NULL THEN media_items.status ELSE COALESCE(EXCLUDED.status, media_items.status) END,
             mangadex_id    = COALESCE($5::text, media_items.mangadex_id),
             origin         = COALESCE(EXCLUDED.origin, media_items.origin),
             webtoon        = CASE WHEN $5::text IS NULL THEN media_items.webtoon ELSE EXCLUDED.webtoon END,
             last_scanned   = NOW()`,
          ['manga', f.title, f.originalTitle, mangaPath, f.mangadexId, f.overview, f.poster, f.genres, f.status, f.frOverview, f.origin, f.webtoon],
        )

        // Scan chapters then update total file_size from all images
        await MediaScanner.scanChapters(mangaPath, entry.name, keep)
        const totalSize = await getDirSize(mangaPath)
        await query('UPDATE media_items SET file_size = $1 WHERE file_path = $2', [totalSize, mangaPath])

        count++
      })
    } catch (err) {
      MediaScanner.skipped(dir, err)
    }
    // Comics: their synopsis (Google Books) and genres (Grand Comics Database) in the background, gently
    enrichComicsSoon()
    await recallSeen()

    return count
  }

  /** A comic's row: its title, cover and synopsis from its .nexus.json, the « Comics » pill */
  static async saveComic(mangaPath: string, c: ComicsHint): Promise<void> {
    await query(
      `INSERT INTO media_items (type, title, file_path, overview, poster_path, year, genres, origin, webtoon, last_scanned)
       VALUES ('manga', $1, $2, $3, $4, $5, '{}', 'comics', FALSE, NOW())
       ON CONFLICT (file_path) DO UPDATE SET
         title = EXCLUDED.title, overview = COALESCE(EXCLUDED.overview, media_items.overview),
         poster_path = COALESCE(EXCLUDED.poster_path, media_items.poster_path), year = COALESCE(EXCLUDED.year, media_items.year),
         -- a folder first matched on MangaDex (before its .nexus.json) is a comic now
         mangadex_id = NULL, origin = 'comics', webtoon = FALSE, last_scanned = NOW()`,
      [c.title, mangaPath, c.description, c.poster, c.year],
    )
  }

  /** `keep`: the library's disk looks absent, no chapter is forgotten */
  static async scanChapters(mangaPath: string, _mangaName: string, keep = false): Promise<void> {
    const { rows } = await query<{ id: string }>(
      'SELECT id FROM media_items WHERE file_path = $1',
      [mangaPath],
    )
    if (!rows[0]) {
      logger.warn(`scanChapters: no media_item found for path ${mangaPath}`)
      return
    }
    const mediaId = rows[0].id

    const unread: string[] = []
    const found = await findChapters(mangaPath, unread)
    for (const dir of unread) MediaScanner.skipped(dir)
    const chapterRows = found.map((c, i) => {
      const n = parseChapterNumber(c.name)
      // No number in the name ("Prologue", "Oneshot"…): keep the folder order
      return { chapPath: c.path, chapNum: n > 0 || /\b0+\b/.test(c.name) ? n : i + 1, pageCount: c.pageCount,
        version: chapterVersion(mangaPath, c.path), title: chapterTitle(c.name) }
    })

    // Upsert on folder_path so existing chapters keep their id (and therefore
    // users' read_history), then drop chapters whose folder disappeared.
    // Done atomically so a failing scan never leaves a manga without chapters.
    let added = false
    await withTransaction(async (client) => {
      for (const { chapPath, chapNum, pageCount, version, title } of chapterRows) {
        const { rows: saved } = await client.query<{ added: boolean }>(
          `INSERT INTO chapters (media_item_id, chapter_number, title, folder_path, page_count, language)
           VALUES ($1, $2, $6, $3, $4, $5)
           ON CONFLICT (folder_path) DO UPDATE SET
             media_item_id  = EXCLUDED.media_item_id,
             chapter_number = EXCLUDED.chapter_number,
             title          = EXCLUDED.title,
             page_count     = EXCLUDED.page_count,
             language       = EXCLUDED.language
           RETURNING xmax = 0 AS added`,
          [mediaId, chapNum, chapPath, pageCount, version, title],
        )
        added ||= !!saved[0]?.added
      }
      // (a folder that could not be read: its chapters are unknown, not gone)
      if (!keep) await client.query(
        `DELETE FROM chapters WHERE media_item_id = $1 AND NOT (folder_path = ANY($2::text[]))
            AND NOT EXISTS (SELECT 1 FROM unnest($3::text[]) AS dir WHERE folder_path = dir OR starts_with(folder_path, dir || '/'))`,
        [mediaId, chapterRows.map((r) => r.chapPath), unread],
      )
    })
    // Chapters read before they were deleted (or moved): still « lu »
    if (added) await recallSeen(mediaId)

    logger.info(`scanChapters: ${chapterRows.length} chapters for ${mangaPath}`)
  }

  /**
   * Forgets the titles whose file is gone (of one library, else of all). None when the disk looks
   * absent (services/missingTitles.ts), unless `confirmed` (« Nettoyer »: an admin was told).
   */
  static async pruneDeleted(kind?: TitleKind, confirmed = false): Promise<number> {
    let removed = 0
    for (const k of kind ? [kind] : TITLE_KINDS) {
      const { gone, doubtful, total, unreachable } = await missingTitles(k)
      if (unreachable && total) this.report.unreachable.push(k)
      if (confirmed) gone.push(...doubtful)
      else if (doubtful.length) {
        this.report.kept += doubtful.length
        logger.warn(`Library (${k}): ${doubtful.length} of ${total} title(s) not found on the disk, kept (${unreachable
          ? 'its folder is missing or empty' : 'a large part of it at once'}: disk not mounted?); « Nettoyer » in the settings forgets them`)
      }
      if (!gone.length) continue
      const ids = gone.map((r) => r.id)
      // A film's version that stays becomes the title (progress, « Ma liste »)
      await handOverVersions(ids)
      await query('DELETE FROM media_items WHERE id = ANY($1::uuid[])', [ids])
      for (const r of gone) logger.info(`Pruned missing ${k}: ${r.file_path}`)
      removed += gone.length
    }

    if (removed > 0) logger.info(`Pruned ${removed} missing media item(s) from DB`)
    return removed
  }

  /**
   * YouTube videos (/media/youtube/{Chaîne}/{Titre} [id].mp4, or directly in
   * the folder): title, channel, duration and date from the .info.json written
   * by yt-dlp, thumbnail = the .jpg with the same name. No internet lookup.
   */
  static async scanYoutube(): Promise<number> {
    const dir = rootOf('youtube')
    const videos: string[] = []
    const walk = async (d: string, depth: number) => {
      let entries: import('fs').Dirent[]
      try { entries = await fs.readdir(d, { withFileTypes: true }) } catch (err) { if (!isGone(err)) MediaScanner.skipped(d, err); return }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue          // .part- files being downloaded
        const full = path.join(d, e.name)
        if (e.isDirectory() && depth < 2) await walk(full, depth + 1)
        else if (e.isFile() && VIDEO_EXTS.includes(path.extname(e.name).toLowerCase()) && !isPartialDownload(e.name)) videos.push(full)
      }
    }
    await walk(dir, 0)
    // Intermediate files picked up by an earlier scan while a download was running
    const { rows: partial } = await query<{ id: string; file_path: string }>(`SELECT id, file_path FROM media_items WHERE type = 'youtube'`)
    for (const r of partial) {
      if (isPartialDownload(path.basename(r.file_path))) await query('DELETE FROM media_items WHERE id = $1', [r.id])
    }
    let count = 0
    for (const video of videos) {
      try {
        const base = video.slice(0, -path.extname(video).length)
        let info: Record<string, unknown> = {}
        try { info = JSON.parse(await fs.readFile(`${base}.info.json`, 'utf8')) as Record<string, unknown> } catch { /* old downloads: no metadata */ }
        let thumb: string | null = null
        for (const ext of ['.jpg', '.webp', '.png', '.jpeg']) {
          try { await fs.access(base + ext); thumb = base + ext; break } catch { /* next */ }
        }
        const fileName = path.basename(base)
        const parent = path.dirname(video)
        const title = (typeof info.title === 'string' && info.title)
          || fileName.replace(/\s*\[[A-Za-z0-9_-]{11}\]$/, '').replace(/_/g, ' ')
        const channel = (typeof info.channel === 'string' && info.channel) || (typeof info.uploader === 'string' && info.uploader)
          || (parent !== dir ? path.basename(parent) : null)
        const upload = typeof info.upload_date === 'string' ? info.upload_date : ''
        const st = await fs.stat(video)
        await query(
          `INSERT INTO media_items (type, title, file_path, overview, poster_path, backdrop_path, year, duration, channel,
             file_size, created_at, last_scanned)
           VALUES ('youtube', $1, $2, $3, $4, $4, $5, $6, $7, $8, $9, NOW())
           ON CONFLICT (file_path) DO UPDATE SET
             title = EXCLUDED.title, overview = COALESCE(EXCLUDED.overview, media_items.overview),
             poster_path = EXCLUDED.poster_path, backdrop_path = EXCLUDED.backdrop_path,
             year = COALESCE(EXCLUDED.year, media_items.year), duration = COALESCE(EXCLUDED.duration, media_items.duration),
             channel = EXCLUDED.channel, file_size = EXCLUDED.file_size, last_scanned = NOW()`,
          [title, video, typeof info.description === 'string' ? info.description.slice(0, 2000) || null : null, thumb,
            /^\d{4}/.test(upload) ? Number(upload.slice(0, 4)) : null,
            typeof info.duration === 'number' ? Math.round(info.duration) : null,
            channel, st.size, st.mtime],   // created_at = when it was downloaded (sorting)
        )
        count++
      } catch (err) {
        MediaScanner.skipped(video, err)
      }
    }
    await recallSeen()
    return count
  }

  static async scanAll(): Promise<Record<string, number>> {
    logger.info('Starting full media scan…')
    const pruned = await this.pruneDeleted()
    const [films, series, animes, manga, youtube] = await Promise.all([
      this.scanFilms(),
      this.scanSeries(),
      this.scanAnimes(),
      this.scanManga(),
      this.scanYoutube(),
    ])
    logger.info(`Scan complete: ${films} films, ${series} series, ${animes} animes, ${manga} manga, ${youtube} youtube, ${pruned} pruned`)
    return { films, series, animes, manga, youtube, pruned }
  }
}

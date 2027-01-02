import crypto from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import type { Namespace } from 'socket.io'
import { query } from '../config/database'
import { logger } from '../utils/logger'
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors'
import { acceptPoster, signedImage } from './images'
import { sharedRun, slotLimiter } from '../utils/slots'
import { MediaScanner, hintFor } from './scanner'
import { indexLibrarySoon } from './keyframeIndexer'
import { enrichNewTitles } from './imdb'
import { filesToReplace, renamedTo } from './downloadFiles'
import {
  LANG_RE, SEASON_RE, SOURCES, TORRENT_SOURCES, collect, destFor, isTorrent, parseSourceId, runScript, selectionArg,
  type Kind, type RunHandle, type ScriptEvent, type Source,
} from './downloadScripts'

/**
 * « Téléchargements »: unified search over the four scripts, and the queue
 * of download jobs (table `downloads`) run by a small worker.
 */

export type Status = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled'

/** Jobs running at once: Réglages › Bibliothèque (app_settings 'downloads'), else DOWNLOADS_PARALLEL, else 2; 1 to 8. */
export const PARALLEL_MAX = 8
let parallelSetting: number | null = null
const clampParallel = (n: number) => Math.max(1, Math.min(PARALLEL_MAX, Math.round(n)))
const MAX_PARALLEL = () => clampParallel(parallelSetting ?? (Number(process.env.DOWNLOADS_PARALLEL) || 2))
export const SEARCH_TIMEOUT = () => Number(process.env.DOWNLOADS_SEARCH_TIMEOUT_MS) || 90_000
const DETAILS_TIMEOUT = () => Number(process.env.DOWNLOADS_DETAILS_TIMEOUT_MS) || 180_000

// ─── Live updates (Socket.io namespace /downloads) ───────────────────────────
// Rooms: « user:<id> » (each account), « admins ». A download is heard by the account that
// asked for it and by the admins, never by the other accounts.

let ns: Namespace | null = null
export function setDownloadsNamespace(n: Namespace) { ns = n }
const emit = (event: string, payload: unknown, room?: string | string[]) => {
  if (!ns) return
  if (room) ns.to(room).emit(event, payload)
  else ns.emit(event, payload)
}
/** Rooms that hear about this download: its owner and the admins. */
const roomsOf = (row: Pick<DownloadRow, 'created_by'>) => (row.created_by ? ['admins', `user:${row.created_by}`] : ['admins'])
const emitFor = (row: Pick<DownloadRow, 'created_by'>, event: string, payload: unknown) => emit(event, payload, roomsOf(row))

/** Listeners for finished jobs (push notifications, step 5). */
type FinishListener = (job: DownloadRow, libraryUpdated: Promise<void>) => void
const finishListeners: FinishListener[] = []
export function onDownloadFinished(fn: FinishListener) { finishListeners.push(fn) }

// ─── Search & details ──────────────────────────────────────────────────────

/** Remote artwork goes through the signed image proxy (no CORS, no hotlink). */
export function withImages<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = { ...obj }
  for (const key of ['poster_url', 'thumbnail_url']) {
    if (typeof out[key] === 'string') out[key] = signedImage(out[key] as string)
  }
  return out as T
}

/** Searches and details of every account: this many scripts at once, the others wait their turn. */
const inScriptSlot = slotLimiter(Number(process.env.SEARCH_SCRIPTS_PARALLEL) || 12)

/**
 * Starts the four scripts in parallel. Results are sent to the user's room
 * as they arrive (download:search_result), then one download:search_done
 * per script. A script that fails or times out does not block the others.
 */
export function startSearch(rawQuery: unknown, userId: string): { searchId: string; sources: Source[] } {
  const q = typeof rawQuery === 'string' ? rawQuery.trim() : ''
  if (q.length < 2 || q.length > 200 || /[\0\r\n]/.test(q)) throw new ValidationError('Recherche invalide')
  const searchId = crypto.randomUUID()
  const room = `user:${userId}`
  for (const source of SOURCES) {
    const t0 = Date.now()
    let count = 0
    let error: string | null = null
    inScriptSlot(() => collect(source, ['--search', q], SEARCH_TIMEOUT(), (e) => {
      if (e.type === 'result') {
        count++
        emit('download:search_result', { searchId, source, result: withImages(e) }, room)
      } else if (e.type === 'error') {
        error = String(e.message || 'Erreur')
      }
    })).then(({ code, log }) => {
      if (code !== 0 && !error) error = code === null ? 'Délai dépassé' : 'Le script a échoué'
      if (error) logger.warn(`Download search ${source} "${q}": ${error} — ${log.slice(-3).join(' | ')}`)
      emit('download:search_done', { searchId, source, count, error, ms: Date.now() - t0 }, room)
    }).catch((err: Error) => {
      emit('download:search_done', { searchId, source, count, error: err.message, ms: Date.now() - t0 }, room)
    })
  }
  return { searchId, sources: SOURCES }
}

const detailsCache = new Map<string, { at: number; data: unknown }>()
const detailsRuns = new Map<string, Promise<Record<string, unknown>>>()

/** Seasons / episodes / chapters of a title, with what is already downloaded. */
export async function getDetails(id: unknown, fresh = false): Promise<Record<string, unknown>> {
  const { source } = parseSourceId(id)
  const key = String(id)
  const hit = detailsCache.get(key)
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.data as Record<string, unknown>
  // Everyone asking for the same title at once shares one run of its script
  return sharedRun(detailsRuns, key, () => loadDetails(source, key))
}

async function loadDetails(source: Source, key: string): Promise<Record<string, unknown>> {
  const { events, code, log } = await inScriptSlot(() => collect(source, ['--details', key], DETAILS_TIMEOUT()))
  const details = events.find((e) => e.type === 'details')
  if (!details) {
    const err = events.find((e) => e.type === 'error')
    logger.warn(`Download details ${key}: code ${code} — ${log.slice(-3).join(' | ')}`)
    throw new ConflictError(err ? String(err.message) : 'Détails indisponibles pour le moment')
  }
  const data = withImages(details as Record<string, unknown>)
  detailsCache.set(key, { at: Date.now(), data })
  return data
}

// ─── Jobs ──────────────────────────────────────────────────────────────────

export interface DownloadRow {
  id: string
  kind: Kind
  source_script: Source
  source_id: string
  title: string
  poster_url: string | null
  options: {
    lang?: string; season?: string
    /** torrents (OxTorrent, Torrent911): the version chosen, what it is (« S01E03 »), the film / episode it stands for
     *  (without the site: the same film on both sites is one), jobs it replaces */
    version?: { label: string; resolution?: string | null; language?: string | null }
    part?: string; item?: string; replaces?: string[]
    /** The library title's own folder in dest_path: every site saves its episodes / chapters there */
    folder?: string
    /** Queued by a followed title (its follows.id): the accounts that asked to be told get the notification */
    follow?: string
    /** movix: more than the 1080p taken by default (« 4K », « 1440p »: what the site says it has of the title) */
    quality?: string
    /** movix: the library's files of this selection give way to a better picture (services/downloadFiles.ts) */
    replace?: boolean
    /** …asked from a film's page: that file of it (media_items.id, the title or one of its versions) */
    film?: string
  }
  selection: { episodes?: number[]; chapters?: number[] }
  status: Status
  progress: Record<string, unknown>
  dest_path: string | null
  error: string | null
  created_by: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  updated_at: string
}

/** A download as the pages get it: what runs has its progress of this moment (the one saved is up to 2 s late, and misses
 *  what its script said it waits for: « Recherche de la meilleure image… »). */
export function present(row: DownloadRow) {
  const live = row.status === 'running' ? running.get(row.id) : undefined
  return { ...row, ...(live && { progress: live.progress }), poster_url: signedImage(row.poster_url) }
}

export interface CreateInput {
  id: unknown          // script id, e.g. anisama:anime:one-piece
  title: unknown
  poster_url?: unknown
  lang?: unknown
  season?: unknown
  episodes?: unknown
  chapters?: unknown
  force?: unknown
  /** torrents (OxTorrent, Torrent911) */
  version?: unknown
  part?: unknown
  item?: unknown
  /** The files there give way: the other versions of a torrent, a better picture from movix */
  replace?: unknown
  /** movix: « 4K » or « 1440p » (1080p by default) */
  quality?: unknown
  /** From a library title's « Télécharger »: its id (saved next to it); a film's « Remplacer »: the id of that file of it */
  media?: unknown
  /** The show's TMDB id when the site gives one (a torrent card): finds it in the library */
  tmdb_id?: unknown
}

const shortText = (v: unknown, max: number, re = /^[\p{L}\p{N} .,:'’&()·+\-–/]+$/u) => {
  if (typeof v !== 'string') return undefined
  const t = v.trim().slice(0, max)
  return t && re.test(t) ? t : undefined
}

function cleanInput(input: CreateInput) {
  const { source, kind } = parseSourceId(input.id)
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 300) : ''
  if (!title) throw new ValidationError('Titre manquant')
  const poster = acceptPoster(input.poster_url)
  const options: DownloadRow['options'] = {}
  if (input.lang != null) {
    const lang = String(input.lang).toUpperCase()
    if (!LANG_RE.test(lang)) throw new ValidationError('Langue invalide')
    options.lang = lang
  }
  if (input.season != null) {
    const season = String(input.season).toLowerCase()
    if (!SEASON_RE.test(season)) throw new ValidationError('Saison invalide')
    options.season = season
  }
  if (source === 'movix' && input.quality != null && input.quality !== '1080p') {
    if (input.quality !== '4K' && input.quality !== '1440p') throw new ValidationError('Qualité invalide')
    options.quality = input.quality
  }
  const selection: { episodes?: number[]; chapters?: number[] } = {}
  if (isTorrent(source)) {
    // A torrent is downloaded whole: no season / episode choice, its language is in its name
    delete options.season
    delete options.lang
    const v = (input.version ?? {}) as { resolution?: unknown; language?: unknown }
    const resolution = shortText(v.resolution, 10, /^\d{3,4}p$/)
    const language = shortText(v.language, 12, /^[A-Z]{2,12}$/)
    const label = [resolution, language].filter(Boolean).join(' ')
    if (label) options.version = { label, resolution: resolution ?? null, language: language ?? null }
    const part = shortText(input.part, 40)
    if (part) options.part = part
    // The film / episode this version stands for: another version of it is a duplicate
    const item = shortText(input.item, 300, /^[a-z0-9 :|-]+$/)
    if (item) options.item = sameWork(item)
  } else if (kind === 'anime' || kind === 'serie') {
    if (!options.season) throw new ValidationError('Saison manquante')
    selectionArg(input.episodes)   // validates
    selection.episodes = (input.episodes as unknown[]).map(Number)
  } else if (kind === 'manga') {
    selectionArg(input.chapters)
    selection.chapters = (input.chapters as unknown[]).map(Number)
  }
  return { source, kind, title, poster, options, selection }
}

/** Where a download is saved (a library title's folder), the picture asked, the file it replaces: not what makes it another one. */
const NOT_THE_WORK = ['folder', 'quality', 'replace', 'film']

/** Same title + same episodes / chapters already queued, running or done (`done: false`: still to come only). */
async function findDuplicates(sourceId: string, options: DownloadRow['options'], selection: { episodes?: number[]; chapters?: number[] }, done = true) {
  const same = Object.fromEntries(Object.entries(options).filter(([k]) => !NOT_THE_WORK.includes(k)))
  const { rows } = await query<DownloadRow>(
    `SELECT * FROM downloads WHERE source_id = $1 AND (options - $3::text[]) = $2::jsonb
       AND status = ANY($4::text[]) ORDER BY created_at DESC`,
    [sourceId, JSON.stringify(same), NOT_THE_WORK, ['queued', 'running', 'paused', ...(done ? ['done'] : [])]],
  )
  const wanted = selection.episodes ?? selection.chapters
  const overlap: number[] = []
  for (const row of rows) {
    const had = row.selection.episodes ?? row.selection.chapters
    if (!wanted || !had) return { rows: [row], items: [] as number[] }   // film / video already there
    for (const n of wanted) if (had.includes(n) && !overlap.includes(n)) overlap.push(n)
  }
  return { rows: overlap.length ? rows : [], items: overlap.sort((a, b) => a - b) }
}

/** « oxtorrent:group:film:dune-2021 » and « torrent911:group:film:dune-2021 » are the same film: the site goes. */
const SITE_PREFIX = new RegExp(`^(${TORRENT_SOURCES.join('|')}):`)
const sameWork = (item: string) => item.replace(SITE_PREFIX, '')

/** Another version of the same film / episode, from either torrent site, queued or downloaded
 *  (jobs queued before kept the site in their item). */
async function otherVersions(item: string) {
  const { rows } = await query<DownloadRow>(
    `SELECT * FROM downloads WHERE source_script = ANY($2::text[])
       AND regexp_replace(options->>'item', $3, '') = $1
       AND status IN ('queued', 'running', 'paused', 'done') ORDER BY created_at DESC`,
    [sameWork(item), [...TORRENT_SOURCES], SITE_PREFIX.source])
  return rows
}

/**
 * From a library title (its « Télécharger »): saved in the library folder that holds it, so the new
 * episodes join it — an anime found on movix or in a torrent site's « Séries » goes with the anime,
 * not to the series library (the script finds the title's own folder there, whatever its name).
 * The same for a manga's chapters, whichever site they come from.
 */
async function libraryDest(media: unknown, c: { source: Source; kind: Kind }): Promise<{ dest: string; folder: string } | null> {
  if (media == null) return null
  if (typeof media !== 'string' || !/^[0-9a-f-]{36}$/i.test(media)) throw new ValidationError('Titre de la bibliothèque invalide')
  if (!savesInFolder(c)) return null
  const { rows } = await query<{ type: string; file_path: string }>('SELECT type, file_path FROM media_items WHERE id = $1', [media])
  const m = rows[0]
  const types = c.kind === 'manga' ? ['manga', 'webtoon'] : ['serie', 'anime']
  if (!m || !types.includes(m.type) || !path.isAbsolute(m.file_path)) return null
  return { dest: path.dirname(m.file_path), folder: path.basename(m.file_path) }
}

/**
 * The library manga a download belongs to when it was not asked from it: the only one of that name
 * (its title, its original title or its folder's name; comics are told by their own site).
 */
async function libraryMangaFor(title: string): Promise<string | null> {
  const { rows } = await query<{ id: string }>(
    `SELECT m.id FROM media_items m
      WHERE m.type IN ('manga', 'webtoon') AND m.origin IS DISTINCT FROM 'comics'
        AND replace(nexus_fold($1), ' ', '') <> '' AND replace(nexus_fold($1), ' ', '') IN (
          replace(nexus_fold(m.title), ' ', ''), replace(nexus_fold(COALESCE(m.original_title, '')), ' ', ''),
          replace(nexus_fold(regexp_replace(m.file_path, '^.*/', '')), ' ', ''))
      LIMIT 2`, [title])
  return rows.length === 1 ? rows[0].id : null
}

/**
 * The library show a series / anime download belongs to when it was not asked from it (Téléchargements,
 * a follow): the same TMDB series, else the only show of that name (one with another TMDB id is another
 * show). Every site then saves into that show's folder, whatever it calls the show and in whichever
 * library it is (an anime found on movix or among a torrent site's « Séries » goes with the anime).
 */
export async function libraryShowFor(c: { source: Source; kind: Kind; title: string }, sourceId: string, tmdbInput: unknown): Promise<string | null> {
  if (!savesInFolder(c)) return null
  if (c.kind === 'manga') return libraryMangaFor(c.title)
  const fromId = c.source === 'movix' ? Number(sourceId.split(':')[2]) : Number(tmdbInput)
  const tmdb = Number.isInteger(fromId) && fromId > 0 && fromId < 2 ** 31 ? fromId : null
  const { rows } = await query<{ id: string; type: string; tmdb_id: number | null; by_id: boolean }>(
    `SELECT m.id, m.type, m.tmdb_id, (m.tmdb_id = $1::int) IS TRUE AS by_id FROM media_items m
      WHERE m.type IN ('serie', 'anime') AND COALESCE(m.tmdb_kind, 'tv') <> 'movie'
        AND ((m.tmdb_id = $1::int) IS TRUE OR (replace(nexus_fold($2), ' ', '') <> '' AND replace(nexus_fold($2), ' ', '') IN (
          replace(nexus_fold(m.title), ' ', ''), replace(nexus_fold(COALESCE(m.original_title, '')), ' ', ''))))
      ORDER BY (SELECT count(*) FROM episodes e WHERE e.media_item_id = m.id) DESC, m.created_at`,
    [tmdb, c.title])
  const sameKindFirst = <T extends { type: string }>(list: T[]) => {
    const same = list.filter((r) => r.type === c.kind)
    return same.length ? same : list
  }
  // The same series: the fullest one when the library has it twice
  const byId = sameKindFirst(rows.filter((r) => r.by_id))
  if (byId.length) return byId[0].id
  // The same name: only one show, not one known as another series
  const byName = sameKindFirst(rows.filter((r) => !(tmdb && r.tmdb_id && r.tmdb_id !== tmdb)))
  return byName.length === 1 ? byName[0].id : null
}

/** userId: the account that asked (null: an automatic download whose owner was deleted).
 *  from: set by the server only (a followed title's check), never from a request. */
export async function createDownload(input: CreateInput, userId: string | null, from: { follow?: string } = {}) {
  const c = cleanInput(input)
  if (from.follow) c.options.follow = from.follow
  const library = await libraryDest(input.media ?? await libraryShowFor(c, String(input.id), input.tmdb_id), c)
  const dest = library?.dest ?? destFor(c.kind)
  // Each site names its folders its own way: it is told the title's (its episodes / chapters join the others)
  if (library) c.options.folder = library.folder
  if (isTorrent(c.source) && c.options.item) {
    const others = await otherVersions(c.options.item)
    const same = others.filter((r) => r.source_id === String(input.id))
    const different = others.filter((r) => r.source_id !== String(input.id))
    if (same.length && input.force !== true) {
      const err = new ConflictError('Cette version est déjà téléchargée ou dans la file')
      Object.assign(err, { details: { duplicate: true, items: [], downloads: same.map((r) => r.id) } })
      throw err
    }
    if (different.length && input.force !== true && input.replace !== true) {
      const had = [...new Set(different.map((r) => r.options.version?.label || 'une autre version'))].join(', ')
      const err = new ConflictError(`Déjà téléchargé en ${had}`)
      Object.assign(err, { details: { duplicate: true, replaceable: true, items: [], versions: had, downloads: different.map((r) => r.id) } })
      throw err
    }
    // « Remplacer »: the other versions' files are deleted once this one is complete — for a « user »
    // account, only the versions it downloaded itself (never another account's files)
    if (input.replace === true && different.length) {
      const mine = await isAdmin(userId) ? different : different.filter((r) => r.created_by === userId)
      if (mine.length) c.options.replaces = mine.map((r) => r.id)
    }
  } else if (input.replace === true && c.source === 'movix') {
    if (c.kind === 'film' && input.media != null) c.options.film = String(input.media)     // (an id: libraryDest looked)
    await readyToReplace({ ...c, source_id: String(input.id), dest_path: dest }, userId)
    c.options.replace = true
  } else if (input.force !== true) {
    const dup = await findDuplicates(String(input.id), c.options, c.selection)
    if (dup.rows.length) {
      const err = new ConflictError(dup.items.length
        ? `Déjà téléchargé ou en file : ${listed(dup.items)}`
        : 'Ce titre est déjà téléchargé ou dans la file')
      Object.assign(err, { details: { duplicate: true, items: dup.items, downloads: dup.rows.map((r) => r.id) } })
      throw err
    }
  }
  const { rows } = await query<DownloadRow>(
    `INSERT INTO downloads (kind, source_script, source_id, title, poster_url, options, selection, dest_path, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [c.kind, c.source, String(input.id), c.title, c.poster, JSON.stringify(c.options), JSON.stringify(c.selection),
      dest, userId],
  )
  broadcastStatus(rows[0])
  void tick()
  return present(rows[0])
}

/** An admin's downloads (or nobody's: an automatic one) may replace any file of the library. */
async function isAdmin(userId: string | null): Promise<boolean> {
  return !userId || (await query<{ role: string }>('SELECT role FROM users WHERE id = $1', [userId])).rows[0]?.role === 'admin'
}

/** « Remplacer » (movix): never the files another job is making, nor — for a « user » account — those it did not download. */
async function readyToReplace(job: Pick<DownloadRow, 'kind' | 'source_id' | 'dest_path' | 'options' | 'selection'>, userId: string | null) {
  const busy = await findDuplicates(job.source_id, job.options, job.selection, false)
  if (busy.rows.length) throw new ConflictError(busy.items.length ? `Déjà dans la file : ${listed(busy.items)}` : 'Ce titre est déjà dans la file')
  if (await isAdmin(userId)) return
  const { foreign } = await filesToReplace(job, userId)
  if (foreign.length) {
    throw new ForbiddenError(`Seul un admin peut remplacer ce que tu n’as pas téléchargé toi-même${job.kind === 'film' ? '' : ` (${listed(foreign.map(Number))})`}`)
  }
}

/** « 1, 2, 3 », « 24 éléments » when there are many */
const listed = (items: number[]) => (items.length > 10 ? `${items.length} éléments` : items.join(', '))

/** The queue: all of it for admins, one account's own downloads otherwise. */
export async function listDownloads(ownerId?: string) {
  const { rows } = await query<DownloadRow>(
    `SELECT * FROM downloads ${ownerId ? 'WHERE created_by = $1' : ''} ORDER BY
       CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END,
       COALESCE(finished_at, created_at) DESC
     LIMIT 500`,
    ownerId ? [ownerId] : [],
  )
  return rows.map(present)
}

/** A « user » account only acts on its own downloads (another's looks missing). */
export async function assertOwner(id: string, user: { userId: string; role: string }) {
  const row = await getRow(id)
  if (user.role !== 'admin' && row.created_by !== user.userId) throw new NotFoundError('Téléchargement')
}

async function getRow(id: string): Promise<DownloadRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundError('Téléchargement')
  const { rows } = await query<DownloadRow>('SELECT * FROM downloads WHERE id = $1', [id])
  if (!rows[0]) throw new NotFoundError('Téléchargement')
  return rows[0]
}

async function setStatus(id: string, status: Status, extra: Record<string, unknown> = {}) {
  const sets = ['status = $2', 'updated_at = NOW()']
  const values: unknown[] = [id, status]
  for (const [k, v] of Object.entries(extra)) {
    values.push(k === 'progress' ? JSON.stringify(v) : v)
    sets.push(`${k} = $${values.length}${k === 'progress' ? '::jsonb' : ''}`)
  }
  if (['done', 'failed', 'cancelled'].includes(status)) sets.push('finished_at = NOW()')
  const { rows } = await query<DownloadRow>(`UPDATE downloads SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, values)
  if (rows[0]) broadcastStatus(rows[0])
  return rows[0]
}

function broadcastStatus(row: DownloadRow) {
  emitFor(row, 'download:status', present(row))
}

// ─── Worker ────────────────────────────────────────────────────────────────

interface Running { handle: Pick<RunHandle, 'done' | 'kill'> & Partial<RunHandle>; stopAs: Status | null; progress: Record<string, unknown> }
const running = new Map<string, Running>()
let started = false
let ticking = false

/** The scripts that save series / animes, and mangas, into the library title's folder (--folder);
 *  comicstracker.py finds its titles' folders itself (their .nexus.json) */
const SHOW_SOURCES: Source[] = ['anisama', 'movix', 'oxtorrent', 'torrent911']
const MANGA_SOURCES: Source[] = ['anisama', 'scanmanga']
const savesInFolder = (c: { source: Source; kind: Kind }) =>
  c.kind === 'manga' ? MANGA_SOURCES.includes(c.source) : (c.kind === 'anime' || c.kind === 'serie') && SHOW_SOURCES.includes(c.source)

/** What a job that replaces files (« Remplacer ») still has to do: the episodes, the library's file of each. */
interface Left { episodes?: number[]; files: Record<string, string> }

/** Looked at when it starts (the files may have been renamed since it was asked); after a pause or a restart of
 *  Nexus, without those its first run did: the script would look for a better picture of each again. */
async function leftToReplace(row: DownloadRow): Promise<Left> {
  const { files, foreign } = await filesToReplace(row, await isAdmin(row.created_by) ? null : row.created_by)
  if (row.kind === 'film') return { files }
  const made = new Set((row.progress.files as string[] | undefined) ?? [])
  const over = new Set([...foreign, ...Object.keys(files).filter((n) => made.has(files[n]))])
  return {
    episodes: (row.selection.episodes ?? []).filter((n) => !over.has(String(n))),
    files: Object.fromEntries(Object.entries(files).filter(([n]) => !over.has(n))),
  }
}

function argsFor(row: DownloadRow, left?: Left): string[] {
  const args = ['--download', row.source_id, '--dest', row.dest_path || destFor(row.kind)]
  if (row.options.lang) args.push('--lang', row.options.lang)
  if (row.options.season) args.push('--season', row.options.season)
  if (row.options.quality) args.push('--quality', 'max')
  if (left && Object.keys(left.files).length) args.push(`--replace=${JSON.stringify(left.files)}`)
  const eps = selectionArg(left?.episodes ?? row.selection.episodes)
  if (eps) args.push('--episodes', eps)
  const chs = selectionArg(row.selection.chapters)
  if (chs) args.push('--chapters', chs)
  // films: the film page's own title may not name the film (the file is named after this one then)
  // eslint-disable-next-line no-control-regex
  const title = row.title.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200)
  if (row.source_script === 'films' && title) args.push(`--title=${title}`)
  // The library title's folder: a plain folder name inside --dest (never a path)
  const folder = row.options.folder
  if (savesInFolder({ source: row.source_script, kind: row.kind }) && typeof folder === 'string' && folder
    && folder === path.basename(folder) && !folder.startsWith('.') && !folder.startsWith('-')) args.push(`--folder=${folder}`)
  return args
}

function applyEvent(p: Record<string, unknown>, e: ScriptEvent) {
  const files = (p.files as string[]) ?? []
  const errors = (p.errors as string[]) ?? []
  switch (e.type) {
    case 'item_start':
      Object.assign(p, { item: e.name, index: e.index, total: e.total, percent: 0, speed: '', eta: '' })
      delete p.page; delete p.pages_total; delete p.note
      break
    case 'progress':
      for (const k of ['item', 'percent', 'downloaded_mb', 'total_mb', 'speed', 'eta', 'chapter', 'chapters_total', 'page', 'pages_total']) {
        if (e[k] !== undefined) p[k] = e[k]
      }
      // What a script waits for while nothing comes (torrents: « Recherche de sources… »)
      if (typeof e.note === 'string' && e.note) p.note = e.note.slice(0, 120)
      else delete p.note
      break
    case 'item_done':
      p.items_done = Number(p.items_done || 0) + 1
      delete p.note
      if (p.item === e.name || !p.item) p.percent = 100     // the last progress line is often 99 %
      p.files = [...files, String(e.path)].slice(-200)
      // The picture obtained (movix): how many in 1080p, in 720p…
      if (typeof e.quality === 'string' && /^(4K|\d{3,4}p)$/.test(e.quality)) {
        const had = (p.qualities as Record<string, number> | undefined) ?? {}
        p.qualities = { ...had, [e.quality]: (had[e.quality] ?? 0) + 1 }
      }
      break
    case 'item_skipped':
      // « best »: to be replaced, but the site has no better picture (movix)
      if (e.reason === 'best') p.items_kept = Number(p.items_kept || 0) + 1
      else p.items_skipped = Number(p.items_skipped || 0) + 1
      p.files = [...files, String(e.path)].slice(-200)
      break
    case 'error':
      if (e.check === true) p.check = true      // the site wants a person: the job waits (services/siteCheck.ts)
      p.errors = [...errors, `${e.item ? `${e.item} : ` : ''}${e.message}`].slice(-50)
      break
    case 'done':
      delete p.note
      p.result = { ok: e.ok, failed: e.failed, skipped: e.skipped }
      break
  }
}

/** What the next run of a job that replaces files keeps of the one before (a pause, a restart of Nexus) */
const CARRIED = ['files', 'items_done', 'items_skipped', 'items_kept', 'qualities']

async function launch(row: DownloadRow) {
  const progress: Record<string, unknown> = Object.fromEntries(
    Object.entries(row.progress ?? {}).filter(([k]) => row.options.replace && CARRIED.includes(k)))
  let lastSave = 0
  // Saves one after the other: two UPDATEs sent together on different pool connections
  // could land in the wrong order (« chapter 1 started » over « chapter 1 done »)
  let saving: Promise<unknown> = Promise.resolve()
  const state: Running = { handle: { done: Promise.resolve({ code: null, signal: null, log: [] }), kill: () => undefined }, stopAs: null, progress }
  running.set(row.id, state)                  // its place, before anything is waited for
  const start = (left?: Left) => runScript(row.source_script, argsFor(row, left), (e) => {
    applyEvent(progress, e)
    // Each finished episode / chapter shows up in the library a few seconds later,
    // without waiting for the rest of the job (it can be read right away)
    if (e.type === 'item_done') rescanSoon(libraryKind(row), () => writeHints({ ...row, progress }))
    emitFor(row, 'download:progress', { id: row.id, progress })
    if (Date.now() - lastSave > 2000 || e.type !== 'progress') {
      lastSave = Date.now()
      const json = JSON.stringify(progress)
      saving = saving.then(() => query('UPDATE downloads SET progress = $2::jsonb, updated_at = NOW() WHERE id = $1', [row.id, json]))
        .catch(() => {})
    }
  })
  let ended: { code: number | null; log: string[] } = { code: null, log: [] }
  if (!row.options.replace) {
    state.handle = start()
    ended = await state.handle.done
  } else {
    try {
      const left = await leftToReplace(row)
      if (left.episodes && !left.episodes.length) {       // all done before it was stopped
        ended.code = 0
        progress.result = { failed: 0 }
      } else if (!state.stopAs) {
        state.handle = start(left)
        ended = await state.handle.done
      }
    } catch (err) {
      ended.log.push(`Erreur : ${(err as Error).message}`)
    }
  }
  const { code, log } = ended
  await saving                 // a late progress save must not land after the final status
  running.delete(row.id)
  let status: Status
  let error: string | null = null
  const result = progress.result as { ok?: number; failed?: number; skipped?: number } | undefined
  // Its runs before a pause count too
  if (result && row.options.replace) {
    result.ok = Number(progress.items_done ?? 0)
    result.skipped = Number(progress.items_skipped ?? 0) + Number(progress.items_kept ?? 0)
  }
  if (state.stopAs) {
    status = state.stopAs
  } else if (progress.check) {
    status = 'paused'
    error = CHECK_WAIT
  } else if (code === 0 && result) {
    status = 'done'
  } else if (result && ((result.ok ?? 0) > 0 || (result.skipped ?? 0) > 0)) {
    status = 'done'
    error = `${result.failed} élément(s) en échec`
  } else {
    status = 'failed'
    const errs = progress.errors as string[] | undefined
    error = errs?.at(-1) || log.filter((l) => /error|erreur|traceback/i.test(l)).at(-1) || `Le script s'est arrêté (code ${code})`
  }
  if (status === 'failed' || error) logger.warn(`Download ${row.id} (${row.title}) ${status}: ${error} — ${log.slice(-5).join(' | ')}`)
  const finished = await setStatus(row.id, status, { progress, error: error?.slice(0, 1000) ?? null })
  const someDone = Number(progress.items_done || 0) > 0
  // The full rescan below replaces the one waiting (it also covers the other jobs of this kind)
  if (finished && (status === 'done' || someDone)) cancelRescanSoon(libraryKind(row))
  // Paused, cancelled or failed after some items: what is finished stays readable
  if (finished && status !== 'done' && someDone) {
    await writeHints(finished).catch(() => {})
    void rescanLibrary(libraryKind(row))
  }
  if (finished && (status === 'done' || status === 'failed')) {
    let libraryUpdated = Promise.resolve()
    if (status === 'done') {
      await writeHints(finished).catch((err: Error) => logger.warn(`Download hint: ${err.message}`))
      await removeReplaced(finished).catch((err: Error) => logger.warn(`Download replace: ${err.message}`))
      libraryUpdated = rescanLibrary(libraryKind(row))
    }
    for (const fn of finishListeners) {
      try { fn(finished, libraryUpdated) } catch (err) { logger.warn(`download listener: ${(err as Error).message}`) }
    }
  }
  void tick()
}

/**
 * « Remplacer » (torrents): the new version is complete, the files of the
 * versions it replaces are deleted (only inside the library folder of this
 * kind) and their jobs leave the queue.
 */
export async function removeReplaced(row: DownloadRow) {
  const ids = (row.options.replaces ?? []).filter((id) => /^[0-9a-f-]{36}$/i.test(id) && id !== row.id)
  if (!ids.length) return
  const root = path.resolve(row.dest_path || destFor(row.kind))
  const mine = new Set(((row.progress as { files?: string[] }).files ?? []).map((f) => path.resolve(f)))
  const { rows } = await query<DownloadRow>('SELECT * FROM downloads WHERE id = ANY($1::uuid[])', [ids])
  for (const old of rows) {
    for (const f of ((old.progress as { files?: string[] }).files ?? [])) {
      // Renamed for Jellyfin since (services/renamer.ts): where it is now
      const file = path.resolve(await renamedTo(String(f)))
      if (!file.startsWith(root + path.sep) || mine.has(file)) continue
      await fs.unlink(file).catch(() => {})
      await fs.unlink(path.join(path.dirname(file), `.${path.basename(file)}.nexus.json`)).catch(() => {})
      // Empty folders left behind (« Film (2024) »), never the library folder itself
      for (let dir = path.dirname(file); dir.startsWith(root + path.sep); dir = path.dirname(dir)) {
        const left = await fs.readdir(dir).catch(() => ['?'])
        if (left.some((n) => n !== '.nexus.json')) break
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    }
    await query('DELETE FROM downloads WHERE id = $1', [old.id])
    emitFor(old, 'download:removed', { id: old.id })
    logger.info(`Download ${row.id}: replaces ${old.id} (${old.options.version?.label ?? 'autre version'})`)
  }
}

let tickAgain = false

/** Starts queued jobs while there is room. */
export async function tick() {
  if (!started) return
  // Asked while a pass is running (a job just added, another just finished): one more
  // pass right after, instead of leaving the new job to the next 10 s check
  if (ticking) { tickAgain = true; return }
  ticking = true
  try {
    do {
      tickAgain = false
      while (running.size < MAX_PARALLEL()) {
        const { rows } = await query<DownloadRow>(
          `UPDATE downloads SET status = 'running', started_at = NOW(), updated_at = NOW(), error = NULL
           WHERE id = (SELECT id FROM downloads WHERE status = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
           RETURNING *`,
        )
        if (!rows[0]) break
        broadcastStatus(rows[0])
        void launch(rows[0]).catch((err: Error) => logger.error(`Download ${rows[0].id}: ${err.message}`))
      }
    } while (tickAgain)
  } catch (err) {
    logger.error(`Download worker: ${(err as Error).message}`)
  } finally {
    ticking = false
  }
}

/**
 * movix knows the exact TMDB title: leave it next to the files (.nexus.json)
 * so the library scan does not look the title up by name and pick another one
 * (« One Piece » 1999 anime vs the 2023 series).
 */
export async function writeHints(row: DownloadRow) {
  const m = row.source_id.match(/^movix:(tv|movie):(\d+)$/)
  const files = (row.progress.files as string[] | undefined) ?? []
  if (!m || !files.length || !row.dest_path) return
  // A film: the language asked too (« VOSTFR »: a player's video has its subtitles in the picture)
  const lang = m[1] === 'movie' && typeof row.options.lang === 'string' && /^(VF|VOSTFR|VOSTA)$/.test(row.options.lang) ? { lang: row.options.lang } : {}
  const hint = JSON.stringify({ source: 'movix', media_type: m[1], tmdb_id: Number(m[2]), title: row.title, ...lang }) + '\n'
  const targets = new Set<string>()
  for (const file of files) {
    const rel = path.relative(row.dest_path, file)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
    targets.add(m[1] === 'tv' ? hintFor.serie(path.join(row.dest_path, rel.split(path.sep)[0])) : hintFor.film(file))
  }
  for (const t of targets) {
    try { await fs.access(path.dirname(t)); await fs.writeFile(t, hint) } catch { /* folder gone */ }
  }
}

/** Hints for downloads finished before they existed (e.g. after an update). */
async function backfillHints() {
  const { rows } = await query<DownloadRow>(`SELECT * FROM downloads WHERE status = 'done' AND source_script = 'movix'`)
  for (const row of rows) await writeHints(row).catch(() => {})
}

/** On startup, jobs left "running" (PM2 restart) go back to the queue. */
export async function requeueInterrupted(): Promise<number> {
  const { rowCount } = await query(`UPDATE downloads SET status = 'queued', updated_at = NOW() WHERE status = 'running'`)
  return rowCount ?? 0
}

export interface DownloadSettings { parallel: number; max: number }

/** The settings of the downloads (admins, Réglages › Bibliothèque). */
export async function downloadSettings(): Promise<DownloadSettings> {
  await loadDownloadSettings()
  return { parallel: MAX_PARALLEL(), max: PARALLEL_MAX }
}

async function loadDownloadSettings() {
  const { rows } = await query<{ value: { parallel?: unknown } }>(`SELECT value FROM app_settings WHERE key = 'downloads'`)
  const n = Number(rows[0]?.value.parallel)
  parallelSetting = Number.isInteger(n) && n > 0 ? clampParallel(n) : null
}

/** More at once: the jobs waiting start now; fewer: those running finish, the next wait. */
export async function setDownloadSettings(input: { parallel?: unknown }): Promise<DownloadSettings> {
  const n = Number(input.parallel)
  if (!Number.isInteger(n) || n < 1 || n > PARALLEL_MAX) throw new ValidationError(`Entre 1 et ${PARALLEL_MAX} téléchargements à la fois`)
  await query(`INSERT INTO app_settings (key, value) VALUES ('downloads', $1::jsonb)
               ON CONFLICT (key) DO UPDATE SET value = app_settings.value || EXCLUDED.value, updated_at = NOW()`, [JSON.stringify({ parallel: n })])
  parallelSetting = n
  void tick()
  return { parallel: n, max: PARALLEL_MAX }
}

export async function startDownloadWorker() {
  if (started) return
  started = true
  await loadDownloadSettings().catch((err: Error) => logger.warn(`Download settings: ${err.message}`))
  await requeueInterrupted()
  void backfillHints()
  setInterval(() => { void tick() }, 10_000).unref()
  await tick()
}

/** Stops the worker: the scripts running are stopped (back in the queue at the next start); once they have exited (5 s at most). */
export async function stopDownloadWorker() {
  started = false
  const exits = [...running.values()].map((r) => { r.stopAs = 'queued'; r.handle.kill(); return r.handle.done.catch(() => null) })
  await Promise.race([Promise.allSettled(exits), new Promise((resolve) => setTimeout(resolve, 5000).unref())])
}

// ─── Waiting for a person (scan-manga's Cloudflare check, services/siteCheck.ts) ───

const CHECK_WAIT = 'En attente de la vérification Cloudflare'

/** The check is wanted: scan-manga's queued jobs wait too, they would all stop on it. */
export async function holdForCheck() {
  const { rows } = await query<DownloadRow>(
    `UPDATE downloads SET status = 'paused', error = $1, progress = progress || '{"check": true}'::jsonb, updated_at = NOW()
      WHERE status = 'queued' AND source_script = 'scanmanga' RETURNING *`, [CHECK_WAIT])
  rows.forEach(broadcastStatus)
}

/** Passed, and the page the check was on is being read: said on the jobs that wait. */
export async function sayCheckPassed() {
  const { rows } = await query<DownloadRow>(
    `UPDATE downloads SET error = 'Vérification réussie, le chapitre se prépare', updated_at = NOW()
      WHERE status = 'paused' AND source_script = 'scanmanga' AND progress->>'check' = 'true' RETURNING *`)
  rows.forEach(broadcastStatus)
}

/** Passed: the jobs that waited for it go on (not those someone paused). */
export async function resumeAfterCheck() {
  const { rows } = await query<DownloadRow>(
    `UPDATE downloads SET status = 'queued', error = NULL, progress = progress - 'check', updated_at = NOW()
      WHERE status = 'paused' AND source_script = 'scanmanga' AND progress->>'check' = 'true' RETURNING *`)
  rows.forEach(broadcastStatus)
  void tick()
}

// ─── Actions ───────────────────────────────────────────────────────────────

export async function actOn(id: string, action: 'pause' | 'resume' | 'cancel' | 'retry') {
  const row = await getRow(id)
  const live = running.get(id)
  switch (action) {
    case 'pause':
      if (live) { live.stopAs = 'paused'; live.handle.kill(); return present(row) }
      if (row.status !== 'queued') throw new ConflictError('Seul un téléchargement en cours ou en attente peut être mis en pause')
      return present(await setStatus(id, 'paused'))
    case 'resume':
      if (row.status !== 'paused') throw new ConflictError('Ce téléchargement n’est pas en pause')
      { const r = await setStatus(id, 'queued'); void tick(); return present(r) }
    case 'cancel':
      if (live) { live.stopAs = 'cancelled'; live.handle.kill(); return present(row) }
      if (!['queued', 'paused'].includes(row.status)) throw new ConflictError('Ce téléchargement est déjà terminé')
      return present(await setStatus(id, 'cancelled'))
    case 'retry':
      if (!['failed', 'cancelled', 'done'].includes(row.status)) throw new ConflictError('Ce téléchargement est encore actif')
      { const r = await setStatus(id, 'queued', { progress: {}, error: null }); void tick(); return present(r) }
  }
}

export async function deleteDownload(id: string) {
  const row = await getRow(id)
  const live = running.get(id)
  if (live) { live.stopAs = 'cancelled'; live.handle.kill() }
  await query('DELETE FROM downloads WHERE id = $1', [id])
  emitFor(row, 'download:removed', { id })
}

/** Where to open a finished download: player (video) or reader (manga). */
export async function openTarget(id: string): Promise<{ mediaId: string; episodeId?: string; chapterId?: string; reader: 'player' | 'reader' }> {
  const row = await getRow(id)
  const files = [...((row.progress.files as string[] | undefined) ?? [])].reverse()
  for (const downloaded of files) {
    // Renamed for Jellyfin once finished (services/renamer.ts, on by default): where it is now
    const file = await renamedTo(downloaded)
    const ep = await query<{ id: string; media_item_id: string }>('SELECT id, media_item_id FROM episodes WHERE file_path = $1 LIMIT 1', [file])
    if (ep.rows[0]) return { mediaId: ep.rows[0].media_item_id, episodeId: ep.rows[0].id, reader: 'player' }
    const ch = await query<{ id: string; media_item_id: string }>('SELECT id, media_item_id FROM chapters WHERE folder_path = $1 LIMIT 1', [file])
    if (ch.rows[0]) return { mediaId: ch.rows[0].media_item_id, chapterId: ch.rows[0].id, reader: 'reader' }
    const media = await query<{ id: string; type: string }>(
      `SELECT id, type FROM media_items WHERE file_path = $1 OR starts_with($1, file_path || '/') ORDER BY length(file_path) DESC LIMIT 1`, [file])
    if (media.rows[0]) {
      return { mediaId: media.rows[0].id, reader: ['manga', 'webtoon'].includes(media.rows[0].type) ? 'reader' : 'player' }
    }
    // Renamed, then moved or deleted since: the title it was renamed into, while it is in the library
    if (file !== downloaded) {
      const moved = await query<{ id: string }>(
        `SELECT m.id FROM media_renames r JOIN media_items m ON m.id = r.media_item_id
          WHERE r.undone_at IS NULL AND r.to_path = $1 ORDER BY r.created_at DESC LIMIT 1`, [file])
      if (moved.rows[0]) return { mediaId: moved.rows[0].id, reader: 'player' }
    }
  }
  throw new AppError('Ce téléchargement n’est pas encore dans la bibliothèque', 404)
}

// ─── Library ───────────────────────────────────────────────────────────────

const SCANS: Partial<Record<Kind, [string, () => Promise<number>]>> = {
  anime: ['animes', () => MediaScanner.scanAnimes()],
  manga: ['manga', () => MediaScanner.scanManga()],
  film: ['films', () => MediaScanner.scanFilms()],
  serie: ['series', () => MediaScanner.scanSeries()],
  youtube: ['youtube', () => MediaScanner.scanYoutube()],
}

/** The library a job's files went to: the one holding its folder (an anime found on movix, saved next
 *  to the anime: animes), else its kind's. */
export function libraryKind(row: Pick<DownloadRow, 'kind' | 'dest_path'>): Kind {
  if (!row.dest_path || (row.kind !== 'serie' && row.kind !== 'anime')) return row.kind
  const dest = path.resolve(row.dest_path)
  for (const k of ['anime', 'serie'] as const) {
    const root = path.resolve(destFor(k))
    if (dest === root || dest.startsWith(root + path.sep)) return k
  }
  return row.kind
}

/** Delay that groups the episodes / chapters finished close together into one rescan. */
const RESCAN_SOON_MS = () => Number(process.env.DOWNLOADS_RESCAN_DELAY_MS) || 15_000
const rescanTimers = new Map<Kind, NodeJS.Timeout>()

/**
 * During a job: rescan this library soon (at most once per RESCAN_SOON_MS). While
 * another scan runs, waits for it instead of piling up rescans. `before` runs first
 * (hints next to the files, so the scan finds the exact title).
 */
function rescanSoon(kind: Kind, before?: () => Promise<void>) {
  if (!SCANS[kind] || rescanTimers.has(kind)) return
  const fire = () => {
    if (MediaScanner.isRunning()) { rescanTimers.set(kind, setTimeout(fire, RESCAN_SOON_MS()).unref()); return }
    rescanTimers.delete(kind)
    void (before ? before().catch(() => {}) : Promise.resolve()).then(() => rescanLibrary(kind))
  }
  rescanTimers.set(kind, setTimeout(fire, RESCAN_SOON_MS()).unref())
}

function cancelRescanSoon(kind: Kind) {
  const t = rescanTimers.get(kind)
  if (t) { clearTimeout(t); rescanTimers.delete(kind) }
}

/** Rescans the library of this kind; resolves when done (or given up), never rejects. */
function rescanLibrary(kind: Kind, attempt = 0): Promise<void> {
  const scan = SCANS[kind]
  if (!scan) return Promise.resolve()
  if (MediaScanner.isRunning()) {
    if (attempt >= 30) return Promise.resolve()
    return new Promise((resolve) => { setTimeout(() => { void rescanLibrary(kind, attempt + 1).then(resolve) }, 60_000).unref() })
  }
  // Quick: only the new title is looked up online, the others just get their new episodes / chapters
  return MediaScanner.quickly(scan[0], scan[1])
    .then((n) => {
      logger.info(`Library rescan after download (${kind}): ${n}`)
      // The new title gets its title logo and textless poster now, like the others
      if (kind !== 'manga' && kind !== 'youtube') void enrichNewTitles()
      // MKV → MP4 once the file has settled (a file written less than a minute ago is skipped)
      setTimeout(indexLibrarySoon, 90_000).unref()
    })
    .catch((err: Error) => { logger.warn(`Library rescan after download: ${err.message}`) })
}

/** Live event to every open Nexus of the admins (the /downloads namespace is admin only). */
/** To the account that asked for this download only (else, when nobody did, the admins). */
export function tellOwner(row: Pick<DownloadRow, 'created_by'>, event: string, payload: unknown) {
  emit(event, payload, row.created_by ? `user:${row.created_by}` : 'admins')
}

export const tellUser = (userId: string, event: string, payload: unknown) => emit(event, payload, `user:${userId}`)
export const tellAdmins = (event: string, payload: unknown) => emit(event, payload, 'admins')

export const _test = { applyEvent, argsFor, findDuplicates, leftToReplace, running, maxParallel: () => MAX_PARALLEL() }

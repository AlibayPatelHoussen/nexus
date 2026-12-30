import { query } from '../config/database'
import { logger } from '../utils/logger'
import { AppError, NotFoundError, ValidationError } from '../utils/errors'
import { LANG_RE, SEASON_RE, parseSourceId } from './downloadScripts'
import { comicsHint } from './comics'
import { createDownload, getDetails } from './downloads'
import { acceptPoster, signedImage } from './images'
import { collect, type ScriptEvent } from './downloadScripts'

/**
 * « Télécharger automatiquement les nouveautés »: off unless switched on in
 * the detail sheet of an anime, series or manga. Every followed title is
 * checked every 6 hours; episodes / chapters that did not exist when the switch
 * was turned on (or at the last check) are added to the queue. anime-sama's
 * titles go faster: its home page lists what was just added (« Derniers scans
 * / épisodes ajoutés »), read every 10 minutes — a followed title that shows
 * there with something new is checked at once. Same for comics-tracker's scantrad
 * series (its /scantrad page: each series' last issue online).
 */

export interface FollowRow {
  id: string
  source_id: string
  source_script: 'anisama' | 'comics' | 'movix'
  kind: 'anime' | 'manga' | 'serie'
  title: string
  poster_url: string | null
  options: { lang?: string; season?: string }
  known: number[]
  enabled: boolean
  created_by: string | null
  last_checked_at: string | null
  last_error: string | null
  created_at: string
}

/** What a page gets: the follow (one per title, the same for everyone), who switched it on, whether it is
 *  this account (`mine`: always told) and, for the others, whether they chose to be told (« Me prévenir ») */
export type FollowView = FollowRow & { by: string | null; mine: boolean; alert: boolean }

const CHECK_EVERY_MS = () => Number(process.env.FOLLOW_CHECK_INTERVAL_MS) || 6 * 3600_000
const LATEST_EVERY_MS = () => Number(process.env.FOLLOW_LATEST_INTERVAL_MS) || 10 * 60_000

/** Numbers available right now for this title / season / language. */
async function available(sourceId: string, kind: FollowRow['kind'], options: FollowRow['options']): Promise<number[]> {
  const d = await getDetails(sourceId, true) as {
    seasons?: { id: string | number; lang?: string; episodes: { n: number; available?: boolean; langs?: string[] | null }[] }[]
    langs?: ({ lang: string; chapters?: { n: number }[] } | string)[]
  }
  if (kind === 'manga') {
    const l = (d.langs ?? []).find((x) => typeof x !== 'string' && x.lang === options.lang) as { chapters?: { n: number }[] } | undefined
    return (l?.chapters ?? []).map((c) => c.n)
  }
  const s = (d.seasons ?? []).find((x) => String(x.id) === String(options.season) && (kind !== 'anime' || x.lang === options.lang))
  // Announced but not out yet (movix): not « known », so it is queued the day it comes out;
  // …same for an episode only out in another language (movix: VOSTFR first, VF weeks later)
  return (s?.episodes ?? []).filter((e) => e.available !== false && (!e.langs || !options.lang || e.langs.includes(options.lang))).map((e) => e.n)
}

export async function getFollow(sourceId: unknown, userId: string | null = null): Promise<FollowView | null> {
  parseSourceId(sourceId)
  const { rows } = await query<FollowView>(
    `SELECT f.*, u.username AS by, (f.created_by = $2) IS TRUE AS mine,
            (f.created_by = $2) IS TRUE OR EXISTS (SELECT 1 FROM follow_alerts a WHERE a.follow_id = f.id AND a.user_id = $2) AS alert
     FROM follows f LEFT JOIN users u ON u.id = f.created_by WHERE f.source_id = $1`, [String(sourceId), userId])
  return rows[0] ?? null
}

/** « Me prévenir » (the accounts that did not switch it on: its owner is always told): this account
 *  gets a push when the title's new episodes / chapters are downloaded, or not. */
export async function setFollowAlert(sourceId: unknown, on: unknown, userId: string): Promise<FollowView> {
  const f = await getFollow(sourceId, userId)
  if (!f) throw new NotFoundError('Suivi')
  if (on === true) await query('INSERT INTO follow_alerts (follow_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [f.id, userId])
  else await query('DELETE FROM follow_alerts WHERE follow_id = $1 AND user_id = $2', [f.id, userId])
  return { ...f, alert: f.mine || on === true }
}

export async function listFollows(): Promise<FollowRow[]> {
  return (await query<FollowRow>('SELECT * FROM follows ORDER BY created_at DESC')).rows
}

export interface FollowInput { id: unknown; title: unknown; poster_url?: unknown; lang?: unknown; season?: unknown; enabled: unknown }

/** Turns following on (remembering what exists today) or off. */
export async function setFollow(input: FollowInput, userId: string): Promise<FollowView | null> {
  const { source, kind } = parseSourceId(input.id)
  if (source !== 'anisama' && source !== 'comics' && source !== 'movix') throw new ValidationError('Ce titre ne peut pas être suivi')
  if (kind !== 'anime' && kind !== 'manga' && kind !== 'serie') throw new ValidationError('Seuls les animes, séries et mangas peuvent être suivis')
  const id = String(input.id)
  if (input.enabled !== true) {
    await query('UPDATE follows SET enabled = FALSE WHERE source_id = $1', [id])
    return getFollow(id, userId)
  }
  // Already on (switched on by someone else: the same storage for everyone): left as it is and theirs
  const current = await getFollow(id, userId)
  if (current?.enabled) return current
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 300) : ''
  if (!title) throw new ValidationError('Titre manquant')
  const lang = String(input.lang ?? '').toUpperCase()
  if (!LANG_RE.test(lang)) throw new ValidationError('Langue invalide')
  const options: FollowRow['options'] = { lang }
  if (kind !== 'manga') {
    const season = String(input.season ?? '').toLowerCase()
    if (!SEASON_RE.test(season)) throw new ValidationError('Saison invalide')
    options.season = season
  }
  const poster = acceptPoster(input.poster_url)
  // What exists today is not downloaded automatically: only what comes next
  const known = await available(id, kind, options)
  await query(
    `INSERT INTO follows (source_id, source_script, kind, title, poster_url, options, known, enabled, created_by, last_checked_at, last_error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8, NOW(), NULL)
     ON CONFLICT (source_id) DO UPDATE SET title = EXCLUDED.title, poster_url = COALESCE(EXCLUDED.poster_url, follows.poster_url),
       options = EXCLUDED.options, known = EXCLUDED.known, enabled = TRUE, last_checked_at = NOW(), last_error = NULL,
       -- whoever switches it on owns it: the downloads and their notifications are theirs
       created_by = EXCLUDED.created_by`,
    [id, source, kind, title, poster, JSON.stringify(options), JSON.stringify(known), userId],
  )
  return getFollow(id, userId)
}

/** Checks one followed title and queues what is new. Returns the new numbers. */
export async function checkFollow(f: FollowRow): Promise<number[]> {
  try {
    const now = await available(f.source_id, f.kind, f.options)
    const known = new Set(f.known)
    const fresh = now.filter((n) => !known.has(n))
    // Its owner's download (account deleted since: nobody's, the admins are told)
    if (fresh.length) {
      await createDownload({
        id: f.source_id, title: f.title, poster_url: signedImage(f.poster_url), lang: f.options.lang, season: f.options.season,
        ...(f.kind === 'manga' ? { chapters: fresh } : { episodes: fresh }), force: true,
      }, f.created_by, { follow: f.id })
      logger.info(`Follow ${f.title}: ${fresh.length} new item(s) queued`)
    }
    await query('UPDATE follows SET known = $2, last_checked_at = NOW(), last_error = NULL WHERE id = $1',
      [f.id, JSON.stringify([...new Set([...f.known, ...now])].sort((a, b) => a - b))])
    return fresh
  } catch (err) {
    await query('UPDATE follows SET last_checked_at = NOW(), last_error = $2 WHERE id = $1', [f.id, (err as Error).message.slice(0, 500)])
    logger.warn(`Follow ${f.title}: ${(err as Error).message}`)
    return []
  }
}

/** Every enabled title whose last check is older than 6 hours. */
/**
 * A follow runs in its owner's name: not for an account that has expired or no longer has the media
 * (it waits, and goes on if the account gets them back). An owner deleted since: the admins' (null).
 */
const OWNER_ACTIVE = `NOT EXISTS (SELECT 1 FROM users u WHERE u.id = f.created_by AND u.role <> 'admin'
                       AND (NOT u.can_media OR (u.expires_at IS NOT NULL AND u.expires_at <= NOW())))`

export async function checkDueFollows(force = false): Promise<number> {
  const { rows } = await query<FollowRow>(
    `SELECT f.* FROM follows f WHERE f.enabled AND ${OWNER_ACTIVE}
       AND ($1 OR f.last_checked_at IS NULL OR f.last_checked_at < NOW() - ($2 || ' milliseconds')::interval)
     ORDER BY f.last_checked_at NULLS FIRST`, [force, String(CHECK_EVERY_MS())])
  let queued = 0
  for (const f of rows) queued += (await checkFollow(f)).length    // one at a time: gentle with the sites
  return queued
}

// ─── anime-sama, comics-tracker: what was just added ─────────────────────────
// A card seen before (same title, same « Chapitre 13 à 15 ») is not checked again
const seenCards = new Set<string>()
let latestRunning: Promise<number> | null = null
/** The sites whose script lists what was just added (--latest) */
const LATEST_SOURCES = ['anisama', 'comics'] as const

/**
 * Reads anime-sama's latest additions (and comics-tracker's scantrad issues) and checks at once the
 * followed titles that show there with something new (the first time: every followed title that shows).
 * Nothing followed on a site: it is not even asked. Returns how many episodes / chapters were queued.
 */
export function checkLatest(): Promise<number> {
  latestRunning ??= (async () => {
    const { rows: follows } = await query<FollowRow>(
      `SELECT f.* FROM follows f WHERE f.enabled AND ${OWNER_ACTIVE} AND f.source_script = ANY($1::text[])`, [LATEST_SOURCES])
    let queued = 0
    for (const source of LATEST_SOURCES) {
      const mine = follows.filter((f) => f.source_script === source)
      if (!mine.length) continue
      const { events } = await collect(source, ['--latest'], 2 * 60_000)
      const cards = events.filter((e) => e.type === 'latest' && typeof e.id === 'string') as (ScriptEvent & { id: string; path?: string; info?: string })[]
      const fresh = new Set<string>()
      for (const c of cards) {
        const key = `${c.id}|${c.path ?? ''}|${c.info ?? ''}`
        if (!seenCards.has(key)) { seenCards.add(key); fresh.add(c.id) }
      }
      if (seenCards.size > 2000) [...seenCards].slice(0, seenCards.size - 1000).forEach((k) => seenCards.delete(k))
      // anisama:manga:slug, and its other scans (anisama:manga:slug~scan_…); comics: the id itself (…~s)
      for (const f of mine) {
        if (fresh.has(source === 'anisama' ? f.source_id.split('~')[0] : f.source_id)) queued += (await checkFollow(f)).length
      }
    }
    return queued
  })().finally(() => { latestRunning = null })
  return latestRunning
}

/** Tests: forget the cards already seen */
export function forgetLatest() { seenCards.clear() }

let timer: NodeJS.Timeout | null = null
let latestTimer: NodeJS.Timeout | null = null
export function startFollowChecker() {
  if (timer) return
  // Every title every 6 hours (looked for every hour), anime-sama's latest additions every 10 minutes
  timer = setInterval(() => { void checkDueFollows().catch(() => {}) }, 3600_000)
  timer.unref()
  setTimeout(() => { void checkDueFollows().catch(() => {}) }, 5 * 60_000).unref()
  latestTimer = setInterval(() => {
    void checkLatest().catch((err: Error) => logger.warn(`Latest additions: ${err.message}`))
  }, LATEST_EVERY_MS())
  latestTimer.unref()
}

// ─── From a title of the library ───────────────────────────────────────────

export interface FollowTarget {
  sourceId: string
  title: string
  poster_url: string | null
  lang: string
  season?: string
  follow: FollowView | null
}

const norm = (t: string) => t.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
const targets = new Map<string, { at: number; target: Omit<FollowTarget, 'follow'> }>()

/**
 * Which script title a library item corresponds to: first the downloads that
 * created its files, else a search by its title (same kind, same name).
 * Season to follow: the one downloaded last, else the latest one.
 */
export async function followTarget(mediaId: string, userId: string | null = null): Promise<FollowTarget> {
  if (!/^[0-9a-f-]{36}$/i.test(mediaId)) throw new NotFoundError('Titre')
  const { rows } = await query<{ type: string; title: string; file_path: string; origin: string | null }>(
    'SELECT type, title, file_path, origin FROM media_items WHERE id = $1', [mediaId])
  const media = rows[0]
  if (!media) throw new NotFoundError('Titre')
  const kind = media.type === 'webtoon' ? 'manga' : media.type
  if (kind !== 'anime' && kind !== 'manga' && kind !== 'serie') throw new ValidationError('Seuls les animes, séries et mangas peuvent être suivis')

  const cached = targets.get(mediaId)
  if (cached && Date.now() - cached.at < 3600_000) return { ...cached.target, follow: await getFollow(cached.target.sourceId, userId) }

  let sourceId: string | null
  let lang: string | undefined
  let season: string | undefined
  let poster: string | null
  let title: string
  const dl = await query<{ source_id: string; options: { lang?: string; season?: string }; title: string; poster_url: string | null }>(
    `SELECT source_id, options, title, poster_url FROM downloads
     WHERE kind = $1 AND source_script IN ('anisama', 'comics', 'movix') AND EXISTS (
       SELECT 1 FROM jsonb_array_elements_text(COALESCE(progress->'files', '[]'::jsonb)) f WHERE starts_with(f, $2 || '/'))
     ORDER BY created_at DESC LIMIT 1`, [kind, media.file_path])
  const comic = kind === 'manga' ? await comicsHint(media.file_path) : null
  if (dl.rows[0]) {
    ({ source_id: sourceId, title, poster_url: poster } = dl.rows[0])
    lang = dl.rows[0].options.lang
    season = dl.rows[0].options.season
  } else if (comic) {
    // A comic says where it comes from (comicstracker.py wrote it next to its albums)
    ({ id: sourceId, title } = comic)
    poster = comic.poster ?? null
    lang = 'VF'
  } else {
    const source = kind === 'serie' ? 'movix' : media.origin === 'comics' ? 'comics' : 'anisama'
    const { events } = await collect(source, ['--search', media.title], 90_000)
    const results = events.filter((e: ScriptEvent) => e.type === 'result' && e.kind === kind)
    // Same name only (never another title that merely came first)
    const want = norm(media.title)
    const hit = results.find((e) => norm(String(e.title)) === want)
      ?? results.find((e) => { const t = norm(String(e.title)); return t.startsWith(`${want} `) || want.startsWith(`${t} `) })
    if (!hit) throw new AppError(`« ${media.title} » est introuvable sur ${{ movix: 'movix', comics: 'comics-tracker', anisama: 'anime-sama' }[source]}`, 404)
    sourceId = String(hit.id)
    poster = typeof hit.poster_url === 'string' ? hit.poster_url : null
    title = String(hit.title)
  }

  // Default language / latest season when not known from a download
  if (!lang || (kind !== 'manga' && !season)) {
    const d = await getDetails(sourceId) as {
      seasons?: { id: string | number; lang?: string; langs?: string[] }[]
      langs?: ({ lang: string } | string)[]
    }
    if (kind === 'manga') {
      const langs = (d.langs ?? []).map((l) => (typeof l === 'string' ? l : l.lang))
      lang ??= langs.includes('VF') ? 'VF' : langs[0]
    } else if (kind === 'anime') {
      const all = d.seasons ?? []
      lang ??= all.some((x) => x.lang === 'VOSTFR') ? 'VOSTFR' : all[0]?.lang
      season ??= [...all].reverse().find((x) => x.lang === lang && /^saison/.test(String(x.id)))?.id as string | undefined
        ?? all.filter((x) => x.lang === lang).at(-1)?.id as string | undefined
    } else {
      // No VF anywhere (many Indian series): in the language it has, or nothing would ever come
      const langs = (d.seasons ?? []).flatMap((s) => s.langs ?? [])
      lang ??= !langs.length || langs.includes('VF') ? 'VF' : langs.includes('VOSTFR') ? 'VOSTFR' : langs[0]
      season ??= String(d.seasons?.at(-1)?.id ?? 1)
    }
  }
  if (!lang) throw new AppError('Aucune langue disponible pour ce titre', 404)
  // Given to the browser signed (it sends it back with the follow: acceptPoster)
  if (poster && !poster.startsWith('/api/images/remote')) poster = signedImage(poster)
  const target = { sourceId: sourceId!, title, poster_url: poster, lang, ...(season != null ? { season: String(season) } : {}) }
  targets.set(mediaId, { at: Date.now(), target })
  return { ...target, follow: await getFollow(target.sourceId, userId) }
}

import type { PoolClient } from 'pg'
import { query } from '../config/database'
import { logger } from '../utils/logger'

/*
 * What an account has seen outlives the files. When a title, an episode or a chapter leaves the library —
 * deleted from Nexus or by hand, its file moved or replaced by a better one, « Nettoyer » — the database keeps
 * aside what each account had of it (triggers `remember_seen` → `seen_memory`, migration 038: whatever deletes
 * the row). Here it is given back as soon as the title is in the library again: the same film or series (TMDB,
 * AniList or MangaDex id, else the same name), the same season and number, from any site, in any language,
 * under any file name. What is given back leaves the memory: « Marquer comme non vu » stays what it is.
 */

type Db = Pick<PoolClient, 'query'>
const db: Db = { query: ((text: string, params?: unknown[]) => query(text, params)) as Db['query'] }

/** A series found among the animes (or the other way round) is the same one */
const SHELF = (t: string) => `(CASE ${t}.type WHEN 'anime' THEN 'serie' WHEN 'webtoon' THEN 'manga' ELSE ${t}.type END)`
/** Ids both known and different: two titles of the same name (a remake…) */
const AGREE = (...cols: string[]) => cols.map((c) => `COALESCE(h.${c} = g.${c}, TRUE)`).join(' AND ')

/** `pairs`: each title remembered → the titles of the library that are it ($1: only this one), the surest first */
const PAIRS = `
  WITH gone AS (
    SELECT DISTINCT ON (title_id) title_id, type, name, year, channel, tmdb_id, tmdb_kind, anilist_id, mangadex_id
      FROM seen_memory ORDER BY title_id, remembered_at DESC
  ), here AS MATERIALIZED (
    SELECT id, type, nexus_fold(title) AS name, year, channel, tmdb_id, anilist_id, mangadex_id,
           COALESCE(tmdb_kind, CASE type WHEN 'film' THEN 'movie' ELSE 'tv' END) AS tmdb_kind
      FROM media_items WHERE version_of IS NULL AND ($1::uuid IS NULL OR id = $1)
  ), pairs AS (
    SELECT g.title_id, h.id AS media_id,
           CASE WHEN h.id = g.title_id THEN 0
                WHEN h.tmdb_id = g.tmdb_id OR h.anilist_id = g.anilist_id OR h.mangadex_id = g.mangadex_id THEN 1
                ELSE 2 END AS doubt,
           h.type <> g.type AS elsewhere
      FROM gone g JOIN here h ON ${SHELF('h')} = ${SHELF('g')} AND (
           h.id = g.title_id
        OR (h.tmdb_id = g.tmdb_id AND h.tmdb_kind = g.tmdb_kind)
        OR h.anilist_id = g.anilist_id
        OR h.mangadex_id = g.mangadex_id
        OR (h.type = g.type AND h.name = g.name AND h.name <> '' AND h.channel IS NOT DISTINCT FROM g.channel
            AND ${AGREE('tmdb_id', 'anilist_id', 'mangadex_id')} AND COALESCE(ABS(h.year - g.year) <= 1, TRUE)))
  )`

/** One kind of memory: `hit` finds where it goes, `give` writes it, and it leaves the memory (one statement) */
const giveBack = (hit: string, give: string) => `${PAIRS}, hit AS (
    SELECT DISTINCT ON (s.id) s.*, p.media_id ${hit}
  ), given AS (${give})
  DELETE FROM seen_memory WHERE id IN (SELECT id FROM hit)`

// The most recent wins, as when the versions of an episode are put together (episodeVersions.ts)
const NEWER = (table: string, ...cols: string[]) => `DO UPDATE SET ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}
  WHERE ${table}.updated_at < EXCLUDED.updated_at`

const STEPS = [
  // Episodes: progress and « vu »
  giveBack(`, e.id AS part FROM seen_memory s JOIN pairs p USING (title_id)
      JOIN episodes e ON e.media_item_id = p.media_id AND e.version_of IS NULL
       AND COALESCE(e.season, 1) = COALESCE(s.season, 1) AND e.episode_number = s.number
     WHERE s.kind = 'watch' AND s.number IS NOT NULL
     ORDER BY s.id, p.doubt, p.elsewhere, e.created_at`,
  `INSERT INTO watch_history (user_id, media_item_id, episode_id, progress, duration, completed, dismissed, watched_at, updated_at)
    SELECT DISTINCT ON (user_id, part) user_id, media_id, part, value, duration, completed, dismissed, first_at, last_at
      FROM hit ORDER BY user_id, part, last_at DESC
    ON CONFLICT (user_id, media_item_id, episode_id) WHERE episode_id IS NOT NULL ${NEWER('watch_history', 'progress', 'duration', 'completed', 'dismissed')}`),
  // Films, videos
  giveBack(`FROM seen_memory s JOIN pairs p USING (title_id)
     WHERE s.kind = 'watch' AND s.number IS NULL ORDER BY s.id, p.doubt, p.elsewhere`,
  `INSERT INTO watch_history (user_id, media_item_id, progress, duration, completed, dismissed, watched_at, updated_at)
    SELECT DISTINCT ON (user_id, media_id) user_id, media_id, value, duration, completed, dismissed, first_at, last_at
      FROM hit ORDER BY user_id, media_id, last_at DESC
    ON CONFLICT (user_id, media_item_id) WHERE episode_id IS NULL ${NEWER('watch_history', 'progress', 'duration', 'completed', 'dismissed')}`),
  // Chapters: page reached and « lu », in the version that was read when it is there
  giveBack(`, c.id AS part FROM seen_memory s JOIN pairs p USING (title_id)
      JOIN chapters c ON c.media_item_id = p.media_id AND c.chapter_number = s.number
     WHERE s.kind = 'read'
     ORDER BY s.id, p.doubt, p.elsewhere, c.language IS DISTINCT FROM s.language, c.created_at`,
  `INSERT INTO read_history (user_id, media_item_id, chapter_id, current_page, completed, read_at, updated_at)
    SELECT DISTINCT ON (user_id, part) user_id, media_id, part, value, completed, first_at, last_at
      FROM hit ORDER BY user_id, part, last_at DESC
    ON CONFLICT (user_id, chapter_id) ${NEWER('read_history', 'current_page', 'completed')}`),
  // « Ma liste »
  giveBack(`FROM seen_memory s JOIN pairs p USING (title_id) WHERE s.kind = 'list' ORDER BY s.id, p.doubt, p.elsewhere`,
    `INSERT INTO favorites (user_id, media_item_id, created_at) SELECT user_id, media_id, MIN(first_at) FROM hit GROUP BY 1, 2
      ON CONFLICT (user_id, media_item_id) DO NOTHING`),
  // Ratings
  giveBack(`FROM seen_memory s JOIN pairs p USING (title_id) WHERE s.kind = 'rating' ORDER BY s.id, p.doubt, p.elsewhere`,
    `INSERT INTO user_ratings (user_id, media_item_id, rating, created_at, updated_at)
      SELECT DISTINCT ON (user_id, media_id) user_id, media_id, value, first_at, last_at FROM hit ORDER BY user_id, media_id, last_at DESC
      ON CONFLICT (user_id, media_item_id) ${NEWER('user_ratings', 'rating')}`),
]

/**
 * Gives back what was seen of the titles that are in the library again (`mediaId`: this one only, which has just
 * been added or has new episodes / chapters). Never stops what it is called from: what could not be given back
 * stays in the memory for the next time. Returns how many rows came back.
 */
export async function recallSeen(mediaId: string | null = null, c: Db = db): Promise<number> {
  try {
    if (!(await c.query('SELECT 1 FROM seen_memory LIMIT 1')).rows.length) return 0
    if (!(await c.query(`${PAIRS} SELECT 1 FROM pairs LIMIT 1`, [mediaId])).rows.length) return 0
    let back = 0
    for (const step of STEPS) back += (await c.query(step, [mediaId])).rowCount ?? 0
    if (back) logger.info(`Library: ${back} row(s) of what was seen given back to the titles that returned`)
    return back
  } catch (err) {
    logger.error('What was seen could not be given back', { err })
    return 0
  }
}

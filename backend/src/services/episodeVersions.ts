import path from 'path'
import type { PoolClient } from 'pg'
import { query } from '../config/database'
import { AUDIO_OF, distinctLabels, languagesInName, qualityInName, type FilmVersion } from './filmVersions'

/*
 * Versions of an episode: a series downloaded in VF and in VOSTFR has each episode twice (movix:
 * « Série/VF/Saison_1/… » beside « Série/VOSTFR/Saison_1/… », anime-sama: « Saison1 — VF » beside
 * « Saison1 — VOSTFR »). Same season and number = ONE episode: its first file, the others point to
 * it (`episodes.version_of`) and are its versions; the player plays the language chosen for the
 * series. Progress and « vu » belong to the episode, whichever version is watched.
 */

type Db = Pick<PoolClient, 'query'>
const db: Db = { query: ((text: string, params?: unknown[]) => query(text, params)) as Db['query'] }

/** Users' progress on these episodes goes to `to` (the most recent wins). */
async function moveProgress(c: Db, pairs: { from: string; to: string }[]): Promise<void> {
  if (!pairs.length) return
  const from = pairs.map((p) => p.from)
  const to = pairs.map((p) => p.to)
  await c.query(
    `WITH m AS (SELECT * FROM unnest($1::uuid[], $2::uuid[]) AS m(src, dst))
     INSERT INTO watch_history (user_id, media_item_id, episode_id, progress, duration, completed, dismissed, watched_at, updated_at)
     SELECT DISTINCT ON (w.user_id, m.dst) w.user_id, w.media_item_id, m.dst, w.progress, w.duration, w.completed, w.dismissed, w.watched_at, w.updated_at
       FROM watch_history w JOIN m ON m.src = w.episode_id
      ORDER BY w.user_id, m.dst, w.updated_at DESC
     ON CONFLICT (user_id, media_item_id, episode_id) WHERE episode_id IS NOT NULL DO UPDATE SET
       progress = EXCLUDED.progress, duration = EXCLUDED.duration, completed = EXCLUDED.completed, dismissed = EXCLUDED.dismissed
       WHERE watch_history.updated_at < EXCLUDED.updated_at`, [from, to])
  await c.query('DELETE FROM watch_history WHERE episode_id = ANY($1::uuid[])', [from])
}

/**
 * Groups the episodes of a show (every show: null): in each season / number, the episode already shown
 * stays (else the file added first), the other files become its versions and give it their progress.
 * An episode alone again is an episode of its own again. Returns how many rows changed.
 */
export async function groupEpisodeVersions(mediaId: string | null, c: Db = db): Promise<number> {
  const { rows } = await c.query<{ id: string; version_of: string | null; main: string }>(
    `SELECT id, version_of,
            FIRST_VALUE(id) OVER (PARTITION BY media_item_id, COALESCE(season, 1), episode_number
                                  ORDER BY (version_of IS NULL) DESC, created_at, file_path) AS main
       FROM episodes WHERE $1::uuid IS NULL OR media_item_id = $1`, [mediaId])
  const changes = rows
    .map((r) => ({ id: r.id, from: r.version_of, to: r.main === r.id ? null : r.main }))
    .filter((r) => r.from !== r.to)
  if (!changes.length) return 0
  for (const r of [...changes].sort((a, b) => Number(a.to !== null) - Number(b.to !== null))) {
    await c.query('UPDATE episodes SET version_of = $2 WHERE id = $1', [r.id, r.to])
  }
  await moveProgress(c, changes.filter((r) => r.to).map((r) => ({ from: r.id, to: r.to! })))
  return changes.length
}

/**
 * Before these episodes are deleted: an episode whose other versions stay hands over to the oldest of
 * them (it becomes the episode, with the users' progress), so deleting the VF keeps « vu » on the VOSTFR.
 */
export async function handOverEpisodes(ids: string[], c: Db = db): Promise<void> {
  if (!ids.length) return
  const { rows } = await c.query<{ main: string; heir: string | null }>(
    `SELECT e.id AS main,
            (SELECT v.id FROM episodes v WHERE v.version_of = e.id AND NOT (v.id = ANY($1::uuid[]))
              ORDER BY v.created_at, v.file_path LIMIT 1) AS heir
       FROM episodes e WHERE e.id = ANY($1::uuid[]) AND e.version_of IS NULL`, [ids])
  const pairs = rows.filter((r): r is { main: string; heir: string } => !!r.heir)
  for (const { main, heir } of pairs) {
    await c.query('UPDATE episodes SET version_of = NULL WHERE id = $1', [heir])
    await c.query('UPDATE episodes SET version_of = $1 WHERE version_of = $2', [heir, main])
  }
  await moveProgress(c, pairs.map((p) => ({ from: p.main, to: p.heir })))
}

/** The episode a file belongs to (itself, or the episode it is a version of); unknown: the id itself. */
export async function episodeOf(id: string): Promise<string> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return id
  const { rows } = await query<{ id: string }>('SELECT COALESCE(version_of, id) AS id FROM episodes WHERE id = $1', [id])
  return rows[0]?.id ?? id
}

/** What a version of an episode is, from its folders and name (« VF », « VOSTFR · 1080p »): no file is read. */
export function describeEpisodeVersion(
  row: { id: string; file_path: string; file_size: string | number | null; duration: number | null; version_of: string | null },
  showPath: string,
): FilmVersion {
  const rel = path.relative(showPath, row.file_path)
  const languages = languagesInName(rel.startsWith('..') ? path.basename(row.file_path) : rel)
  const quality = qualityInName(path.basename(row.file_path))
  return {
    id: row.id,
    filePath: row.file_path,
    fileSize: row.file_size != null && Number(row.file_size) > 0 ? Number(row.file_size) : null,
    duration: row.duration ?? null,
    label: [languages, quality].filter(Boolean).join(' · '),
    languages,
    quality,
    height: null,
    audio: languages ? AUDIO_OF[languages] ?? null : null,
    main: row.version_of === null,
  }
}

const LANG_ORDER = ['MULTi', 'VF', 'VOSTFR', 'VOSTA', 'VO']

/** A series in several languages: each one with how many episodes it has (« VF » 12, « VOSTFR » 24). */
export function seriesLanguages<R extends { id: string; file_path: string; file_size: string | number | null; duration: number | null; version_of: string | null; season: number | null; episode_number: number }>(
  rows: R[], showPath: string,
): { label: string; episodes: number }[] {
  const by = new Map<string, Set<string>>()
  for (const r of rows) {
    const lang = describeEpisodeVersion(r, showPath).languages
    if (!lang) continue
    if (!by.has(lang)) by.set(lang, new Set())
    by.get(lang)!.add(`${r.season ?? 1}x${r.episode_number}`)
  }
  return [...by].map(([label, eps]) => ({ label, episodes: eps.size }))
    .sort((a, b) => LANG_ORDER.indexOf(a.label) - LANG_ORDER.indexOf(b.label))
}

/** Each episode's versions (the episode first), labels told apart; episodes with one file: none. */
export function episodeVersions<R extends { id: string; file_path: string; file_size: string | number | null; duration: number | null; version_of: string | null }>(
  rows: R[], showPath: string,
): Map<string, FilmVersion[]> {
  const out = new Map<string, FilmVersion[]>()
  for (const r of rows) {
    if (r.version_of) continue
    const versions = [r, ...rows.filter((v) => v.version_of === r.id)]
    if (versions.length < 2) continue
    const described = versions.map((v) => describeEpisodeVersion(v, showPath))
    distinctLabels(described)
    out.set(r.id, described)
  }
  return out
}

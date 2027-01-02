import fs from 'fs/promises'
import path from 'path'
import type { PoolClient } from 'pg'
import { query, withTransaction } from '../config/database'
import { LANG_FOLDER } from '../utils/libraryFolders'
import { logger } from '../utils/logger'
import { probe, type ProbeResult } from './transcode'
import { tagLang, listSubtitles } from './subtitles'

/*
 * Versions of a film, like Jellyfin: several files of the same film (same TMDB id: the VF from
 * one site and the VOSTFR from another, a 4K and a 1080p…) are ONE title in Nexus. The title shown
 * is the first file added; the others point to it (`media_items.version_of`) and are left out of
 * every list. Its page and the player offer « Version ». Progress, « Ma liste » and ratings belong
 * to the title: whichever version is watched, « Reprendre » goes on.
 */

/** The users' data of these rows goes to `to` (the most recent progress / rating wins). */
async function moveUserData(c: PoolClient, from: string[], to: string): Promise<void> {
  if (!from.length) return
  await c.query(
    `INSERT INTO favorites (user_id, media_item_id, created_at)
     SELECT user_id, $2, MIN(created_at) FROM favorites WHERE media_item_id = ANY($1::uuid[]) GROUP BY user_id
     ON CONFLICT (user_id, media_item_id) DO NOTHING`, [from, to])
  await c.query('DELETE FROM favorites WHERE media_item_id = ANY($1::uuid[])', [from])

  await c.query(
    `INSERT INTO watch_history (user_id, media_item_id, progress, duration, completed, dismissed, watched_at, updated_at)
     SELECT DISTINCT ON (user_id) user_id, $2, progress, duration, completed, dismissed, watched_at, updated_at
       FROM watch_history WHERE media_item_id = ANY($1::uuid[]) AND episode_id IS NULL
      ORDER BY user_id, updated_at DESC
     ON CONFLICT (user_id, media_item_id) WHERE episode_id IS NULL DO UPDATE SET
       progress = EXCLUDED.progress, duration = EXCLUDED.duration, completed = EXCLUDED.completed, dismissed = EXCLUDED.dismissed
       WHERE watch_history.updated_at < EXCLUDED.updated_at`, [from, to])
  await c.query('DELETE FROM watch_history WHERE media_item_id = ANY($1::uuid[])', [from])

  await c.query(
    `INSERT INTO user_ratings (user_id, media_item_id, rating, created_at, updated_at)
     SELECT DISTINCT ON (user_id) user_id, $2, rating, created_at, updated_at
       FROM user_ratings WHERE media_item_id = ANY($1::uuid[])
      ORDER BY user_id, updated_at DESC
     ON CONFLICT (user_id, media_item_id) DO UPDATE SET rating = EXCLUDED.rating, updated_at = EXCLUDED.updated_at
       WHERE user_ratings.updated_at < EXCLUDED.updated_at`, [from, to])
  await c.query('DELETE FROM user_ratings WHERE media_item_id = ANY($1::uuid[])', [from])
}

/**
 * Groups the films of the library by TMDB id: in each group the title already shown stays (else
 * the file added first), the other files become its versions and give it their users' data. A
 * film alone again (its other version deleted, its match changed) is a title again.
 * Returns how many rows changed.
 */
export async function groupFilmVersions(): Promise<number> {
  const { rows } = await query<{ id: string; version_of: string | null; main: string }>(
    `SELECT id, version_of,
            CASE WHEN tmdb_id IS NULL THEN id
                 ELSE FIRST_VALUE(id) OVER (PARTITION BY tmdb_id ORDER BY (version_of IS NULL) DESC, created_at, id) END AS main
       FROM media_items WHERE type = 'film'`)
  const changes = rows
    .map((r) => ({ id: r.id, from: r.version_of, to: r.main === r.id ? null : r.main }))
    .filter((r) => r.from !== r.to)
  if (!changes.length) return 0

  await withTransaction(async (c) => {
    // Titles first: a version never points to a row that is itself a version
    for (const r of [...changes].sort((a, b) => Number(a.to !== null) - Number(b.to !== null))) {
      await c.query('UPDATE media_items SET version_of = $2 WHERE id = $1', [r.id, r.to])
    }
    const byTitle = new Map<string, string[]>()
    for (const r of changes) if (r.to) byTitle.set(r.to, [...(byTitle.get(r.to) ?? []), r.id])
    for (const [title, ids] of byTitle) await moveUserData(c, ids, title)
  })
  const grouped = changes.filter((r) => r.to).length
  if (grouped) logger.info(`Films: ${grouped} file(s) grouped as versions of a film already in the library`)
  return changes.length
}

/**
 * Before these rows are deleted: a title whose other versions stay hands over to the oldest of
 * them (it becomes the title, with the users' progress, list and ratings), so deleting the VF
 * keeps « Reprendre » on the VOSTFR.
 */
export async function handOverVersions(ids: string[]): Promise<void> {
  if (!ids.length) return
  const { rows } = await query<{ main: string; heir: string | null }>(
    `SELECT m.id AS main,
            (SELECT v.id FROM media_items v WHERE v.version_of = m.id AND NOT (v.id = ANY($1::uuid[]))
              ORDER BY v.created_at, v.id LIMIT 1) AS heir
       FROM media_items m WHERE m.id = ANY($1::uuid[]) AND m.version_of IS NULL`, [ids])
  for (const { main, heir } of rows) {
    if (!heir) continue
    await withTransaction(async (c) => {
      await c.query('UPDATE media_items SET version_of = NULL WHERE id = $1', [heir])
      await c.query('UPDATE media_items SET version_of = $1 WHERE version_of = $2', [heir, main])
      await moveUserData(c, [main], heir)
    })
  }
}

/** The title a row belongs to (itself, or the film it is a version of); unknown: the id itself. */
export async function titleOf(id: string): Promise<string> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return id
  const { rows } = await query<{ id: string }>('SELECT COALESCE(version_of, id) AS id FROM media_items WHERE id = $1', [id])
  return rows[0]?.id ?? id
}

// ─── What each version is ───────────────────────────────────────────────────

export type VersionAudio = 'multi' | 'fr' | 'vo'

export interface FilmVersion {
  id: string
  filePath: string
  fileSize: number | null
  duration: number | null
  /** « VF · 1080p », « MULTi · 4K », « VOSTFR · 720p » */
  label: string
  /** « MULTi » | « VF » | « VOSTFR » | « VOSTA » | « VO » (null: not known) */
  languages: string | null
  /** « 4K » | « 1080p » | « 720p » | « 480p »… */
  quality: string | null
  height: number | null
  /** What can be heard: both languages, French only, the original only */
  audio: VersionAudio | null
  /** The title itself (the others are its versions) */
  main: boolean
}

/** …with what « Remplacer » needs to know of the file (the episodes' are told by their folders and names, never read) */
export interface FilmFile extends FilmVersion {
  /** The picture it really shows: a 1080p that weighs nothing shows no more than a 480p (the one to beat) */
  shows: string | null
  /** French subtitles, beside it or inside it */
  subtitled: boolean
}

/** « 4K » from the picture's size (width first: a 1920×800 film is 1080p) */
export function qualityOf(width: number | null | undefined, height: number | null | undefined): string | null {
  const w = width ?? 0
  const h = height ?? 0
  if (!w && !h) return null
  if (w >= 3200 || h >= 2000) return '4K'
  if (w >= 2400 || h >= 1300) return '1440p'
  if (w >= 1800 || h >= 1000) return '1080p'
  if (w >= 1200 || h >= 700) return '720p'
  return `${h || Math.round(w * 9 / 16)}p`
}

/** The lines each picture shows, and what a bit shows in a codec (the others, HEVC, AV1, VP9: 1.7): `GRADES`, `WORTH` and `LEAST_WEIGHT`
 *  of downloaders/movix.py, which only replaces a file by a finer picture (the same cases in both tests). */
const PICTURES: [string, number][] = [['4K', 1800], ['1440p', 1300], ['1080p', 1000], ['720p', 675], ['480p', 440], ['360p', 0]]
const WORTH: Record<string, number> = { h264: 1, mpeg4: 0.6, mpeg2video: 0.5 }
const LEAST_WEIGHT = 0.7

/** The picture a file really shows: a wide one by its width, less than its size says when it weighs too little for it (bits a second). */
export function pictureShown(p: { width?: number | null; height?: number | null; codec?: string | null; bandwidth?: number | null }): string | null {
  const width = p.width ?? 0
  const height = p.height ?? 0
  const weight = (p.bandwidth ?? 0) * (p.codec ? WORTH[p.codec] ?? 1.7 : 1)
  const share = weight && width && height ? Math.sqrt(weight / (LEAST_WEIGHT * width * height)) : 1
  const lines = Math.trunc(Math.max(height, Math.floor(width * 9 / 16)) * Math.min(1, share))
  return lines ? PICTURES.find(([, least]) => lines >= least)![0] : null
}

/** « 1080p » / « 4K » from a release name */
export function qualityInName(name: string): string | null {
  const m = name.match(/(?:^|[^a-z0-9])(2160p|4k|uhd|1440p|1080p|720p|576p|480p)(?:$|[^a-z0-9])/i)
  if (!m) return null
  const q = m[1].toLowerCase()
  return q === '2160p' || q === '4k' || q === 'uhd' ? '4K' : q
}

/** « VOSTFR » / « VOSTA » / « MULTi » / « VF » / « VO » from a release name or its folders */
export function languagesInName(rel: string): string | null {
  const words = rel.toLowerCase().split(/[^a-z0-9]+/)
  if (words.includes('multi')) return 'MULTi'
  if (words.some((w) => w === 'vostfr' || w === 'vost' || w === 'subfrench')) return 'VOSTFR'
  if (words.includes('vosta')) return 'VOSTA'
  if (words.some((w) => ['vf', 'vff', 'vfq', 'vf2', 'french', 'truefrench', 'fr'].includes(w))) return 'VF'
  if (words.includes('vo')) return 'VO'
  return null
}

export const AUDIO_OF: Record<string, VersionAudio> = { MULTi: 'multi', VF: 'fr', VOSTFR: 'vo', VOSTA: 'vo', VO: 'vo' }

/**
 * The languages of a file from its sound tracks: French and another one = MULTi, French only = VF,
 * another language with French subtitles = VOSTFR, without = VO — VOSTA when it was downloaded so
 * (its hint, its folder: English subtitles beside an English film make no VOSTA). No language
 * written in the file: what the download said, else its name and folder.
 */
export function languagesOf(p: ProbeResult | null, frenchSubs: boolean, hintLang: string | null, rel: string): string | null {
  const audio = (p?.streams ?? []).filter((s) => s.codec_type === 'audio')
  const langs = new Set(audio.map((s) => tagLang(s.tags?.language)).filter((l): l is string => !!l))
  const hint = hintLang?.toUpperCase()
  if (langs.size) {
    if (langs.has('fr')) return langs.size > 1 ? 'MULTi' : 'VF'
    return frenchSubs ? 'VOSTFR' : hint === 'VOSTA' || languagesInName(rel) === 'VOSTA' ? 'VOSTA' : 'VO'
  }
  if (hint === 'VF' || hint === 'VOSTFR' || hint === 'VOSTA') return audio.length > 1 ? 'MULTi' : hint
  return languagesInName(rel)
}

async function hintLang(video: string): Promise<string | null> {
  try {
    const h = JSON.parse(await fs.readFile(path.join(path.dirname(video), `.${path.basename(video)}.nexus.json`), 'utf8')) as { lang?: unknown }
    return typeof h.lang === 'string' ? h.lang : null
  } catch { return null }
}

/** The folders a film is in that say something (« VOSTFR/ »), and its name */
function nameAndFolders(video: string): string {
  const dir = path.basename(path.dirname(video))
  return `${LANG_FOLDER.test(dir) ? `${dir}/` : ''}${path.basename(video)}`
}

/** What a film file is: its languages (sound tracks, subtitles, the download's hint, its name), its picture. */
export async function describeFilm(row: { id: string; file_path: string; file_size: string | number | null; version_of: string | null }): Promise<FilmFile> {
  const video = row.file_path
  const p = await probe(video).catch(() => null)
  const picture = p?.streams.find((s) => s.codec_type === 'video')
  const subs = await listSubtitles(video).catch(() => [])
  const frenchSubs = subs.some((t) => t.lang === 'fr' && !t.forced)
  const languages = languagesOf(p, frenchSubs, await hintLang(video), nameAndFolders(video))
  const quality = qualityOf(picture?.width, picture?.height) ?? qualityInName(path.basename(video))
  const seconds = Number(p?.format?.duration)
  const size = Number(row.file_size) || null
  return {
    id: row.id,
    filePath: video,
    fileSize: size,
    duration: seconds > 0 ? Math.round(seconds) : null,
    label: [languages, quality].filter(Boolean).join(' · '),
    languages,
    quality,
    height: picture?.height ?? null,
    shows: pictureShown({ width: picture?.width, height: picture?.height, codec: picture?.codec_name, bandwidth: size && seconds > 0 ? size * 8 / seconds : null }),
    audio: languages ? AUDIO_OF[languages] ?? null : null,
    subtitled: frenchSubs || !!p?.streams.some((s) => s.codec_type === 'subtitle' && tagLang(s.tags?.language) === 'fr'),
    main: row.version_of === null,
  }
}

/** Labels told apart: « VF · 1080p » twice becomes « VF · 1080p (1) », « VF · 1080p (2) »; none: « Version N ». */
export function distinctLabels(versions: Pick<FilmVersion, 'label'>[]): void {
  versions.forEach((v, i) => { if (!v.label) v.label = `Version ${i + 1}` })
  const count = new Map<string, number>()
  for (const v of versions) count.set(v.label, (count.get(v.label) ?? 0) + 1)
  const n = new Map<string, number>()
  for (const v of versions) {
    if ((count.get(v.label) ?? 0) < 2) continue
    const i = (n.get(v.label) ?? 0) + 1
    n.set(v.label, i)
    v.label = `${v.label} (${i})`
  }
}

/** The versions of a film (the title first, then by date added); [] when it has only one file. */
export async function versionsOf(titleId: string): Promise<FilmVersion[]> {
  const { rows } = await query<{ id: string; file_path: string; file_size: string | null; version_of: string | null }>(
    `SELECT id, file_path, file_size, version_of FROM media_items
      WHERE id = $1 OR version_of = $1 ORDER BY (version_of IS NULL) DESC, created_at, id`, [titleId])
  if (rows.length < 2) return []
  const versions = await Promise.all(rows.map(describeFilm))
  distinctLabels(versions)
  return versions
}

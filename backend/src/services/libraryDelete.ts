import fs from 'fs/promises'
import path from 'path'
import { query } from '../config/database'
import { AppError, NotFoundError } from '../utils/errors'
import { libraryRoots, strictlyInside } from '../utils/fsErrors'
import { LANG_FOLDER } from '../utils/libraryFolders'
import { logger } from '../utils/logger'
import { FilesService, assertNotProtected } from './files'
import { forgetIndex } from './keyframes'
import { listJobs, stopJob } from './transcode'
import { deleteDownload } from './downloads'
import { handOverVersions } from './filmVersions'
import { handOverEpisodes } from './episodeVersions'

/*
 * « Supprimer de la bibliothèque » removes the title everywhere: its files on the disk
 * (so a scan never brings it back), its row (episodes, chapters, « Reprendre »; what each account
 * had seen of it is kept aside: seenMemory.ts), the downloads that made it (stopped if running),
 * its follow (so new episodes are not downloaded again), the conversions being played
 * and the keyframe indexes. Deleting library files in the file manager also removes
 * what pointed to them (forgetPaths). A film with several versions goes with all of them; « Supprimer
 * cette version » (`only`) deletes one file and the film stays with the others.
 */

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.avi', '.mov', '.webm', '.m4v', '.flv', '.ts', '.wmv'])

const inside = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep)

/** Category folders (films, series…) and library roots: never deleted themselves. */
function categoryFolders(): string[] {
  const env = ['FILMS_PATH', 'SERIES_PATH', 'ANIMES_PATH', 'MANGA_PATH', 'YOUTUBE_PATH']
    .map((k) => process.env[k]).filter((v): v is string => !!v).map((v) => path.resolve(v))
  return [...new Set([...libraryRoots(), ...env])]
}

const isVideo = (n: string) => !n.startsWith('.') && VIDEO_EXTS.has(path.extname(n).toLowerCase())

/**
 * True when `dir` holds this video and no other one but those given (the versions of the same film
 * deleted with it), not even in a sub-folder: a collection is never deleted whole.
 */
async function onlyVideoOf(dir: string, video: string, alongside: string[] = []): Promise<boolean> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null)
  if (!entries) return false
  const videos = entries.filter((e) => e.isFile() && isVideo(e.name)).map((e) => e.name)
  if (!videos.includes(video) || videos.some((v) => v !== video && !alongside.includes(v))) return false
  for (const sub of entries.filter((e) => e.isDirectory())) {
    const inner = await fs.readdir(path.join(dir, sub.name), { recursive: true }).catch(() => [] as string[])
    if (inner.some((n) => isVideo(path.basename(String(n))))) return false
  }
  return true
}

/** The files / folders that hold a title, all inside the library (`versions`: the other files of the film deleted with it). */
export async function mediaPaths(row: { type: string; file_path: string }, versions: string[] = []): Promise<string[]> {
  const target = path.resolve(row.file_path)
  if (!['film', 'youtube'].includes(row.type)) return [target]       // series, animes, mangas: their folder

  // A film alone in its own folder (« Film (2024)/film.mkv »): the whole folder
  const dir = path.dirname(target)
  const categories = categoryFolders()
  if (!categories.includes(dir) && !LANG_FOLDER.test(path.basename(dir)) && strictlyInside(libraryRoots(), dir)) {
    const alongside = versions.filter((v) => path.dirname(path.resolve(v)) === dir).map((v) => path.basename(v))
    if (await onlyVideoOf(dir, path.basename(target), alongside)) return [dir]
  }
  return withCompanions(target)
}

/** A video and what goes with it: same name (« Film.srt », « Film.fr.srt », « Film.info.json »,
 *  « Film.jpg »…) and the hint left by the download (« .Film.mkv.nexus.json »), never another video */
async function withCompanions(target: string): Promise<string[]> {
  const dir = path.dirname(target)
  const base = path.basename(target)
  const stem = base.slice(0, base.length - path.extname(base).length)
  const names = await fs.readdir(dir).catch(() => [] as string[])
  const extra = names.filter((n) => n !== base && (n.startsWith(`${stem}.`) || n === `.${base}.nexus.json`))
    // never another video (« Film.part2.mkv » is another file)
    .filter((n) => !isVideo(n))
  return [target, ...extra.map((n) => path.join(dir, n))]
}

function checkPath(p: string) {
  assertNotProtected(p)
  if (categoryFolders().includes(p) || !strictlyInside(libraryRoots(), p)) {
    throw new AppError(`« ${p} » n'est pas dans la bibliothèque : rien n'a été supprimé`, 403)
  }
}

/**
 * Everything that pointed to these deleted paths: library rows (titles, episodes,
 * chapters), downloads and their follows, conversions being played.
 * Returns what was removed.
 */
export async function forgetPaths(paths: string[]): Promise<{ media: number; downloads: number; follows: number }> {
  const list = [...new Set(paths.map((p) => path.resolve(p)))]
  if (!list.length) return { media: 0, downloads: 0, follows: 0 }
  // starts_with, never LIKE: « _ » and « % » are ordinary letters of a folder's name (with LIKE,
  // « Labo_Serie » also took « Labo Serie » and « Labo-Serie », their episodes and their progress)
  const under = (col: string) => `EXISTS (SELECT 1 FROM unnest($1::text[]) d WHERE ${col} = d OR starts_with(${col}, d || '/'))`

  for (const job of listJobs()) if (list.some((p) => inside(path.resolve(job.filePath), p))) stopJob(job.id, 'file deleted')

  const dl = await query<{ id: string; source_id: string }>(
    `SELECT id, source_id FROM downloads WHERE EXISTS (
       SELECT 1 FROM jsonb_array_elements_text(COALESCE(progress->'files', '[]'::jsonb)) f WHERE ${under('f')})`, [list])
  for (const d of dl.rows) await deleteDownload(d.id).catch(() => {})
  // A film's version that stays becomes the title (with the users' progress) when the title's file goes
  const gone = await query<{ id: string }>(`SELECT id FROM media_items WHERE ${under('file_path')}`, [list])
  await handOverVersions(gone.rows.map((r) => r.id))
  // Follow of that title: else its next episodes would be downloaded again
  const sources = [...new Set(dl.rows.map((d) => d.source_id))]
  const fol = sources.length
    ? await query('DELETE FROM follows WHERE source_id = ANY($1::text[]) RETURNING id', [sources])
    : { rows: [] }

  // Same for an episode: deleting its VF keeps « vu » on its VOSTFR
  const goneEps = await query<{ id: string }>(`SELECT id FROM episodes WHERE ${under('file_path')}`, [list])
  await handOverEpisodes(goneEps.rows.map((r) => r.id))
  await query(`DELETE FROM episodes WHERE ${under('file_path')}`, [list])
  await query(`DELETE FROM chapters WHERE ${under('folder_path')}`, [list])
  const media = await query(`DELETE FROM media_items WHERE ${under('file_path')} RETURNING id`, [list])
  return { media: media.rows.length, downloads: dl.rows.length, follows: fol.rows.length }
}

export interface DeleteResult {
  files: string[]
  media: number
  downloads: number
  follows: number
}

/**
 * Deletes a title of the library everywhere. Files first: when one cannot be deleted
 * (owned by root…) nothing else is touched and the error says so (code NEEDS_PASSWORD
 * with `paths`: the UI forces it with the sudo password, then asks again).
 */
export async function deleteMediaEverywhere(id: string, only = false): Promise<DeleteResult> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundError('Titre')
  type Row = { id: string; type: string; file_path: string; version_of: string | null }
  const { rows } = await query<Row>('SELECT id, type, file_path, version_of FROM media_items WHERE id = $1', [id])
  const row = rows[0]
  if (!row) throw new NotFoundError('Titre')
  // A film: all its versions (one alone with `only`)
  const group = only ? [row] : (await query<Row>(
    'SELECT id, type, file_path, version_of FROM media_items WHERE id = $1 OR version_of = $1', [row.version_of ?? row.id])).rows
  const files = group.map((r) => r.file_path)

  const all = (await Promise.all(group.map((r) => mediaPaths(r, files)))).flat()
  // A folder and what it holds: the folder alone
  const paths = [...new Set(all)].filter((p, _, list) => !list.some((q) => q !== p && inside(p, q)))
  for (const p of paths) checkPath(p)

  // Keyframe indexes are named after each file's size and date: read them before deleting
  const eps = await query<{ file_path: string }>('SELECT file_path FROM episodes WHERE media_item_id = ANY($1::uuid[])', [group.map((r) => r.id)])
  await Promise.all([...files, ...eps.rows.map((e) => e.file_path)].map((f) => forgetIndex(f)))

  const present: string[] = []
  for (const p of paths) if (await fs.lstat(p).then(() => true, () => false)) present.push(p)
  const { failed } = await FilesService.deleteMany(present)
  if (failed.length) {
    const e = new AppError(failed[0].error, 403, true, failed.every((f) => f.code === 'NEEDS_PASSWORD') ? 'NEEDS_PASSWORD' : undefined)
    ;(e as AppError & { details?: unknown }).details = { paths: failed.map((f) => f.path) }
    throw e
  }

  // The rows themselves even if their path was elsewhere, plus everything under the deleted paths
  const ids = group.map((r) => r.id)
  await handOverVersions(ids)
  const forgotten = await forgetPaths([...paths, ...files])
  await query('DELETE FROM media_items WHERE id = ANY($1::uuid[])', [ids])
  logger.info(`Library: « ${row.file_path} »${group.length > 1 ? ` and its ${group.length - 1} other version(s)` : ''}` +
    `${only ? ' (this version only)' : ''} deleted everywhere (${present.length} path(s), ` +
    `${forgotten.downloads} download(s), ${forgotten.follows} follow(s))`)
  return { files: present, media: Math.max(group.length, forgotten.media), downloads: forgotten.downloads, follows: forgotten.follows }
}

/** Files first, as for a title: one Nexus may not delete stops everything (NEEDS_PASSWORD with `paths`) */
async function deleteFiles(paths: string[]): Promise<string[]> {
  for (const p of paths) checkPath(p)
  const present: string[] = []
  for (const p of paths) if (await fs.lstat(p).then(() => true, () => false)) present.push(p)
  const { failed } = await FilesService.deleteMany(present)
  if (failed.length) {
    const e = new AppError(failed[0].error, 403, true, failed.every((f) => f.code === 'NEEDS_PASSWORD') ? 'NEEDS_PASSWORD' : undefined)
    ;(e as AppError & { details?: unknown }).details = { paths: failed.map((f) => f.path) }
    throw e
  }
  return present
}

function idList(ids: unknown): string[] {
  const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)) : []
  if (!list.length || list.length > 2000) throw new AppError('Aucun élément choisi', 400)
  return [...new Set(list)]
}

const stopPlaying = (files: string[]) => {
  for (const job of listJobs()) if (files.some((p) => inside(path.resolve(job.filePath), p))) stopJob(job.id, 'file deleted')
}

/**
 * « Supprimer » on episodes of a series / anime (admins): each episode with all its versions (VF, VOSTFR…),
 * its files and their subtitles on the disk, and its row (« vu » kept aside: seenMemory.ts). The show, its other
 * episodes, its downloads and its follow stay (a follow knows what the site had: a deleted episode is not fetched again).
 */
export async function deleteEpisodes(mediaId: string, ids: unknown): Promise<{ files: string[]; episodes: number }> {
  if (!/^[0-9a-f-]{36}$/i.test(mediaId)) throw new NotFoundError('Titre')
  const wanted = idList(ids)
  const { rows } = await query<{ id: string; file_path: string }>(
    `WITH picked AS (SELECT COALESCE(version_of, id) AS ep FROM episodes WHERE media_item_id = $1 AND id = ANY($2::uuid[]))
     SELECT id, file_path FROM episodes WHERE media_item_id = $1 AND (id IN (SELECT ep FROM picked) OR version_of IN (SELECT ep FROM picked))`,
    [mediaId, wanted])
  if (!rows.length) throw new NotFoundError('Épisode')
  const videos = rows.map((r) => path.resolve(r.file_path))
  const paths = [...new Set((await Promise.all(videos.map(withCompanions))).flat())]
  await Promise.all(videos.map((f) => forgetIndex(f)))
  stopPlaying(videos)
  const files = await deleteFiles(paths)
  await query('DELETE FROM episodes WHERE id = ANY($1::uuid[])', [rows.map((r) => r.id)])
  logger.info(`Library: ${rows.length} episode file(s) of ${mediaId} deleted (${files.length} path(s))`)
  return { files, episodes: rows.length }
}

/**
 * « Supprimer » on chapters of a manga (admins): each chapter of the version chosen (its .pdf / .cbz or its
 * folder of pages) and its row (« lu » kept aside: seenMemory.ts). The manga, its other chapters and versions stay.
 */
export async function deleteChapters(mediaId: string, ids: unknown): Promise<{ files: string[]; chapters: number }> {
  if (!/^[0-9a-f-]{36}$/i.test(mediaId)) throw new NotFoundError('Titre')
  const wanted = idList(ids)
  const { rows } = await query<{ id: string; folder_path: string }>(
    'SELECT id, folder_path FROM chapters WHERE media_item_id = $1 AND id = ANY($2::uuid[])', [mediaId, wanted])
  if (!rows.length) throw new NotFoundError('Chapitre')
  const paths = [...new Set(rows.map((r) => path.resolve(r.folder_path)))]
  const files = await deleteFiles(paths)
  await query('DELETE FROM chapters WHERE id = ANY($1::uuid[])', [rows.map((r) => r.id)])
  logger.info(`Library: ${rows.length} chapter(s) of ${mediaId} deleted (${files.length} path(s))`)
  return { files, chapters: rows.length }
}

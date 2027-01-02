import path from 'path'
import { query } from '../config/database'
import { LANG_FOLDER } from '../utils/libraryFolders'
import { describeEpisodeVersion } from './episodeVersions'
import { describeFilm, languagesInName, languagesOf } from './filmVersions'
import { probe } from './transcode'
import type { DownloadRow } from './downloads'

/*
 * The files the downloads made, and the library's: where a file is since it was renamed for Jellyfin,
 * which download a library file came from, which file a better picture takes the place of (« Remplacer »).
 */

/** Where a downloaded file is now, after the renames for Jellyfin (media_renames) */
export async function renamedTo(file: string): Promise<string> {
  let p = file
  for (let i = 0; i < 5; i++) {
    const { rows } = await query<{ from_path: string; to_path: string }>(
      `SELECT from_path, to_path FROM media_renames WHERE undone_at IS NULL AND ($1 = from_path OR left($1, length(from_path) + 1) = from_path || '/')
        ORDER BY created_at DESC, seq DESC LIMIT 1`, [p]).catch(() => ({ rows: [] as { from_path: string; to_path: string }[] }))
    if (!rows[0]) return p
    p = rows[0].to_path + p.slice(rows[0].from_path.length)
  }
  return p
}

/** What a file's download says of it: its language (« VF », « VOSTFR », « MULTi »…) and the account that asked. */
export interface Origin { lang: string | null; by: string | null }

/**
 * The download each file of a library title came from — the first that wrote it — known by the names the
 * file had before it was renamed for Jellyfin. Its download left the queue: the language folder it was in
 * (« VF/Saison_1/E01.mp4 »), if any. Nothing for a file put there by hand.
 * `media`: the title, a film's versions with it (each was renamed under its own id).
 */
export async function originsOf(media: string | string[], files: string[]): Promise<Map<string, Origin>> {
  const out = new Map<string, Origin>()
  if (!files.length) return out
  const { rows: renames } = await query<{ from_path: string; to_path: string }>(
    'SELECT from_path, to_path FROM media_renames WHERE media_item_id = ANY($1::uuid[]) AND undone_at IS NULL', [[media].flat()])
  const before = new Map<string, string[]>()
  for (const r of renames) before.set(r.to_path, [...(before.get(r.to_path) ?? []), r.from_path])
  const now = new Map<string, string>()     // each name a file had → the file
  for (const file of files) {
    const names = [file]
    for (let i = 0; i < names.length && names.length < 50; i++) {
      // It was moved itself, or a folder holding it was
      for (let dir = names[i]; dir.length > 1; dir = path.dirname(dir)) {
        for (const from of before.get(dir) ?? []) {
          const name = from + names[i].slice(dir.length)
          if (!names.includes(name)) names.push(name)
        }
      }
    }
    for (const name of names) if (!now.has(name)) now.set(name, file)
  }
  const { rows } = await query<{ path: string; lang: string | null; by: string | null }>(
    `SELECT f.path, COALESCE(d.options->>'lang', d.options->'version'->>'language') AS lang, d.created_by AS by
       FROM downloads d, jsonb_array_elements_text(COALESCE(d.progress->'files', '[]'::jsonb)) AS f(path)
      WHERE f.path = ANY($1::text[]) ORDER BY d.created_at`, [[...now.keys()]])
  for (const r of rows) {
    const file = now.get(r.path)!
    if (!out.has(file)) out.set(file, { lang: languagesInName(r.lang ?? ''), by: r.by })
  }
  for (const [name, file] of now) {
    if (out.get(file)?.lang) continue
    const lang = languagesInName(path.dirname(name).split(path.sep).filter((d) => LANG_FOLDER.test(d)).at(-1) ?? path.basename(name))
    if (lang) out.set(file, { lang, by: out.get(file)?.by ?? null })
  }
  return out
}

// ─── « Remplacer » ─────────────────────────────────────────────────────────

/** A file of the library that may be the one asked: the episode's number (« film »), its languages (null: not known) */
interface Candidate { key: string; path: string; lang: string | null; height?: number | null }

/** What the library has of it: the files, the titles they belong to (a film's versions are titles of their own) */
interface There { media: string[]; files: Candidate[] }

async function episodeFiles(row: Job): Promise<There | null> {
  const numbers = (row.selection.episodes ?? []).filter(Number.isInteger)
  if (!row.options.folder || !row.dest_path || !numbers.length) return null
  const show = await renamedTo(path.join(row.dest_path, row.options.folder))
  const { rows } = await query<{ media: string; n: number; id: string; file_path: string; file_size: string | null; duration: number | null; version_of: string | null }>(
    `SELECT m.id AS media, e.episode_number AS n, e.id, e.file_path, e.file_size, e.duration, e.version_of
       FROM media_items m JOIN episodes e ON e.media_item_id = m.id
      WHERE m.file_path = $1 AND COALESCE(e.season, 1) = $2 AND e.episode_number = ANY($3::int[])
      ORDER BY e.episode_number, (e.version_of IS NULL) DESC, e.created_at`, [show, Number(row.options.season), numbers])
  if (!rows.length) return null
  return { media: [rows[0].media], files: rows.map((r) => ({ key: String(r.n), path: r.file_path, lang: describeEpisodeVersion(r, show).languages })) }
}

async function filmFiles(row: Job): Promise<There | null> {
  const { rows } = await query<{ id: string; file_path: string; file_size: string | null; version_of: string | null }>(
    `SELECT id, file_path, file_size, version_of FROM media_items WHERE type = 'film' AND tmdb_id = $1
      ORDER BY (version_of IS NULL) DESC, created_at`, [Number(row.source_id.split(':')[2])])
  if (!rows.length) return null
  // From the film's page: that very file, as long as it is there
  const asked = rows.filter((r) => r.id === row.options.film)
  const versions = await Promise.all((asked.length ? asked : rows).map(describeFilm))
  // Two files in the same language: the best picture is the one to beat
  const files = versions.map((v) => ({ key: 'film', path: v.filePath, lang: v.languages, height: v.height }))
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0))
  return { media: rows.map((r) => r.id), files }
}

type Job = Pick<DownloadRow, 'kind' | 'source_id' | 'dest_path' | 'options' | 'selection'>

export interface ToReplace {
  /** Episode number (« film ») → the library's file, in the language asked */
  files: Record<string, string>
  /** Those there whose file did not come from the account's own downloads */
  foreign: string[]
}

/**
 * What a movix job asked with « Remplacer » takes the place of: for each episode (or the film) in the library,
 * its file in the language asked — told by its name and folders, else by the download it came from, else by its
 * sound; one that says nothing counts, one in another language never does (the episode then goes beside it, as
 * usual). The script puts a better picture under the same path, once complete: what was seen of the title stays.
 * `account`: only the files its own downloads made (a « user » account); null: any (an admin).
 */
export async function filesToReplace(row: Job, account: string | null): Promise<ToReplace> {
  const out: ToReplace = { files: {}, foreign: [] }
  const found = row.kind === 'film' ? await filmFiles(row) : await episodeFiles(row)
  if (!found || !row.dest_path) return out
  const root = path.resolve(row.dest_path) + path.sep
  const inside = found.files.filter((f) => path.resolve(f.path).startsWith(root))
  const origins = await originsOf(found.media, inside.filter((f) => account || !f.lang).map((f) => f.path))
  const byKey = new Map<string, Candidate[]>()
  for (const f of inside) {
    const lang = f.lang ?? origins.get(f.path)?.lang ?? null
    byKey.set(f.key, [...(byKey.get(f.key) ?? []), { ...f, lang: lang === 'VO' ? 'VOSTFR' : lang }])
  }
  for (const [key, list] of byKey) {
    const french = row.options.lang === 'VF'
    let file = list.find((f) => f.lang === row.options.lang) ?? list.find((f) => f.lang === 'MULTi')
    for (const f of file ? [] : list.filter((x) => !x.lang)) {
      const heard = languagesOf(await probe(f.path).catch(() => null), false, null, '')
      if (!heard || heard === 'MULTi' || (heard === 'VF') === french) { file = f; break }
    }
    if (!file) continue
    if (account && origins.get(file.path)?.by !== account) out.foreign.push(key)
    else out.files[key] = file.path
  }
  return out
}

/** Whether a film's page has « Remplacer »: a film TMDB knows (movix has it by that), for an admin or the account that downloaded a file of it. */
export async function canReplaceFilm(film: { id: string; tmdbId: number | null }, user: { userId: string; role: string }): Promise<boolean> {
  if (!film.tmdbId) return false
  if (user.role === 'admin') return true
  const { rows } = await query<{ id: string; file_path: string }>('SELECT id, file_path FROM media_items WHERE id = $1 OR version_of = $1', [film.id])
  const origins = await originsOf(rows.map((r) => r.id), rows.map((r) => r.file_path))
  return [...origins.values()].some((o) => o.by === user.userId)
}

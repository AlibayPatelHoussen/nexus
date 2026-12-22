import path from 'path'
import { query } from '../config/database'
import { AppError, NotFoundError, ValidationError } from '../utils/errors'
import { derivedManga, getMangaDex, mangaFields, parseFilename, searchMangaDexAll, type MangaDexResult } from './scanner'
import { signedImage } from './images'
import { scanMangaHint } from './scanManga'

/*
 * « Pas le bon titre ? » (admins, a manga's page): the automatic MangaDex match can be wrong (« Boruto »
 * gave « Kawaki's Childhood (Fan colored) »). The server searches MangaDex, the admin picks the right
 * work; title, cover, synopsis, genres follow, and the scanner never looks that manga up again
 * (media_items.match_manual). Chapters, reading progress and « Ma liste » stay.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface MangaRow { id: string; type: string; file_path: string; mangadex_id: string | null; match_manual: boolean }

async function mangaRow(mediaId: string): Promise<MangaRow> {
  if (!UUID.test(mediaId)) throw new NotFoundError('Media')
  const { rows } = await query<MangaRow>('SELECT id, type, file_path, mangadex_id, match_manual FROM media_items WHERE id = $1', [mediaId])
  if (!rows[0]) throw new NotFoundError('Media')
  if (rows[0].type !== 'manga' && rows[0].type !== 'webtoon') throw new ValidationError('Seuls les mangas se corrigent ici')
  return rows[0]
}

const folderTitle = (row: MangaRow) => parseFilename(path.basename(row.file_path)).title

export interface MangaCandidate {
  mangadexId: string
  title:      string
  /** Another name (English / romanized), when it says more */
  altTitle:   string | null
  year:       number | null
  status:     string | null
  lastChapter: string | null
  cover:      string | null
  /** Fan-coloured version, doujinshi, one-shot, anthology */
  derived:    boolean
  current:    boolean
}

function candidate(m: MangaDexResult, current: string | null): MangaCandidate {
  const a = m.attributes ?? {}
  const title = a.title?.fr || a.altTitles?.find((t) => t.fr)?.fr || a.title?.en || a.title?.['ja-ro'] || Object.values(a.title ?? {})[0] || '?'
  const others = [a.title?.en, a.title?.['ja-ro'], ...(a.altTitles ?? []).map((t) => t.en)].filter((t): t is string => !!t && t !== title)
  return {
    mangadexId: m.id ?? '', title, altTitle: others[0] ?? null,
    year: typeof a.year === 'number' ? a.year : null, status: a.status ?? null, lastChapter: a.lastChapter || null,
    cover: signedImage(m.coverUrl), derived: derivedManga(m), current: !!m.id && m.id === current,
  }
}

/** MangaDex's works for a manga folder (or the words typed), the one in use marked */
export async function mangaCandidates(mediaId: string, q?: unknown) {
  const row = await mangaRow(mediaId)
  const folder = folderTitle(row)
  const text = typeof q === 'string' && q.trim() ? q.trim().slice(0, 200) : folder
  let results: MangaDexResult[]
  try { results = await searchMangaDexAll(text) } catch { throw new AppError('MangaDex ne répond pas : réessaie dans un moment', 502) }
  return {
    query: text, folder, manual: row.match_manual,
    results: results.filter((m) => m.id).map((m) => candidate(m, row.mangadex_id)),
  }
}

/** The work chosen: its title, cover, synopsis, genres; kept by every later scan */
export async function setMangaMatch(mediaId: string, mangadexId: unknown) {
  const row = await mangaRow(mediaId)
  if (typeof mangadexId !== 'string' || !UUID.test(mangadexId)) throw new ValidationError('Œuvre invalide')
  let mdx: MangaDexResult | null
  try { mdx = await getMangaDex(mangadexId) } catch { throw new AppError('MangaDex ne répond pas : réessaie dans un moment', 502) }
  if (!mdx) throw new NotFoundError('MangaDex work')
  const f = await mangaFields(mdx, folderTitle(row), await scanMangaHint(row.file_path))
  await query(
    `UPDATE media_items SET title = $2, original_title = $3, overview = COALESCE($4, overview), poster_path = $5,
       genres = $6, status = COALESCE($7, status), mangadex_id = $8, origin = COALESCE($9, origin), webtoon = $10,
       match_manual = TRUE
     WHERE id = $1`,
    [row.id, f.title, f.originalTitle, f.overview, f.poster, f.genres, f.status, f.mangadexId, f.origin, f.webtoon])
  return { title: f.title, mangadexId: f.mangadexId }
}

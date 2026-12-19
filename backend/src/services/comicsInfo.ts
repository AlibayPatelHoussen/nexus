import { query } from '../config/database'
import { logger } from '../utils/logger'
import { comicsHint, type ComicsHint } from './comics'
import { tagFr } from './frenchMeta'
import { GcdStop, gcdByIsbn, gcdBySeries, type GcdInfo } from './gcd'
import { BooksStop, bookByIsbn } from './googleBooks'

/**
 * What comics-tracker does not tell about a comic of the library, looked up once per title in the background,
 * without any key:
 * - its synopsis in French, from Google Books by its French albums' ISBNs (fast);
 * - its genres (and an English synopsis when Google Books had none) from the Grand Comics Database, by its
 *   first album's ISBN, else the original series' first issue (slow: 30 requests an hour).
 * After each scan of the scans library and daily; one run at a time. A title nothing was found for is asked
 * again a month later (both grow every day).
 */

const RETRY_DAYS = 30

const GENRES_FR: Record<string, string> = {
  superhero: 'Super-héros', 'super-hero': 'Super-héros', superheroes: 'Super-héros', 'science fiction': 'Science-fiction',
  'science-fiction': 'Science-fiction', horror: 'Horreur', 'horror-suspense': 'Horreur', fantasy: 'Fantasy', crime: 'Policier',
  'crime & mystery': 'Policier', 'mystery & detective': 'Policier', 'detective-mystery': 'Policier', mystery: 'Mystère',
  romance: 'Romance', humor: 'Humour', humorous: 'Humour', satire: 'Satire', parody: 'Parodie', western: 'Western', war: 'Guerre',
  sport: 'Sport', sports: 'Sport', teen: 'Ado', spy: 'Espionnage', espionage: 'Espionnage', historical: 'Historique',
  history: 'Historique', 'historical fiction': 'Historique', 'martial arts': 'Arts martiaux', military: 'Militaire',
  adult: 'Adulte', erotica: 'Adulte', 'non-fiction': 'Documentaire', nonfiction: 'Documentaire', documentary: 'Documentaire',
  political: 'Politique', supernatural: 'Surnaturel', thriller: 'Thriller', drama: 'Drame', domestic: 'Drame',
  adventure: 'Aventure', 'action & adventure': 'Aventure', jungle: 'Aventure', 'slice of life': 'Tranche de vie',
  biography: 'Biographie', 'biography & memoir': 'Biographie', 'funny animal': 'Animaux', 'anthropomorphic-funny animals': 'Animaux',
  animal: 'Animaux', animals: 'Animaux', pulp: 'Pulp', 'post-apocalyptic': 'Post-apocalyptique', dystopian: 'Post-apocalyptique',
  medical: 'Médical', religious: 'Religion', children: 'Jeunesse', 'juvenile fiction': 'Jeunesse', manga: 'Manga',
}
/** Words that say nothing about the comic (Google Books' « Comics & Graphic Novels / General ») */
const NOT_GENRES = new Set(['general', 'comics & graphic novels', 'fiction', 'young adult fiction', 'literary', 'other', 'unknown'])

export function genreFr(g: string): string | null {
  const k = g.trim().toLowerCase()
  if (!k || NOT_GENRES.has(k)) return null
  return GENRES_FR[k] ?? tagFr(g.trim())
}

/** « Comics & Graphic Novels / Superheroes », « superhero; science fiction » → « Super-héros », « Science-fiction » */
export function genresFr(values: string[]): string[] {
  const out = values.flatMap((c) => c.split(/[/;]/)).map(genreFr).filter((g): g is string => !!g)
  return [...new Set(out)].slice(0, 6)
}

/** A synopsis without the markup some of them keep */
export const plainText = (t: string | null | undefined) =>
  (t ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>\s*<p[^>]*>/gi, '\n\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 5000) || null

const unchecked = (col: 'books_checked_at' | 'gcd_checked_at') => `(${col} IS NULL OR ${col} < NOW() - INTERVAL '${RETRY_DAYS} days')`
/** Google Books for a title without synopsis; the GCD for a title still missing its synopsis or its genres */
const BOOKS_DUE = `NULLIF(overview, '') IS NULL AND ${unchecked('books_checked_at')}`
const GCD_DUE = `(NULLIF(overview, '') IS NULL OR cardinality(genres) = 0) AND ${unchecked('gcd_checked_at')}`

/** The synopsis (when it has none) and genres (when it has none) found for a title; true when something was new */
async function complete(id: string, col: 'books_checked_at' | 'gcd_checked_at', synopsis: string | null, genres: string[]): Promise<boolean> {
  const r = await query(
    `UPDATE media_items SET ${col} = NOW(),
       overview = COALESCE(NULLIF(overview, ''), $2),
       genres = CASE WHEN cardinality(genres) = 0 THEN $3::text[] ELSE genres END
     WHERE id = $1 AND (NULLIF(overview, '') IS NULL AND $2::text IS NOT NULL OR cardinality(genres) = 0 AND cardinality($3::text[]) > 0)`,
    [id, plainText(synopsis), genres])
  if (!r.rowCount) await query(`UPDATE media_items SET ${col} = NOW() WHERE id = $1`, [id])
  return !!r.rowCount
}

async function dueRows(where: string) {
  return (await query<{ id: string; title: string; file_path: string }>(
    `SELECT id, title, file_path FROM media_items
      WHERE type IN ('manga', 'webtoon') AND origin = 'comics' AND ${where}
      ORDER BY created_at DESC LIMIT 200`)).rows
}

/** Google Books: the first of its albums with a synopsis */
async function fromBooks(hint: ComicsHint | null): Promise<{ synopsis: string | null; genres: string[] }> {
  let categories: string[] = []
  for (const isbn of hint?.isbn ?? []) {
    const b = await bookByIsbn(isbn)
    if (b && !categories.length) categories = b.categories
    if (b?.description) return { synopsis: b.description, genres: genresFr(b.categories.length ? b.categories : categories) }
  }
  return { synopsis: null, genres: genresFr(categories) }
}

/** The GCD: its first album, else (no ISBN, or not in the GCD) its original series' first issue */
async function fromGcd(hint: ComicsHint | null): Promise<GcdInfo | null> {
  const isbn = hint?.isbn[0]
  const byIsbn = isbn ? await gcdByIsbn(isbn) : null
  if (byIsbn && (byIsbn.genres.length || byIsbn.synopsis)) return byIsbn
  const vo = hint?.vo[0]
  return vo ? await gcdBySeries(vo.name, vo.year) : byIsbn
}

let running: Promise<number> | null = null
let again = false

/** Returns how many titles got something new */
export function enrichComics(): Promise<number> {
  if (running) { again = true; return running }
  running = (async () => {
    let completed = 0
    let books = true
    let gcd = true
    do {
      again = false
      // Google Books first, for every title (one request a second), then the GCD (one every two minutes)
      for (const row of books ? await dueRows(BOOKS_DUE) : []) {
        try {
          const b = await fromBooks(await comicsHint(row.file_path))
          if (await complete(row.id, 'books_checked_at', b.synopsis, b.genres)) completed++
        } catch (err) {
          if (err instanceof BooksStop) { logger.warn(`Google Books: ${err.message}`); books = false; break }
          logger.warn(`Google Books ${row.title}: ${(err as Error).message}`)
        }
      }
      for (const row of gcd ? await dueRows(GCD_DUE) : []) {
        try {
          const g = await fromGcd(await comicsHint(row.file_path))
          if (await complete(row.id, 'gcd_checked_at', g?.synopsis ?? null, genresFr(g?.genres ?? []))) completed++
        } catch (err) {
          if (err instanceof GcdStop) { logger.warn(`GCD: ${err.message}`); gcd = false; break }
          logger.warn(`GCD ${row.title}: ${(err as Error).message}`)
        }
      }
    } while (again && (books || gcd))
    if (completed) logger.info(`Comics: ${completed} title(s) completed (synopsis, genres)`)
    return completed
  })().finally(() => { running = null })
  return running
}

/** In the background (after a scan of the scans library): never in tests, nor with COMICS_INFO=off */
export function enrichComicsSoon() {
  if (process.env.COMICS_INFO === 'off' || process.env.NODE_ENV === 'test') return
  void enrichComics().catch((err: Error) => logger.warn(`Comics: ${err.message}`))
}

let timer: NodeJS.Timeout | null = null
/** Daily, plus a first run a few minutes after start */
export function startComicsInfoSync() {
  if (timer || process.env.COMICS_INFO === 'off' || process.env.NODE_ENV === 'test') return
  const run = enrichComicsSoon
  timer = setInterval(run, 24 * 3600_000)
  timer.unref()
  setTimeout(run, 4 * 60_000).unref()
}

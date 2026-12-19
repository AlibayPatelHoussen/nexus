import fs from 'fs'
import path from 'path'
import axios, { type AxiosRequestConfig } from 'axios'
import { query } from '../../src/config/database'
import { enrichComics } from '../../src/services/comicsInfo'
import { resetGcdPace } from '../../src/services/gcd'
import { resetBooksPace } from '../../src/services/googleBooks'
import { MediaScanner } from '../../src/services/scanner'

// Comics downloaded from comics-tracker: the library shows them as their folder says (.nexus.json, written by
// comicstracker.py), never looked up on MangaDex; their synopsis comes from Google Books (by ISBN), their
// genres from the Grand Comics Database (by ISBN, else the original series' first issue). No key for either.
const ROOT = path.join(process.env.MEDIA_ROOT!, 'comics')
const SCANS = path.join(ROOT, 'scans')
const asked: string[] = []
let gcdLimited = false

const comic = (folder: string, comics: Record<string, unknown>, albums: string[]) => {
  const dir = path.join(SCANS, folder)
  fs.mkdirSync(path.join(dir, 'VF'), { recursive: true })
  for (const a of albums) fs.writeFileSync(path.join(dir, 'VF', `${a}.cbz`), 'PK')
  fs.writeFileSync(path.join(dir, '.nexus.json'), JSON.stringify({ comics: { site: 'https://comics-tracker.net', ...comics } }))
}
const row = async (folder: string) => (await query<{
  title: string; origin: string; poster_path: string | null; year: number | null; overview: string | null; genres: string[]
  mangadex_id: string | null; books_checked_at: Date | null; gcd_checked_at: Date | null
}>(
  'SELECT title, origin, poster_path, year, overview, genres, mangadex_id, books_checked_at, gcd_checked_at FROM media_items WHERE file_path = $1',
  [path.join(SCANS, folder)])).rows[0]

const volume = (isbn: string, extra: Record<string, unknown> = {}) =>
  ({ volumeInfo: { industryIdentifiers: [{ type: 'ISBN_13', identifier: isbn }], language: 'fr', ...extra } })

beforeAll(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  comic('Bone (1995)', { id: 'comics:manga:bone_1995~t', title: 'Bone (1995)', year: 1995, isbn: ['9782840550631', '9782840550945'],
    poster: 'https://comics-tracker.net/api/image-proxy/image/images/bone1.webp?w=600', vo: [{ name: 'Bone', year: 1991 }] },
  ['Tome 1', 'Tome 2', 'Tome 10'])
  comic('Batman Ego', { id: 'comics:manga:batman_ego', title: 'Batman: Ego', isbn: ['9791026821564'] }, ['One-shot'])
  comic('Absolute Flash (Scantrad)', { id: 'comics:manga:absolute_flash_2026~s', title: 'Absolute Flash (Scantrad)',
    vo: [{ name: 'Absolute Flash', year: 2025 }] }, ['Numéro 1', 'Numéro 2'])
  comic('Inconnu', { id: 'comics:manga:inconnu', title: 'Inconnu', isbn: ['9782205012345'] }, ['One-shot'])
  process.env.MANGA_PATH = SCANS
  process.env.GOOGLE_BOOKS_API_URL = 'http://books.test'
  process.env.GOOGLE_BOOKS_MIN_INTERVAL_MS = '0'
  process.env.GCD_API_URL = 'http://gcd.test'
  process.env.GCD_MIN_INTERVAL_MS = '0'
  resetBooksPace()
  resetGcdPace()
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('AniList is not for comics'))
  jest.spyOn(axios, 'get').mockImplementation(async (url: string, opts?: AxiosRequestConfig) => {
    const p = (opts?.params ?? {}) as Record<string, string>
    asked.push(`${url}?${new URLSearchParams(p).toString()}`)
    if (url === 'http://books.test/volumes') {
      // Bone: tome 1 has no synopsis there, tome 2 has; Batman: Ego — another book only
      if (p.q === 'isbn:9782840550631') return { data: { items: [volume('9782840550631', { categories: ['Comics & Graphic Novels / Fantasy'] })] } }
      if (p.q === 'isbn:9782840550945') return { data: { items: [volume('9782840550945', { description: '<p>Les cousins Bone, chassés de Boneville…</p>' })] } }
      if (p.q === 'isbn:9791026821564') return { data: { items: [volume('9791026000000', { description: 'Un autre livre' })] } }
      return { data: { totalItems: 0 } }
    }
    if (url.startsWith('http://gcd.test/')) {
      if (gcdLimited) throw Object.assign(new Error('429'), { response: { status: 429, headers: {} } })
      const route = url.slice('http://gcd.test'.length)
      // Batman: Ego — by its barcode; the other album by its ISBN as printed (no barcode in the GCD)
      if (route === '/issues/' && p.barcode === '9791026821564') return { data: { results: [{ id: 50, variant_of: 49 }, { id: 49, variant_of: null }] } }
      if (route === '/issues/49/') return { data: { id: 49, stories: [{ type: { name: 'comic story' }, genre: 'superhero; crime', synopsis: '' }] } }
      if (route === '/series/' && p.name === 'Absolute Flash') {
        return { data: { results: [{ id: 6, name: 'Absolute Flash Annual', year_began: 2025 }, { id: 5, name: 'Absolute Flash', year_began: 2025 }] } }
      }
      if (route === '/issues/' && String(p.series) === '5' && p.number === '1') return { data: { results: [{ id: 900, variant_of: null }] } }
      if (route === '/issues/900/') {
        return { data: { id: 900, stories: [{ type: { name: 'cover' }, genre: 'superhero' },
          { type: { name: 'comic story' }, genre: 'superhero; science fiction', synopsis: 'Wally West gets his powers.' }] } }
      }
      return { data: { results: [] } }
    }
    throw new Error(`unexpected ${url}`)
  })
})
afterAll(async () => {
  jest.restoreAllMocks()
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
  fs.rmSync(ROOT, { recursive: true, force: true })
  for (const k of ['GOOGLE_BOOKS_API_URL', 'GOOGLE_BOOKS_MIN_INTERVAL_MS', 'GCD_API_URL', 'GCD_MIN_INTERVAL_MS']) delete process.env[k]
})

it('a comic is shown as its folder says: its title, cover, year, « Comics » pill, its albums by name — never MangaDex', async () => {
  await MediaScanner.scanManga()
  expect(await row('Bone (1995)')).toEqual(expect.objectContaining({
    title: 'Bone (1995)', origin: 'comics', year: 1995, mangadex_id: null,
    poster_path: 'https://comics-tracker.net/api/image-proxy/image/images/bone1.webp?w=600',
  }))
  const { rows } = await query<{ chapter_number: number; title: string | null }>(
    `SELECT chapter_number::int AS chapter_number, title FROM chapters WHERE media_item_id = (SELECT id FROM media_items WHERE file_path = $1)
      ORDER BY chapter_number`, [path.join(SCANS, 'Bone (1995)')])
  expect(rows).toEqual([{ chapter_number: 1, title: 'Tome 1' }, { chapter_number: 2, title: 'Tome 2' }, { chapter_number: 10, title: 'Tome 10' }])
  expect((await row('Batman Ego')).title).toBe('Batman: Ego')
  expect(asked.some((u) => /mangadex|\/manga\b/.test(u))).toBe(false)
})

it('Google Books gives the French synopsis by ISBN; the GCD the genres (by ISBN, else the original series)', async () => {
  await enrichComics()
  // Bone: tome 2's synopsis, Google Books' genre; the GCD is not asked (it has genres already)
  expect(await row('Bone (1995)')).toEqual(expect.objectContaining({ overview: 'Les cousins Bone, chassés de Boneville…', genres: ['Fantasy'] }))
  // Batman: Ego — Google Books has another book under that ISBN: not taken; the GCD has the album (hyphenated, first non-variant)
  expect(await row('Batman Ego')).toEqual(expect.objectContaining({ overview: null, genres: ['Super-héros', 'Policier'] }))
  // A scantrad title, no ISBN: the original series' first issue (same name only, its year)
  expect(await row('Absolute Flash (Scantrad)')).toEqual(expect.objectContaining({
    overview: 'Wally West gets his powers.', genres: ['Super-héros', 'Science-fiction'] }))
  // Found nowhere: checked, nothing changed
  const unknown = await row('Inconnu')
  expect(unknown).toEqual(expect.objectContaining({ overview: null, genres: [] }))
  expect(unknown.books_checked_at).not.toBeNull()
  expect(unknown.gcd_checked_at).not.toBeNull()
  const gcdIssues = asked.filter((u) => u.startsWith('http://gcd.test/issues/?') && /barcode=|isbn=/.test(u))
  expect(gcdIssues).toContain('http://gcd.test/issues/?barcode=9791026821564&page_size=5')
  expect(gcdIssues.filter((u) => u.includes('979-10-268'))).toEqual([])          // found by its barcode: no more asked
  expect(gcdIssues.filter((u) => u.includes('205'))).toEqual([
    'http://gcd.test/issues/?barcode=9782205012345&page_size=5',
    'http://gcd.test/issues/?isbn=978-2-205-01234-5&page_size=5', 'http://gcd.test/issues/?isbn=2-205-01234-7&page_size=5',
  ])
  expect(asked.some((u) => u.includes('gcd.test') && u.includes('84055'))).toBe(false)   // Bone: it has its synopsis and genres
})

it('each title is looked up once; a GCD refusal stops the run without marking the titles left', async () => {
  const n = asked.length
  expect(await enrichComics()).toBe(0)
  expect(asked.length).toBe(n)
  comic('Saga', { id: 'comics:manga:saga_2012~t', title: 'Saga (2012)', isbn: ['9782756099999'] }, ['Tome 1'])
  await MediaScanner.scanManga()
  gcdLimited = true
  await enrichComics()
  const saga = await row('Saga')
  expect(saga.books_checked_at).not.toBeNull()
  expect(saga.gcd_checked_at).toBeNull()        // asked again next time
  gcdLimited = false
})

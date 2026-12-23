import fs from 'fs'
import path from 'path'
import { query } from '../../src/config/database'

/*
 * Films and series found by their names, against a small TMDB that answers like the real one: the
 * titles holding every word asked, those of the year when it is given.
 */
jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }))
// eslint-disable-next-line @typescript-eslint/no-require-imports
const axios = require('axios').default as { get: jest.Mock; post: jest.Mock }

// (ids no other test uses: the versions of a film are grouped library-wide)
const N = 9_980_000
const FILMS: [number, string, string, number][] = [
  [N + 1, 'Blade Runner', 'Blade Runner', 1982], [N + 2, 'Blade Runner 2049', 'Blade Runner 2049', 2017], [N + 3, 'X-Men', 'X-Men', 2000],
  [N + 4, 'Les Chemins de la dignité', 'Men of Honor', 2000], [N + 5, 'Spider-Man : No Way Home', 'Spider-Man: No Way Home', 2021],
  [N + 6, 'Wonder Woman', 'Wonder Woman', 2017], [N + 7, 'Wonder Woman 1984', 'Wonder Woman 1984', 2020], [N + 8, '1917', '1917', 2019],
  [N + 9, 'Dune : Deuxième partie', 'Dune: Part Two', 2024], [N + 10, 'Dune : Première partie', 'Dune', 2021], [N + 11, 'Dune', 'Dune', 1984],
  [N + 12, 'Mr. Nobody', 'Mr. Nobody', 2009], [N + 13, 'Mr. Bean', 'Bean', 1997], [N + 14, 'Inception', 'Inception', 2010],
  [N + 15, 'The French Dispatch', 'The French Dispatch', 2021], [N + 16, 'Un parfait inconnu', 'A Complete Unknown', 2024],
  [N + 17, 'Mission : Impossible', 'Mission: Impossible', 1996], [N + 18, 'La Ligne verte', 'The Green Mile', 1999],
  [N + 19, 'Dernier train pour Busan', '부산행', 2016], [N + 20, 'Old Boy', '올드보이', 2003], [N + 21, 'Men', 'Men', 2022],
]
const SHOWS: [number, string, string, number][] = [
  [N + 51, 'Charmed', 'Charmed', 1998], [N + 52, 'Charmed (2018)', 'Charmed', 2018], [N + 53, '9-1-1', '9-1-1', 2018],
  [N + 54, 'Suits : Avocats sur mesure', 'Suits', 2011], [N + 55, '1-1, le duel', '1-1', 2005],
]
const EN: Record<number, string> = { [N + 19]: 'Train to Busan' }
const words = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const film = ([id, title, original_title, y]: typeof FILMS[number]): object => ({ id, title, original_title, release_date: `${y}-06-01`, poster_path: `/p${id}.jpg`, overview: `Synopsis ${id}`, genres: [{ name: 'Drame' }] })
const show = ([id, name, original_name, y]: typeof FILMS[number]): object => ({ id, name, original_name, first_air_date: `${y}-06-01`, poster_path: `/p${id}.jpg`, overview: `Synopsis ${id}` })
let asked: string[] = []
async function tmdb(url: string, opts?: { params?: Record<string, string | number> }) {
  const p = opts?.params ?? {}
  const search = /\/search\/(movie|tv)$/.exec(url)
  if (search) {
    const year = Number(p.year ?? p.first_air_date_year) || null
    asked.push(`${p.query}${year ? ` {${year}}` : ''}`)
    const list = search[1] === 'movie' ? FILMS : SHOWS
    const q = words(String(p.query))
    const hits = list.filter(([id, t, o, y]) => [t, o, EN[id] ?? ''].some((n) => q.every((w) => words(n).includes(w))) && (!year || y === year))
    return { data: { results: hits.map(search[1] === 'movie' ? film : show) } }
  }
  const one = /\/(movie|tv)\/(\d+)$/.exec(url)
  const row = one && (one[1] === 'movie' ? FILMS : SHOWS).find(([id]) => id === Number(one[2]))
  if (!row) throw new Error(`unexpected ${url}`)
  return { data: one[1] === 'movie' ? film(row) : show(row) }
}

const ROOT = path.join(process.env.MEDIA_ROOT!, 'film-names')
const DIR = path.join(ROOT, 'films')
const TV = path.join(ROOT, 'series')
const ANIMES = path.join(ROOT, 'animes')
const env = { films: process.env.FILMS_PATH, series: process.env.SERIES_PATH, animes: process.env.ANIMES_PATH }
let scanner: typeof import('../../src/services/scanner')

const clean = async () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  await query(`DELETE FROM media_items WHERE starts_with(file_path, $1)`, [`${ROOT}/`])
  await query(`DELETE FROM media_renames WHERE starts_with(from_path, $1)`, [`${ROOT}/`])
}
beforeAll(async () => {
  process.env.TMDB_API_KEY = 'test-key'      // read when the scanner loads
  process.env.FILMS_PATH = DIR
  process.env.SERIES_PATH = TV
  process.env.ANIMES_PATH = ANIMES
  scanner = await import('../../src/services/scanner')
})
beforeEach(async () => {
  await clean()
  for (const d of [DIR, TV, ANIMES]) fs.mkdirSync(d, { recursive: true })
  asked = []
  axios.get.mockImplementation(tmdb)
})
afterAll(async () => {
  await clean()
  process.env.FILMS_PATH = env.films
  process.env.SERIES_PATH = env.series
  process.env.ANIMES_PATH = env.animes
})

const put = (file: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x') }
const found = async () => Object.fromEntries((await query<{ file_path: string; title: string; tmdb_id: number | null }>(
  'SELECT file_path, title, tmdb_id FROM media_items WHERE starts_with(file_path, $1)', [`${ROOT}/`])).rows
  .map((r) => [path.relative(ROOT, r.file_path), r.tmdb_id ? r.tmdb_id - N : r.title]))

describe('films found by their names', () => {
  it('the film meant, whatever its name looks like', async () => {
    const want: Record<string, number> = {
      'X-Men (2000).mkv': 3, 'Spider-Man.No.Way.Home.2021.MULTi.1080p.mkv': 5, 'Blade.Runner.2049.2017.VF.mkv': 2, 'Blade Runner 1982.mkv': 1,
      'Wonder Woman 1984 (2020).mkv': 7, 'Wonder Woman 1984.mkv': 7, 'Wonder Woman 2017 FRENCH.mkv': 6, '1917.mkv': 8,
      'Dune - Deuxième partie (2024).mkv': 9, 'Dune (2021).mkv': 10, 'Dune.1984.mkv': 11, 'Mr. Nobody (2009).mkv': 12,
      'Dromoy - Inception (2010).mkv': 14, 'The French Dispatch (2021).mkv': 15, 'A Complete Unknown (2024).mkv': 16,
      'Mission - Impossible (1996).mkv': 17, 'The.Green.Mile.1999.1080p.mkv': 18,
      // An English name TMDB finds, whose titles there are French and Korean
      'Train to Busan (2016).mkv': 19,
      // Dated two years later than TMDB
      'Old Boy (2005).mkv': 20,
    }
    for (const name of Object.keys(want)) put(path.join(DIR, name))
    put(path.join(DIR, 'Mr. Bean (1997)', 'mrbean.mkv'))
    put(path.join(DIR, 'Introuvable - Le film (2020).mkv'))
    expect(await scanner.MediaScanner.scanFilms()).toBe(Object.keys(want).length + 2)
    expect(await found()).toEqual({
      ...Object.fromEntries(Object.entries(want).map(([name, id]) => [`films/${name}`, id])),
      'films/Mr. Bean (1997)/mrbean.mkv': 13,
      // Unknown: its own name, whole
      'films/Introuvable - Le film (2020).mkv': 'Introuvable - Le film',
    })
  })

  it('a plain name is one question; TMDB not answering changes nothing', async () => {
    put(path.join(DIR, 'X-Men (2000).mkv'))
    await scanner.MediaScanner.scanFilms()
    expect(asked).toEqual(['X-Men {2000}'])
    await scanner.MediaScanner.scanFilms()
    expect(asked).toHaveLength(1)
    axios.get.mockRejectedValue(new Error('ETIMEDOUT'))
    put(path.join(DIR, 'Inception (2010).mkv'))
    await scanner.MediaScanner.scanFilms()
    expect(await found()).toEqual({ 'films/X-Men (2000).mkv': 3, 'films/Inception (2010).mkv': 'Inception' })
  })

  it('the files of one folder: versions of its film, or films of their own', async () => {
    for (const f of ['Wonder.Woman.1984.VF.mkv', 'Wonder.Woman.1984.2020.VOSTFR.mkv']) put(path.join(DIR, 'Wonder Woman 1984 (2020)', f))
    for (const f of ['Wonder Woman 2017.mkv', 'Wonder Woman 1984.mkv']) put(path.join(DIR, 'Wonder Woman (2017)', f))
    await scanner.MediaScanner.scanFilms()
    expect(await found()).toEqual({
      'films/Wonder Woman 1984 (2020)/Wonder.Woman.1984.VF.mkv': 7, 'films/Wonder Woman 1984 (2020)/Wonder.Woman.1984.2020.VOSTFR.mkv': 7,
      'films/Wonder Woman (2017)/Wonder Woman 2017.mkv': 6, 'films/Wonder Woman (2017)/Wonder Woman 1984.mkv': 7,
    })
  })

  it('a film taken for another one by an earlier version of Nexus is put right, once, and nothing of the wrong one stays', async () => {
    const row = async (file: string, id: number, title: string, original: string) => {
      put(path.join(DIR, file))
      return (await query<{ id: string }>(
        `INSERT INTO media_items (type, title, original_title, file_path, tmdb_id, poster_path, overview, imdb_id, imdb_rating, logo_path, artwork_checked_at)
         VALUES ('film', $1, $2, $3, $4, '/old.jpg', 'Autre histoire', 'tt1', 6.5, '/logo.png', NOW()) RETURNING id`,
        [title, original, path.join(DIR, file), N + id])).rows[0].id
    }
    const wrong = await row('X-Men (2000).mkv', 4, 'Les Chemins de la dignité', 'Men of Honor')
    // Found under another name than the file's, and right: stays
    await row('Train to Busan (2016).mkv', 19, 'Dernier train pour Busan', '부산행')
    await row('Inception (2010).mkv', 14, 'Inception', 'Inception')
    // TMDB does not answer: nothing changes, asked again next time
    axios.get.mockRejectedValue(new Error('ETIMEDOUT'))
    await scanner.MediaScanner.scanFilms()
    expect((await found())['films/X-Men (2000).mkv']).toBe(4)
    axios.get.mockImplementation(tmdb)
    await scanner.MediaScanner.scanFilms()
    expect(await found()).toEqual({ 'films/X-Men (2000).mkv': 3, 'films/Train to Busan (2016).mkv': 19, 'films/Inception (2010).mkv': 14 })
    const { rows } = await query('SELECT title, original_title, poster_path, overview, imdb_id, imdb_rating, logo_path, artwork_checked_at, year FROM media_items WHERE id = $1', [wrong])
    expect(rows[0]).toMatchObject({ title: 'X-Men', original_title: 'X-Men', overview: `Synopsis ${N + 3}`, imdb_id: null, imdb_rating: null, logo_path: null, artwork_checked_at: null, year: 2000 })
    expect(rows[0].poster_path).toContain(`/p${N + 3}.jpg`)
    // Once: the next scans ask nothing more
    asked = []
    await scanner.MediaScanner.scanFilms()
    expect(asked).toEqual([])
  })

  it('« [tmdbid-N] » in the name of the folder or of the file says which film it is', async () => {
    put(path.join(DIR, `Un nom quelconque [tmdbid-${N + 2}].mkv`))
    put(path.join(DIR, `Autre (1999) [tmdbid-${N + 18}]`, 'film.mkv'))
    await scanner.MediaScanner.scanFilms()
    expect(Object.values(await found()).sort()).toEqual([18, 2])
    expect(asked).toEqual([])
  })
})

describe('series found by their folders', () => {
  it('the year picks the right one of two series of the same name; the year of a season is no obstacle', async () => {
    for (const d of ['Charmed (2018)', 'Charmed', 'Suits (2015)', '9-1-1']) put(path.join(TV, d, 'S01E01.mkv'))
    await scanner.MediaScanner.scanSeries()
    expect(await found()).toEqual({ 'series/Charmed (2018)': 52, 'series/Charmed': 51, 'series/Suits (2015)': 54, 'series/9-1-1': 53 })
  })

  it('a series taken for another one is put right with its episodes, once', async () => {
    const dir = path.join(TV, '9-1-1')
    put(path.join(dir, 'S01E01.mkv'))
    const { rows } = await query<{ id: string }>(
      `INSERT INTO media_items (type, title, original_title, file_path, tmdb_id, poster_path) VALUES ('serie', '1-1, le duel', '1-1', $1, $2, '/old.jpg') RETURNING id`, [dir, N + 55])
    await query(`INSERT INTO episodes (media_item_id, season, episode_number, file_path, title, thumbnail_path) VALUES ($1, 1, 1, $2, 'Autre épisode', '/x.jpg')`,
      [rows[0].id, path.join(dir, 'S01E01.mkv')])
    await scanner.MediaScanner.scanSeries()
    expect(await found()).toEqual({ 'series/9-1-1': 53 })
    expect((await query('SELECT title, thumbnail_path FROM episodes WHERE media_item_id = $1', [rows[0].id])).rows).toEqual([{ title: null, thumbnail_path: null }])
    asked = []
    await scanner.MediaScanner.scanSeries()
    expect(asked).toEqual([])
  })

  it('« [tmdbid-N] » in the folder’s name says which series it is, also later', async () => {
    const dir = path.join(TV, 'Charmed')
    put(path.join(dir, 'S01E01.mkv'))
    await scanner.MediaScanner.scanSeries()
    expect(await found()).toEqual({ 'series/Charmed': 51 })
    const named = `${dir} [tmdbid-${N + 52}]`
    fs.renameSync(dir, named)
    await query('UPDATE media_items SET file_path = $2 WHERE file_path = $1', [dir, named])
    await scanner.MediaScanner.scanSeries()
    expect(Object.values(await found())).toEqual([52])
  })
})

describe('titles Nexus had renamed after a wrong match', () => {
  /** As the renamer left it: under the name of the wrong title, the first one kept in media_renames */
  const renamed = async (type: string, first: string, now: string, id: number | null, title: string, original = title) => {
    const { rows } = await query<{ id: string }>(
      `INSERT INTO media_items (type, title, original_title, file_path, tmdb_id, poster_path) VALUES ($1, $2, $3, $4, $5, '/old.jpg') RETURNING id`,
      [type, title, original, now, id && N + id])
    const moves = type === 'film' && path.dirname(now) !== DIR ? [[first, now]] : [[first, now], [path.join(now, 'ep 1.mkv'), path.join(now, 'Season 01', 'S01E01.mkv')]]
    for (const [seq, [from, to]] of moves.entries()) {
      await query(`INSERT INTO media_renames (batch_id, media_item_id, title, from_path, to_path, seq, auto) VALUES (uuid_generate_v4(), $1, $2, $3, $4, $5, TRUE)`,
        [rows[0].id, title, from, to, seq])
    }
    return rows[0].id
  }
  const scan = async (run: () => Promise<number>) => { scanner.MediaScanner.corrected = []; await run(); return scanner.MediaScanner.corrected }

  it('a film: its first name says which one it is, not the name and the id Nexus gave it; once, and for good', async () => {
    const wrong = path.join(DIR, `Men (2022) [tmdbid-${N + 21}]`, 'Men (2022).mkv')
    const right = path.join(DIR, `Dernier train pour Busan (2016) [tmdbid-${N + 19}]`, 'Dernier train pour Busan (2016).mkv')
    // In a language folder: the folder of the film named it, not its file
    const own = path.join(DIR, `Inception (2010) [tmdbid-${N + 14}]`, 'Inception (2010) - VF.mkv')
    // A download said which film it is: no doubt, whatever its first name
    const sure = path.join(DIR, `Men (2022) - 2 [tmdbid-${N + 21}]`, 'Men (2022) - 2.mkv')
    for (const f of [wrong, right, own, sure]) put(f)
    fs.writeFileSync(path.join(path.dirname(sure), '.Men (2022) - 2.mkv.nexus.json'), JSON.stringify({ source: 'movix', tmdb_id: N + 21 }))
    const id = await renamed('film', path.join(DIR, 'X-Men_2000.mkv'), wrong, 21, 'Men')
    await renamed('film', path.join(DIR, 'Train_to_Busan_(2016).mkv'), right, 19, 'Dernier train pour Busan', '부산행')
    await renamed('film', path.join(DIR, 'VF', 'Inception (2010)', '1917.mkv'), own, 14, 'Inception')
    await renamed('film', path.join(DIR, 'X-Men 2000.mkv'), sure, 21, 'Men')
    const now = () => found().then((r) => [wrong, right, own, sure].map((f) => r[path.relative(ROOT, f)]))
    // (told to the renamer, which gives it its right name: rename.test.ts)
    expect(await scan(() => scanner.MediaScanner.scanFilms())).toEqual([id])
    expect(await now()).toEqual([3, 19, 14, 21])
    asked = []
    expect(await scan(() => scanner.MediaScanner.scanFilms())).toEqual([])
    expect([await now(), asked]).toEqual([[3, 19, 14, 21], []])
  })

  it('a series: the id Nexus wrote in its folder is no more a proof than its name; a download’s is', async () => {
    const wrong = path.join(TV, `1-1, le duel (2005) [tmdbid-${N + 55}]`)
    const sure = path.join(TV, `Suits - Avocats sur mesure (2011) [tmdbid-${N + 54}]`)
    for (const [dir, source, id] of [[wrong, 'nexus', 55], [sure, 'movix', 54]] as const) {
      put(path.join(dir, 'Season 01', 'S01E01.mkv'))
      fs.writeFileSync(path.join(dir, '.nexus.json'), JSON.stringify({ source, tmdb_id: N + id }))
    }
    const id = await renamed('serie', path.join(TV, '9-1-1'), wrong, 55, '1-1, le duel', '1-1')
    await renamed('serie', path.join(TV, 'Charmed'), sure, 54, 'Suits : Avocats sur mesure', 'Suits')
    expect(await scan(() => scanner.MediaScanner.scanSeries())).toEqual([id])
    expect(await found()).toEqual({ [path.relative(ROOT, wrong)]: 53, [path.relative(ROOT, sure)]: 54 })
    expect(await scan(() => scanner.MediaScanner.scanSeries())).toEqual([])
    expect((await found())[path.relative(ROOT, wrong)]).toBe(53)
  })

  it('an anime to match again (migration 030): by its first name, and not lost when AniList does not answer', async () => {
    const dir = path.join(ANIMES, `Dr. Slump (1981) [tmdbid-${N + 60}]`)
    put(path.join(dir, 'Season 01', 'S01E01.mkv'))
    const id = await renamed('anime', path.join(ANIMES, 'Dr._Stone'), dir, null, 'Dr. Slump')
    const row = async () => (await query('SELECT title, year, anilist_id, meta_checked_at IS NOT NULL AS checked FROM media_items WHERE id = $1', [id])).rows[0]
    // (TMDB knows neither here)
    axios.get.mockImplementation(async (url: string, opts?: { params?: Record<string, string> }) => (url.includes('/search/') ? { data: { results: [] } } : tmdb(url, opts)))
    axios.post.mockRejectedValue(new Error('429'))
    expect(await scan(() => scanner.MediaScanner.quickly('animes-test', () => scanner.MediaScanner.scanAnimes()))).toEqual([])
    expect(await row()).toEqual({ title: 'Dr. Slump', year: null, anilist_id: null, checked: false })
    const searches: string[] = []
    axios.post.mockImplementation(async (_url: string, body: { variables: { search: string } }) => {
      searches.push(body.variables.search)
      return { data: { data: { Page: { media: [{ id: 105333, title: { romaji: 'Dr. STONE', english: 'Dr. STONE', native: 'ドクターストーン' }, popularity: 9, startDate: { year: 2019 }, format: 'TV' }] } } } }
    })
    expect(await scan(() => scanner.MediaScanner.scanAnimes())).toEqual([id])
    expect(searches).toEqual(['Dr. Stone'])
    expect(await row()).toEqual({ title: 'Dr. STONE', year: 2019, anilist_id: 105333, checked: true })
  })
})

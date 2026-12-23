import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import axios from 'axios'
import request from 'supertest'
import { app } from '../../src/index'
import * as db from '../../src/config/database'
import { quickScan, scanLibrary } from '../../src/services/libraryScan'
import { MediaScanner } from '../../src/services/scanner'
import { FIXTURES, makeToken } from '../helpers'

/*
 * A media disk that is not there must not empty the library: every title forgotten takes the
 * accounts' progress and favourites with it.
 */

const admin = { Authorization: `Bearer ${makeToken('admin')}` }
const user = { Authorization: `Bearer ${makeToken('user')}` }
const ROOT = path.join(process.env.MEDIA_ROOT!, 'missing-titles')
const DIRS = {
  FILMS_PATH: path.join(ROOT, 'films'), SERIES_PATH: path.join(ROOT, 'series'), ANIMES_PATH: path.join(ROOT, 'animes'),
  MANGA_PATH: path.join(ROOT, 'scans'), YOUTUBE_PATH: path.join(ROOT, 'youtube'),
}
const FILMS = DIRS.FILMS_PATH
const SERIES = DIRS.SERIES_PATH
const SCANS = DIRS.MANGA_PATH
const AWAY = `${ROOT}-disk`       // where the « disk » goes when it is taken out

const query = db.query
const write = (f: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x') }
const titles = async (dir: string) => (await query<{ title: string }>(
  `SELECT title FROM media_items WHERE file_path LIKE $1 || '/%' ORDER BY title`, [dir])).rows.map((r) => r.title)
const idOf = async (file: string) => (await query<{ id: string }>('SELECT id FROM media_items WHERE file_path = $1', [file])).rows[0]?.id
const episodes = async (show: string) => (await query<{ f: string }>(
  `SELECT e.file_path AS f FROM episodes e JOIN media_items m ON m.id = e.media_item_id WHERE m.file_path = $1 ORDER BY 1`, [show]))
  .rows.map((r) => path.relative(show, r.f))
const watched = async () => (await query<{ n: number }>('SELECT COUNT(*)::int AS n FROM watch_history WHERE user_id = $1', [FIXTURES.user.id])).rows[0].n

const env: Record<string, string | undefined> = {}
const quiet = () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { data: [], results: [] } })
  // « Is it still on the disk? » looks at the whole library: only this file's titles here, the other
  // test files use the same database at the same time
  jest.spyOn(db, 'query').mockImplementation(((sql: string, params?: unknown[]) =>
    query(sql.startsWith('SELECT id, file_path FROM media_items WHERE type') ? `${sql} AND starts_with(file_path, '${ROOT}')` : sql, params)) as never)
}
const clean = async () => {
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
  for (const d of [ROOT, AWAY]) fs.rmSync(d, { recursive: true, force: true })
}
beforeAll(() => {
  for (const [k, v] of Object.entries(DIRS)) { env[k] = process.env[k]; process.env[k] = v }
  env.IMDB_SYNC = process.env.IMDB_SYNC
  process.env.IMDB_SYNC = 'off'
})
beforeEach(async () => {
  quiet()
  await clean()
  for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true })
})
afterEach(() => { jest.restoreAllMocks() })
afterAll(async () => {
  await clean()
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
})

/** Four films, the user half-way through one of them. */
async function library() {
  for (const n of ['Alpha', 'Bravo', 'Charlie', 'Delta']) write(path.join(FILMS, `${n} (2020).mkv`))
  expect(await scanLibrary('films')).toMatchObject({ scanned: 4, kept: 0, unreachable: [], failed: [] })
  await query('INSERT INTO watch_history (user_id, media_item_id, progress, duration) VALUES ($1, $2, 600, 6000)',
    [FIXTURES.user.id, await idOf(path.join(FILMS, 'Alpha (2020).mkv'))])
}

describe('A media disk that is not there', () => {
  it('its folder left empty or gone: nothing is forgotten, everything is there when the disk is back', async () => {
    await library()
    fs.renameSync(FILMS, AWAY)
    for (const mountPoint of [true, false]) {
      if (mountPoint) fs.mkdirSync(FILMS)            // not mounted: the bare folder
      else fs.rmdirSync(FILMS)                       // or not even that
      expect(await scanLibrary('films')).toMatchObject({ scanned: 0, kept: 4, unreachable: ['film'] })
      await quickScan('films')                       // a library page opened
      await MediaScanner.exclusive('all', () => MediaScanner.scanAll())
      expect(await titles(FILMS)).toHaveLength(4)
    }
    fs.renameSync(AWAY, FILMS)
    expect(await scanLibrary('films')).toMatchObject({ scanned: 4, kept: 0, unreachable: [] })
    expect(await watched()).toBe(1)
  })

  it('a film downloaded meanwhile lands in the bare folder: the others stay all the same', async () => {
    await library()
    fs.renameSync(FILMS, AWAY)
    write(path.join(FILMS, 'Echo (2021).mkv'))
    expect(await scanLibrary('films')).toMatchObject({ scanned: 1, kept: 4, unreachable: [] })
    expect(await titles(FILMS)).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'])
  })

  it('an episode downloaded meanwhile does not take the place of the show’s others', async () => {
    for (const show of ['Une', 'Deux', 'Trois']) for (const e of ['S01E01', 'S01E02']) write(path.join(SERIES, show, `${show} ${e}.mkv`))
    write(path.join(SCANS, 'Un manga', 'Chapitre 1.pdf'))
    write(path.join(SCANS, 'Un manga', 'Chapitre 2.pdf'))
    write(path.join(SCANS, 'Autre manga', 'Chapitre 1.pdf'))
    write(path.join(SCANS, 'Encore un', 'Chapitre 1.pdf'))
    await scanLibrary('series')
    await scanLibrary('manga')
    fs.renameSync(ROOT, AWAY)
    write(path.join(SERIES, 'Une', 'Une S01E03.mkv'))
    write(path.join(SCANS, 'Un manga', 'Chapitre 3.pdf'))
    // After a download, only the scan runs (no title is looked for on the disk)
    await MediaScanner.quickly('series', () => MediaScanner.scanSeries())
    await MediaScanner.quickly('manga', () => MediaScanner.scanManga())
    expect(await episodes(path.join(SERIES, 'Une'))).toEqual(['Une S01E01.mkv', 'Une S01E02.mkv', 'Une S01E03.mkv'])
    const { rows } = await query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM chapters c JOIN media_items m ON m.id = c.media_item_id WHERE m.file_path = $1`, [path.join(SCANS, 'Un manga')])
    expect(rows[0].n).toBe(3)
  })

  it('a disk that answers with an error (not « no such file ») says nothing about its files', async () => {
    await library()
    const refused = Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
    jest.spyOn(fsp, 'access').mockRejectedValue(refused)
    expect((await scanLibrary('films')).kept).toBe(0)
    expect(await titles(FILMS)).toHaveLength(4)
  })
})

describe('The folder of a library changed in the settings', () => {
  it('its former titles are judged apart: kept, and a file deleted in the new folder is still seen', async () => {
    await library()
    process.env.FILMS_PATH = path.join(ROOT, 'films2')
    fs.renameSync(FILMS, AWAY)
    for (const n of ['Echo', 'Foxtrot', 'Golf']) write(path.join(process.env.FILMS_PATH, `${n} (2021).mkv`))
    try {
      expect(await scanLibrary('films')).toMatchObject({ scanned: 3, kept: 4 })
      fs.rmSync(path.join(process.env.FILMS_PATH, 'Golf (2021).mkv'))
      expect(await scanLibrary('films')).toMatchObject({ scanned: 2, kept: 4 })
      expect(await titles(process.env.FILMS_PATH)).toEqual(['Echo', 'Foxtrot'])
      expect(await titles(FILMS)).toHaveLength(4)
    } finally { process.env.FILMS_PATH = FILMS }
  })
})

describe('Files deleted by hand', () => {
  it('a few titles, an episode: forgotten at the next scan, as before', async () => {
    await library()
    write(path.join(SERIES, 'Une', 'Une S01E01.mkv'))
    write(path.join(SERIES, 'Une', 'Une S01E02.mkv'))
    await scanLibrary('series')
    fs.rmSync(path.join(FILMS, 'Delta (2020).mkv'))
    fs.rmSync(path.join(SERIES, 'Une', 'Une S01E02.mkv'))
    expect(await scanLibrary('films')).toMatchObject({ scanned: 3, kept: 0 })
    await scanLibrary('series')
    expect(await titles(FILMS)).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(await episodes(path.join(SERIES, 'Une'))).toEqual(['Une S01E01.mkv'])
  })

  it('« Nettoyer » says how many first, and forgets a large part only once told', async () => {
    await library()
    for (const n of ['Bravo', 'Charlie', 'Delta']) fs.rmSync(path.join(FILMS, `${n} (2020).mkv`))
    const told = await request(app).get('/api/media/prune').set(admin)
    expect(told.body.data).toEqual({ missing: 3, total: 4, absent: true })
    // Without the number (or with fewer than are missing now): they stay
    expect((await request(app).post('/api/media/prune').set(admin)).body.data).toEqual({ removed: 0, kept: 3 })
    expect((await request(app).post('/api/media/prune').set(admin).send({ missing: 1 })).body.data).toEqual({ removed: 0, kept: 3 })
    expect((await request(app).post('/api/media/prune').set(admin).send({ missing: 3 })).body.data).toEqual({ removed: 3, kept: 0 })
    expect(await titles(FILMS)).toEqual(['Alpha'])
    expect((await request(app).get('/api/media/prune').set(admin)).body.data).toEqual({ missing: 0, total: 1, absent: false })
  })
})

describe('A folder Nexus may not read', () => {
  /** This folder refuses to be read, whoever runs the tests (root reads anything). */
  const refuse = (dir: string) => {
    const real = fsp.readdir.bind(fsp) as typeof fsp.readdir
    jest.spyOn(fsp, 'readdir').mockImplementation(((p: string, o: never) => p === dir
      ? Promise.reject(Object.assign(new Error(`EACCES: permission denied, scandir '${p}'`), { code: 'EACCES' }))
      : real(p, o)) as never)
  }

  it('one film folder: the others are scanned, and the answer names it', async () => {
    for (const n of ['Alpha', 'Bravo', 'Charlie']) write(path.join(FILMS, `${n} (2020)`, `${n}.mkv`))
    refuse(path.join(FILMS, 'Bravo (2020)'))
    const res = await request(app).post('/api/media/scan/films').set(admin)
    expect(res.body).toEqual({ success: true, data: { scanned: 2, kept: 0, unreachable: [], failed: [path.join(FILMS, 'Bravo (2020)')] } })
    expect(await titles(FILMS)).toEqual(['Alpha', 'Charlie'])
  })

  it('one season: its episodes stay, they are only out of sight', async () => {
    const show = path.join(SERIES, 'Une')
    for (const f of ['Saison 1/S01E01.mkv', 'Saison 1/S01E02.mkv', 'Saison 2/S02E01.mkv', 'Saison 2/S02E02.mkv']) write(path.join(show, f))
    await scanLibrary('series')
    fs.rmSync(path.join(show, 'Saison 1/S01E02.mkv'))
    refuse(path.join(show, 'Saison 2'))
    expect((await scanLibrary('series')).failed).toEqual([path.join(show, 'Saison 2')])
    expect(await episodes(show)).toEqual(['Saison 1/S01E01.mkv', 'Saison 2/S02E01.mkv', 'Saison 2/S02E02.mkv'])
  })
})

describe('Who may scan and clean up', () => {
  it('admins; the other accounts’ libraries refresh when a page opens', async () => {
    for (const [method, url] of [['post', '/scan'], ['post', '/scan/films'], ['get', '/prune'], ['post', '/prune']] as const) {
      expect((await request(app)[method](`/api/media${url}`).set(user)).status).toBe(403)
    }
    expect((await request(app).post('/api/media/scan/films/auto').set(user)).status).toBe(200)
  })
})

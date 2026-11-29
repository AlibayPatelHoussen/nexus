import fs from 'fs'
import path from 'path'
import axios, { type AxiosRequestConfig } from 'axios'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { MediaScanner } from '../../src/services/scanner'
import { makeToken } from '../helpers'

// « Pas le bon titre ? »: the right MangaDex work chosen by an admin, kept by every later scan
const ROOT = path.join(process.env.MEDIA_ROOT!, 'manga-match')
const SCANS = path.join(ROOT, 'scans')
const DIR = path.join(SCANS, 'Boruto')
const admin = { Authorization: `Bearer ${makeToken('admin')}` }
const user = { Authorization: `Bearer ${makeToken('user')}` }
const KAWAKI = '0b0e3c51-0000-4000-8000-00000000000a'
const NNG = '0b0e3c51-0000-4000-8000-00000000000b'
let mediaId = ''
let searches = 0

const work = (id: string, title: Record<string, string>, extra: Record<string, unknown> = {}) => ({
  id, type: 'manga',
  attributes: { title, altTitles: [], description: { en: 'Boruto Uzumaki, the son of the Seventh Hokage…' }, status: 'completed', originalLanguage: 'ja', tags: [], year: 2016, ...extra },
  relationships: [{ type: 'cover_art', attributes: { fileName: `${id}.jpg` } }],
})
const kawaki = work(KAWAKI, { en: 'Kawaki’s Childhood (Fan colored)' }, {
  altTitles: [{ en: 'Boruto' }], lastChapter: '1', tags: [{ attributes: { name: { en: 'Oneshot' } } }, { attributes: { name: { en: 'Fan Colored' } } }] })
const nng = work(NNG, { en: 'Boruto: Naruto Next Generations' }, { lastChapter: '80' })

beforeAll(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  for (const n of [79, 80]) {
    fs.mkdirSync(path.join(DIR, 'VF', `Chapitre ${n}`), { recursive: true })
    fs.writeFileSync(path.join(DIR, 'VF', `Chapitre ${n}`, '01.jpg'), 'x')
  }
  process.env.MANGA_PATH = SCANS
  jest.spyOn(axios, 'post').mockResolvedValue({ data: { data: { Page: { media: [] } } } })
  jest.spyOn(axios, 'get').mockImplementation(async (url: string, _opts?: AxiosRequestConfig) => {
    if (url.endsWith('/manga')) { searches++; return { data: { data: [kawaki, nng] } } }   // the one-shot first
    if (url.endsWith(`/manga/${NNG}`)) return { data: { data: nng } }
    if (url.includes('/manga/')) throw Object.assign(new Error('not found'), { response: { status: 404 } })
    throw new Error(`unexpected ${url}`)
  })
  // Matched before: the fan-coloured one-shot
  const { rows } = await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path, mangadex_id, poster_path, origin)
     VALUES ('manga', 'Kawaki’s Childhood (Fan colored)', $1, $2, 'https://uploads.mangadex.org/covers/k/k.jpg', 'manga') RETURNING id`, [DIR, KAWAKI])
  mediaId = rows[0].id
})
afterAll(async () => {
  jest.restoreAllMocks()
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
  fs.rmSync(ROOT, { recursive: true, force: true })
})

describe('« Pas le bon titre ? » (mangas)', () => {
  it('lists MangaDex’s works for the folder, the one in use and the derived ones marked, covers through the proxy', async () => {
    const res = await request(app).get(`/api/media/${mediaId}/manga-matches`).set(admin)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ query: 'Boruto', folder: 'Boruto', manual: false })
    expect(res.body.data.results.map((r: { title: string; current: boolean; derived: boolean }) => [r.title, r.current, r.derived])).toEqual([
      ['Kawaki’s Childhood (Fan colored)', true, true],
      ['Boruto: Naruto Next Generations', false, false],
    ])
    expect(res.body.data.results[1]).toMatchObject({ year: 2016, status: 'completed', lastChapter: '80' })
    expect(res.body.data.results[1].cover).toMatch(/^\/api\/images\/remote\?u=/)
  })

  it('the work chosen replaces title and cover, and later scans keep it', async () => {
    const res = await request(app).post(`/api/media/${mediaId}/manga-match`).set(admin).send({ mangadexId: NNG })
    expect(res.status).toBe(200)
    expect(res.body.data.title).toBe('Boruto: Naruto Next Generations')
    const row = async () => (await query<{ title: string; mangadex_id: string; poster_path: string; match_manual: boolean }>(
      'SELECT title, mangadex_id, poster_path, match_manual FROM media_items WHERE id = $1', [mediaId])).rows[0]
    expect(await row()).toEqual({ title: 'Boruto: Naruto Next Generations', mangadex_id: NNG,
      poster_path: `https://uploads.mangadex.org/covers/${NNG}/${NNG}.jpg`, match_manual: true })
    // « Analyser à nouveau » (a full scan): not looked up again, the chapters still are
    const before = searches
    await MediaScanner.scanManga()
    expect(searches).toBe(before)
    expect((await row()).title).toBe('Boruto: Naruto Next Generations')
    const ch = await query<{ n: number }>('SELECT chapter_number::int AS n FROM chapters WHERE media_item_id = $1 ORDER BY 1', [mediaId])
    expect(ch.rows.map((r) => r.n)).toEqual([79, 80])
  })

  it('admins only; refuses an invalid or unknown work and what is not a manga', async () => {
    expect((await request(app).get(`/api/media/${mediaId}/manga-matches`).set(user)).status).toBe(403)
    expect((await request(app).post(`/api/media/${mediaId}/manga-match`).set(user).send({ mangadexId: NNG })).status).toBe(403)
    expect((await request(app).post(`/api/media/${mediaId}/manga-match`).set(admin).send({ mangadexId: 'x' })).status).toBe(422)
    expect((await request(app).post(`/api/media/${mediaId}/manga-match`).set(admin).send({ mangadexId: '0b0e3c51-0000-4000-8000-0000000000ff' })).status).toBe(404)
    const film = await query<{ id: string }>(`INSERT INTO media_items (type, title, file_path) VALUES ('film', 'Film', $1) RETURNING id`, [path.join(ROOT, 'film.mkv')])
    expect((await request(app).get(`/api/media/${film.rows[0].id}/manga-matches`).set(admin)).status).toBe(422)
  })
})

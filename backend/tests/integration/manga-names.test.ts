import fs from 'fs'
import path from 'path'
import axios, { type AxiosRequestConfig } from 'axios'
import { query } from '../../src/config/database'
import { MediaScanner } from '../../src/services/scanner'

// A manga downloaded from anime-sama: the names the site gives the work (.nexus.json, written by
// anisama.py) find the right MangaDex entry — « Boruto » alone gives the family, one-shots first.
const ROOT = path.join(process.env.MEDIA_ROOT!, 'manga-names')
const SCANS = path.join(ROOT, 'scans')
const asked: string[] = []

const work = (id: string, en: string, extra: Record<string, unknown> = {}) => ({
  id, type: 'manga', attributes: { title: { en }, altTitles: [], description: { en: 'Boruto…' }, status: 'completed', originalLanguage: 'ja', tags: [], ...extra },
  relationships: [{ type: 'cover_art', attributes: { fileName: `${id}.jpg` } }],
})
const kawaki = work('00000000-0000-4000-8000-00000000000a', 'Kawaki’s Childhood (Fan colored)', {
  altTitles: [{ en: 'Boruto' }], tags: [{ attributes: { name: { en: 'Oneshot' } } }, { attributes: { name: { en: 'Fan Colored' } } }] })
const tbv = work('00000000-0000-4000-8000-00000000000c', 'Boruto - Two Blue Vortex')
const nng = work('00000000-0000-4000-8000-00000000000b', 'Boruto: Naruto Next Generations', { lastChapter: '80' })

beforeAll(() => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  const dir = path.join(SCANS, 'Boruto')
  for (const n of [1, 2]) {
    fs.mkdirSync(path.join(dir, 'VF', `Chapitre ${n}`), { recursive: true })
    fs.writeFileSync(path.join(dir, 'VF', `Chapitre ${n}`, '01.jpg'), 'x')
  }
  fs.writeFileSync(path.join(dir, '.nexus.json'), JSON.stringify({
    anime_sama: { slug: 'boruto', names: ['Boruto', 'Boruto : Naruto Next Generations', 'Boruto-Naruto Next Generations'] } }))
  process.env.MANGA_PATH = SCANS
  jest.spyOn(axios, 'post').mockResolvedValue({ data: { data: { Page: { media: [] } } } })
  jest.spyOn(axios, 'get').mockImplementation(async (url: string, opts?: AxiosRequestConfig) => {
    if (!url.endsWith('/manga')) throw new Error(`unexpected ${url}`)
    const title = String((opts?.params as { title?: string }).title)
    asked.push(title)
    // « Boruto » alone: the one-shot and the sequel; the series only under its full name
    return { data: { data: title === 'Boruto' ? [kawaki, tbv] : /naruto next generations/i.test(title) ? [nng] : [] } }
  })
})
afterAll(async () => {
  jest.restoreAllMocks()
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
  fs.rmSync(ROOT, { recursive: true, force: true })
})

it('« Boruto » from anime-sama: the names of its page find the series, not the one-shot named « Boruto »', async () => {
  await MediaScanner.scanManga()
  const { rows } = await query<{ title: string; mangadex_id: string }>(
    'SELECT title, mangadex_id FROM media_items WHERE file_path = $1', [path.join(SCANS, 'Boruto')])
  expect(rows[0]).toEqual({ title: 'Boruto: Naruto Next Generations', mangadex_id: nng.id })
  // The folder's name first, then the other names: each once (« Boruto-Naruto Next Generations » is the
  // same name once punctuation is left aside), 3 at most
  expect(asked).toEqual(['Boruto', 'Boruto : Naruto Next Generations'])
})

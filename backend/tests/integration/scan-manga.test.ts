import fs from 'fs'
import path from 'path'
import axios, { type AxiosRequestConfig } from 'axios'
import { query } from '../../src/config/database'
import { MediaScanner } from '../../src/services/scanner'

// A title downloaded from scan-manga (scanmanga.py writes « scan_manga » in its folder's .nexus.json):
// the names its page gives find it on MangaDex; its French synopsis, else its cover, are the site's.
const ROOT = path.join(process.env.MEDIA_ROOT!, 'scan-manga')
const SCANS = path.join(ROOT, 'scans')
const asked: string[] = []

const work = (id: string, en: string, extra: Record<string, unknown> = {}) => ({
  id, type: 'manga', attributes: { title: { en }, altTitles: [], description: { en: 'A hunter…' }, status: 'completed', originalLanguage: 'ko', tags: [], ...extra },
  relationships: [{ type: 'cover_art', attributes: { fileName: `${id}.jpg` } }],
})
const solo = work('00000000-0000-4000-8000-0000000000a1', 'Solo Leveling')
const other = work('00000000-0000-4000-8000-0000000000a2', 'Tout autre chose')

function folder(name: string, hint: Record<string, unknown>) {
  const dir = path.join(SCANS, name)
  fs.mkdirSync(path.join(dir, 'VF', 'Chapitre 1'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'VF', 'Chapitre 1', '001.jpg'), 'x')
  fs.writeFileSync(path.join(dir, '.nexus.json'), JSON.stringify(hint))
  return dir
}
const rowOf = async (dir: string) => (await query<Record<string, unknown>>(
  'SELECT title, overview, poster_path, mangadex_id, origin FROM media_items WHERE file_path = $1', [dir])).rows[0]

beforeAll(() => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  process.env.MANGA_PATH = SCANS
  jest.spyOn(axios, 'post').mockResolvedValue({ data: { data: { Page: { media: [] } } } })
  jest.spyOn(axios, 'get').mockImplementation(async (url: string, opts?: AxiosRequestConfig) => {
    if (!url.endsWith('/manga')) throw new Error(`unexpected ${url}`)
    const title = String((opts?.params as { title?: string }).title)
    asked.push(title)
    // MangaDex answers something for every search, even when it does not have the work
    return { data: { data: title === 'Solo Leveling' ? [solo] : [other] } }
  })
})
afterAll(async () => {
  jest.restoreAllMocks()
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
  fs.rmSync(ROOT, { recursive: true, force: true })
})

it('found on MangaDex by one of the names of its page; the synopsis is the French one of the site', async () => {
  const dir = folder('Moi seul monte de niveau', { scan_manga: {
    id: 'scanmanga:manga:4321', title: 'Moi seul monte de niveau', names: ['Moi seul monte de niveau', 'Solo Leveling'],
    poster: 'https://static.scan-manga.com/img/manga/sl.jpg', description: 'Un chasseur faible devient fort.' } })
  await MediaScanner.scanManga()
  const row = await rowOf(dir)
  expect(asked).toEqual(['Moi seul monte de niveau', 'Solo Leveling'])
  expect(row).toEqual(expect.objectContaining({ title: 'Solo Leveling', mangadex_id: solo.id, overview: 'Un chasseur faible devient fort.' }))
  expect(String(row.poster_path)).toContain(solo.id)                      // MangaDex's cover, as for the others
})

it('unknown to MangaDex: the title, the cover and the synopsis of the site, not the first work that came', async () => {
  const dir = folder('Un webtoon français', { scan_manga: {
    id: 'scanmanga:manga:99', title: 'Un webtoon français', names: ['Un webtoon français'],
    poster: 'https://static.scan-manga.com/img/manga/wf.jpg', description: 'Une histoire.' } })
  // Without the hint (a folder put there by hand), as before: MangaDex's first answer
  const byHand = folder('Un manga posé à la main', {})
  await MediaScanner.scanManga()
  expect(await rowOf(dir)).toEqual(expect.objectContaining({
    title: 'Un webtoon français', mangadex_id: null, overview: 'Une histoire.', poster_path: 'https://static.scan-manga.com/img/manga/wf.jpg' }))
  expect(await rowOf(byHand)).toEqual(expect.objectContaining({ title: 'Tout autre chose', mangadex_id: other.id }))
})

it('a hint that is not one of scan-manga’s is ignored', async () => {
  const dir = folder('Titre abîmé', { scan_manga: { id: '../x', title: 'X', poster: 'file:///etc/passwd' } })
  await MediaScanner.scanManga()
  expect((await rowOf(dir)).title).toBe('Tout autre chose')
})

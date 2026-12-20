import fs from 'fs'
import path from 'path'
import { query } from '../../src/config/database'

// TMDB answers from a fake series: 3 episodes in season 1, 2 in season 2, none after
jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }))
// eslint-disable-next-line @typescript-eslint/no-require-imports
const axios = require('axios').default as { get: jest.Mock }
const SEASONS: Record<number, number> = { 1: 3, 2: 2 }

const ROOT = path.join(process.env.MEDIA_ROOT!, 'episode-tmdb')
const SHOW = path.join(ROOT, 'animes', 'Mon_Anime')
const write = (f: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x') }

let scanner: typeof import('../../src/services/scanner')

beforeAll(async () => {
  // The key is read when the scanner loads
  process.env.TMDB_API_KEY = 'test-key'
  scanner = await import('../../src/services/scanner')
})
beforeEach(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
  axios.get.mockReset()
  axios.get.mockImplementation(async (url: string) => {
    const m = url.match(/\/tv\/(\d+)\/season\/(\d+)$/)
    if (!m) throw new Error(`unexpected ${url}`)
    const season = Number(m[2])
    return { data: { episodes: Array.from({ length: SEASONS[season] ?? 0 }, (_, i) => ({
      episode_number: i + 1, name: `S${season}E${i + 1}`, still_path: `/still_${season}_${i + 1}.jpg`, runtime: 24,
    })) } }
  })
})
afterAll(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
})

async function anime(): Promise<string> {
  const { rows } = await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path, tmdb_id, tmdb_kind) VALUES ('anime', 'Mon Anime', $1, 42, 'tv') RETURNING id`, [SHOW])
  return rows[0].id
}
const episodes = async (id: string) => (await query<{ n: string }>(
  `SELECT season || 'x' || episode_number || ':' || coalesce(title, '-') || ':' || coalesce(substring(thumbnail_path from '[^/]+$'), '-') AS n
     FROM episodes WHERE media_item_id = $1 ORDER BY season, episode_number`, [id])).rows.map((r) => r.n)
const seasonsAsked = () => axios.get.mock.calls.map(([url]) => Number(String(url).split('/').pop()))

describe('Episodes from TMDB (animes)', () => {
  it('numbered from the first episode in one folder: past TMDB\'s first season, the next seasons follow on', async () => {
    for (const n of [1, 2, 3, 4, 5, 6]) write(path.join(SHOW, `Mon Anime - 0${n} [1080p].mp4`))
    const id = await anime()
    await scanner.scanShowEpisodes(SHOW, id, 42, { absolute: true })
    expect(await episodes(id)).toEqual([
      '1x1:S1E1:still_1_1.jpg', '1x2:S1E2:still_1_2.jpg', '1x3:S1E3:still_1_3.jpg',
      '1x4:S2E1:still_2_1.jpg', '1x5:S2E2:still_2_2.jpg',
      // TMDB knows no more: left as it is
      '1x6:-:-',
    ])
    expect(seasonsAsked()).toEqual([1, 2, 3])
  })

  it('seasons in their own folders keep TMDB\'s numbering (no follow-on)', async () => {
    write(path.join(SHOW, 'Saison1_—_VOSTFR', 'ep001.mp4'))
    write(path.join(SHOW, 'Saison1_—_VOSTFR', 'ep004.mp4'))
    write(path.join(SHOW, 'Saison2_—_VOSTFR', 'ep001.mp4'))
    const id = await anime()
    await scanner.scanShowEpisodes(SHOW, id, 42, { absolute: true })
    expect(await episodes(id)).toEqual(['1x1:S1E1:still_1_1.jpg', '1x4:-:-', '2x1:S2E1:still_2_1.jpg'])
    expect(seasonsAsked()).toEqual([1, 2])
  })

  it('quick scans only ask TMDB for the seasons still missing a title or picture', async () => {
    write(path.join(SHOW, 'Saison1_—_VOSTFR', 'ep001.mp4'))
    write(path.join(SHOW, 'Saison2_—_VOSTFR', 'ep001.mp4'))
    const id = await anime()
    await scanner.scanShowEpisodes(SHOW, id, 42, { onlyMissing: true, absolute: true })
    expect(seasonsAsked()).toEqual([1, 2])
    axios.get.mockClear()
    // A new episode in season 2: only that season is asked again
    write(path.join(SHOW, 'Saison2_—_VOSTFR', 'ep002.mp4'))
    await scanner.scanShowEpisodes(SHOW, id, 42, { onlyMissing: true, absolute: true })
    expect(seasonsAsked()).toEqual([2])
    expect(await episodes(id)).toEqual(['1x1:S1E1:still_1_1.jpg', '2x1:S2E1:still_2_1.jpg', '2x2:S2E2:still_2_2.jpg'])
    axios.get.mockClear()
    await scanner.scanShowEpisodes(SHOW, id, 42, { onlyMissing: true, absolute: true })
    expect(seasonsAsked()).toEqual([])
  })
})

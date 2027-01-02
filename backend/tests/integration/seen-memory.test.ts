import fs from 'fs'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { MediaScanner, scanShowEpisodes } from '../../src/services/scanner'
import { recallSeen } from '../../src/services/seenMemory'
import { FIXTURES, makeToken, onlyTitlesIn } from '../helpers'

const admin = { Authorization: `Bearer ${makeToken('admin')}` }
const user = { Authorization: `Bearer ${makeToken('user')}` }
const other = { Authorization: `Bearer ${makeToken('user', 'access', FIXTURES.other.id)}` }
const ROOT = path.join(process.env.MEDIA_ROOT!, 'seen-memory')
const SERIES = path.join(ROOT, 'series')
const FILMS = path.join(ROOT, 'films')
const SCANS = path.join(ROOT, 'scans')
// (ids no other test uses: what was seen is looked for in the whole library)
const SHOW = 9_970_001
const FILM = 9_970_002

const write = (f: string, text = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }
const one = async <T extends Record<string, unknown>>(sql: string, params: unknown[]) => (await query<T>(sql, params)).rows[0]

/** A series as the scan leaves it: its row, then its episodes read from its files */
async function show(folder: string, files: string[], row: { title?: string; tmdb?: number | null; type?: string; year?: number | null } = {}): Promise<string> {
  const dir = path.join(SERIES, folder)
  for (const f of files) write(path.join(dir, f))
  const { id } = await one<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path, tmdb_id, year) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (file_path) DO UPDATE SET title = EXCLUDED.title RETURNING id`,
    [row.type ?? 'serie', row.title ?? 'Mémoire de Série', dir, row.tmdb === undefined ? SHOW : row.tmdb, row.year ?? null])
  await scanShowEpisodes(dir, id)
  return id
}
const idOf = async (media: string, season: number, n: number) =>
  (await one<{ id: string }>('SELECT id FROM episodes WHERE media_item_id = $1 AND season = $2 AND episode_number = $3 AND version_of IS NULL', [media, season, n])).id
const play = async (media: string, who: typeof user, seconds: number, episodeId?: string, duration = 1200) =>
  expect((await request(app).post(`/api/media/${media}/progress`).set(who).send({ episodeId, progress: seconds, duration })).status).toBe(200)
const mark = async (media: string, who: typeof user, episodeIds: string[], watched = true) =>
  expect((await request(app).post(`/api/media/${media}/episodes/watched`).set(who).send({ episodeIds, watched })).status).toBe(200)
/** « 1x2 600 », « 1x1 vu » */
const seen = async (media: string, userId: string) => (await query<{ s: string }>(
  `SELECT COALESCE(e.season || 'x' || e.episode_number, 'film') || ' ' || CASE WHEN w.completed THEN 'vu' ELSE w.progress::text END AS s
     FROM watch_history w LEFT JOIN episodes e ON e.id = w.episode_id WHERE w.media_item_id = $1 AND w.user_id = $2 ORDER BY 1`, [media, userId])).rows.map((r) => r.s)
const remembered = async () => Number((await one<{ n: string }>(
  `SELECT COUNT(*) AS n FROM seen_memory WHERE tmdb_id IN ($1, $2) OR name LIKE 'memoire de %'`, [SHOW, FILM])).n)

const env = { FILMS_PATH: process.env.FILMS_PATH, SERIES_PATH: process.env.SERIES_PATH, MANGA_PATH: process.env.MANGA_PATH }
const clean = async () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
  await query(`DELETE FROM seen_memory WHERE tmdb_id IN ($1, $2) OR name LIKE 'memoire de %'`, [SHOW, FILM])
}
beforeAll(async () => {
  await onlyTitlesIn(ROOT)
  Object.assign(process.env, { FILMS_PATH: FILMS, SERIES_PATH: SERIES, MANGA_PATH: SCANS })
})
beforeEach(async () => { await clean(); fs.mkdirSync(FILMS, { recursive: true }) })
afterAll(async () => { await clean(); Object.assign(process.env, env) })

describe('What was seen outlives the files', () => {
  it('a series deleted whole, downloaded again from another site, in another folder: each account finds its own', async () => {
    const first = await show('Memoire_de_Serie', ['VF/Saison_1/E01.mp4', 'VF/Saison_1/E02.mp4', 'VF/Saison_1/E03.mp4', 'VF/Saison_2/E01.mp4'])
    await mark(first, user, [await idOf(first, 1, 1), await idOf(first, 1, 2)])
    await play(first, user, 600, await idOf(first, 1, 3))
    await mark(first, other, [await idOf(first, 2, 1)])
    expect((await request(app).post(`/api/media/${first}/favorite`).set(user)).status).toBe(200)
    await query('INSERT INTO user_ratings (user_id, media_item_id, rating) VALUES ($1, $2, 9)', [FIXTURES.user.id, first])
    // (« non vu » for one of them: it stays so)
    await mark(first, user, [await idOf(first, 1, 2)], false)
    await query(`UPDATE watch_history SET updated_at = NOW() - INTERVAL '3 days' WHERE media_item_id = $1`, [first])
    const before = await one<{ at: Date }>('SELECT MAX(updated_at) AS at FROM watch_history WHERE media_item_id = $1', [first])

    expect((await request(app).delete(`/api/media/${first}`).set(admin)).status).toBe(200)
    expect(await one('SELECT 1 FROM watch_history WHERE media_item_id = $1', [first])).toBeUndefined()
    expect(await remembered()).toBe(5)

    // VOSTFR, under the name Nexus gives for Jellyfin: another folder, other files
    const again = await show('Mémoire de Série (2007) [tmdbid-9970001]',
      ['Season 01/S S01E01.mkv', 'Season 01/S S01E02.mkv', 'Season 01/S S01E03.mkv'], { title: 'Mémoire de Série !' })
    expect(again).not.toBe(first)
    expect(await seen(again, FIXTURES.user.id)).toEqual(['1x1 vu', '1x3 600'])
    expect(await seen(again, FIXTURES.other.id)).toEqual([])
    // As it was, not as if it had just been watched: « Reprendre » keeps its order
    const after = await one<{ at: Date }>('SELECT MAX(updated_at) AS at FROM watch_history WHERE media_item_id = $1', [again])
    expect(Math.abs(after.at.getTime() - before.at.getTime())).toBeLessThan(5000)
    expect(await one('SELECT rating FROM user_ratings WHERE media_item_id = $1 AND user_id = $2', [again, FIXTURES.user.id])).toEqual({ rating: 9 })
    expect(await one('SELECT user_id FROM favorites WHERE media_item_id = $1', [again])).toEqual({ user_id: FIXTURES.user.id })

    // Season 2 comes later: its turn then
    expect(await remembered()).toBe(1)
    await show('Mémoire de Série (2007) [tmdbid-9970001]', ['Season 02/S S02E01.mkv'])
    expect(await seen(again, FIXTURES.other.id)).toEqual(['2x1 vu'])
    expect(await remembered()).toBe(0)
  })

  it('« Marquer comme non vu » after it came back is for good: no scan brings it again', async () => {
    const first = await show('A', ['S01E01.mkv'])
    await mark(first, user, [await idOf(first, 1, 1)])
    await request(app).delete(`/api/media/${first}`).set(admin)
    const again = await show('B', ['S01E01.mkv'])
    expect(await seen(again, FIXTURES.user.id)).toEqual(['1x1 vu'])
    await mark(again, user, [await idOf(again, 1, 1)], false)
    await show('B', ['S01E01.mkv', 'S01E02.mkv'])
    await recallSeen()
    expect(await seen(again, FIXTURES.user.id)).toEqual([])
  })

  it('episodes deleted alone, then downloaded again: the series had stayed', async () => {
    const id = await show('A', ['S01E01.mkv', 'S01E02.mkv'], { tmdb: null })
    const e1 = await idOf(id, 1, 1)
    await mark(id, user, [e1, await idOf(id, 1, 2)])
    expect((await request(app).post(`/api/media/${id}/episodes/delete`).set(admin).send({ ids: [e1] })).status).toBe(200)
    expect(await seen(id, FIXTURES.user.id)).toEqual(['1x2 vu'])
    // Its title changed meanwhile (matched on TMDB): it is the same row
    await query(`UPDATE media_items SET title = 'Mémoire de tout autre chose', tmdb_id = $2 WHERE id = $1`, [id, SHOW])
    write(path.join(SERIES, 'A', 'VOSTFR', 'Saison_1', 'E01.mp4'))
    await scanShowEpisodes(path.join(SERIES, 'A'), id)
    expect(await seen(id, FIXTURES.user.id)).toEqual(['1x1 vu', '1x2 vu'])
  })

  it('an episode whose file is replaced (a better picture, another name) is still « vu »', async () => {
    const id = await show('A', ['VF/Saison_1/E01.mp4'])
    await mark(id, user, [await idOf(id, 1, 1)])
    fs.rmSync(path.join(SERIES, 'A', 'VF'), { recursive: true })
    write(path.join(SERIES, 'A', 'Season 01', 'A S01E01.mkv'))
    await scanShowEpisodes(path.join(SERIES, 'A'), id)
    expect(await seen(id, FIXTURES.user.id)).toEqual(['1x1 vu'])
    expect(await remembered()).toBe(0)
  })

  it('a film deleted, and a film whose file is moved by hand', async () => {
    const hint = (file: string) => write(path.join(path.dirname(file), `.${path.basename(file)}.nexus.json`), JSON.stringify({ tmdb_id: FILM }))
    const film = async (name: string) => {
      const file = path.join(FILMS, name)
      write(file); hint(file)
      await MediaScanner.scanFilms()
      return (await one<{ id: string }>('SELECT id FROM media_items WHERE file_path = $1', [file])).id
    }
    const first = await film('VF/Memoire_de_Film_2020.mp4')
    await play(first, user, 3000, undefined, 7200)
    await play(first, other, 7100, undefined, 7200)
    expect((await request(app).delete(`/api/media/${first}`).set(admin)).status).toBe(200)

    const again = await film('Memoire.de.Film.2020.MULTi.1080p.mkv')
    expect(await seen(again, FIXTURES.user.id)).toEqual(['film 3000'])
    expect(await seen(again, FIXTURES.other.id)).toEqual(['film vu'])

    // By hand: the scan forgets the old file's row, then finds the new one
    fs.rmSync(path.join(FILMS, 'Memoire.de.Film.2020.MULTi.1080p.mkv'))
    await MediaScanner.pruneDeleted('film', true)
    const moved = await film('Memoire de Film (2020)/Memoire de Film (2020).mkv')
    expect(moved).not.toBe(again)
    expect(await seen(moved, FIXTURES.user.id)).toEqual(['film 3000'])
    expect(await remembered()).toBe(0)
  })

  it('found only later (its ids came after its files): given back at the end of the next scan', async () => {
    const first = await show('A', ['S01E01.mkv'])
    await mark(first, user, [await idOf(first, 1, 1)])
    await request(app).delete(`/api/media/${first}`).set(admin)
    // TMDB did not answer: the folder's name, no id
    const again = await show('tbbt', ['S01E01.mkv'], { title: 'tbbt', tmdb: null })
    expect(await seen(again, FIXTURES.user.id)).toEqual([])
    await query('UPDATE media_items SET tmdb_id = $2 WHERE id = $1', [again, SHOW])
    await MediaScanner.scanSeries()
    expect(await seen(again, FIXTURES.user.id)).toEqual(['1x1 vu'])
  })

  it('another title of the same name takes nothing: another TMDB id, another year, a film for a series', async () => {
    const first = await show('A', ['S01E01.mkv'], { year: 1990 })
    await mark(first, user, [await idOf(first, 1, 1)])
    await request(app).delete(`/api/media/${first}`).set(admin)

    const remake = await show('B', ['S01E01.mkv'], { tmdb: FILM })
    const later = await show('C', ['S01E01.mkv'], { tmdb: null, year: 2022 })
    const { id: film } = await one<{ id: string }>(
      `INSERT INTO media_items (type, title, file_path, tmdb_id) VALUES ('film', 'Mémoire de Série', $1, $2) RETURNING id`, [path.join(FILMS, 'x.mkv'), SHOW])
    await recallSeen()
    for (const id of [remake, later, film]) expect(await seen(id, FIXTURES.user.id)).toEqual([])
    expect(await remembered()).toBe(1)
    // The same name, a year apart, no id to say otherwise: it is the one (an anime library this time: same ids only)
    const anime = await show('D', ['S01E01.mkv'], { type: 'anime', tmdb: null, year: 1990 })
    expect(await seen(anime, FIXTURES.user.id)).toEqual([])
    const same = await show('E', ['S01E01.mkv'], { title: 'memoire de serie', tmdb: null, year: 1991 })
    expect(await seen(same, FIXTURES.user.id)).toEqual(['1x1 vu'])
  })

  it('a series put among the animes is the same one (same TMDB series)', async () => {
    const first = await show('A', ['S01E01.mkv'])
    await mark(first, user, [await idOf(first, 1, 1)])
    await request(app).delete(`/api/media/${first}`).set(admin)
    const anime = await show('B', ['S01E01.mkv'], { type: 'anime', title: 'Kioku' })
    expect(await seen(anime, FIXTURES.user.id)).toEqual(['1x1 vu'])
  })

  it('a manga deleted and downloaded again: its chapters are « lu », in the version that was read', async () => {
    const scan = async (folder: string, chapters: string[]) => {
      const dir = path.join(SCANS, folder)
      for (const c of chapters) write(path.join(dir, c, '001.jpg'))
      const { id } = await one<{ id: string }>(
        `INSERT INTO media_items (type, title, file_path) VALUES ('manga', 'Mémoire de Manga', $1)
         ON CONFLICT (file_path) DO UPDATE SET title = EXCLUDED.title RETURNING id`, [dir])
      await MediaScanner.scanChapters(dir, folder)
      return id
    }
    const read = async (id: string) => (await query<{ s: string }>(
      `SELECT c.chapter_number::float || ' ' || COALESCE(c.language, '') || ' ' || CASE WHEN r.completed THEN 'lu' ELSE r.current_page::text END AS s
         FROM read_history r JOIN chapters c ON c.id = r.chapter_id WHERE r.media_item_id = $1 AND r.user_id = $2 ORDER BY 1`, [id, FIXTURES.user.id])).rows.map((r) => r.s)
    const first = await scan('Memoire_de_Manga', ['VF/Chapitre 1', 'VF/Chapitre 2', 'VF Couleur/Chapitre 2'])
    const { rows } = await query<{ id: string; chapter_number: string; language: string }>('SELECT id, chapter_number, language FROM chapters WHERE media_item_id = $1', [first])
    const at = (n: number, lang: string) => rows.find((r) => Number(r.chapter_number) === n && r.language === lang)!.id
    await query(`INSERT INTO read_history (user_id, media_item_id, chapter_id, current_page, completed) VALUES ($1, $2, $3, 20, TRUE), ($1, $2, $4, 7, FALSE)`,
      [FIXTURES.user.id, first, at(1, 'VF'), at(2, 'VF Couleur')])
    const had = await read(first)
    expect(had).toHaveLength(2)
    expect((await request(app).delete(`/api/media/${first}`).set(admin)).status).toBe(200)
    expect(await read(await scan('Mémoire de Manga', ['VF/Chapitre 1', 'VF/Chapitre 2', 'VF Couleur/Chapitre 2']))).toEqual(had)
  })

  it('an account deleted takes its memory with it', async () => {
    const { id: gone } = await one<{ id: string }>(
      `INSERT INTO users (username, email, password) VALUES ('memoire', 'memoire@accounts.test', 'x')
       ON CONFLICT (username) DO UPDATE SET password = 'x' RETURNING id`, [])
    const first = await show('A', ['S01E01.mkv'])
    await query('INSERT INTO watch_history (user_id, media_item_id, episode_id, completed) VALUES ($1, $2, $3, TRUE)', [gone, first, await idOf(first, 1, 1)])
    await request(app).delete(`/api/media/${first}`).set(admin)
    expect(await remembered()).toBe(1)
    expect((await request(app).delete(`/api/users/${gone}`).set(admin)).status).toBe(200)
    expect(await remembered()).toBe(0)
  })
})

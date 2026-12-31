import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import request from 'supertest'
import sharp from 'sharp'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { makeToken, testAccount } from '../helpers'
import { forgetCodes } from '../../src/services/tv/login'
import { forgetSessions } from '../../src/services/sessions'
import { cleanTvImageCache } from '../../src/services/cacheCleanup'
import { logger } from '../../src/utils/logger'

/** What the televisions' app shows and plays, from a television signed in like a real one. */
const ROOT = path.join(process.env.MEDIA_ROOT!, 'tv-app')
const CACHE = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-tv-'))
const FILMS = path.join(ROOT, 'Films'), SERIES = path.join(ROOT, 'Séries'), VIDEOS = path.join(ROOT, 'YouTube')
const FILM = path.join(FILMS, 'Dernier rivage (2024)', 'Dernier rivage (2024).mkv')
const FILM_4K = path.join(FILMS, 'Dernier rivage (2024)', 'Dernier rivage (2024) VOSTFR 2160p.avi')
const SHOW = path.join(SERIES, 'Les Veilleurs (2025)')
const ENV = { FILMS_PATH: FILMS, SERIES_PATH: SERIES, YOUTUBE_PATH: VIDEOS, TRICKPLAY_CACHE_DIR: path.join(CACHE, 'trickplay'), TV_IMAGE_CACHE_DIR: path.join(CACHE, 'pictures') }
const before = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]))

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` })
let token = '', me = '', other = ''
const id: Record<string, string> = {}

const get = (url: string, t = token) => request(app).get(url).set(bearer(t))
const post = (url: string, body: object = {}, t = token) => request(app).post(url).set(bearer(t)).send(body)
const data = async (r: request.Test, status = 200) => { const res = await r; expect([res.status, res.body.error]).toEqual([status, undefined]); return res.body.data }
/** A television signed in on this account, what it can play said at its start */
async function television(account: string) {
  const { code, deviceCode } = await data(request(app).post('/api/auth/tv/code').set('X-Forwarded-For', '203.0.113.77').send({ platform: 'roku', name: 'Salon', model: 'Roku', app: '1.0.0' }), 201)
  await request(app).post(`/api/auth/tv/code/${code}`).set(bearer(makeToken('user', 'access', account))).send({ accept: true }).expect(200)
  const { accessToken } = await data(request(app).post('/api/auth/tv/poll').send({ deviceCode }))
  await data(post('/api/tv/start', { app: '1.2.0', caps: ROKU }, accessToken))
  return accessToken as string
}
const row = async (sql: string, params: unknown[]) => (await query<{ id: string }>(sql, params)).rows[0].id
const clear = async () => {
  await query(`DELETE FROM media_items WHERE file_path LIKE $1`, [`${ROOT}/%`])
  await query('DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])', [[me, other]])
  await query('DELETE FROM tv_choices WHERE user_id = ANY($1::uuid[])', [[me, other]])
}

const ROKU = { containers: ['mkv'], video: ['h264'], audio: ['ac3'], height: 1080 }

beforeAll(async () => {
  Object.assign(process.env, ENV)
  fs.rmSync(ROOT, { recursive: true, force: true })
  for (const d of [path.dirname(FILM), path.join(SHOW, 'VF'), path.join(SHOW, 'VOSTFR'), VIDEOS]) fs.mkdirSync(d, { recursive: true })
  const srt = path.join(CACHE, 'fr.srt')
  fs.writeFileSync(srt, '1\n00:00:01,000 --> 00:00:03,000\n<i>Bonjour</i>\n\n2\n00:01:10,500 --> 00:01:12,000\nAu revoir\n')
  const picture = (s: number) => ['-f', 'lavfi', '-i', `testsrc=size=320x180:rate=5:duration=${s},format=yuv420p`]
  const sound = (s: number, hz: number) => ['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${s}`]
  const ff = (...args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args])
  // French in Dolby, the original in AAC, French subtitles inside, forced ones beside
  ff(...picture(100), ...sound(100, 300), ...sound(100, 500), '-i', srt, '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:s',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-c:a:0', 'ac3', '-c:a:1', 'aac', '-c:s', 'srt',
    '-metadata:s:a:0', 'language=fre', '-metadata:s:a:1', 'language=ice', '-metadata:s:s:0', 'language=fre', FILM)
  fs.writeFileSync(FILM.replace(/\.mkv$/, '.fr.forced.srt'), '1\n00:00:05,000 --> 00:00:06,000\nSORTIE\n')
  ff(...picture(100), ...sound(100, 300), '-c:v', 'mpeg4', '-c:a', 'mp3', FILM_4K)
  const small = path.join(CACHE, 'small.mp4')
  ff(...picture(40), ...sound(40, 300), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-c:a', 'aac', '-shortest', small)
  const files = ['VF/S01E01.mp4', 'VOSTFR/S01E01.mp4', 'VF/S01E02.mp4', 'VF/S02E01.mp4', 'VF/S00E01.mp4']
  for (const f of files) fs.copyFileSync(small, path.join(SHOW, f))
  fs.copyFileSync(small, path.join(VIDEOS, 'Clip.mp4'))
  await sharp({ create: { width: 600, height: 900, channels: 3, background: '#c02020' } }).jpeg().toFile(path.join(FILMS, 'poster.jpg'))

  me = await testAccount('tv-alice')
  other = await testAccount('tv-bob')
  await clear()
  // (a TMDB id no other test uses: another file that groups the versions, library-wide, would part these two without it)
  id.film = await row(`INSERT INTO media_items (type, title, file_path, tmdb_id, year, genres, overview, duration, imdb_rating, imdb_votes, poster_path, backdrop_path)
    VALUES ('film', 'Dernier rivage', $1, 9990003, 2024, '{Drame,Aventure}', 'Une île.', 6720, 8.1, 1000, $2, $2) RETURNING id`, [FILM, path.join(FILMS, 'poster.jpg')])
  id.vo = await row(`INSERT INTO media_items (type, title, file_path, tmdb_id, version_of) VALUES ('film', 'Dernier rivage', $1, 9990003, $2) RETURNING id`, [FILM_4K, id.film])
  for (let i = 0; i < 3; i++) await query(`INSERT INTO media_items (type, title, file_path, genres, rating) VALUES ('film', $1, $2, '{Drame}', $3)`, [`Trois voiles ${i}`, `${FILMS}/voiles${i}.mkv`, 5 + i])
  id.show = await row(`INSERT INTO media_items (type, title, file_path, year, genres) VALUES ('serie', 'Les Veilleurs', $1, 2025, '{Drame}') RETURNING id`, [SHOW])
  const ep = (key: string, season: number, n: number, file: string, title: string | null, of: string | null = null) =>
    row(`INSERT INTO episodes (media_item_id, season, episode_number, title, file_path, duration, version_of) VALUES ($1, $2, $3, $4, $5, 2400, $6) RETURNING id`,
      [id.show, season, n, title, path.join(SHOW, file), of]).then((v) => { id[key] = v })
  await ep('e1', 1, 1, files[0], 'Le sentier')
  await ep('e1vo', 1, 1, files[1], 'Le sentier', id.e1)
  await ep('e2', 1, 2, files[2], 'Épisode 2')
  await ep('e3', 2, 1, files[3], null)
  await ep('s1', 0, 1, files[4], 'Les coulisses')
  id.clip = await row(`INSERT INTO media_items (type, title, file_path, channel, duration) VALUES ('youtube', 'Clip', $1, 'Arte', 720) RETURNING id`, [path.join(VIDEOS, 'Clip.mp4')])
  forgetCodes()
  forgetSessions()
  token = await television(me)
}, 60_000)

afterAll(async () => {
  await clear()
  for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.rmSync(CACHE, { recursive: true, force: true })
})

describe('the app opens', () => {
  it('its menu holds what the account has, and what it can play is kept with its session', async () => {
    const start = await data(post('/api/tv/start', { app: '1.2.0', caps: ROKU }))
    expect(start.menu.map((m: { id: string }) => m.id)).toEqual(expect.arrayContaining(['recherche', 'accueil', 'films', 'series', 'youtube', 'liste', 'iptv', 'reglages']))
    expect(start).toMatchObject({ home: 'accueil', user: { name: 'tv-alice', initial: 'T' }, search: 'Film, série, chaîne…' })
    const { rows } = await query(`SELECT t.app_version, t.caps FROM tv_devices t JOIN refresh_tokens r ON r.id = t.session_id WHERE r.user_id = $1`, [me])
    expect(rows[0]).toMatchObject({ app_version: '1.2.0', caps: { containers: ['mp4', 'mkv'], video: ['h264'], audio: ['aac', 'mp3', 'ac3'], height: 1080 } })
  })

  it('« IPTV seulement »: the IPTV, the search, the settings', async () => {
    await query('UPDATE users SET can_media = FALSE WHERE id = $1', [other])
    try {
      const t = await television(other)
      const start = await data(post('/api/tv/start', {}, t))
      expect(start.menu.map((m: { id: string }) => m.id)).toEqual(['recherche', 'iptv', 'reglages'])
      expect(start).toMatchObject({ home: 'iptv', search: 'Nom de la chaîne…' })
      expect((await get('/api/tv/page/films', t)).status).toBe(403)
      expect((await get(`/api/tv/title/${id.film}`, t)).status).toBe(403)
      expect((await post('/api/tv/play', { id: id.film }, t)).status).toBe(403)
      expect((await post('/api/tv/favorite', { id: id.film, on: true }, t)).status).toBe(403)
      expect(await data(get('/api/tv/search?q=rivage', t))).toMatchObject({ shelves: [], empty: 'Aucun résultat pour « rivage »' })
    } finally { await query('UPDATE users SET can_media = TRUE WHERE id = $1', [other]); forgetSessions() }
  })

  it('« Médias »: everything but the IPTV', async () => {
    await query('UPDATE users SET can_iptv = FALSE WHERE id = $1', [other])
    try {
      const t = await television(other)
      const start = await data(post('/api/tv/start', {}, t))
      expect(start.menu.map((m: { id: string }) => m.id)).not.toContain('iptv')
      expect(start).toMatchObject({ home: 'accueil', search: 'Film, série, anime…' })
      expect((await get('/api/tv/page/iptv', t)).status).toBe(403)
      expect((await data(get('/api/tv/search?q=rivage', t))).shelves).toHaveLength(1)
    } finally { await query('UPDATE users SET can_iptv = TRUE WHERE id = $1', [other]); forgetSessions() }
  })

  it('without a session, nothing', async () => {
    for (const url of ['/api/tv/page/accueil', '/api/tv/list?of=films', '/api/tv/search?q=a', `/api/tv/preview?path=${encodeURIComponent(FILM)}&i=0`]) {
      expect((await request(app).get(url)).status).toBe(401)
    }
  })
})

describe('pages', () => {
  it('a library: its shelves, the words of its cards', async () => {
    const page = await data(get('/api/tv/page/films'))
    expect(page).toMatchObject({ style: 'browse', title: 'Films', empty: null })
    const shelves = Object.fromEntries(page.shelves.map((s: { id: string }) => [s.id, s]))
    expect(shelves.recents.more).toBe('of=films')
    expect(shelves['genre:Drame'].more).toBe('of=films&genre=Drame')
    const card = shelves.recents.items.find((c: { id: string }) => c.id === id.film)
    expect(card).toMatchObject({ act: 'title', title: 'Dernier rivage', facts: 'Film · 2024 · Drame · 1 h 52', rating: '8,1', overview: 'Une île.' })
    expect(card.poster).toMatch(/^\/api\/images\/media\/[0-9a-f-]+\/poster\?v=\w+&shape=poster$/)
    // A film's other file is not a title of its own
    expect(shelves.recents.items.some((c: { id: string }) => c.id === id.vo)).toBe(false)
    expect((await get('/api/tv/page/terminal')).status).toBe(404)
  })

  it('a whole list, a genre, a YouTube channel', async () => {
    expect(await data(get('/api/tv/list?of=films&genre=Aventure'))).toMatchObject({ title: 'Aventure', sub: '1 film', total: 1, next: null, style: 'poster' })
    expect(await data(get('/api/tv/list?of=youtube&genre=Arte'))).toMatchObject({ title: 'Arte', style: 'video', items: [{ act: 'play', sub: 'Arte · 12 min' }] })
    expect((await data(get('/api/tv/list?of=films&page=500'))).items).toEqual([])
    expect((await get('/api/tv/list?of=users')).status).toBe(422)
  })

  it('search: titles, whatever the accents, and videos', async () => {
    const found = await data(get(`/api/tv/search?q=${encodeURIComponent('veilleur')}`))
    expect(found.shelves[0]).toMatchObject({ id: 'titres', title: 'Films et séries' })
    expect(found.shelves[0].items[0]).toMatchObject({ id: id.show, facts: 'Série · 2025 · Drame · 2 saisons' })
    expect((await data(get('/api/tv/search?q=clip'))).shelves.find((s: { id: string }) => s.id === 'videos').items[0].id).toBe(id.clip)
    expect((await data(get('/api/tv/search'))).empty).toBeNull()
  })

  it('« Ma liste »: in and out, seen on the page and in the title', async () => {
    await data(post('/api/tv/favorite', { id: id.vo, on: true }))
    await data(post('/api/tv/favorite', { id: id.film, on: true }))
    expect((await data(get('/api/tv/page/liste'))).shelves).toMatchObject([{ id: 'films', items: [{ id: id.film }] }])
    expect((await data(get(`/api/tv/title/${id.film}`))).favorite).toBe(true)
    const hero: { id: string; favorite: boolean }[] = (await data(get('/api/tv/page/accueil'))).hero
    expect(hero.length).toBeGreaterThan(0)
    expect(hero.map((c) => c.favorite)).toEqual(hero.map((c) => c.id === id.film))
    await data(post('/api/tv/favorite', { id: id.film, on: false }))
    expect(await data(get('/api/tv/page/liste'))).toMatchObject({ shelves: [], empty: { title: 'Ta liste est vide' } })
    expect((await post('/api/tv/favorite', { id: id.film })).status).toBe(422)
  })
})

describe('a film', () => {
  it('its page: « Lecture », then « Reprendre » where it was left', async () => {
    const page = await data(get(`/api/tv/title/${id.film}`))
    expect(page).toMatchObject({ play: { label: 'Lecture', sub: null, progress: null }, restart: false, tabs: [], episodes: [] })
    expect(page.shelves[0]).toMatchObject({ title: 'Du même genre' })
    // Two files: the French one first, since nothing was chosen
    expect(page.versions.options).toHaveLength(2)
    expect(page.versions.options.find((o: { on: boolean }) => o.on).id).toBe(`v:${id.film}`)

    await data(post('/api/tv/progress', { id: id.film, position: 40.4, duration: 100 }))
    expect(await data(get(`/api/tv/title/${id.film}`))).toMatchObject({ play: { label: 'Reprendre', sub: '1 min restante', progress: 0.4 }, restart: true })
    const home = await data(get('/api/tv/page/accueil'))
    expect(home.shelves[0]).toMatchObject({ id: 'reprendre', style: 'wide', items: [{ id: id.film, act: 'play', sub: '1 min restante', progress: 0.4 }] })
  })

  it('played as it is, where it was left; sound and subtitles in the panel', async () => {
    const p = await data(post('/api/tv/play', { id: id.film }))
    expect(p).toMatchObject({
      mode: 'direct', format: 'mkv', over: '', title: 'Dernier rivage', position: 40, offset: 0, same: false, conversion: null, version: id.film,
      audio: { index: 0, langs: ['fr', 'fre', 'fra'], count: 2 }, next: null, save: { id: id.film, episodeId: null }, hint: 'Gardé pour ce film.',
    })
    expect(Math.round(p.duration)).toBe(100)
    expect(p.panel.map((s: { title: string }) => s.title)).toEqual(['Version', 'Langue', 'Sous-titres'])
    expect(p.panel[1].items).toEqual([{ id: 'a:0', label: 'Français', note: 'VF', on: true }, { id: 'a:1', label: 'Islandais', note: 'VO', on: false }])
    // In French: only the forced subtitles
    expect(p.panel[2].items.find((i: { on: boolean }) => i.on).label).toBe('Français (forcés)')
    expect(await data(get(p.cues))).toEqual([[5, 6, 'SORTIE']])
    // The file itself, by pieces
    const part = await request(app).get(p.url).set('Range', 'bytes=0-99')
    expect([part.status, part.headers['content-type']]).toEqual([206, 'video/x-matroska'])
    expect((await data(post('/api/tv/play', { id: id.film, restart: true }))).position).toBe(0)
  })

  it('another sound: the same file goes on, French subtitles come with it, and it is kept', async () => {
    const p = await data(post('/api/tv/play', { id: id.film }))
    const q = await data(post('/api/tv/play', { id: id.film, choose: 'a:1', key: p.key, version: p.version, position: 52 }))
    expect(q).toMatchObject({ same: true, url: null, key: p.key, position: 52, audio: { index: 1 } })
    // Kept: for the next time, and for this account only
    expect((await data(post('/api/tv/play', { id: id.film }))).audio.index).toBe(1)
    expect((await data(post('/api/tv/play', { id: id.film }, await television(other)))).audio.index).toBe(0)
    // Subtitles chosen, then none
    const inside = q.panel[2].items.find((i: { id: string }) => i.id.startsWith('s:e:'))
    const s = await data(post('/api/tv/play', { id: id.film, choose: inside.id, key: p.key, version: p.version, position: 52 }))
    const cues: [number, number, string][] = await data(get(s.cues))
    expect(cues.map(([from, to, text]) => [from.toFixed(1), to.toFixed(1), text])).toEqual([['1.0', '3.0', 'Bonjour'], ['70.5', '72.0', 'Au revoir']])
    const off = await data(post('/api/tv/play', { id: id.film, choose: 's:off', key: p.key, version: p.version }))
    expect(off.cues).toBeNull()
    expect((await data(post('/api/tv/play', { id: id.film }))).cues).toBeNull()
    await data(post('/api/tv/play', { id: id.film, choose: 'a:0' }))
  })

  it('a file that does not play here comes as a stream, then made again, then said so', async () => {
    const ask = (failed: string[], why?: string) => post('/api/tv/play', { id: id.film, version: id.film, position: 30, failed, why })
    const warned = jest.spyOn(logger, 'warn').mockImplementation(() => logger)
    const p = await data(ask(['direct'], 'malformed\ndata -3'))
    expect(warned.mock.calls).toEqual([[`Television Roku (app 1.2.0): direct of ${id.film} did not play: malformed data -3`]])
    warned.mockRestore()
    expect(p).toMatchObject({ mode: 'remux', format: 'hls', position: 30, offset: 0, audio: null })
    for (let i = 0; i < 100 && !(await data(request(app).get(p.status))).ready; i++) await new Promise((r) => setTimeout(r, 100))
    const list = await request(app).get(p.url)
    expect(list.text).toContain('#EXT-X-PLAYLIST-TYPE:VOD')
    // A player that adds the playlist's own words to its address again
    expect((await request(app).get(`${p.url}&${p.url.split('?')[1]}`)).text).toBe(list.text)
    const seg = list.text.split('\n').find((l) => l.startsWith('seg'))!
    expect((await request(app).get(`/api/files/transcode/${p.conversion}/${seg}`)).headers['content-type']).toBe('video/mp2t')
    expect((await data(ask(['direct', 'remux']))).mode).toBe('transcode')
    const none = await ask(['direct', 'remux', 'transcode'])
    expect([none.status, none.body.code]).toEqual([422, 'CANNOT_PLAY'])
    expect((await request(app).delete(`/api/files/transcode/${p.conversion}`).set(bearer(token))).status).toBe(200)
  })

  it('another version, from the player or from the page', async () => {
    const p = await data(post('/api/tv/play', { id: id.film, choose: `v:${id.vo}`, position: 10 }))
    expect(p).toMatchObject({ version: id.vo, mode: 'transcode' })
    expect((await data(get(`/api/tv/title/${id.film}`))).versions.options.find((o: { on: boolean }) => o.on).id).toBe(`v:${id.vo}`)
    await request(app).post(`/api/tv/title/${id.film}/choose`).set(bearer(token)).send({ choose: `v:${id.film}` }).expect(200)
    expect((await data(post('/api/tv/play', { id: id.film }))).version).toBe(id.film)
    expect((await post('/api/tv/play', { id: id.film, choose: `v:${id.show}` })).status).toBe(404)
    expect((await post(`/api/tv/title/${id.film}/choose`, { choose: 'l:VF' })).status).toBe(404)
  })

  it('a file that is gone says so', async () => {
    const { rows } = await query<{ id: string }>(`SELECT id FROM media_items WHERE title = 'Trois voiles 0'`)
    expect((await post('/api/tv/play', { id: rows[0].id })).status).toBe(404)
  })
})

describe('a series', () => {
  it('its page: seasons, episodes, languages', async () => {
    const page = await data(get(`/api/tv/title/${id.show}`))
    expect(page.tabs.map((t: { label: string }) => t.label)).toEqual(['Saison 1', 'Saison 2', 'Spéciaux'])
    expect(page).toMatchObject({ play: { label: 'Lecture · S1, É1', episodeId: id.e1 }, tab: '1', focus: id.e1 })
    expect(page.episodes).toMatchObject([{ id: id.e1, line: 'Épisode 1 · 40 min', title: 'Le sentier', watched: false }, { id: id.e2, title: 'Épisode 2' }])
    expect(page.versions).toMatchObject({ label: 'VF', options: [{ id: 'l:VF', note: '4 épisodes', on: true }, { id: 'l:VOSTFR', note: '1 épisode', on: false }] })
    expect(await data(get(`/api/tv/title/${id.show}/episodes?tab=0`))).toMatchObject({ tab: '0', episodes: [{ id: id.s1, line: 'Spécial 1 · 40 min' }] })
    // Over the player: the season of the episode being watched
    const around = await data(get(`/api/tv/title/${id.show}/episodes?around=${id.s1}`))
    expect(around).toMatchObject({ tab: '0', episodes: [{ id: id.s1 }] })
    expect(around.tabs).toEqual(page.tabs)
    expect(await data(get(`/api/tv/title/${id.show}/episodes`))).toMatchObject({ tab: '1', episodes: [{ id: id.e1 }, { id: id.e2 }] })
    expect((await get(`/api/tv/title/${id.show}/episodes?tab=9`)).status).toBe(404)
  })

  it('played from the page: the episode, the next one, what was watched', async () => {
    const p = await data(post('/api/tv/play', { id: id.show }))
    expect(p).toMatchObject({ over: 'Les Veilleurs', title: 'S1, É1 · Le sentier', mode: 'direct', format: 'mp4', next: { episodeId: id.e2, label: 'S1, É2' }, save: { id: id.show, episodeId: id.e1 } })
    await data(post('/api/tv/progress', { ...p.save, position: 39, duration: 40 }))
    const page = await data(get(`/api/tv/title/${id.show}`))
    expect(page).toMatchObject({ play: { label: 'Lecture · S1, É2' }, focus: id.e2 })
    expect(page.episodes[0].watched).toBe(true)
    await data(post('/api/tv/progress', { id: id.show, episodeId: id.e2, position: 600, duration: 2400 }))
    const doing = await data(get(`/api/tv/title/${id.show}`))
    expect(doing).toMatchObject({ play: { label: 'Reprendre · S1, É2', sub: '30 min restantes', progress: 0.25 }, restart: true })
    expect(doing.episodes[1]).toMatchObject({ line: 'En cours · Épisode 2 · 40 min', progress: 0.25 })
    expect((await data(get('/api/tv/page/series'))).shelves[0].items[0]).toMatchObject({ sub: 'S1, É2 · 30 min restantes', episodeId: id.e2 })
    // The last episode of a season is followed by the next season
    expect((await data(post('/api/tv/play', { id: id.show, episodeId: id.e2 }))).next.episodeId).toBe(id.e3)
    expect((await data(post('/api/tv/play', { id: id.show, episodeId: id.s1 }))).next).toBeNull()
  })

  it('in another language, for all its episodes', async () => {
    await data(post(`/api/tv/title/${id.show}/choose`, { choose: 'l:VOSTFR' }))
    const p = await data(post('/api/tv/play', { id: id.show, episodeId: id.e1 }))
    expect(p.version).toBe(id.e1vo)
    expect(p.panel[0].items).toMatchObject([{ label: 'VF', on: false }, { label: 'VOSTFR', on: true }])
    // An episode without it plays in the language it has
    expect((await data(post('/api/tv/play', { id: id.show, episodeId: id.e2 }))).version).toBeNull()
    await data(post('/api/tv/play', { id: id.show, episodeId: id.e1, choose: `v:${id.e1}` }))
    expect((await data(get(`/api/tv/title/${id.show}`))).versions.label).toBe('VF')
  })
})

describe('pictures', () => {
  it('cut to their place, their corners round', async () => {
    const { poster, back } = (await data(get(`/api/tv/title/${id.film}`))).card
    const res = await request(app).get(poster).expect(200)
    expect(res.headers['content-type']).toBe('image/webp')
    const { data: raw, info } = await sharp(res.body as Buffer).raw().toBuffer({ resolveWithObject: true })
    expect([info.width, info.height, info.channels]).toEqual([300, 450, 4])
    expect([raw[3], raw[(225 * 300 + 150) * 4 + 3]]).toEqual([0, 255])
    const wide = await request(app).get(back).expect(200)
    expect(wide.headers['content-type']).toBe('image/jpeg')
    expect(await sharp(wide.body as Buffer).metadata()).toMatchObject({ width: 1280, height: 720 })
    // Another shape than the known ones: the picture as it is
    const plain = await request(app).get(`/api/images/media/${id.film}/poster?shape=9999x9999`).expect(200)
    expect(await sharp(plain.body as Buffer).metadata()).toMatchObject({ width: 600, height: 900 })
  })

  it('flags', async () => {
    const res = await request(app).get('/api/images/flag/fr').expect(200)
    expect(await sharp(res.body as Buffer).metadata()).toMatchObject({ format: 'png', width: 72, height: 48 })
    for (const bad of ['zz', 'fra', '..%2f..%2fpackage']) expect((await request(app).get(`/api/images/flag/${bad}`)).status).toBe(404)
  })

  it('the bar of the player: one picture at a time', async () => {
    let p = await data(post('/api/tv/play', { id: id.film, version: id.film }))
    for (let i = 0; i < 100 && !p.previews.ready; i++) {
      await new Promise((r) => setTimeout(r, 200))
      p = { ...p, previews: await data(get(p.previewsUrl)) }
    }
    expect(p.previews).toMatchObject({ ready: true, interval: 10, count: 10, width: 352, height: 198 })
    const res = await request(app).get(`${p.previews.url}3`).expect(200)
    expect(await sharp(res.body as Buffer).metadata()).toMatchObject({ format: 'webp', width: 352, height: 198, hasAlpha: true })
    expect((await request(app).get(`${p.previews.url}99`)).status).toBe(404)
  })

  it('those not asked for a month go', async () => {
    const dir = process.env.TV_IMAGE_CACHE_DIR!
    expect(fs.readdirSync(dir).length).toBeGreaterThan(0)
    expect((await cleanTvImageCache()).removed).toBe(0)
    expect((await cleanTvImageCache(Date.now() + 31 * 86_400_000)).removed).toBeGreaterThan(0)
  })
})

describe('files a television may read', () => {
  it('the library’s only', async () => {
    fs.writeFileSync(path.join(process.env.MEDIA_ROOT!, 'secret.mkv'), 'x')
    for (const url of ['/api/tv/cues?track=f:a.srt&path=', '/api/tv/previews?path=']) {
      expect((await get(url + encodeURIComponent(path.join(process.env.MEDIA_ROOT!, 'secret.mkv')))).status).toBe(403)
    }
    expect((await get(`/api/tv/cues?track=${encodeURIComponent('f:../x.srt')}&path=${encodeURIComponent(FILM)}`)).status).toBe(422)
    expect((await get(`/api/tv/cues?track=e:99&path=${encodeURIComponent(FILM)}`)).status).toBe(404)
  })
})

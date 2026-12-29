import { execFileSync } from 'child_process'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { importCatalogue } from '../../src/services/iptv'
import { convertJobs, stopConversions } from '../../src/services/iptvConvert'
import { holdCatalogue, makeToken, testAccount } from '../helpers'

/** The channels on a television: the shelves, then a stream that plays, whatever its first ones hold. */
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-tv-live-'))
const server = http.createServer((req, res) => {
  const file = path.join(DIR, path.normalize(req.url!.split('?')[0]))
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return }
  res.writeHead(200, { 'Content-Type': file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' })
  res.end(fs.readFileSync(file))
})
let listener: http.Server
let base = ''
let auth = { Authorization: '' }
let release: () => Promise<void>
const live = (body: object) => request(app).post('/api/tv/live').set(auth).send(body)
const data = async (r: request.Test) => { const res = await r; expect([res.status, res.body.error]).toEqual([200, undefined]); return res.body.data }
const before = process.env.NEXUS_INTERNAL_URL

beforeAll(async () => {
  release = await holdCatalogue()
  const me = await testAccount('tv-live')
  auth = { Authorization: `Bearer ${makeToken('user', 'access', me)}` }
  const hls = (name: string, args: string[]) => {
    fs.mkdirSync(path.join(DIR, name))
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25,format=yuv420p', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '8', ...args,
      '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', '-hls_playlist_type', 'vod', path.join(DIR, name, 'index.m3u8')])
  }
  hls('good', ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-c:a', 'aac'])
  hls('old', ['-c:v', 'mpeg2video', '-g', '12', '-c:a', 'mp2'])
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.IPTV_ALLOW_PRIVATE = '1'
  listener = app.listen(0, '127.0.0.1')
  await new Promise<void>((r) => listener.once('listening', () => r()))
  process.env.NEXUS_INTERNAL_URL = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`
  const channel = (id: string, name: string, streams: string[], extra: object = {}) => ({
    id, name, alt_names: [], country: 'FR', categories: ['documentary'], languages: [], logo: null, website: null, network: null,
    streams: streams.map((s) => ({ url: `${base}/${s}/index.m3u8`, title: name, quality: '720p', labels: [] })), ...extra,
  })
  await importCatalogue({
    generated_at: new Date().toISOString(), source: 'api',
    channels: [channel('Good.fr', 'Une bonne', ['good']), channel('Old.fr', 'Vieux format', ['old']), channel('Mix.fr', 'Deux flux', ['gone', 'good']),
      channel('Dead.fr', 'Éteinte', ['gone']), channel('Far.jp', 'Tokyo', ['good'], { country: 'JP', categories: ['news'] })],
    countries: [{ code: 'FR', name: 'France', flag: '🇫🇷', count: 4 }, { code: 'JP', name: 'Japan', flag: '🇯🇵', count: 1 }],
    categories: [{ id: 'documentary', name: 'Documentary', count: 4 }, { id: 'news', name: 'News', count: 1 }], languages: [],
  })
  await query('DELETE FROM iptv_favorites WHERE user_id = $1', [me])
  await query('DELETE FROM iptv_history WHERE user_id = $1', [me])
  await query(`INSERT INTO iptv_epg (channel_id, starts_at, ends_at, title) VALUES ('Good.fr', NOW() - INTERVAL '10 min', NOW() + INTERVAL '20 min', 'Le journal'),
    ('Good.fr', NOW() + INTERVAL '20 min', NOW() + INTERVAL '1 hour', 'La météo')`)
}, 240_000)

afterAll(async () => {
  stopConversions()
  server.close()
  listener.close()
  delete process.env.IPTV_ALLOW_PRIVATE
  if (before === undefined) delete process.env.NEXUS_INTERNAL_URL; else process.env.NEXUS_INTERNAL_URL = before
  await query(`DELETE FROM iptv_epg WHERE channel_id = 'Good.fr'`)
  fs.rmSync(DIR, { recursive: true, force: true })
  await release()
})

it('a channel: its stream, what is on, the others of its country', async () => {
  const d = await data(live({ id: 'Good.fr' }))
  expect(d).toMatchObject({ title: 'Une bonne', sub: 'FR · Documentaires · 720p', converted: false, format: 'hls', tried: ['0'], favorite: false, now: { title: 'Le journal' }, next: { title: 'La météo' } })
  expect(d.next.start - d.now.start).toBe(30 * 60_000)
  expect(d.row.title).toBe('France')
  expect(d.row.items.map((c: { id: string }) => c.id).sort()).toEqual(['Dead.fr', 'Good.fr', 'Mix.fr', 'Old.fr'])
  // It plays: the playlist, then a piece of it, from the addresses given
  const list = await request(app).get(d.url).expect(200)
  const piece = list.text.split('\n').find((l) => l && !l.startsWith('#'))!
  expect((await request(app).get(new URL(piece, `http://x${d.url}`).href.replace('http://x', ''))).status).toBe(200)
})

it('a stream it cannot read comes converted; the next time, at once', async () => {
  const first = await data(live({ id: 'Old.fr' }))
  expect(first).toMatchObject({ converted: false, tried: ['0'] })
  const then = await data(live({ id: 'Old.fr', tried: first.tried }))
  expect(then).toMatchObject({ converted: true, tried: ['0', '0c'], row: null })
  expect((await request(app).get(then.url)).text).toContain('seg000000.ts')
  expect(convertJobs()).toEqual(['Old.fr|0'])
  expect(await data(live({ id: 'Old.fr' }))).toMatchObject({ converted: true })
  const over = await live({ id: 'Old.fr', tried: then.tried })
  expect([over.status, over.body.code, over.body.error]).toEqual([502, 'CHANNEL_DOWN', 'Cette chaîne ne répond pas.'])
}, 60_000)

it('a dead stream: the next one; one that should have played is made again last', async () => {
  const a = await data(live({ id: 'Mix.fr' }))
  const b = await data(live({ id: 'Mix.fr', tried: a.tried }))
  expect([a.url.includes('/0/index'), b.url.includes('/1/index'), b.tried]).toEqual([true, true, ['0', '0c', '1']])
  const c = await data(live({ id: 'Mix.fr', tried: b.tried }))
  expect(c).toMatchObject({ converted: true, tried: ['0', '0c', '1', '1a', '1c'] })
  const dead = await live({ id: 'Dead.fr', tried: ['0'] })
  expect([dead.status, dead.body.code]).toEqual([502, 'CHANNEL_DOWN'])
}, 60_000)

it('shelves and lists: favourites, watched, countries, categories', async () => {
  await data(request(app).post('/api/tv/favorite').set(auth).send({ channel: true, id: 'Far.jp', on: true }))
  const page = await data(request(app).get('/api/tv/page/iptv').set(auth))
  expect(page.style).toBe('iptv')
  expect(page.shelves.map((s: { id: string }) => s.id).slice(0, 2)).toEqual(['recentes', 'favoris'])
  expect(page.shelves.find((s: { id: string }) => s.id === 'country=FR')).toMatchObject({ title: 'France', flag: '/api/images/flag/fr' })
  expect(page.filters.map((f: { label: string }) => f.label)).toEqual(['Catégories', 'Pays'])
  expect(await data(request(app).get('/api/tv/list?of=iptv&country=JP').set(auth))).toMatchObject({ id: 'country=JP', title: 'Japon', sub: '1 chaîne', items: [{ id: 'Far.jp', favorite: true, sub: 'JP · Actualités' }] })
  // Opened from the favourites: the others of the favourites under the player
  expect((await data(live({ id: 'Far.jp', from: 'favoris' }))).row).toMatchObject({ title: 'Favoris', items: [{ id: 'Far.jp' }] })
  expect((await data(live({ id: 'Good.fr', from: 'category=news' }))).row).toMatchObject({ items: [{ id: 'Good.fr' }, { id: 'Far.jp' }] })
  await data(request(app).post('/api/tv/favorite').set(auth).send({ channel: true, id: 'Far.jp', on: false }))
  expect((await data(live({ id: 'Far.jp', from: 'favoris' }))).row.items).toMatchObject([{ id: 'Far.jp', favorite: false }])
  expect((await data(request(app).get('/api/tv/search?q=tokyo').set(auth))).shelves).toMatchObject([{ id: 'chaines', items: [{ id: 'Far.jp' }] }])
})

it('what is not a channel, or not a list, is refused', async () => {
  expect((await live({ id: 'No.fr' })).status).toBe(404)
  expect((await live({ id: '../x' })).status).toBe(422)
  expect((await live({ id: 'Good.fr', tried: ['x'] })).status).toBe(422)
})

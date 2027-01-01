import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { AddressInfo } from 'net'
import { execFileSync } from 'child_process'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { holdCatalogue, makeToken } from '../helpers'
import { checkChannel, checkDueChannels, importCatalogue, nextPassMs, refreshCatalogue, refreshEpg, sourcesChanged } from '../../src/services/iptv'
import { dropSoundOnlyVariants, openUrl, rewritePlaylist } from '../../src/services/iptvProxy'
import { convertJobs, stopConversions } from '../../src/services/iptvConvert'
import net from 'net'

/*
 * IPTV: catalogue queries and filters, favourites / history per user, settings, the stream
 * relay (against a local fake IPTV server), and the Python module driven by the server.
 * Then the second source (Free-TV): its selection and the priority countries first, the stream
 * a check found working, and the lives given as a web page (YouTube…), looked up by a stand-in
 * for yt-dlp.
 * Last: a stream that plays with sound only (MPEG-2 video, a radio), its picture converted by
 * ffmpeg through the relay.
 */

let alice = { Authorization: '' }, bob = { Authorization: '' }
let aliceId = ''
const admin = { Authorization: `Bearer ${makeToken('admin')}` }

// ─── A local fake IPTV server ────────────────────────────────────────────────
const hits: { path: string; ua?: string; referer?: string }[] = []
let base = ''
/** Streams generated with ffmpeg for the conversion tests, served under /gen/ */
const genDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-iptv-gen-'))
const server = http.createServer((req, res) => {
  hits.push({ path: req.url!, ua: req.headers['user-agent'], referer: req.headers.referer })
  const u = req.url!.split('?')[0]
  const send = (code: number, body: string | Buffer, type = 'application/vnd.apple.mpegurl') => { res.writeHead(code, { 'Content-Type': type }); res.end(body) }
  if (u === '/live/master.m3u8') return send(200, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow/index.m3u8\n#EXT-X-MEDIA:TYPE=SUBTITLES,URI="subs/fr.m3u8"\n')
  if (u === '/live/low/index.m3u8') return send(200, '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="../key.bin"\n#EXTINF:6,\nseg1.ts\n#EXTINF:6,\nhttps://cdn.example/abs.ts\n')
  if (u === '/live/low/seg1.ts') return send(200, Buffer.alloc(376, 0x47), 'video/mp2t')
  if (u === '/live/key.bin') return send(200, Buffer.alloc(16, 1), 'application/octet-stream')
  // Its playlist answers, its pictures are refused: kept for the viewers of its country
  if (u === '/abroad.m3u8') return send(200, '#EXTM3U\n#EXTINF:6,\nabroad/1.ts\n')
  if (u === '/abroad/1.ts') return send(403, 'no')
  if (u === '/slow.m3u8') return void setTimeout(() => send(404, 'missing', 'text/plain'), 250)
  // A paid subscription: its name and password are in every address
  if (u === '/paid/bob/s3cret-pass/index.m3u8') return send(200, `#EXTM3U x-tvg-url="${base}/xmltv.php?username=bob&password=s3cret-pass"\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n/paid/bob/s3cret-pass/hd.m3u8\n`)
  if (u === '/paid/bob/s3cret-pass/hd.m3u8') return send(200, '#EXTM3U\n#EXTINF:6,\n1.ts\n')
  if (u === '/redirect.m3u8') { res.writeHead(302, { Location: '/live/master.m3u8' }); return res.end() }
  // A sound-only variant listed first, as many broadcasters do for slow networks
  if (u === '/live/sound-first.m3u8') return send(200, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=64000,CODECS="mp4a.40.2"\naudio/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow/index.m3u8\n')
  if (u === '/php/stream.php') return send(200, '#EXTM3U\n#EXTINF:6,\nseg.ts\n', 'text/plain')
  if (u === '/geo.m3u8') return send(403, 'no')
  if (u === '/html.m3u8') return send(200, '<html>nope</html>', 'text/html')
  if (u === '/portal') return send(200, '<!doctype html><html><body>Regardez le direct</body></html>', 'text/html; charset=utf-8')
  if (u === '/manifest') return send(200, '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>', 'application/dash+xml')
  if (u === '/freetv.m3u8') return send(200, [
    '#EXTM3U',
    '#EXTINF:-1 tvg-name="Remote TV" tvg-id="Remote.fr" tvg-country="FR" group-title="France",Remote TV Ⓖ',
    `${base}/redirect.m3u8`,
    '#EXTINF:-1 tvg-name="Tele Libre" tvg-country="FR" group-title="France",Télé Libre Ⓨ',
    'https://www.youtube.com/c/TeleLibre/live',
    '#EXTINF:-1 tvg-name="Dash TV" tvg-country="FR" group-title="France",Dash TV',
    `${base}/dash/manifest.mpd`,
  ].join('\n'))
  // iptv-org API / playlist for the refresh test
  const api: Record<string, unknown> = {
    // (a line separator in a name: the module's file has one channel per line)
    '/api/channels.json': [{ id: 'Remote.fr', name: 'Remote TV', alt_names: ['Télé\u2028distante'], country: 'FR', categories: ['news'], is_nsfw: false, closed: null }],
    '/api/streams.json': [{ channel: 'Remote.fr', feed: null, title: 'Remote', url: `${base}/live/master.m3u8`, labels: [] }],
    '/api/feeds.json': [{ channel: 'Remote.fr', id: 'SD', is_main: true, languages: ['fra'] }],
    '/api/logos.json': [], '/api/blocklist.json': [], '/api/categories.json': [{ id: 'news', name: 'News' }],
    '/api/countries.json': [{ code: 'FR', name: 'France', flag: '🇫🇷' }], '/api/languages.json': [{ code: 'fra', name: 'French' }],
  }
  if (u in api) return send(200, JSON.stringify(api[u]), 'application/json')
  if (u === '/index.m3u') return send(200, '#EXTM3U\n')
  if (u === '/guide.xml') return send(200, guide(), 'application/xml')
  if (u.startsWith('/gen/') && !u.includes('..') && fs.existsSync(path.join(genDir, u.slice(5)))) {
    return send(200, fs.readFileSync(path.join(genDir, u.slice(5))), u.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t')
  }
  send(404, 'missing', 'text/plain')
})

/** A guide (XMLTV): 2,500 programmes of TF1 from now on, one a minute, and those of a channel that is not in the catalogue */
function guide(): string {
  const at = (minutes: number) => `${new Date(Date.now() + minutes * 60_000).toISOString().replace(/\D/g, '').slice(0, 14)} +0000`
  const programme = (channel: string, i: number, more = '') => `<programme start="${at(i)}" stop="${at(i + 1)}" channel="${channel}"><title>Émission ${i}</title>${more}</programme>`
  return `<tv>${programme('TF1.fr@SD', 0, '<desc>Une\u2028description</desc>')}${Array.from({ length: 2499 }, (_, i) => programme('TF1.fr@SD', i + 1)).join('')}
    ${programme('France24.fr', 1)}${programme('Other.fr', 1)}</tv>`
}

/** (each one its own address: what is known of a stream is kept by its address) */
const channel = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, name, alt_names: [], country: null, categories: [], languages: [], logo: null, website: null, network: null,
  streams: [{ url: `${base}/live/master.m3u8?c=${id}`, title: name, quality: '720p', labels: [] }], ...extra,
})

let release: () => Promise<void>
beforeAll(async () => {
  release = await holdCatalogue()
  await query('DELETE FROM iptv_stream_checks')
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.IPTV_ALLOW_PRIVATE = '1'
  for (const [name, set] of [['iptv-alice', (h: typeof alice) => { alice = h }], ['iptv-bob', (h: typeof bob) => { bob = h }]] as const) {
    const { rows } = await query<{ id: string }>(
      `INSERT INTO users (username, email, password, role) VALUES ($1, $2, 'x', 'user')
       ON CONFLICT (username) DO UPDATE SET role = 'user' RETURNING id`, [name, `${name}@test.io`])
    if (name === 'iptv-alice') aliceId = rows[0].id
    await query('DELETE FROM iptv_favorites WHERE user_id = $1', [rows[0].id])
    await query('DELETE FROM iptv_history WHERE user_id = $1', [rows[0].id])
    set({ Authorization: `Bearer ${makeToken('user', 'access', rows[0].id)}` })
  }
  await importCatalogue({
    generated_at: new Date().toISOString(), source: 'api',
    channels: [
      channel('TF1.fr', 'TF1', { country: 'FR', categories: ['general'], languages: ['fra'], logo: 'https://img.example/tf1.png', alt_names: ['La Une'] }),
      channel('France24.fr', 'France 24', { country: 'FR', categories: ['news'], languages: ['fra', 'eng'], network: 'France Médias Monde' }),
      channel('BBCNews.uk', 'BBC News', { country: 'GB', categories: ['news'], languages: ['eng'] }),
      channel('Cartoon.us', 'Cartoon 100%', { country: 'US', categories: ['kids'], languages: ['eng'] }),
      channel('stream-abc123', 'Local TV', { streams: [{ url: `${base}/live/master.m3u8` }, { url: `${base}/live/sound-first.m3u8` }] }),
      channel('Php.fr', 'Php TV', { streams: [{ url: `${base}/php/stream.php`, user_agent: 'Agent/7', referrer: 'https://ref.example/page' }] }),
      channel('Geo.fr', 'Geo TV', { streams: [{ url: `${base}/geo.m3u8` }, { url: `${base}/redirect.m3u8` }] }),
      channel('Html.fr', 'Html TV', { streams: [{ url: `${base}/html.m3u8` }] }),
      { ...channel('Empty.fr', 'No streams'), streams: [] },
    ],
    countries: [{ code: 'FR', name: 'France', flag: '🇫🇷', count: 2 }],
    categories: [{ id: 'news', name: 'News', count: 2 }], languages: [{ code: 'fra', name: 'French', count: 2 }],
  })
}, 120_000)
afterAll(async () => {
  server.close()
  delete process.env.IPTV_ALLOW_PRIVATE
  await query(`DELETE FROM iptv_meta WHERE key = 'settings'`)
  await release()
})

const list = async (qs: string, h = alice) => (await request(app).get(`/api/iptv/channels?${qs}`).set(h)).body.data

describe('IPTV catalogue', () => {
  it('lists real channels (channels without streams left out), logos through the image cache', async () => {
    const all = await list('')
    expect(all.total).toBe(8)
    const tf1 = all.items.find((c: { id: string }) => c.id === 'TF1.fr')
    expect(tf1).toMatchObject({ name: 'TF1', country: 'FR', categories: ['general'], status: 'unknown', favorite: false })
    expect(tf1.logo).toMatch(/^\/api\/images\/remote\?u=/)
    expect(tf1.streams).toEqual([{ quality: '720p', labels: [], title: 'TF1', kind: 'hls', source: 'iptv-org', page: null }])
    expect(tf1).toMatchObject({ curated: false, bestStream: null })
    expect(JSON.stringify(all)).not.toContain('/live/master.m3u8')        // stream addresses stay on the server
    expect(all.items.find((c: { id: string }) => c.id === 'stream-abc123').logo).toBeNull()
  })

  it('filters by country, category, language, search (name, other names, network); sorts and pages', async () => {
    expect((await list('country=fr')).items.map((c: { id: string }) => c.id)).toEqual(['France24.fr', 'TF1.fr'])
    expect((await list('category=news')).total).toBe(2)
    // Default order: the priority countries (CA, FR, MG, US) first; by name on request
    expect((await list('language=eng')).items.map((c: { id: string }) => c.id)).toEqual(['France24.fr', 'Cartoon.us', 'BBCNews.uk'])
    expect((await list('language=eng&sort=name')).items.map((c: { id: string }) => c.id)).toEqual(['BBCNews.uk', 'Cartoon.us', 'France24.fr'])
    expect((await list('category=news&language=fra')).items.map((c: { id: string }) => c.id)).toEqual(['France24.fr'])
    expect((await list('q=une')).items.map((c: { id: string }) => c.id)).toEqual(['TF1.fr'])
    expect((await list('q=médias')).items.map((c: { id: string }) => c.id)).toEqual(['France24.fr'])
    // Accents, case and punctuation aside
    expect((await list('q=MEDIAS')).items.map((c: { id: string }) => c.id)).toEqual(['France24.fr'])
    expect((await list('q=tf-1')).items.map((c: { id: string }) => c.id)).toEqual(['TF1.fr'])
    expect((await list('q=100%25')).items.map((c: { id: string }) => c.id)).toEqual(['Cartoon.us'])   // % taken literally
    expect((await list('q=%25')).total).toBe(1)
    const desc = await list('sort=-name&limit=2&page=1')
    expect(desc.items.map((c: { name: string }) => c.name)).toEqual(['TF1', 'Php TV'])
    expect((await list('sort=-name&limit=2&page=2')).items.map((c: { name: string }) => c.name)).toEqual(['Local TV', 'Html TV'])
    expect((await list('status=online')).total).toBe(0)                    // nothing checked yet
  })

  it('facets and one channel; unknown ids', async () => {
    const f = (await request(app).get('/api/iptv/facets').set(alice)).body.data
    expect(f.countries[0]).toEqual({ code: 'FR', name: 'France', flag: '🇫🇷', count: 2 })
    const one = (await request(app).get('/api/iptv/channels/TF1.fr').set(alice)).body.data
    expect(one).toMatchObject({ id: 'TF1.fr', guide: [] })                // no guide configured: nothing made up
    expect((await request(app).get('/api/iptv/channels/Nope.fr').set(alice)).status).toBe(404)
    expect((await request(app).get('/api/iptv/channels/..%2Fetc').set(alice)).status).toBe(422)
    expect((await request(app).get('/api/iptv/channels')).status).toBe(401)
  })
})

describe('IPTV favourites and history', () => {
  it('per user: add, order, remove; kept as they are', async () => {
    for (const id of ['TF1.fr', 'BBCNews.uk', 'France24.fr']) expect((await request(app).put(`/api/iptv/favorites/${id}`).set(alice)).status).toBe(200)
    await request(app).put('/api/iptv/favorites/TF1.fr').set(alice)                 // twice: no duplicate
    expect((await request(app).put('/api/iptv/favorites/Nope.fr').set(alice)).status).toBe(404)
    let favs = (await request(app).get('/api/iptv/favorites').set(alice)).body.data
    expect(favs.map((c: { id: string }) => c.id)).toEqual(['TF1.fr', 'BBCNews.uk', 'France24.fr'])
    favs = (await request(app).put('/api/iptv/favorites/order').set(alice).send({ ids: ['France24.fr', 'TF1.fr'] })).body.data
    expect(favs.map((c: { id: string }) => c.id)).toEqual(['France24.fr', 'TF1.fr', 'BBCNews.uk'])
    expect((await list('country=FR')).items.every((c: { favorite: boolean }) => c.favorite)).toBe(true)
    expect((await list('country=FR', bob)).items.some((c: { favorite: boolean }) => c.favorite)).toBe(false)
    await request(app).delete('/api/iptv/favorites/TF1.fr').set(alice)
    favs = (await request(app).get('/api/iptv/favorites').set(alice)).body.data
    expect(favs.map((c: { id: string }) => c.id)).toEqual(['France24.fr', 'BBCNews.uk'])
    expect((await request(app).get('/api/iptv/favorites').set(bob)).body.data).toEqual([])
    expect((await request(app).put('/api/iptv/favorites/order').set(alice).send({ ids: 'x' })).status).toBe(422)
  })

  it('recently watched and « most watched on this server » come from real plays', async () => {
    await request(app).post('/api/iptv/history/BBCNews.uk').set(alice)
    await request(app).post('/api/iptv/history/TF1.fr').set(alice)
    await request(app).post('/api/iptv/history/TF1.fr').set(bob)
    const sum = (await request(app).get('/api/iptv/summary').set(alice)).body.data
    expect(sum.recent.map((c: { id: string }) => c.id)).toEqual(['TF1.fr', 'BBCNews.uk'])
    expect(sum.popular[0].id).toBe('TF1.fr')
    expect(sum).toMatchObject({ total: 8, online: 0, checked: 0 })
    expect(sum.favorites.map((c: { id: string }) => c.id)).toEqual(['France24.fr', 'BBCNews.uk'])
    const { rows } = await query('SELECT plays FROM iptv_history WHERE user_id = $1 AND channel_id = $2', [aliceId, 'TF1.fr'])
    expect(rows[0]).toEqual({ plays: 1 })
  })
})

describe('IPTV settings', () => {
  it('admin only; guide address and priority countries validated', async () => {
    expect((await request(app).put('/api/iptv/settings').set(alice).send({ hideOffline: true })).status).toBe(403)
    expect((await request(app).put('/api/iptv/settings').set(admin).send({ epgUrl: 'javascript:alert(1)' })).status).toBe(422)
    const s = (await request(app).put('/api/iptv/settings').set(admin).send({ hideOffline: true, autoRefresh: false })).body.data
    expect(s).toEqual({ hideOffline: true, autoRefresh: false, epgUrl: null, priorityCountries: ['CA', 'FR', 'MG', 'US'], vpnEnabled: true, publicUrl: null })
    expect((await request(app).post('/api/iptv/refresh').set(alice)).status).toBe(403)
    // Priority countries: typed as text or sent as a list, two-letter codes, no duplicate
    const typed = (await request(app).put('/api/iptv/settings').set(admin).send({ priorityCountries: 'be, ch;fr  BE' })).body.data
    expect(typed.priorityCountries).toEqual(['BE', 'CH', 'FR'])
    for (const bad of ['france', ['F1'], 42, Array.from({ length: 13 }, (_, i) => `A${String.fromCharCode(65 + i)}`)]) {
      expect((await request(app).put('/api/iptv/settings').set(admin).send({ priorityCountries: bad })).status).toBe(422)
    }
    const back = (await request(app).put('/api/iptv/settings').set(admin).send({ hideOffline: false, priorityCountries: ['ca', 'fr', 'mg', 'us'] })).body.data
    expect(back).toMatchObject({ hideOffline: false, priorityCountries: ['CA', 'FR', 'MG', 'US'] })
  })
})

describe('IPTV relay (player)', () => {
  const token = () => makeToken('user', 'stream')
  /** Where the addresses of a relayed playlist lead (the player only sees them encrypted) */
  const leads = (text: string, id: string, s: number) =>
    [...text.matchAll(/\/api\/iptv\/play\/[^/]+\/\d+\/seg\?a=([\w-]+)&token=/g)].map((m) => openUrl(id, s, m[1]))

  it('rewrites playlists to encrypted relay addresses, then serves variants, keys and segments', async () => {
    const master = await request(app).get(`/api/iptv/play/TF1.fr/0/index.m3u8?token=${token()}`)
    expect(master.status).toBe(200)
    expect(master.headers['content-type']).toMatch(/mpegurl/)
    const lines = master.text.split('\n')
    expect(lines[2]).toMatch(/^\/api\/iptv\/play\/TF1\.fr\/0\/seg\?a=[\w-]+&token=/)
    expect(master.text).toMatch(/URI="\/api\/iptv\/play\/TF1\.fr\/0\/seg\?a=/)
    expect(leads(master.text, 'TF1.fr', 0)).toEqual([`${base}/live/low/index.m3u8`, `${base}/live/subs/fr.m3u8`])
    const variant = await request(app).get(lines[2])
    expect(variant.status).toBe(200)
    // An absolute URL of the playlist is relayed too
    expect(leads(variant.text, 'TF1.fr', 0)).toEqual([`${base}/live/key.bin`, `${base}/live/low/seg1.ts`, 'https://cdn.example/abs.ts'])
    // The same segment keeps the same address when a live playlist is read again
    const again = await request(app).get(lines[2])
    expect(again.text).toBe(variant.text)
    const seg = await request(app).get(variant.text.split('\n').filter((l) => l.startsWith('/api/'))[0]).buffer(true)
    expect(seg.status).toBe(200)
    expect(seg.headers['content-type']).toBe('video/mp2t')
    expect(seg.body.length).toBe(376)
  })

  it('a subscription’s name and password are nowhere in what the player gets', async () => {
    await query(`INSERT INTO iptv_channels (id, name, streams) VALUES ('Paid.fr', 'Paid TV', $1)`,
      [JSON.stringify([{ url: `${base}/paid/bob/s3cret-pass/index.m3u8`, title: 'Paid TV', quality: null, labels: [] }])])
    hits.length = 0
    const master = await request(app).get(`/api/iptv/play/Paid.fr/0/index.m3u8?token=${token()}`)
    expect(master.status).toBe(200)
    const variant = await request(app).get(master.text.split('\n').find((l) => l.startsWith('/api/'))!)
    expect(variant.status).toBe(200)
    expect(leads(variant.text, 'Paid.fr', 0)).toEqual([`${base}/paid/bob/s3cret-pass/1.ts`])
    // Neither as it is, nor in base64, nor in a tag (the guide's address)
    for (const text of [master.text, variant.text]) {
      expect(text).not.toMatch(/s3cret-pass|bob/)
      expect(text).not.toContain('http')
      const sealed = [...text.matchAll(/a=([\w-]+)/g)].map((m) => Buffer.from(m[1], 'base64url').toString('latin1')).join(' ')
      expect(sealed).not.toMatch(/s3cret-pass|bob/)
    }
    expect(hits.map((h) => h.path)).toEqual(['/paid/bob/s3cret-pass/index.m3u8', '/paid/bob/s3cret-pass/hd.m3u8'])
    await query(`DELETE FROM iptv_channels WHERE id = 'Paid.fr'`)
  })

  it('never an open proxy: made-up or tampered addresses, other channels, no token', async () => {
    const plain = encodeURIComponent(`${base}/live/low/seg1.ts`)
    for (const q of [`u=${plain}&k=AAAAAAAAAAAAAAAAAAAAAAAA`, `a=${plain}`, `a=${'A'.repeat(80)}`, 'a=', 'a[]=x']) {
      expect([q, (await request(app).get(`/api/iptv/play/TF1.fr/0/seg?${q}&token=${token()}`)).status]).toEqual([q, 403])
    }
    const master = await request(app).get(`/api/iptv/play/TF1.fr/0/index.m3u8?token=${token()}`)
    const given = master.text.split('\n')[2]
    // One character changed anywhere
    const a = /a=([\w-]+)/.exec(given)![1]
    for (const i of [0, 20, a.length - 2]) {
      const bad = a.slice(0, i) + (a[i] === 'A' ? 'B' : 'A') + a.slice(i + 1)
      expect((await request(app).get(given.replace(a, bad))).status).toBe(403)
    }
    expect((await request(app).get(given.replace('/TF1.fr/', '/BBCNews.uk/'))).status).toBe(403)       // bound to its channel
    expect((await request(app).get(given.replace('/TF1.fr/0/', '/TF1.fr/1/'))).status).toBe(403)       // and to its stream
    expect((await request(app).get(given.replace(/&token=[^&]+/, ''))).status).toBe(401)
    expect((await request(app).get('/api/iptv/play/TF1.fr/9/index.m3u8').query({ token: token() })).status).toBe(404)
    delete process.env.IPTV_ALLOW_PRIVATE
    const local = await request(app).get(`/api/iptv/play/TF1.fr/0/index.m3u8?token=${token()}`)
    expect(local.status).toBe(502)
    expect(local.body.error).toMatch(/adresse locale refusée/)
    process.env.IPTV_ALLOW_PRIVATE = '1'
  })

  it('sends the catalogue Referer / User-Agent; playlists without .m3u8; errors explained; redirects followed', async () => {
    hits.length = 0
    const php = await request(app).get(`/api/iptv/play/Php.fr/0/index.m3u8?token=${token()}`)
    expect(php.status).toBe(200)
    expect(leads(php.text, 'Php.fr', 0)).toEqual([`${base}/php/seg.ts`])
    expect(hits[0]).toMatchObject({ ua: 'Agent/7', referer: 'https://ref.example/page' })
    const geo = await request(app).get(`/api/iptv/play/Geo.fr/0/index.m3u8?token=${token()}`)
    expect(geo.status).toBe(502)
    expect(geo.body.error).toMatch(/géo-bloqué/)
    const redirected = await request(app).get(`/api/iptv/play/Geo.fr/1/index.m3u8?token=${token()}`)
    expect(redirected.status).toBe(200)
    expect(leads(redirected.text, 'Geo.fr', 1)).toContain(`${base}/live/low/index.m3u8`)   // resolved against the final address
    // A .m3u8 address answering a web page (portal, block page): said so, not passed on
    const html = await request(app).get(`/api/iptv/play/Html.fr/0/index.m3u8?token=${token()}`)
    expect(html.status).toBe(502)
    expect(html.body.error).toMatch(/pas une playlist HLS/)
  })

  it('leaves the sound-only variants out of a playlist of qualities (a player may start on one and never show the picture)', async () => {
    const inf = (attrs: string, uri: string) => `#EXT-X-STREAM-INF:${attrs}\n${uri}`
    const list = (...v: string[]) => ['#EXTM3U', ...v].join('\n')
    const audio = inf('BANDWIDTH=64000,CODECS="mp4a.40.2"', 'audio.m3u8')
    const sd = inf('AVERAGE-BANDWIDTH=700000,BANDWIDTH=800000,RESOLUTION=640x360', 'sd.m3u8')
    const hd = inf('BANDWIDTH=2500000,CODECS="avc1.64001f,mp4a.40.2"', 'hd.m3u8')
    // Announced as sound only, next to variants with a picture (or that say nothing)
    expect(dropSoundOnlyVariants(list(audio, sd, hd))).toBe(list(sd, hd))
    expect(dropSoundOnlyVariants(list(sd, audio, inf('BANDWIDTH=900000', 'x.m3u8')))).toBe(list(sd, inf('BANDWIDTH=900000', 'x.m3u8')))
    // Says nothing, under the bitrate of every variant that announces a picture
    expect(dropSoundOnlyVariants(list(inf('BANDWIDTH=96000', 'a.m3u8'), sd))).toBe(list(sd))
    // Nothing announced anywhere: a bitrate only sound fits in, next to a much larger one
    expect(dropSoundOnlyVariants(list(inf('BANDWIDTH=64000', 'a.m3u8'), inf('BANDWIDTH=1200000', 'v.m3u8')))).toBe(list(inf('BANDWIDTH=1200000', 'v.m3u8')))
    // Kept: a radio (sound-only variants only), variants that may all have a picture, a single variant, a media playlist
    for (const kept of [
      list(audio, inf('BANDWIDTH=128000,CODECS="mp4a.40.2"', 'audio-hi.m3u8')),
      list(inf('BANDWIDTH=300000', 'a.m3u8'), inf('BANDWIDTH=500000', 'b.m3u8')),
      list(audio),
      '#EXTM3U\n#EXTINF:6,\nseg1.ts\n',
    ]) expect(dropSoundOnlyVariants(kept)).toBe(kept)
    // Its tags go with it; the alternate audio of the other variants stays
    const media = '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="fr",URI="fr.m3u8"'
    expect(dropSoundOnlyVariants(list(media, audio, inf('BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="a"', 'sd.m3u8'))))
      .toBe(list(media, inf('BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="a"', 'sd.m3u8')))
    // Through the relay
    const master = await request(app).get(`/api/iptv/play/stream-abc123/1/index.m3u8?token=${token()}`)
    expect(master.status).toBe(200)
    expect(leads(master.text, 'stream-abc123', 1)).toEqual([`${base}/live/low/index.m3u8`])
  })

  it('rewritePlaylist keeps comments, data: keys and blank lines', () => {
    const out = rewritePlaylist('#EXTM3U\n\n#EXT-X-KEY:METHOD=AES-128,URI="data:text/plain;base64,AA"\n#EXTINF:4,\na.ts', 'https://h.example/x/i.m3u8', (a) => `R(${a})`)
    expect(out).toBe('#EXTM3U\n\n#EXT-X-KEY:METHOD=AES-128,URI="data:text/plain;base64,AA"\n#EXTINF:4,\nR(https://h.example/x/a.ts)')
    // An address in a tag the player has no use for is taken out, never passed on
    expect(rewritePlaylist('#EXTM3U x-tvg-url="http://h.example/xmltv.php?username=bob&password=p"\n#EXT-X-SESSION-DATA:DATA-ID="a",URI="b.json"', 'https://h.example/', (a) => `R(${a})`))
      .toBe('#EXTM3U x-tvg-url=""\n#EXT-X-SESSION-DATA:DATA-ID="a",URI="R(https://h.example/b.json)"')
  })
})

describe('IPTV through its VPN (IPTV_PROXY, scripts/iptv-vpn.sh)', () => {
  // A local HTTP proxy like the one wireproxy opens: CONNECT tunnels (Node) and absolute URLs (Python)
  const through: string[] = []
  const proxy = http.createServer((req, res) => {
    through.push(`GET ${req.url}`)
    const target = new URL(req.url!)
    const up = http.request(target, { method: req.method, headers: { ...req.headers, host: target.host } }, (r) => {
      res.writeHead(r.statusCode!, r.headers); r.pipe(res)
    })
    up.on('error', () => { res.writeHead(502); res.end() })
    req.pipe(up)
  })
  proxy.on('connect', (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
    through.push(`CONNECT ${req.url}`)
    const [host, port] = req.url!.split(':')
    const up = net.connect(Number(port), host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.write(head); up.pipe(socket); socket.pipe(up)
    })
    up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy())
  })
  // Cloudflare's trace, as seen from the VPN's exit
  const trace = http.createServer((_req, res) => { res.end('fl=1\nip=203.0.113.9\nloc=FR\nwarp=off\n') })
  let proxyUrl = ''
  beforeAll(async () => {
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
    await new Promise<void>((r) => trace.listen(0, '127.0.0.1', r))
    proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
    process.env.IPTV_VPN_CHECK_URL = `http://127.0.0.1:${(trace.address() as AddressInfo).port}/cdn-cgi/trace`
  })
  afterEach(() => { delete process.env.IPTV_PROXY })
  afterAll(() => { proxy.close(); trace.close(); delete process.env.IPTV_VPN_CHECK_URL })
  const token = () => makeToken('user', 'stream')
  const port = () => new URL(base).port

  it('the player\'s streams go through the VPN; without it, directly', async () => {
    through.length = 0
    expect((await request(app).get(`/api/iptv/play/TF1.fr/0/index.m3u8?token=${token()}`)).status).toBe(200)
    expect(through).toHaveLength(0)

    process.env.IPTV_PROXY = proxyUrl
    const master = await request(app).get(`/api/iptv/play/TF1.fr/0/index.m3u8?token=${token()}`)
    expect(master.status).toBe(200)
    const variant = await request(app).get(master.text.split('\n')[2])
    expect(variant.status).toBe(200)
    // A video segment, streamed through the tunnel
    const seg = await request(app).get(variant.text.split('\n').find((l) => l.startsWith('/api/'))!).buffer(true)
    expect(seg.status).toBe(200)
    expect(seg.body.length).toBe(376)
    expect(through.filter((t) => t === `CONNECT 127.0.0.1:${port()}`).length).toBeGreaterThanOrEqual(1)
  })

  it('the VPN down: the IPTV stops, it never goes out directly', async () => {
    process.env.IPTV_PROXY = 'http://127.0.0.1:9'          // nothing listens there
    hits.length = 0
    const res = await request(app).get(`/api/iptv/play/TF1.fr/0/index.m3u8?token=${token()}`)
    expect(res.status).toBe(502)
    expect(hits).toHaveLength(0)                           // the IPTV server never heard from Nexus
  })

  it('the checks (Python module) go through the VPN too', async () => {
    process.env.IPTV_PROXY = proxyUrl
    through.length = 0
    const tf1 = await checkChannel(aliceId, 'TF1.fr')
    expect(tf1.status).toBe('online')
    expect(through.some((t) => t.startsWith(`GET http://127.0.0.1:${port()}/`))).toBe(true)
  }, 60_000)

  it('the VPN switched off in Réglages: the IPTV goes out directly; on again: through the VPN', async () => {
    process.env.IPTV_PROXY = proxyUrl
    await request(app).put('/api/iptv/settings').set(admin).send({ vpnEnabled: false }).expect(200)
    expect((await request(app).get('/api/iptv/vpn').set(admin)).body.data).toEqual({ configured: true, enabled: false })
    through.length = 0
    expect((await request(app).get(`/api/iptv/play/TF1.fr/0/index.m3u8?token=${token()}`)).status).toBe(200)
    expect(through).toHaveLength(0)
    expect((await request(app).put('/api/iptv/settings').set(alice).send({ vpnEnabled: true })).status).toBe(403)
    await request(app).put('/api/iptv/settings').set(admin).send({ vpnEnabled: true }).expect(200)
    expect((await request(app).get(`/api/iptv/play/TF1.fr/0/index.m3u8?token=${token()}`)).status).toBe(200)
    expect(through.length).toBeGreaterThan(0)
  })

  it('the IPTV subdomain: its address, given to every page by /api/health', async () => {
    const save = (publicUrl: unknown) => request(app).put('/api/iptv/settings').set(admin).send({ publicUrl })
    expect((await save('pas une adresse')).status).toBe(422)
    expect((await save('iptv.houssen.example/chemin')).body.data.publicUrl).toBe('https://iptv.houssen.example')
    expect((await request(app).get('/api/health')).body.iptvUrl).toBe('https://iptv.houssen.example')
    expect((await save('')).body.data.publicUrl).toBeNull()
    expect((await request(app).get('/api/health')).body.iptvUrl).toBeNull()
  })

  it('Réglages › IPTV: is the VPN up, where does the IPTV come out (admins)', async () => {
    expect((await request(app).get('/api/iptv/vpn').set(admin)).body.data).toEqual({ configured: false })
    process.env.IPTV_PROXY = proxyUrl
    const up = (await request(app).get('/api/iptv/vpn?refresh=1').set(admin)).body.data
    expect(up).toMatchObject({ configured: true, ok: true, ip: '203.0.113.9', countryCode: 'FR', country: 'France' })
    expect(through.some((t) => t.startsWith('CONNECT 127.0.0.1:'))).toBe(true)
    process.env.IPTV_PROXY = 'http://127.0.0.1:9'
    const down = (await request(app).get('/api/iptv/vpn?refresh=1').set(admin)).body.data
    expect(down).toMatchObject({ configured: true, ok: false })
    expect(down.error).toBeTruthy()
    expect((await request(app).get('/api/iptv/vpn').set(alice)).status).toBe(403)
    // Only http://host:port is taken
    process.env.IPTV_PROXY = 'socks5://127.0.0.1:1080'
    expect((await request(app).get('/api/iptv/vpn').set(admin)).body.data).toEqual({ configured: false })
  })
})

describe('IPTV with the Python module', () => {
  it('checks a channel for real (online / offline with the reason)', async () => {
    const tf1 = await checkChannel(aliceId, 'TF1.fr')
    expect(tf1).toMatchObject({ status: 'online', statusReason: null })
    expect(tf1.checkedAt).toBeTruthy()
    const geo = await checkChannel(aliceId, 'Html.fr')
    expect(geo.status).toBe('offline')
    expect(geo.statusReason).toMatch(/playlist/)
    expect((await list('status=online')).items.map((c: { id: string }) => c.id)).toEqual(['TF1.fr'])
  }, 60_000)

  it('the guide: the programmes of the catalogue\'s channels, once an address was given', async () => {
    expect(await refreshEpg()).toBe(0)
    await query(`INSERT INTO iptv_meta (key, value, updated_at) VALUES ('settings', $1, NOW())
                 ON CONFLICT (key) DO UPDATE SET value = iptv_meta.value || EXCLUDED.value`, [JSON.stringify({ epgUrl: `${base}/guide.xml` })])
    try {
      expect(await refreshEpg()).toBe(2161 + 1)          // the 36 hours to come, the one on now and the first of the next day
      const { rows } = await query(`SELECT channel_id, COUNT(*)::int AS n, MIN(description) AS description FROM iptv_epg GROUP BY 1 ORDER BY 1`)
      expect(rows).toEqual([{ channel_id: 'France24.fr', n: 1, description: null }, { channel_id: 'TF1.fr', n: 2161, description: 'Une\u2028description' }])
      expect((await query(`SELECT value FROM iptv_meta WHERE key = 'epg'`)).rows[0].value).toMatchObject({ channels: 2, programmes: 2162 })
    } finally {
      await query(`UPDATE iptv_meta SET value = value - 'epgUrl' WHERE key = 'settings'`)
      await query('DELETE FROM iptv_epg')
      await query(`DELETE FROM iptv_meta WHERE key = 'epg'`)
    }
  }, 60_000)

  it('refresh downloads the iptv-org files, builds and imports the catalogue (favourites kept)', async () => {
    process.env.IPTV_API_BASE = `${base}/api`
    process.env.IPTV_PLAYLIST_URL = `${base}/index.m3u`
    process.env.IPTV_DATA_DIR = `/tmp/nexus-iptv-test-${process.pid}`
    process.env.IPTV_FREETV_URL = 'off'             // never the real Free-TV playlist, nor the real lists, in a test
    process.env.IPTV_LISTS_URL = 'off'
    try {
      const state = await refreshCatalogue()
      expect(state).toMatchObject({ ok: true, source: 'api', sources: ['iptv-org'] })
      expect(state.stats).toMatchObject({ channels: 1, imported: 1 })
      expect((await query(`SELECT name, alt_names FROM iptv_channels WHERE id = 'Remote.fr'`)).rows).toEqual([{ name: 'Remote TV', alt_names: ['Télé\u2028distante'] }])
      // Every hour: has a source published a new version? (this test server gives no version mark: unknown, so no)
      expect(await sourcesChanged()).toBe(false)
      expect((await list('')).items.map((c: { id: string }) => c.id)).toEqual(['Remote.fr'])
      const { rows } = await query('SELECT COUNT(*)::int AS n FROM iptv_favorites WHERE user_id = $1', [aliceId])
      expect(rows[0].n).toBe(2)                       // kept even while their channels are gone
      expect((await request(app).get('/api/iptv/favorites').set(alice)).body.data).toEqual([])

      // With Free-TV: its streams first on the channels iptv-org knows, its own channels added
      // (a YouTube live kept as a « page » stream), DASH streams left out
      process.env.IPTV_FREETV_URL = `${base}/freetv.m3u8`
      const both = await refreshCatalogue()
      expect(both).toMatchObject({ ok: true, source: 'api', sources: ['iptv-org', 'free-tv'] })
      expect(both.stats).toMatchObject({ channels: 2, freetv_matched: 1, freetv_added: 1, freetv_dash: 1, freetv_pages: 1 })
      const items = (await list('sort=name')).items
      expect(items.map((c: { name: string }) => c.name)).toEqual(['Remote TV', 'Télé Libre'])
      expect(items[0]).toMatchObject({ id: 'Remote.fr', curated: true, labels: [] })    // one of its streams is not geo-blocked
      expect(items[0].streams.map((x: { source: string; labels: string[] }) => [x.source, x.labels])).toEqual([['free-tv', ['Geo-blocked']], ['iptv-org', []]])
      expect(items[1]).toMatchObject({ country: 'FR', curated: true })
      expect(items[1].streams).toEqual([{ quality: null, labels: [], title: 'Télé Libre', kind: 'page', source: 'free-tv', page: 'https://www.youtube.com/c/TeleLibre/live' }])
    } finally {
      delete process.env.IPTV_API_BASE; delete process.env.IPTV_PLAYLIST_URL; delete process.env.IPTV_DATA_DIR
      delete process.env.IPTV_FREETV_URL; delete process.env.IPTV_LISTS_URL
    }
  }, 180_000)
})

describe('IPTV second source (Free-TV), priority countries, web pages', () => {
  const token = () => makeToken('user', 'stream')
  const ids = (items: { id: string }[]) => items.map((c) => c.id)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-iptv-ytdlp-'))
  const calls = path.join(tmp, 'calls.log')
  const YT = 'https://www.youtube.com/c/NexusTest/live'
  const TWITCH = 'https://www.twitch.tv/nexusoffline'
  const NO_TOOL = 'https://www.dailymotion.com/video/x8nexus'
  const page = (url: string, title: string) => ({ url, kind: 'page', source: 'free-tv', title, labels: [] })

  beforeAll(async () => {
    // A stand-in for yt-dlp: answers like `yt-dlp -J <page>` and notes every call
    const script = path.join(tmp, 'fake-ytdlp.py')
    fs.writeFileSync(script, [
      'import json, sys',
      'url = sys.argv[-1]',
      `open(${JSON.stringify(calls)}, 'a').write(url + '\\n')`,
      "if 'offline' in url:",
      "    sys.stderr.write('ERROR: [twitch:stream] nexusoffline: The channel is not currently live\\n')",
      '    sys.exit(1)',
      `stream = ${JSON.stringify(`${base}/live/master.m3u8`)}`,
      "print(json.dumps({'title': 'Live', 'formats': [{'protocol': 'm3u8_native', 'url': stream, 'manifest_url': stream, 'height': 720,",
      "                  'http_headers': {'User-Agent': 'YT/1', 'Referer': 'https://www.youtube.com/'}}]}))",
    ].join('\n'))
    process.env.IPTV_YTDLP = `python3 ${script}`
    await importCatalogue({
      generated_at: new Date().toISOString(), source: 'api', sources: ['iptv-org', 'free-tv'],
      channels: [
        channel('Cbc.ca', 'CBC', { country: 'CA', curated: 5 }),
        channel('Alpha.ca', 'Alpha CA', { country: 'CA' }),
        channel('Zed.fr', 'Zed TV', { country: 'FR', curated: 1 }),
        channel('Alpha.fr', 'Alpha TV', { country: 'FR', curated: 2 }),
        channel('Beta.fr', 'Élan TV', { country: 'FR' }),       // ordered with the E, whatever the database collation
        channel('Usa.us', 'USA Live', { country: 'US', curated: 9 }),
        channel('Aaa.de', 'Aaa DE', { country: 'DE', curated: 3 }),
        channel('Bbb.de', 'Bbb DE', { country: 'DE' }),
        // Not in a priority country, no place in the selection: after everything above
        channel('Fallback.tv', 'Fallback TV', { streams: [{ url: `${base}/geo.m3u8` }, { url: `${base}/redirect.m3u8`, source: 'free-tv' }] }),
        channel('Portal.tv', 'Portal TV', { streams: [{ url: `${base}/portal` }] }),
        channel('Dash.tv', 'Dash TV', { streams: [{ url: `${base}/manifest` }] }),
        channel('Yt.tv', 'YT Live', { streams: [{ url: `${base}/geo.m3u8` }, page(YT, 'YT Live')] }),
        channel('Twitch.tv', 'Twitch Live', { streams: [page(TWITCH, 'Twitch Live')] }),
        channel('NoTool.tv', 'No Tool', { streams: [page(NO_TOOL, 'No Tool')] }),
        channel('Many.tv', 'Many streams', {
          streams: [...Array.from({ length: 12 }, (_, i) => ({ url: `${base}/live/master.m3u8?n=${i}` })),
            page('https://www.youtube.com/c/One/live', 'One'), page('https://www.youtube.com/c/Two/live', 'Two'), page('https://www.youtube.com/c/Three/live', 'Three')],
        }),
      ],
      countries: [
        { code: 'US', name: 'United States', flag: '🇺🇸', count: 1 }, { code: 'DE', name: 'Germany', flag: '🇩🇪', count: 2 },
        { code: 'FR', name: 'France', flag: '🇫🇷', count: 3 }, { code: 'CA', name: 'Canada', flag: '🇨🇦', count: 2 },
      ],
      categories: [], languages: [],
    })
  })
  afterAll(() => {
    delete process.env.IPTV_YTDLP
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('orders channels: priority countries and the Free-TV selection first; by name on request', async () => {
    expect(ids((await list('limit=7')).items)).toEqual(['Cbc.ca', 'Zed.fr', 'Alpha.fr', 'Usa.us', 'Alpha.ca', 'Beta.fr', 'Aaa.de'])
    expect(ids((await list('country=FR')).items)).toEqual(['Zed.fr', 'Alpha.fr', 'Beta.fr'])          // the selection in its own order
    expect(ids((await list('country=FR&sort=name')).items)).toEqual(['Alpha.fr', 'Beta.fr', 'Zed.fr'])
    expect(ids((await list('sort=name&limit=3')).items)).toEqual(['Aaa.de', 'Alpha.ca', 'Alpha.fr'])
    const all = await list('')
    expect(all.total).toBe(15)
    expect(all.items.find((c: { id: string }) => c.id === 'Zed.fr')).toMatchObject({ curated: true, bestStream: null })
    expect(all.items.find((c: { id: string }) => c.id === 'Beta.fr').curated).toBe(false)
    // The owner chooses the countries
    await request(app).put('/api/iptv/settings').set(admin).send({ priorityCountries: 'de, fr' })
    expect(ids((await list('limit=7')).items)).toEqual(['Aaa.de', 'Zed.fr', 'Alpha.fr', 'Bbb.de', 'Beta.fr', 'Cbc.ca', 'Usa.us'])
    await request(app).put('/api/iptv/settings').set(admin).send({ priorityCountries: ['CA', 'FR', 'MG', 'US'] })
  })

  it('home: one shelf per priority country, a country without any channel said as such', async () => {
    const sum = (await request(app).get('/api/iptv/summary').set(alice)).body.data
    expect(sum.priority.map((p: { code: string; count: number }) => [p.code, p.count])).toEqual([['CA', 2], ['FR', 3], ['MG', 0], ['US', 1]])
    expect(sum.priority[0]).toMatchObject({ name: 'Canada', flag: '🇨🇦' })
    expect(ids(sum.priority[0].items)).toEqual(['Cbc.ca', 'Alpha.ca'])
    expect(ids(sum.priority[1].items)).toEqual(['Zed.fr', 'Alpha.fr', 'Beta.fr'])
    expect(sum.priority[2]).toEqual({ code: 'MG', name: null, flag: null, count: 0, online: 0, items: [] })    // nothing made up
    expect(sum.countries.map((c: { code: string }) => c.code)).toEqual(['CA', 'FR', 'US', 'DE'])
    expect(sum.refresh.sources).toBeDefined()
  })

  it('keeps ten streams per channel, web pages included; only a page address is shown', async () => {
    const many = (await request(app).get('/api/iptv/channels/Many.tv').set(alice)).body.data
    expect(many.streams.map((x: { kind: string }) => x.kind)).toEqual([...Array(8).fill('hls'), 'page', 'page'])
    expect(many.streams[9].page).toBe('https://www.youtube.com/c/Two/live')
    const yt = (await request(app).get('/api/iptv/channels/Yt.tv').set(alice)).body.data
    const untried = { status: 'unknown', statusReason: null, checkedAt: null }
    expect(yt.streams).toEqual([
      { quality: null, labels: [], title: null, kind: 'hls', source: 'iptv-org', page: null, ...untried },
      { quality: null, labels: [], title: 'YT Live', kind: 'page', source: 'free-tv', page: YT, ...untried },
    ])
    expect(JSON.stringify(yt)).not.toContain('/geo.m3u8')
  })

  it('refuses a channel address answering a web page or a DASH manifest, with the reason', async () => {
    const portal = await request(app).get(`/api/iptv/play/Portal.tv/0/index.m3u8?token=${token()}`)
    expect(portal.status).toBe(502)
    expect(portal.body.error).toMatch(/page web/)
    const dash = await request(app).get(`/api/iptv/play/Dash.tv/0/index.m3u8?token=${token()}`)
    expect(dash.status).toBe(502)
    expect(dash.body.error).toMatch(/DASH/)
  })

  it('a check remembers the stream that works: the player starts there', async () => {
    const ch = await checkChannel(aliceId, 'Fallback.tv')
    expect(ch).toMatchObject({ status: 'online', statusReason: null, bestStream: 1 })
    const dead = await checkChannel(aliceId, 'Portal.tv')
    expect(dead).toMatchObject({ status: 'offline', bestStream: null })
    expect(dead.statusReason).toMatch(/page web/)
    expect((await checkChannel(aliceId, 'Dash.tv')).statusReason).toMatch(/DASH/)
  }, 60_000)

  it('plays a live given as a web page: looked up by yt-dlp once, relayed with its headers', async () => {
    hits.length = 0
    const first = await request(app).get(`/api/iptv/play/Yt.tv/1/index.m3u8?token=${token()}`)
    expect(first.status).toBe(200)
    expect(first.text).toContain('/api/iptv/play/Yt.tv/1/seg?a=')
    expect(first.text).not.toContain('youtube.com')
    expect(hits[0]).toMatchObject({ path: '/live/master.m3u8', ua: 'YT/1', referer: 'https://www.youtube.com/' })
    // Variants and segments go out with the headers yt-dlp gave, without another look-up
    hits.length = 0
    const variant = await request(app).get(first.text.split('\n')[2])
    expect(variant.status).toBe(200)
    expect(hits[0]).toMatchObject({ path: '/live/low/index.m3u8', ua: 'YT/1' })
    expect((await request(app).get(`/api/iptv/play/Yt.tv/1/index.m3u8?token=${token()}`)).status).toBe(200)
    expect(fs.readFileSync(calls, 'utf8').trim().split('\n')).toEqual([YT])
    // Checked the same way: the page's stream is the one that works on this channel
    expect(await checkChannel(aliceId, 'Yt.tv')).toMatchObject({ status: 'online', bestStream: 1 })
  }, 60_000)

  it('says why a web page cannot be played: no live at the moment, yt-dlp not installed', async () => {
    const off = await request(app).get(`/api/iptv/play/Twitch.tv/0/index.m3u8?token=${token()}`)
    expect(off.status).toBe(502)
    expect(off.body.error).toBe('Direct indisponible (pas de direct en cours)')
    const before = fs.readFileSync(calls, 'utf8')
    expect((await request(app).get(`/api/iptv/play/Twitch.tv/0/index.m3u8?token=${token()}`)).body.error).toMatch(/pas de direct en cours/)
    expect(fs.readFileSync(calls, 'utf8')).toBe(before)             // a failure is not looked up again at once
    expect(await checkChannel(aliceId, 'Twitch.tv')).toMatchObject({ status: 'offline', statusReason: 'pas de direct en cours' })

    process.env.IPTV_YTDLP = path.join(tmp, 'no-such-yt-dlp')
    const missing = await request(app).get(`/api/iptv/play/NoTool.tv/0/index.m3u8?token=${token()}`)
    expect(missing.status).toBe(502)
    expect(missing.body.error).toMatch(/yt-dlp n’est pas installé/)
    // Nothing is known about such a channel: « unknown », not « offline »
    const unknown = await checkChannel(aliceId, 'NoTool.tv')
    expect(unknown.status).toBe('unknown')
    expect(unknown.statusReason).toMatch(/yt-dlp/)
    expect(unknown.checkedAt).toBeTruthy()
  }, 60_000)

  it('background checks start with the selection of the priority countries', async () => {
    await query(`UPDATE iptv_channels SET checked_at = NULL, status = 'unknown', status_reason = NULL, best_stream = NULL`)
    expect(await checkDueChannels(3)).toBe(3)
    const { rows } = await query<{ id: string }>(`SELECT id FROM iptv_channels WHERE checked_at IS NOT NULL ORDER BY id`)
    expect(rows.map((r) => r.id)).toEqual(['Alpha.fr', 'Cbc.ca', 'Zed.fr'])
    // Verified channels come first in their country
    await query(`UPDATE iptv_channels SET status = 'online', checked_at = NOW() WHERE id = 'Beta.fr'`)
    await query(`UPDATE iptv_channels SET status = 'offline' WHERE id = 'Zed.fr'`)
    expect(ids((await list('country=FR')).items)).toEqual(['Alpha.fr', 'Beta.fr', 'Zed.fr'])
  }, 120_000)
})

describe('IPTV: which streams work', () => {
  const one = async (id: string, h = alice) => (await request(app).get(`/api/iptv/channels/${id}`).set(h)).body.data
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)
  const ids = (d: { items: { id: string }[] }) => [...d.items].sort(byId).map((c) => c.id)
  const url = (name: string) => `${base}/live/master.m3u8?s=${name}`
  const put = (...channels: Record<string, unknown>[]) => importCatalogue({
    generated_at: new Date().toISOString(), source: 'api', channels: channels as never, countries: [], categories: [], languages: [],
  })
  const run = async () => (await request(app).get('/api/iptv/checks').set(admin)).body.data
  const ended = async () => {
    for (let i = 0; i < 200; i++) {
      const r = await run()
      if (r && !r.running) return r
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error('the run never ended')
  }

  beforeAll(async () => {
    await put(
      channel('Ok.fr', 'Une qui marche', { country: 'FR' }),
      channel('Three.fr', 'Trois flux', { country: 'FR', streams: [{ url: `${base}/geo.m3u8?t` }, { url: `${base}/abroad.m3u8` }, { url: url('three') }, { url: url('spare') }] }),
      channel('Down.fr', 'En panne', { country: 'FR', streams: [{ url: `${base}/gone/a.m3u8` }, { url: `${base}/geo.m3u8?d` }] }),
      channel('New.fr', 'Jamais testée', { country: 'FR' }),
      channel('Ok.ca', 'Ok CA', { country: 'CA' }),
    )
  })

  it('each stream of a channel says whether it works, and why not: its playlist is not enough, its pictures must come', async () => {
    const untried = { status: 'unknown', statusReason: null, checkedAt: null }
    expect((await one('Three.fr')).streams).toMatchObject([untried, untried, untried, untried])
    const ch = (await request(app).post('/api/iptv/channels/Three.fr/check').set(alice)).body.data
    expect(ch).toMatchObject({ status: 'online', statusReason: null, bestStream: 2 })
    expect(ch.streams.map((x: { status: string }) => x.status)).toEqual(['offline', 'offline', 'online', 'online'])
    expect(ch.streams[0].statusReason).toMatch(/géo-bloqué/)
    expect(ch.streams[1].statusReason).toMatch(/géo-bloqué/)          // the playlist answers, the pictures are refused
    expect(ch.streams.every((x: { checkedAt: string }) => Date.now() - Date.parse(x.checkedAt) < 60_000)).toBe(true)
    expect(JSON.stringify(ch)).not.toContain(base)
    // Asked again within the minute: what is known, the stream is left alone
    hits.length = 0
    expect((await request(app).post('/api/iptv/channels/Three.fr/check').set(bob)).body.data.streams).toEqual(ch.streams)
    expect(hits).toEqual([])
    expect((await request(app).post('/api/iptv/channels/Nope.fr/check').set(alice)).status).toBe(404)
  }, 60_000)

  it('the background tries the streams of a channel in turn and stops at the first that works', async () => {
    hits.length = 0
    expect(await nextPassMs()).toBe(30_000)                            // channels of the priority countries never checked
    expect(await checkDueChannels()).toBe(4)
    expect((await one('Down.fr'))).toMatchObject({ status: 'offline', bestStream: null, statusReason: 'n’existe plus (HTTP 404)' })
    expect(await one('Ok.fr')).toMatchObject({ status: 'online', bestStream: 0 })
    expect(hits.some((h) => h.path.includes('s=spare'))).toBe(false)
    expect(await checkDueChannels()).toBe(0)
    expect(await nextPassMs()).toBe(600_000)
    await query(`UPDATE iptv_channels SET checked_at = NULL, country = 'DE' WHERE id = 'Ok.ca'`)
    expect(await nextPassMs()).toBe(120_000)                           // the other countries: a little less in a hurry
    await query(`UPDATE iptv_channels SET checked_at = NOW() - INTERVAL '4 days' WHERE id = 'Ok.ca'`)
    expect(await nextPassMs()).toBe(300_000)                           // its turn has come again
    await query(`UPDATE iptv_channels SET checked_at = NOW(), country = 'CA' WHERE id = 'Ok.ca'`)
  }, 60_000)

  it('lists tell how many work, are down or were never checked, whatever the one shown', async () => {
    await query(`UPDATE iptv_channels SET status = 'unknown', checked_at = NULL WHERE id = 'New.fr'`)
    const counts = { all: 4, online: 2, offline: 1, unknown: 1 }
    const all = await list('country=FR')
    expect([all.total, all.counts, all.items.at(-1).id]).toEqual([4, counts, 'Down.fr'])        // what is down comes last
    const online = await list('country=FR&status=online')
    expect([ids(online), online.total, online.counts]).toEqual([['Ok.fr', 'Three.fr'], 2, counts])
    expect([ids(await list('country=FR&status=offline')), ids(await list('country=FR&status=unknown'))]).toEqual([['Down.fr'], ['New.fr']])
    expect((await list('status=online&sort=name&limit=1&page=2')).counts).toEqual({ all: 5, online: 3, offline: 1, unknown: 1 })
    expect((await list('status=anything')).total).toBe(5)
    const sum = (await request(app).get('/api/iptv/summary').set(alice)).body.data
    expect(sum).toMatchObject({ total: 5, online: 3, offline: 1, checked: 4 })
    expect(sum.priority.find((p: { code: string }) => p.code === 'FR')).toMatchObject({ count: 4, online: 2 })
    // Hidden by the settings: not in « all » any more, still there when asked for
    await request(app).put('/api/iptv/settings').set(admin).send({ hideOffline: true })
    const hidden = await list('country=FR')
    expect([hidden.total, hidden.counts]).toEqual([3, { ...counts, all: 3 }])
    expect(ids(await list('country=FR&status=offline'))).toEqual(['Down.fr'])
    await request(app).put('/api/iptv/settings').set(admin).send({ hideOffline: false })
  })

  it('a new catalogue keeps what is known of each stream, wherever it puts it', async () => {
    await put(
      // Another stream first: the channel still works, from the one known to
      channel('Ok.fr', 'Une qui marche', { country: 'FR', streams: [{ url: url('added') }, { url: `${base}/live/master.m3u8?c=Ok.fr`, title: 'x' }] }),
      // Its working streams are gone: the two left were tried in vain
      channel('Three.fr', 'Trois flux', { country: 'FR', streams: [{ url: `${base}/abroad.m3u8` }, { url: `${base}/geo.m3u8?t` }] }),
      // Down, and now with a stream nobody tried: to be checked
      channel('Down.fr', 'En panne', { country: 'FR', streams: [{ url: `${base}/gone/a.m3u8` }, { url: url('hope') }] }),
      // A stream known to work, under another name
      channel('Moved.fr', 'Déplacée', { country: 'FR', streams: [{ url: url('three') }] }),
      channel('Ok.ca', 'Ok CA', { country: 'CA' }),
    )
    const state = async (id: string) => { const c = await one(id); return [c.status, c.bestStream, !!c.checkedAt] }
    expect(await state('Ok.fr')).toEqual(['online', 1, true])
    expect(await state('Three.fr')).toEqual(['offline', null, true])
    expect((await one('Three.fr')).statusReason).toMatch(/géo-bloqué/)
    expect(await state('Down.fr')).toEqual(['unknown', null, false])
    expect((await one('Down.fr')).streams.map((x: { status: string }) => x.status)).toEqual(['offline', 'unknown'])
    expect(await state('Moved.fr')).toEqual(['online', 0, true])
    expect(await state('Ok.ca')).toEqual(['online', 0, true])
  })

  it('a favourite follows the stream it played to the channel that now has it; one that only leaves waits for its return', async () => {
    const A = url('show-us'), B = url('show-fr'), C = url('nameless')
    await put(
      channel('Show.us', 'Show', { country: 'US', streams: [{ url: A }, { url: B }] }),
      channel('stream-old1', 'Sans nom', { streams: [{ url: C }] }),
      channel('Gone.us', 'Part', { country: 'US' }),
      channel('Stays.fr', 'Reste', { country: 'FR' }),
    )
    // Alice played the French stream of « Show » (the one that works), Bob the American one
    for (const [h, list] of [[alice, ['Stays.fr', 'Show.us', 'stream-old1', 'Gone.us']], [bob, ['stream-old1']]] as const) {
      await query('DELETE FROM iptv_favorites WHERE user_id = (SELECT id FROM users WHERE username = $1)', [h === alice ? 'iptv-alice' : 'iptv-bob'])
      for (const id of list) expect((await request(app).put(`/api/iptv/favorites/${id}`).set(h)).status).toBe(200)
    }
    for (const id of ['Show.us', 'Show.us', 'stream-old1']) await request(app).post(`/api/iptv/history/${id}`).set(alice)
    await query(`UPDATE iptv_channels SET status = 'online', best_stream = 1 WHERE id = 'Show.us'`)
    await put(
      channel('Show.us', 'Show', { country: 'US', streams: [{ url: A }] }),
      channel('Show.us@FR', 'Show', { country: 'FR', streams: [{ url: B }] }),
      channel('stream-new1', 'Avec un pays', { country: 'FR', streams: [{ url: C }] }),
      channel('Stays.fr', 'Reste', { country: 'FR' }),
    )
    const favs = async (h: typeof alice) => (await request(app).get('/api/iptv/favorites').set(h)).body.data.map((c: { id: string }) => c.id)
    expect(await favs(alice)).toEqual(['Stays.fr', 'Show.us@FR', 'stream-new1'])            // the same order
    expect(await favs(bob)).toEqual(['stream-new1'])
    const { rows } = await query('SELECT channel_id, plays FROM iptv_history WHERE user_id = $1 AND channel_id = ANY($2) ORDER BY 1', [aliceId, ['Show.us', 'Show.us@FR', 'stream-old1', 'stream-new1']])
    expect(rows).toEqual([{ channel_id: 'Show.us@FR', plays: 2 }, { channel_id: 'stream-new1', plays: 1 }])
    // Back in the sources: a favourite again
    await put(channel('Gone.us', 'Part', { country: 'US' }), channel('Stays.fr', 'Reste', { country: 'FR' }))
    expect(await favs(alice)).toEqual(['Stays.fr', 'Gone.us'])
  })

  it('a stream somebody watches works: known from then on, « Mes chaînes » included, without asking it anything', async () => {
    await put(channel('Two.fr', 'Deux flux', { country: 'FR', streams: [{ url: `${base}/gone/two.m3u8` }, { url: url('two') }] }))
    const mine = (await request(app).post('/api/iptv/my-channels').set(admin).send({ name: 'À moi', url: `${base}/live/master.m3u8?watched`, country: 'FR' })).body.data
    const watch = async (id: string, body: object) => (await request(app).post(`/api/iptv/history/${id}`).set(alice).send(body)).status
    const states = async (id: string) => { const c = await one(id); return [c.status, c.bestStream, c.streams.map((x: { status: string }) => x.status)] }
    const plays = async () => (await query('SELECT plays FROM iptv_history WHERE user_id = $1 AND channel_id = $2', [aliceId, 'Two.fr'])).rows[0].plays
    hits.length = 0
    expect(await watch('Two.fr', { stream: 1 })).toBe(200)
    expect(await states('Two.fr')).toEqual(['online', 1, ['unknown', 'online']])
    // Another stream of the channel being watched: known too, not one more play
    expect(await watch('Two.fr', { stream: 0, again: true })).toBe(200)
    expect([await states('Two.fr'), await plays()]).toEqual([['online', 0, ['online', 'online']], 1])
    // A stream it does not have, or nothing of use: only the play
    for (const stream of [7, -1, 'x', null]) expect(await watch('Two.fr', { stream })).toBe(200)
    expect([await states('Two.fr'), await plays()]).toEqual([['online', 0, ['online', 'online']], 5])
    expect((await one(`my-${mine.id}`)).status).toBe('unknown')
    expect(await watch(`my-${mine.id}`, { stream: 0 })).toBe(200)
    expect(await states(`my-${mine.id}`)).toEqual(['online', 0, ['online']])
    expect(hits).toEqual([])
    await request(app).delete(`/api/iptv/my-channels/${mine.id}`).set(admin)
  })

  it('an admin has the channels of a list checked now: how far it is, « Mes chaînes » left alone, one at a time', async () => {
    await put(
      channel('A.fr', 'A', { country: 'FR' }), channel('B.fr', 'B', { country: 'FR', streams: [{ url: `${base}/gone/b.m3u8` }] }),
      channel('C.fr', 'C', { country: 'FR', streams: [{ url: `${base}/gone/c.m3u8` }, { url: url('c') }] }),
      channel('D.ca', 'D', { country: 'CA' }),
    )
    const mine = (await request(app).post('/api/iptv/my-channels').set(admin).send({ name: 'À moi', url: `${base}/live/master.m3u8?mine`, country: 'FR' })).body.data
    for (const ask of [request(app).get('/api/iptv/checks'), request(app).post('/api/iptv/checks').send({}), request(app).delete('/api/iptv/checks')]) {
      expect((await ask.set(alice)).status).toBe(403)
    }
    hits.length = 0
    const begun = await request(app).post('/api/iptv/checks').set(admin).send({ country: 'FR' })
    expect([begun.status, begun.body.data]).toEqual([202, expect.objectContaining({ running: true, total: 3, done: 0 })])
    expect((await request(app).post('/api/iptv/checks').set(admin).send({ country: 'CA' })).status).toBe(409)
    expect(await ended()).toMatchObject({ running: false, total: 3, done: 3, online: 2, offline: 1, stopped: false })
    expect((await list('country=FR')).counts).toEqual({ all: 4, online: 2, offline: 1, unknown: 1 })
    expect(hits.some((h) => h.path.includes('mine') || h.path.includes('c=D.ca'))).toBe(false)
    // Only those that are down, as the list shows them; hidden by the settings, they are tried with the others
    await request(app).post('/api/iptv/checks').set(admin).send({ country: 'FR', status: 'offline' })
    expect(await ended()).toMatchObject({ total: 1, done: 1, offline: 1 })
    await request(app).put('/api/iptv/settings').set(admin).send({ hideOffline: true })
    await request(app).post('/api/iptv/checks').set(admin).send({ country: 'FR' })
    expect(await ended()).toMatchObject({ total: 3, done: 3, online: 2, offline: 1 })
    await request(app).put('/api/iptv/settings').set(admin).send({ hideOffline: false })
    expect((await request(app).post('/api/iptv/checks').set(admin).send({ country: 'MG' })).status).toBe(422)
    await request(app).delete(`/api/iptv/my-channels/${mine.id}`).set(admin)
  }, 60_000)

  it('stopped, it ends at once and keeps what was found', async () => {
    await put(...Array.from({ length: 60 }, (_, i) => channel(`S${i}.fr`, `S${i}`, { country: 'FR', streams: [{ url: `${base}/slow.m3u8?${i}` }] })))
    await request(app).post('/api/iptv/checks').set(admin).send({})
    while (!(await run()).done) await new Promise((resolve) => setTimeout(resolve, 50))
    expect((await request(app).delete('/api/iptv/checks').set(admin)).status).toBe(200)
    const r = await ended()
    expect(r.stopped).toBe(true)
    expect(r.done).toBeLessThan(60)
    expect((await list('')).counts.offline).toBe(r.done)
  }, 60_000)
})

// Real ffmpeg is required: skipped (with a notice) on machines without it
let hasFfmpeg = true
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }) } catch { hasFfmpeg = false }
if (!hasFfmpeg) console.warn('ffmpeg not installed: IPTV conversion tests skipped')

;(hasFfmpeg ? describe : describe.skip)('IPTV stream with sound only: its picture converted by the server', () => {
  const token = () => makeToken('user', 'stream')
  let listener: http.Server

  beforeAll(async () => {
    const hls = (name: string, args: string[]) => {
      fs.mkdirSync(path.join(genDir, name), { recursive: true })
      execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args, '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', '-hls_playlist_type', 'vod', path.join(genDir, name, 'index.m3u8')])
    }
    const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440']
    // What an old broadcast encoder sends (a browser plays its sound, not its picture), and a radio
    hls('old', ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25', ...tone, '-t', '12', '-c:v', 'mpeg2video', '-b:v', '600k', '-g', '12', '-c:a', 'mp2', '-b:a', '96k'])
    hls('radio', [...tone, '-t', '8', '-c:a', 'aac', '-b:a', '64k'])
    // Broadcast video passed on as it is: interlaced H.264 with AC-3 sound (a browser reads the format, yet
    // shows or plays only part of it), and the same as a bare MPEG-TS stream instead of a playlist
    const tv = ['-f', 'lavfi', '-i', 'testsrc=size=720x576:rate=25', ...tone, '-t', '10', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-flags', '+ilme+ildct', '-x264opts', 'tff=1', '-g', '25', '-c:a', 'ac3', '-b:a', '128k']
    hls('tv', tv)
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...tv, '-f', 'mpegts', path.join(genDir, 'tv', 'direct.ts')])
    // ffmpeg reads the stream through the relay: the server must be listening
    listener = app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => listener.once('listening', () => r()))
    process.env.NEXUS_INTERNAL_URL = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`
    await importCatalogue({
      generated_at: new Date().toISOString(), source: 'api',
      channels: [
        channel('Old.fr', 'Vieux Format', { streams: [{ url: `${base}/gen/old/index.m3u8` }] }),
        channel('Radio.fr', 'Radio Test', { streams: [{ url: `${base}/gen/radio/index.m3u8` }] }),
        channel('Gone.fr', 'Parti', { streams: [{ url: `${base}/gen/missing/index.m3u8` }] }),
        channel('Tnt.fr', 'Télé Entrelacée', { streams: [{ url: `${base}/gen/tv/index.m3u8` }, { url: `${base}/gen/tv/direct.ts` }] }),
      ],
      countries: [], categories: [], languages: [],
    })
  }, 120_000)
  afterAll(() => {
    stopConversions()
    listener?.close()
    delete process.env.NEXUS_INTERNAL_URL
    fs.rmSync(genDir, { recursive: true, force: true })
  })

  it('MPEG-2 video is converted to H.264: a playlist and segments the browser reads', async () => {
    const res = await request(app).post('/api/iptv/play/Old.fr/0/convert').set(alice)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ video: 'mpeg2video', audio: 'mp2', interlaced: false, plain: true, convert: true, reason: null })
    const list = await request(app).get(`/api/iptv/play/Old.fr/0/converted/index.m3u8?token=${token()}`)
    expect(list.status).toBe(200)
    expect(list.headers['content-type']).toMatch(/mpegurl/)
    // Said ready with three segments at least: with two, some players give the stream up
    expect(list.text.match(/#EXTINF/g)!.length).toBeGreaterThanOrEqual(3)
    const line = list.text.split('\n').find((l) => /^seg\d+\.ts\?token=/.test(l))!
    expect(line).toBeTruthy()
    const seg = await request(app).get(`/api/iptv/play/Old.fr/0/converted/${line}`).buffer(true)
    expect(seg.status).toBe(200)
    expect(seg.headers['content-type']).toBe('video/mp2t')
    const file = path.join(genDir, 'converted.ts')
    fs.writeFileSync(file, seg.body)
    const codecs = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file]).toString().trim().split(/\s+/)
    expect([...new Set(codecs)].sort()).toEqual(['aac', 'h264'])
    // One conversion per stream, shared by its viewers
    expect((await request(app).post('/api/iptv/play/Old.fr/0/convert').set(bob)).body.data.convert).toBe(true)
    expect(convertJobs()).toEqual(['Old.fr|0'])
  }, 120_000)

  it('interlaced H.264 with AC-3 sound is re-encoded, not repackaged; a bare MPEG-TS stream is read too', async () => {
    stopConversions()
    const told = (await request(app).post('/api/iptv/play/Tnt.fr/0/convert?probe=1').set(alice)).body.data
    expect(told).toEqual({ video: 'h264', audio: 'ac3', interlaced: true, plain: true, convert: false, reason: null })
    for (const s of [0, 1]) {
      // With its reason: a conversion that did not start says why (« failed », « busy »…)
      expect((await request(app).post(`/api/iptv/play/Tnt.fr/${s}/convert`).set(alice)).body.data).toMatchObject({ video: 'h264', audio: 'ac3', convert: true, reason: null })
      const list = await request(app).get(`/api/iptv/play/Tnt.fr/${s}/converted/index.m3u8?token=${token()}`)
      const line = list.text.split('\n').find((l) => /^seg\d+\.ts\?token=/.test(l))!
      const seg = await request(app).get(`/api/iptv/play/Tnt.fr/${s}/converted/${line}`).buffer(true)
      const file = path.join(genDir, `tnt-${s}.ts`)
      fs.writeFileSync(file, seg.body)
      const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,field_order', '-of', 'csv=p=0', file]).toString().trim().split('\n')[0]
      expect(out).toBe('h264,progressive')
      expect(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file]).toString().trim().split('\n')[0]).toBe('aac')
    }
    stopConversions()
  }, 180_000)

  it('?probe=1 only says what the stream holds: nothing is started', async () => {
    stopConversions()
    const res = await request(app).post('/api/iptv/play/Old.fr/0/convert?probe=1').set(alice)
    expect(res.body.data).toEqual({ video: 'mpeg2video', audio: 'mp2', interlaced: false, plain: true, convert: false, reason: null })
    expect(convertJobs()).toEqual([])
    expect((await request(app).post('/api/iptv/play/Old.fr/0/convert').set(alice)).body.data.convert).toBe(true)
  }, 120_000)

  it('a stream without any picture is a radio: nothing to convert', async () => {
    const res = await request(app).post('/api/iptv/play/Radio.fr/0/convert').set(alice)
    expect(res.body.data).toEqual({ video: null, audio: 'aac', interlaced: false, plain: true, convert: false, reason: 'audio' })
    expect(convertJobs()).toEqual(['Old.fr|0'])
  }, 60_000)

  it('says when the stream cannot be read; needs a session; a stopped conversion says so', async () => {
    expect((await request(app).post('/api/iptv/play/Gone.fr/0/convert').set(alice)).body.data).toMatchObject({ convert: false, reason: 'unreadable' })
    expect((await request(app).post('/api/iptv/play/Old.fr/0/convert')).status).toBe(401)
    expect((await request(app).post('/api/iptv/play/Old.fr/7/convert').set(alice)).status).toBe(404)
    expect((await request(app).get('/api/iptv/play/Old.fr/0/converted/index.m3u8')).status).toBe(401)
    expect((await request(app).get(`/api/iptv/play/Old.fr/0/converted/..%2Findex.m3u8?token=${token()}`)).status).toBe(404)
    stopConversions()
    expect((await request(app).get(`/api/iptv/play/Old.fr/0/converted/index.m3u8?token=${token()}`)).status).toBe(410)
    expect((await request(app).get(`/api/iptv/play/Old.fr/0/converted/seg000000.ts?token=${token()}`)).status).toBe(410)
  }, 60_000)
})

describe('IPTV « Mes chaînes » (IPTV › Paramètres, admins)', () => {
  const SECRET = 's3cret-pass'
  const mine = (path = '') => `/api/iptv/my-channels${path}`
  const token = () => makeToken('user', 'stream')
  afterAll(async () => {
    await query('DELETE FROM iptv_my_channels')
    await query('DELETE FROM iptv_channels WHERE mine_rank IS NOT NULL')
  })

  it('admins only; what is sent is checked', async () => {
    expect((await request(app).get(mine()).set(alice)).status).toBe(403)
    expect((await request(app).post(mine()).set(alice).send({ name: 'X', url: 'https://tv.example/x.m3u8' })).status).toBe(403)
    const status = async (body: object) => (await request(app).post(mine()).set(admin).send(body)).status
    expect(await status({ url: 'https://tv.example/x.m3u8' })).toBe(422)                                 // no name
    expect(await status({ name: 'X', url: 'ftp://tv.example/x.m3u8' })).toBe(422)
    expect(await status({ name: 'X', url: 'http://tv.example/movie/me/pass/1.mkv' })).toBe(422)          // a film on demand
    expect(await status({ name: 'X', url: 'http://0.1.5.0:1224' })).toBe(422)                             // a separator
    expect(await status({ name: 'X', url: 'https://tv.example/x.m3u8', country: 'ZZ' })).toBe(422)
    expect((await query('SELECT COUNT(*)::int AS n FROM iptv_my_channels')).rows[0].n).toBe(0)
  })

  it('a channel added with its link is at once in the catalogue, first in its country, played through the relay; its link stays on the server', async () => {
    const added = await request(app).post(mine()).set(admin)
      .send({ name: 'FR - Ma Une', url: `${base}/live/master.m3u8?user=me&password=${SECRET}`, logo: 'https://img.example/une.png' })
    expect(added.status).toBe(201)
    expect(added.body.data).toMatchObject({ name: 'Ma Une', country: 'FR', host: new URL(base).host })
    const id = added.body.data.channelId as string
    expect(id).toBe(`my-${added.body.data.id}`)
    // Like the other channels: first in France (list and home), searchable, with its stream « mine »
    expect((await list('country=FR')).items[0]).toMatchObject({ id, name: 'Ma Une', mine: true })
    expect((await list('q=ma une')).items.map((c: { id: string }) => c.id)).toEqual([id])
    const home = (await request(app).get('/api/iptv/summary').set(alice)).body.data
    expect(home.priority.find((p: { code: string }) => p.code === 'FR').items[0].id).toBe(id)
    const one = (await request(app).get(`/api/iptv/channels/${id}`).set(alice)).body.data
    expect(one.streams).toEqual([{ quality: null, labels: [], title: 'Ma Une', kind: 'hls', source: 'mine', page: null, status: 'unknown', statusReason: null, checkedAt: null }])
    expect((await request(app).get(`/api/iptv/play/${id}/0/index.m3u8?token=${token()}`)).status).toBe(200)
    // The link (and its credentials) is in no answer
    for (const body of [added.body, home, one, (await request(app).get(mine()).set(admin)).body]) expect(JSON.stringify(body)).not.toContain(SECRET)
    // The same link twice: refused
    expect((await request(app).post(mine()).set(admin).send({ name: 'Encore', url: `${base}/live/master.m3u8?user=me&password=${SECRET}` })).status).toBe(409)
  })

  it('several at once from an M3U list: its live channels in its order; what is left out is counted', async () => {
    // The catalogue's TF1 and M6 (iptv-org), with their logos
    await query(`INSERT INTO iptv_channels (id, name, country, logo, streams) VALUES
      ('TF1Logo.fr', 'TF1', 'FR', 'https://img.example/tf1-officiel.png', '[{"url":"https://tv.example/tf1"}]'),
      ('M6Logo.fr', 'M6', 'FR', 'https://img.example/m6-officiel.png', '[{"url":"https://tv.example/m6"}]')
      ON CONFLICT (id) DO NOTHING`)
    const content = [
      '#EXTM3U',
      '#EXTINF:-1,[COLOR green]--- FRANCE TV ---[/COLOR]', 'http://0.8.6.0:1024177',
      '#EXTINF:-1,FR - TF1 HD', `${base}/live/master.m3u8?ch=1`,
      '#EXTINF:-1 tvg-logo="https://img.example/m6.png",FR - M6 HD', `${base}/live/master.m3u8?ch=2`,
      '#EXTINF:-1,FR - Ma Une (encore)', `${base}/live/master.m3u8?user=me&password=${SECRET}`,
      '#EXTINF:-1 group-title="Films",Un film', `${base}/movie/me/pass/9.mkv`,
      '#EXTINF:-1 group-title="XXX",Adulte', `${base}/live/master.m3u8?ch=666`,
      `${base}/live/master.m3u8?ch=no-name`,
      '#EXTINF:-1 tvg-country="BE",La Une', `${base}/live/master.m3u8?ch=3`,
    ].join('\n')
    const res = await request(app).post(mine('/import')).set(admin).send({ content })
    expect(res.status).toBe(201)
    expect(res.body.data).toEqual({ added: 3, skipped: { duplicates: 1, vod: 1, separators: 1, unnamed: 1, adult: 1, invalid: 0, overLimit: 0 } })
    const all = (await request(app).get(mine()).set(admin)).body.data
    expect(all.map((c: { name: string; country: string | null }) => [c.name, c.country]))
      .toEqual([['Ma Une', 'FR'], ['TF1 HD', 'FR'], ['M6 HD', 'FR'], ['La Une', 'BE']])
    expect((await list('country=FR')).items.slice(0, 3).map((c: { name: string }) => c.name)).toEqual(['Ma Une', 'TF1 HD', 'M6 HD'])
    // Logos: the catalogue's TF1 for « TF1 HD »; the list's own for « M6 HD »; none found for « La Une »
    const logo = async (name: string) => (await list(`q=${encodeURIComponent(name)}`)).items.find((c: { name: string; mine: boolean }) => c.name === name && c.mine).logo
    expect(await logo('TF1 HD')).toContain(encodeURIComponent('https://img.example/tf1-officiel.png'))
    expect(await logo('M6 HD')).toContain(encodeURIComponent('https://img.example/m6.png'))
    expect(await logo('La Une')).toBeNull()
    expect((await request(app).post(mine('/import')).set(admin).send({ content: 'nothing here' })).status).toBe(422)
  })

  it('a channel without a free stream (not in the catalogue) takes its logo from iptv-org’s database, in its country', async () => {
    await query(`INSERT INTO iptv_meta (key, value, updated_at) VALUES ('logos', $1, NOW())
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify([['Canal+', ['Canal Plus'], 'PL', 'https://img.example/canal-pl.png'], ['Canal+', ['Canal Plus'], 'FR', 'https://img.example/canal.png']])])
    const res = await request(app).post(mine()).set(admin).send({ name: 'FR - CANAL+ HD', url: `${base}/live/master.m3u8?ch=canal` })
    expect(res.status).toBe(201)
    const c = (await request(app).get(`/api/iptv/channels/${res.body.data.channelId}`).set(alice)).body.data
    expect(c.logo).toContain(encodeURIComponent('https://img.example/canal.png'))
  })

  it('kept by every refresh of the sources; never checked in the background; removed, it leaves the catalogue', async () => {
    process.env.IPTV_API_BASE = `${base}/api`
    process.env.IPTV_PLAYLIST_URL = `${base}/index.m3u`
    process.env.IPTV_DATA_DIR = `/tmp/nexus-iptv-test-${process.pid}`
    process.env.IPTV_FREETV_URL = 'off'
    process.env.IPTV_LISTS_URL = 'off'
    try {
      await refreshCatalogue()
      expect((await query('SELECT COUNT(*)::int AS n FROM iptv_channels WHERE mine_rank IS NOT NULL')).rows[0].n).toBe(5)
    } finally {
      delete process.env.IPTV_API_BASE; delete process.env.IPTV_PLAYLIST_URL; delete process.env.IPTV_DATA_DIR
      delete process.env.IPTV_FREETV_URL; delete process.env.IPTV_LISTS_URL
    }
    await query(`UPDATE iptv_channels SET checked_at = NOW() WHERE mine_rank IS NULL`)
    await query(`UPDATE iptv_channels SET checked_at = NULL WHERE mine_rank IS NOT NULL`)
    expect(await checkDueChannels(50)).toBe(0)

    const [first] = (await request(app).get(mine()).set(admin)).body.data
    expect((await request(app).delete(mine(`/${first.id}`)).set(admin)).status).toBe(200)
    expect((await request(app).get(`/api/iptv/channels/${first.channelId}`).set(alice)).status).toBe(404)
    expect((await request(app).delete(mine(`/${first.id}`)).set(admin)).status).toBe(404)
  }, 120_000)
})

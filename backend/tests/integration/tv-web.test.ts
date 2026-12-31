import fs from 'fs'
import os from 'os'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { capsOf } from '../../src/services/tv/device'
import { forgetCodes } from '../../src/services/tv/login'
import { makeToken, testAccount } from '../helpers'

/** The app of the LG and Samsung televisions: what « Media Station X » reads, the page itself, its session. */
const DIST = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-tele-'))
const SAMSUNG = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.0) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/2.2 Chrome/63.0.3239.84 TV Safari/537.36'
const LG = 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Safari/537.36 WebAppManager'
const page = (build: string) => fs.writeFileSync(path.join(DIST, 'index.html'), `<!DOCTYPE html><html lang="fr" data-build="${build}"><title>Nexus</title></html>`)
const before = process.env.TV_WEB_DIR, publicSite = process.env.FRONTEND_URL
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` })
let me = ''

beforeAll(async () => {
  process.env.TV_WEB_DIR = DIST
  page('b1')
  fs.mkdirSync(path.join(DIST, 'assets'))
  fs.writeFileSync(path.join(DIST, 'assets', 'tv-abc.js'), 'var nexus = 1')
  me = await testAccount('tv-web')
  forgetCodes()
})
afterAll(async () => {
  await query('DELETE FROM refresh_tokens WHERE user_id = $1', [me])
  for (const [k, v] of [['TV_WEB_DIR', before], ['FRONTEND_URL', publicSite]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  fs.rmSync(DIST, { recursive: true, force: true })
})

describe('Media Station X', () => {
  it('reads the two files from its own site, by the address it was given', async () => {
    const asked = await request(app).options('/msx/start.json').set('Origin', 'http://msx.benzac.de').set('Access-Control-Request-Method', 'GET')
    expect(asked.status).toBe(204)
    expect(asked.headers).toMatchObject({ 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-private-network': 'true' })
    expect(asked.headers['x-powered-by']).toBeUndefined()

    const start = await request(app).get('/msx/start.json').set('Host', '192.168.1.20:3001').set('Origin', 'http://msx.benzac.de')
    expect(start.headers['access-control-allow-origin']).toBe('*')
    expect(start.body).toMatchObject({ name: 'Nexus', version: expect.any(String), parameter: 'content:http://192.168.1.20:3001/msx/nexus.json' })

    const screen = await request(app).get('/msx/nexus.json?v=0.1.169&t=1').set('Host', '192.168.1.20:3001')
    // Opened at each start, without a question; never its last screen instead
    expect(screen.body).toMatchObject({ restore: false, action: '[settings:validate_links:0|link:http://192.168.1.20:3001/tele/?msx]' })
    expect(screen.body.pages[0].items[0]).toMatchObject({ label: 'Ouvrir Nexus', action: 'link:http://192.168.1.20:3001/tele/?msx' })
  })

  it('goes by https over the internet, even when its padlock was left open', async () => {
    const cloudflare = (r: request.Test, proto: string) => r.set('Host', 'nexus.exemple.fr').set('CF-Ray', '1').set('X-Forwarded-Proto', proto)
    for (const proto of ['http', 'https']) {
      const start = await cloudflare(request(app).get('/msx/start.json'), proto)
      expect([start.status, start.body.parameter]).toEqual([200, 'content:https://nexus.exemple.fr/msx/nexus.json'])
      expect((await cloudflare(request(app).get('/msx/nexus.json'), proto)).body.action).toContain('link:https://nexus.exemple.fr/tele/?msx')
    }
    // Everything else reached over http is still sent to https
    expect((await cloudflare(request(app).get('/tele/'), 'http')).headers.location).toBe('https://nexus.exemple.fr/tele/')
  })

  it('keeps its own screen once when Nexus sends the television back there', async () => {
    await request(app).post('/msx/stay').expect(204)
    const back = (await request(app).get('/msx/nexus.json')).body
    expect(back.action).toBeUndefined()
    expect(back.pages[0].items.map((i: { label?: string }) => i.label)).toEqual(['Ouvrir Nexus', 'Changer d’adresse', undefined])
    expect((await request(app).get('/msx/nexus.json')).body.action).toContain('/tele/')
  })
})

describe('the page', () => {
  it('is given with its files, and never sends a television at home to https', async () => {
    const res = await request(app).get('/tele/')
    expect(res.status).toBe(200)
    expect(res.text).toContain('data-build="b1"')
    expect(res.headers['cache-control']).toBe('no-cache')
    const rules = res.headers['content-security-policy']
    expect(rules).toContain("default-src 'self'")
    expect(rules).not.toContain('upgrade-insecure-requests')
    expect((await request(app).get('/tele')).headers.location).toBe('/tele/')
    expect((await request(app).get('/tele/assets/tv-abc.js')).headers['cache-control']).toContain('immutable')
    // Not the interface of the phones instead of a file that is missing
    expect((await request(app).get('/tele/assets/none.js')).status).toBe(404)
  })

  it('is what a television’s own browser opens', async () => {
    for (const agent of [SAMSUNG, LG]) {
      const res = await request(app).get('/').set('User-Agent', agent)
      expect([res.status, res.headers.location]).toEqual([302, '/tele/'])
      expect(res.headers.vary).toContain('User-Agent')
    }
    expect((await request(app).get('/?web').set('User-Agent', SAMSUNG)).headers.location).toBeUndefined()
    expect((await request(app).get('/').set('User-Agent', 'Mozilla/5.0 (Linux; Tizen 2.3; SAMSUNG SM-Z130H) AppleWebKit/537.3')).headers.location).toBeUndefined()
  })
})

it('a television signs in, says what it plays, and hears of a new version of the page', async () => {
  const { code, deviceCode } = (await request(app).post('/api/auth/tv/code').send({ platform: 'web', model: 'LG 55UM7100', app: '1.0.0' })).body.data
  const phone = bearer(makeToken('user', 'access', me))
  expect((await request(app).get(`/api/auth/tv/code/${code}`).set(phone)).body.data).toMatchObject({ platform: 'web', name: 'LG 55UM7100' })
  await request(app).post(`/api/auth/tv/code/${code}`).set(phone).send({ accept: true }).expect(200)
  const { accessToken } = (await request(app).post('/api/auth/tv/poll').send({ deviceCode })).body.data
  const start = async (build: string, caps: object) => (await request(app).post('/api/tv/start').set(bearer(accessToken)).send({ app: '1.0.0', build, caps })).body.data
  expect(await start('b1', { containers: ['mkv'], tracks: false })).toMatchObject({ update: false, menu: expect.any(Array) })
  page('b2')
  expect((await start('b1', { tracks: false })).update).toBe(true)

  const { rows } = await query<{ session_id: string; platform: string; caps: object }>(
    'SELECT t.* FROM tv_devices t JOIN refresh_tokens r ON r.id = t.session_id WHERE r.user_id = $1', [me])
  expect(rows).toEqual([expect.objectContaining({ platform: 'web', caps: expect.objectContaining({ tracks: false }) })])
  expect(await capsOf(rows[0].session_id)).toMatchObject({ tracks: false })
  expect((await request(app).get('/api/auth/tv').set(phone)).body.data[0]).toMatchObject({ platform: 'web', name: 'LG 55UM7100' })
})

it('the phone says what to type in Media Station X', async () => {
  process.env.FRONTEND_URL = 'https://nexus.exemple.fr,http://localhost:5173'
  const { data } = (await request(app).get('/api/tv/app/web').set(bearer(makeToken('user', 'access', me)))).body
  expect(data.public).toBe('nexus.exemple.fr')
  // (this machine may have no network of its own)
  if (data.home) expect(data.home).toMatch(/^[\d.]+:\d+$/)
  expect((await request(app).get('/api/tv/app/web')).status).toBe(401)
})

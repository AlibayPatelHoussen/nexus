import fs from 'fs'
import os from 'os'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import * as push from '../../src/services/push'
import { sitesIdle, syncSite } from '../../src/services/sites'
import { makeToken } from '../helpers'

const admin = { Authorization: `Bearer ${makeToken('admin')}` }
const user = { Authorization: `Bearer ${makeToken('user')}` }
let dir = ''
let before: string | undefined
const saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'data', 'films_site.json'), 'utf8'))

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-films-site-'))
  fs.writeFileSync(path.join(dir, 'films.py'), 'DEFAULT_SITE_URL = "https://zotrof.com/770fbb7/home/zotrof"\n')
  fs.writeFileSync(path.join(dir, 'movix.py'), 'DEFAULT_SITE_URL = "https://movix.ninja"\n')
  before = process.env.DOWNLOADERS_DIR
  process.env.DOWNLOADERS_DIR = dir
})
afterAll(() => {
  process.env.DOWNLOADERS_DIR = before
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('the films site address (Réglages › Bibliothèque › Site de films)', () => {
  it('the address written in the script, until the script finds another one', async () => {
    const res = await request(app).get('/api/downloads/films-site').set(admin)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ url: 'https://zotrof.com/770fbb7/home/zotrof', host: 'zotrof.com', how: 'default' })
    // The script followed the site to its new domain
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'data', 'films_site.json'), JSON.stringify({
      url: 'https://nouveau.example/abc1234/home/nouveau', how: 'redirect', found: '2026-11-27T10:00:00Z',
      previous: 'https://zotrof.com/770fbb7/home/zotrof', seen: ['https://miroir.example/'],
    }))
    const moved = await request(app).get('/api/downloads/films-site').set(admin)
    expect(moved.body.data).toMatchObject({ host: 'nouveau.example', how: 'redirect', found: '2026-11-27T10:00:00Z' })
  })

  it('an admin pastes the new link: kept for the script (what it saw stays)', async () => {
    const res = await request(app).put('/api/downloads/films-site').set(admin).send({ url: ' autre.example/9f8e7d6/home/autre ' })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ url: 'https://autre.example/9f8e7d6/home/autre', host: 'autre.example', how: 'manual' })
    expect(saved()).toMatchObject({
      url: 'https://autre.example/9f8e7d6/home/autre', how: 'manual',
      previous: 'https://nouveau.example/abc1234/home/nouveau', seen: ['https://miroir.example/'],
    })
  })

  it('refuses what is not an address, and other accounts', async () => {
    for (const url of ['', 'pas une adresse', 'ftp://x.example/', 'https://moi:secret@x.example/', 42, 'x'.repeat(501)]) {
      expect((await request(app).put('/api/downloads/films-site').set(admin).send({ url })).status).toBe(422)
    }
    expect((await request(app).get('/api/downloads/films-site').set(user)).status).toBe(403)
    expect((await request(app).put('/api/downloads/films-site').set(user).send({ url: 'https://x.example/' })).status).toBe(403)
  })
})

describe('the admins are told when the films site goes down, moves, comes back', () => {
  const write = (data: object) => {
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'data', 'films_site.json'), JSON.stringify(data))
  }
  let sent: jest.SpyInstance
  beforeAll(async () => {
    // The link pasted above was tried at once: that check and what it told are done first
    await sitesIdle()
    await query(`DELETE FROM app_settings WHERE key = 'films_site'`)
  })
  beforeEach(() => { sent = jest.spyOn(push, 'sendPush').mockResolvedValue(1) })
  afterEach(() => sent.mockRestore())

  it('nothing when it works (the first time: nothing to compare)', async () => {
    write({ url: 'https://zotrof.com/770fbb7/home/zotrof', ok: true })
    expect(await syncSite('films')).toEqual([])
    expect(sent).not.toHaveBeenCalled()
  })

  it('down and not found by itself: « en panne », then « à toi de jouer » — once', async () => {
    write({ url: 'https://zotrof.com/770fbb7/home/zotrof', ok: false, down_since: '2026-11-27T08:00:00Z' })
    expect(await syncSite('films')).toEqual(['Site de films en panne', 'Site de films : à toi de jouer'])
    expect(sent.mock.calls[0][1].body).toContain('zotrof.com ne répond plus')
    expect(sent.mock.calls[1][1].body).toContain('Réglages › Bibliothèque › Site de films')
    const { rows } = await query<{ id: string }>(`SELECT id FROM users WHERE role = 'admin'`)
    expect(sent.mock.calls[0][0].sort()).toEqual(rows.map((r) => r.id).sort())
    expect(await syncSite('films')).toEqual([])      // still down: not told again
  })

  it('two comparisons at once (a search ending during the check) tell once', async () => {
    write({ url: 'https://zotrof.com/770fbb7/home/zotrof', ok: true })
    const both = await Promise.all([syncSite('films'), syncSite('films')])
    expect(both.flat()).toEqual(['Site de films : ça remarche'])
    write({ url: 'https://zotrof.com/770fbb7/home/zotrof', ok: false })
    expect((await Promise.all([syncSite('films'), syncSite('films')])).flat()).toEqual(['Site de films en panne', 'Site de films : à toi de jouer'])
  })

  it('a link pasted that works: « ça remarche »', async () => {
    write({ url: 'https://colle.example/aaaa111/home/colle', ok: true, how: 'manual' })
    expect(await syncSite('films')).toEqual(['Site de films : ça remarche'])
  })

  it('the old address dead, the new one found by itself: « en panne », then « nouvelle adresse »', async () => {
    write({ url: 'https://nouveau.example/abc1234/home/nouveau', ok: true, how: 'mirror', lost: 'https://colle.example/aaaa111/home/colle' })
    expect(await syncSite('films')).toEqual(['Site de films en panne', 'Site de films : nouvelle adresse'])
    expect(sent.mock.calls[1][1].body).toBe('Nexus est passé tout seul de colle.example à nouveau.example. Rien à faire.')
  })

  it('a redirect to a new domain (the old one still leads there): « nouvelle adresse » only', async () => {
    write({ url: 'https://autre.example/9f8e7d6/home/autre', ok: true, how: 'redirect', lost: null })
    expect(await syncSite('films')).toEqual(['Site de films : nouvelle adresse'])
  })
})

describe('movix: its address (Réglages › Bibliothèque › movix) and the notifications', () => {
  const file = () => path.join(dir, 'data', 'movix_site.json')
  const write = (data: object) => {
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true })
    fs.writeFileSync(file(), JSON.stringify(data))
  }
  let sent: jest.SpyInstance
  beforeAll(async () => {
    await sitesIdle()
    await query(`DELETE FROM app_settings WHERE key = 'movix_site'`)
  })
  beforeEach(() => { sent = jest.spyOn(push, 'sendPush').mockResolvedValue(1) })
  afterEach(() => sent.mockRestore())

  it('the address written in movix.py; a link pasted keeps only the site (movix lives at its root)', async () => {
    const res = await request(app).get('/api/downloads/movix-site').set(admin)
    expect(res.body.data).toMatchObject({ url: 'https://movix.ninja', host: 'movix.ninja', how: 'default', ok: null, why: null })
    const put = await request(app).put('/api/downloads/movix-site').set(admin).send({ url: 'movix.neuf/watch/movie/155' })
    expect(put.body.data).toMatchObject({ url: 'https://movix.neuf', host: 'movix.neuf', how: 'manual' })
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toMatchObject({ url: 'https://movix.neuf', previous: 'https://movix.ninja' })
    expect((await request(app).get('/api/downloads/movix-site').set(user)).status).toBe(403)
    await sitesIdle()
    await query(`DELETE FROM app_settings WHERE key = 'movix_site'`)
  })

  it('down and not found: « movix en panne », then « à toi de jouer » (where to paste it); back: « ça remarche »', async () => {
    write({ url: 'https://movix.ninja', ok: true })
    expect(await syncSite('movix')).toEqual([])
    write({ url: 'https://movix.ninja', ok: false, why: 'site' })
    expect(await syncSite('movix')).toEqual(['movix en panne', 'movix : à toi de jouer'])
    expect(sent.mock.calls[0][1]).toMatchObject({ body: 'movix.ninja ne répond plus. Nexus cherche sa nouvelle adresse…', tag: 'movix-site-down' })
    expect(sent.mock.calls[1][1].body).toContain('Réglages › Bibliothèque › movix')
    expect(await syncSite('movix')).toEqual([])
    write({ url: 'https://movix.ninja', ok: true })
    expect(await syncSite('movix')).toEqual(['movix : ça remarche'])
    expect(sent.mock.calls[2][1].body).toBe('movix.ninja répond : les téléchargements movix reprennent.')
  })

  it('its API refusing Nexus: « movix en panne » only (nothing to paste)', async () => {
    write({ url: 'https://movix.ninja', ok: false, why: 'api', api: 'https://api.movix.ninja/api' })
    expect(await syncSite('movix')).toEqual(['movix en panne'])
    expect(sent.mock.calls[0][1].body).toContain('son API (api.movix.ninja) refuse Nexus')
    const info = await request(app).get('/api/downloads/movix-site').set(admin)
    expect(info.body.data).toMatchObject({ ok: false, why: 'api' })
  })

  it('moved by itself (its official page): « nouvelle adresse »; the films site is told apart', async () => {
    write({ url: 'https://movix.ninja', ok: true })
    await syncSite('movix')
    sent.mockClear()
    write({ url: 'https://movix.neuf', ok: true, how: 'official', lost: 'https://movix.ninja' })
    expect(await syncSite('movix')).toEqual(['movix en panne', 'movix : nouvelle adresse'])
    expect(sent.mock.calls[1][1].body).toBe('Nexus est passé tout seul de movix.ninja à movix.neuf. Rien à faire.')
    expect(await syncSite('films')).toEqual([])
  })
})

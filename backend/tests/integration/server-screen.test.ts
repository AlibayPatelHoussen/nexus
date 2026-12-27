import fs from 'fs'
import os from 'os'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { makeToken } from '../helpers'

/** Réglages › Serveur: the screen on / off — Nexus writes the request, a root unit (faked here) does it. */
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-screen-'))
const UNIT = path.join(DIR, 'nexus-server-screen.path')
const admin = { Authorization: `Bearer ${makeToken('admin')}` }
const user = { Authorization: `Bearer ${makeToken('user')}` }

// The root unit: reads the request, answers in the state file (what scripts/server-screen.sh apply does)
let fake: NodeJS.Timeout | null = null
function rootUnit(answer: (want: string) => string | null = (w) => w) {
  let seen = ''
  fake = setInterval(() => {
    const req = path.join(DIR, '.screen-request')
    if (!fs.existsSync(req)) return
    const body = fs.readFileSync(req, 'utf8')
    if (body === seen) return
    seen = body
    const reply = answer(body.split(/\s+/)[0])
    if (reply) fs.writeFileSync(path.join(DIR, '.screen-state'), `${reply} 2026-12-27T10:00:00Z\n`)
  }, 50)
}

beforeAll(() => {
  process.env.SERVER_SCREEN_DIR = DIR
  process.env.SERVER_SCREEN_UNIT = UNIT
  process.env.SERVER_SCREEN_WAIT_MS = '1500'
})
afterEach(() => { if (fake) clearInterval(fake); fake = null })
afterAll(() => {
  delete process.env.SERVER_SCREEN_DIR; delete process.env.SERVER_SCREEN_UNIT; delete process.env.SERVER_SCREEN_WAIT_MS
  fs.rmSync(DIR, { recursive: true, force: true })
})

describe('Server screen', () => {
  it('admins only', async () => {
    expect((await request(app).get('/api/system/screen').set(user)).status).toBe(403)
    expect((await request(app).put('/api/system/screen').set(user).send({ on: false })).status).toBe(403)
    expect((await request(app).get('/api/system/screen')).status).toBe(401)
  })

  it('not installed yet: on, and says how to install it', async () => {
    const res = await request(app).get('/api/system/screen').set(admin)
    expect(res.body.data).toEqual({ installed: false, on: true, at: null, error: null })
    const put = await request(app).put('/api/system/screen').set(admin).send({ on: false })
    expect(put.status).toBe(503)
    expect(put.body.error).toContain('sudo bash scripts/server-screen.sh install')
    expect(fs.existsSync(path.join(DIR, '.screen-request'))).toBe(false)
  })

  it('switched off then on: the request written, the unit’s answer awaited', async () => {
    fs.writeFileSync(UNIT, '')
    rootUnit()
    let res = await request(app).put('/api/system/screen').set(admin).send({ on: false })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ installed: true, on: false, error: null })
    expect(fs.readFileSync(path.join(DIR, '.screen-request'), 'utf8')).toMatch(/^off /)
    expect((await request(app).get('/api/system/screen').set(admin)).body.data.on).toBe(false)
    res = await request(app).put('/api/system/screen').set(admin).send({ on: true })
    expect(res.body.data.on).toBe(true)
  })

  it('only true or false; a unit that fails or does not answer is told', async () => {
    expect((await request(app).put('/api/system/screen').set(admin).send({ on: 'off; reboot' })).status).toBe(400)
    rootUnit(() => 'error')
    expect((await request(app).put('/api/system/screen').set(admin).send({ on: false })).status).toBe(502)
    clearInterval(fake!); fake = null
    rootUnit(() => null)
    const res = await request(app).put('/api/system/screen').set(admin).send({ on: true })
    expect(res.status).toBe(504)
  })
})

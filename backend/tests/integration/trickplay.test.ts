import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { makeToken } from '../helpers'
import { cleanTrickplayCache } from '../../src/services/cacheCleanup'

/** The pictures of the player's bar: sheets made once per video by ffmpeg, served to the player. */
const DIR = path.join(process.env.MEDIA_ROOT!, 'trickplay')
const CACHE = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-trickplay-'))
const VIDEO = path.join(DIR, 'Film.mkv')
const SHORT = path.join(DIR, 'Court.mkv')
const admin = { Authorization: `Bearer ${makeToken('admin')}` }

beforeAll(() => {
  process.env.TRICKPLAY_CACHE_DIR = CACHE
  fs.rmSync(DIR, { recursive: true, force: true })
  fs.mkdirSync(DIR, { recursive: true })
  // 3 min 20 s of a test picture, a keyframe every 2 s; and a 20 s one
  const make = (file: string, seconds: number) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=5:duration=${seconds}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', file])
  make(VIDEO, 200)
  make(SHORT, 20)
})
afterAll(() => {
  delete process.env.TRICKPLAY_CACHE_DIR
  fs.rmSync(DIR, { recursive: true, force: true })
  fs.rmSync(CACHE, { recursive: true, force: true })
})

async function ready(file: string) {
  for (let i = 0; i < 100; i++) {
    const res = await request(app).get('/api/files/trickplay').query({ path: file }).set(admin)
    expect(res.status).toBe(200)
    if (res.body.data.ready || res.body.data.reason) return res.body.data
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('never ready')
}

describe('Scrub pictures', () => {
  it('a sheet of a picture every 10 s, served as JPEG', async () => {
    const first = await request(app).get('/api/files/trickplay').query({ path: VIDEO }).set(admin)
    expect(first.body.data).toEqual({ ready: false })
    const state = await ready(VIDEO)
    expect(state).toEqual({ ready: true, info: { interval: 10, count: 20, cols: 10, rows: 10, aspect: 320 / 180, sheets: 1 } })
    const sheet = await request(app).get('/api/files/trickplay/sheet').query({ path: VIDEO, n: 1 }).set(admin)
    expect(sheet.status).toBe(200)
    expect(sheet.headers['content-type']).toBe('image/jpeg')
    expect(sheet.body.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
    expect((await request(app).get('/api/files/trickplay/sheet').query({ path: VIDEO, n: 2 }).set(admin)).status).toBe(404)
    expect((await request(app).get('/api/files/trickplay/sheet').query({ path: VIDEO, n: '../x' }).set(admin)).status).toBe(404)
  })

  it('a short video gets none; the rest of the disk is not for « user » accounts', async () => {
    expect(await ready(SHORT)).toEqual({ ready: false, reason: 'none' })
    const user = { Authorization: `Bearer ${makeToken('user')}` }
    expect((await request(app).get('/api/files/trickplay').query({ path: '/etc/passwd' }).set(user)).status).toBe(403)
    expect((await request(app).get('/api/files/trickplay').query({ path: VIDEO })).status).toBe(401)
  })

  it('the cache cleaner drops the videos not opened for 60 days, and half-made ones after an hour', async () => {
    const old = path.join(CACHE, 'old'), fresh = path.join(CACHE, 'fresh'), half = path.join(CACHE, 'x.tmp-1')
    for (const d of [old, fresh, half]) fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(old, 'info.json'), '{}')
    fs.writeFileSync(path.join(fresh, 'info.json'), '{}')
    const longAgo = new Date(Date.now() - 61 * 24 * 3600_000)
    fs.utimesSync(path.join(old, 'info.json'), longAgo, longAgo)
    fs.utimesSync(half, new Date(Date.now() - 2 * 3600_000), new Date(Date.now() - 2 * 3600_000))
    await cleanTrickplayCache()
    expect(fs.existsSync(old)).toBe(false)
    expect(fs.existsSync(half)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
  })
})

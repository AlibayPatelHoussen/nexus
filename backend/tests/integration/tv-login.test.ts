import request from 'supertest'
import sharp from 'sharp'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { apiLimiter } from '../../src/middleware/rateLimit'
import { named } from '../../src/middleware/tvNames'
import { FIXTURES, makeToken } from '../helpers'
import { CODE_ALPHABET, forgetCodes, readCode, readTv } from '../../src/services/tv/login'
import { forgetSessions } from '../../src/services/sessions'
import { networkOf, tvLabel } from '../../src/utils/device'
import { logger } from '../../src/utils/logger'

/** A television signs in with a code accepted on the phone; its session only opens the media and the IPTV. */
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` })
let n = 0
/** Each test from its own address: the codes asked are limited per address */
const ip = () => `203.0.113.${++n}`

async function ask(from = ip(), tv: object = { platform: 'roku', name: 'Salon', model: 'Roku Express 4K', app: '1.0.0' }) {
  const res = await request(app).post('/api/auth/tv/code').set('X-Forwarded-For', from).send(tv).expect(201)
  return res.body.data as { code: string; deviceCode: string; expiresIn: number; interval: number; page: string | null; qr: string | null }
}
const pollFor = async (deviceCode: string) =>
  (await request(app).post('/api/auth/tv/poll').send({ deviceCode }).expect(200)).body.data as {
    status: string; why?: string; accessToken?: string; refreshToken?: string; user?: { username: string; role: string }
  }
const decide = (code: string, accept: boolean, token = makeToken('user')) =>
  request(app).post(`/api/auth/tv/code/${code}`).set(bearer(token)).send({ accept })

async function signedIn(role: 'admin' | 'user' = 'user') {
  const { code, deviceCode } = await ask()
  await decide(code, true, makeToken(role)).expect(200)
  const got = await pollFor(deviceCode)
  expect(got.status).toBe('ok')
  return { access: got.accessToken!, refresh: got.refreshToken!, user: got.user! }
}

beforeEach(async () => {
  forgetCodes()
  await query('DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])', [[FIXTURES.user.id, FIXTURES.admin.id]])
  forgetSessions()
})

describe('a television signs in by a code', () => {
  it('shows a code, waits, and gets its session once the phone accepted', async () => {
    const { code, deviceCode, expiresIn, interval } = await ask()
    expect(code).toMatch(new RegExp(`^[${CODE_ALPHABET}]{6}$`))
    expect([expiresIn, interval]).toEqual([600, 3])
    expect(await pollFor(deviceCode)).toEqual({ status: 'waiting' })

    const seen = await request(app).get(`/api/auth/tv/code/${code.slice(0, 3)}-${code.slice(3).toLowerCase()}`)
      .set(bearer(makeToken('user'))).expect(200)
    expect(seen.body.data).toMatchObject({ name: 'Salon · Roku Express 4K', platform: 'roku', code })

    await decide(code, true).expect(200)
    const got = await pollFor(deviceCode)
    expect(got).toMatchObject({ status: 'ok', user: { username: FIXTURES.user.username } })
    // Its answer lost on the way: the same session, not a second one
    expect((await pollFor(deviceCode)).refreshToken).toBe(got.refreshToken)
    const { rows } = await query<{ device: string; days: number; platform: string; app_version: string }>(
      `SELECT r.device, ROUND(EXTRACT(EPOCH FROM r.expires_at - NOW()) / 86400)::int AS days, t.platform, t.app_version
         FROM refresh_tokens r JOIN tv_devices t ON t.session_id = r.id WHERE r.user_id = $1`, [FIXTURES.user.id])
    expect(rows).toEqual([{ device: 'Salon · Roku Express 4K', days: 180, platform: 'roku', app_version: '1.0.0' }])

    // Used: neither typed again nor accepted by someone else
    await decide(code, true, makeToken('admin')).expect(404)
  })

  it('gives the QR code to show: the page at Nexus’ public address, else at the one the television uses', async () => {
    const site = process.env.FRONTEND_URL
    const asked = async (address?: string) => {
      const { code, page, qr } = await ask(ip(), { platform: 'android', name: 'Salon', address })
      if (qr) {
        const { format, width, height, hasAlpha } = await sharp(Buffer.from(qr, 'base64')).metadata()
        expect([format, hasAlpha, width === height, width! >= 420]).toEqual(['png', true, true, true])
      }
      expect(!!qr).toBe(!!page)
      return page?.replace(code, 'CODE') ?? null
    }
    try {
      process.env.FRONTEND_URL = 'https://nexus.example.com/'
      expect(await asked('http://192.168.1.20:3001')).toBe('https://nexus.example.com/tv?code=CODE')
      process.env.FRONTEND_URL = 'http://localhost:5173'
      expect(await asked('http://192.168.1.20:3001/')).toBe('http://192.168.1.20:3001/tv?code=CODE')
      expect(await asked('https://nexus.example.com/a?b#c')).toBe('https://nexus.example.com/tv?code=CODE')
      for (const nothing of [undefined, '', 'javascript:alert(1)', 'http://', 'x'.repeat(300)]) expect(await asked(nothing)).toBeNull()
    } finally { if (site === undefined) delete process.env.FRONTEND_URL; else process.env.FRONTEND_URL = site }
  })

  it('stays out when the phone refuses, and forgets the code', async () => {
    const { code, deviceCode } = await ask()
    await decide(code, false).expect(200)
    expect(await pollFor(deviceCode)).toEqual({ status: 'refused' })
    expect(await pollFor(deviceCode)).toEqual({ status: 'expired', why: 'unknown' })
    const { rows } = await query('SELECT 1 FROM tv_devices t JOIN refresh_tokens r ON r.id = t.session_id WHERE r.user_id = $1', [FIXTURES.user.id])
    expect(rows).toHaveLength(0)
  })

  it('needs someone signed in on the phone, and a clear yes or no', async () => {
    const { code, deviceCode } = await ask()
    await request(app).get(`/api/auth/tv/code/${code}`).expect(401)
    await request(app).post(`/api/auth/tv/code/${code}`).send({ accept: true }).expect(401)
    await request(app).post(`/api/auth/tv/code/${code}`).set(bearer(makeToken('user'))).send({}).expect(422)
    expect(await pollFor(deviceCode)).toEqual({ status: 'waiting' })
    expect(await pollFor('something-else')).toEqual({ status: 'expired', why: 'unknown' })
  })

  // A real Roku kept asking for other codes until Nexus refused them all: its question must be understood whatever happens to it
  it('knows a television by its secret in a header, or under a name that has lost its capitals', async () => {
    const { deviceCode } = await ask()
    const poll = async (body: object, headers = {}) => (await request(app).post('/api/auth/tv/poll').set(headers).send(body).expect(200)).body.data
    expect(await poll({}, { 'X-Nexus-Device': deviceCode })).toEqual({ status: 'waiting' })
    expect(await poll({ devicecode: deviceCode })).toEqual({ status: 'waiting' })
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger)
    try {
      expect(await poll({})).toEqual({ status: 'expired', why: 'missing' })
      // (the log tells what came, never the secret itself)
      const form = await request(app).post('/api/auth/tv/poll').type('form').send(JSON.stringify({ deviceCode })).expect(200)
      expect(form.body.data).toEqual({ status: 'expired', why: 'missing' })
      const said = warn.mock.calls.map(([line]) => String(line))
      expect(said).toEqual([expect.stringContaining('application/json, 2, names: none'), expect.stringContaining('application/x-www-form-urlencoded')])
      expect(said.join()).not.toContain(deviceCode)
    } finally { warn.mockRestore() }
  })

  it('never takes its codes from what the whole home may ask', async () => {
    const from = ip()
    await ask(from)
    await request(app).post('/api/auth/tv/poll').set('X-Forwarded-For', from).send({}).expect(200)
    expect(await apiLimiter.getKey(from)).toBeUndefined()
    await request(app).get('/api/auth/tv').set('X-Forwarded-For', from).set(bearer(makeToken('user'))).expect(200)
    expect((await apiLimiter.getKey(from))?.totalHits).toBe(1)
  })

  // (a minute: the app put right meanwhile on that television must not wait for what the one before asked)
  it('stops a television that asks for codes in a loop, for a minute, in words for its screen', async () => {
    const from = ip()
    let last = await request(app).post('/api/auth/tv/code').set('X-Forwarded-For', from).send({})
    for (let i = 0; i < 100 && last.status === 201; i++) last = await request(app).post('/api/auth/tv/code').set('X-Forwarded-For', from).send({})
    expect([last.status, last.body.code]).toEqual([429, 'RATE_LIMITED'])
    expect(last.body.error).toMatch(/codes demandés : un nouveau dans une minute/)
    expect(last.headers['ratelimit-policy']).toMatch(/;w=60$/)
    const poll = await request(app).post('/api/auth/tv/poll').set('X-Forwarded-For', from).send({}).expect(200)
    expect(poll.headers['ratelimit-policy']).toMatch(/;w=60$/)
  })

  it('counts the wrong codes typed, per account', async () => {
    const other = makeToken('user', 'access', FIXTURES.other.id)
    const statuses: number[] = []
    for (let i = 0; i < 12; i++) statuses.push((await request(app).get('/api/auth/tv/code/222222').set(bearer(other))).status)
    expect(statuses.slice(0, 10).every((s) => s === 404)).toBe(true)
    expect(statuses.slice(10)).toEqual([429, 429])
  })

  it('says when the television is not on the phone’s network', async () => {
    const far = await ask('198.51.100.7')
    const near = async (code: string, from: string) =>
      (await request(app).get(`/api/auth/tv/code/${code}`).set(bearer(makeToken('user'))).set('X-Forwarded-For', from)).body.data.near as boolean
    expect(await near(far.code, '203.0.113.200')).toBe(false)
    expect(await near(far.code, '198.51.100.7')).toBe(true)
    // On the server's own network
    expect(await near((await ask('192.168.1.40')).code, '203.0.113.200')).toBe(true)
    // The same home in IPv6: same /64
    const v6 = await ask('2001:db8:1:2::10')
    expect(await near(v6.code, '2001:db8:1:2:ffff::9')).toBe(true)
    expect(await near(v6.code, '2001:db8:1:3::9')).toBe(false)
  })

  it('keeps five codes at most for one network', async () => {
    const from = ip()
    const all: { deviceCode: string }[] = []
    for (let i = 0; i < 7; i++) all.push(await ask(from))
    const states = await Promise.all(all.map(async (a) => (await pollFor(a.deviceCode)).status))
    expect(states).toEqual(['expired', 'expired', 'waiting', 'waiting', 'waiting', 'waiting', 'waiting'])
  })
})

describe('a television’s session', () => {
  it('opens the TV app’s own pages, never the rest of the account', async () => {
    const { access } = await signedIn('admin')
    const me = await request(app).get('/api/auth/me').set(bearer(access)).expect(200)
    // An admin's television has no admin's rights
    expect(me.body.data).toMatchObject({ username: FIXTURES.admin.username, role: 'user', tv: true, canMedia: true, canIptv: true })
    for (const path of ['/api/users', '/api/system/stats', '/api/downloads', '/api/media', '/api/files?path=/', '/api/auth/tv', '/api/auth/two-factor']) {
      const res = await request(app).get(path).set(bearer(access))
      expect([path, res.status, res.body.code]).toEqual([path, 403, 'TV_SESSION'])
    }
    const { code } = await ask()
    await decide(code, true, access).expect(403)
    // Its token for the videos neither
    const { token } = (await request(app).get('/api/auth/stream-token').set(bearer(access)).expect(200)).body.data as { token: string }
    await request(app).get(`/api/files/download?path=/etc/hostname&token=${token}`).expect(403)
  })

  it('stays signed in for as long as it is used, under its own name', async () => {
    const { refresh } = await signedIn()
    await query(`UPDATE refresh_tokens SET expires_at = NOW() + INTERVAL '2 days' WHERE token = $1`, [refresh])
    await request(app).post('/api/auth/refresh').set('User-Agent', 'Roku/DVP-14.0').send({ refreshtoken: refresh }).expect(200)
    const { rows } = await query<{ device: string; days: number }>(
      `SELECT device, ROUND(EXTRACT(EPOCH FROM expires_at - NOW()) / 86400)::int AS days FROM refresh_tokens WHERE token = $1`, [refresh])
    expect(rows[0]).toEqual({ device: 'Salon · Roku Express 4K', days: 180 })
  })

  it('is listed and disconnected from the phone, by its own account only', async () => {
    const { access, refresh } = await signedIn()
    const mine = await request(app).get('/api/auth/tv').set(bearer(makeToken('user'))).expect(200)
    expect(mine.body.data).toEqual([expect.objectContaining({ name: 'Salon', model: 'Roku Express 4K', platform: 'roku' })])
    const { id } = mine.body.data[0] as { id: string }
    expect((await request(app).get('/api/auth/tv').set(bearer(makeToken('admin'))).expect(200)).body.data).toEqual([])
    await request(app).delete(`/api/auth/tv/${id}`).set(bearer(makeToken('admin'))).expect(404)
    await request(app).delete(`/api/auth/tv/${id}`).set(bearer(makeToken('user'))).expect(200)
    await request(app).get('/api/auth/me').set(bearer(access)).expect(401)
    await request(app).post('/api/auth/refresh').set('X-Forwarded-For', ip()).send({ refreshToken: refresh }).expect(401)
  })

  it('shows among the admins’ devices as a television, and in the journal', async () => {
    await signedIn()
    const list = await request(app).get('/api/users/sessions').set(bearer(makeToken('admin'))).expect(200)
    const tv = (list.body.data as { device: string; tv: boolean }[]).find((s) => s.tv)
    expect(tv?.device).toBe('Salon · Roku Express 4K')
    const { rows } = await query<{ success: boolean; new_device: boolean }>(
      `SELECT success, new_device FROM login_events WHERE user_id = $1 AND device = 'Salon · Roku Express 4K' ORDER BY created_at DESC LIMIT 1`, [FIXTURES.user.id])
    expect(rows[0]).toEqual({ success: true, new_device: true })
  })
})

describe('codes and names', () => {
  it('gives back their capitals to the names a Roku has written small', () => {
    expect(named({ id: 1, episodeid: 'e', caps: { tshevc: true, video: ['h264'] }, tried: [{ url: 'u' }] }))
      .toEqual({ id: 1, episodeId: 'e', caps: { tsHevc: true, video: ['h264'] }, tried: [{ url: 'u' }] })
    expect(named({ devicecode: 'small', deviceCode: 'right' })).toEqual({ deviceCode: 'right' })
    for (const other of [null, undefined, 'text', [1]]) expect(named(other)).toEqual(other)
  })

  it('reads a code however it is typed', () => {
    expect(readCode('47k-29p')).toBe('47K29P')
    expect(readCode(' 47K 29P ')).toBe('47K29P')
    // Never in a code: read as the character it looks like
    expect(readCode('B7KS9Z')).toBe('87K592')
    for (const wrong of ['', '47K29', '47K29PP', '0AEIOU', null, 42, 'x'.repeat(100)]) expect(readCode(wrong)).toBeNull()
    expect(CODE_ALPHABET).not.toMatch(/[01ILOBSZAEUY]/)
  })

  it('keeps a television’s name clean and short', () => {
    expect(readTv({ platform: 'roku', name: '  Télé\u0000 du\n salon ', model: 'TCL Roku TV', app: '1.2.3' }))
      .toEqual({ platform: 'roku', name: 'Télé du salon', model: 'TCL Roku TV', app: '1.2.3' })
    expect(readTv({ platform: 'fridge', name: 'BRAVIA', model: 'bravia', app: '<script>' }))
      .toEqual({ platform: 'android', name: null, model: 'bravia', app: null })
    expect(readTv({ name: 'x'.repeat(500) }).name).toHaveLength(60)
    expect(readTv({ platform: 'web', model: 'LG 55UM7100' })).toMatchObject({ platform: 'web', model: 'LG 55UM7100' })
    expect(tvLabel({ platform: 'android', name: null, model: null })).toBe('Android TV')
    expect(tvLabel({ platform: 'web', name: null, model: null })).toBe('LG/Samsung TV')
  })

  it('knows the network of an address', () => {
    expect(networkOf('::ffff:192.0.2.4')).toBe('192.0.2.4')
    expect(networkOf('2001:0db8::1')).toBe('2001:db8:0:0')
    expect(networkOf('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2')
    expect(networkOf(null)).toBeNull()
  })
})

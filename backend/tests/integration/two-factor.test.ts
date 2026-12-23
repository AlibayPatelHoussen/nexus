import bcrypt from 'bcryptjs'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { takeCode } from '../../src/services/twoFactor'
import { totpCode, totpStep } from '../../src/utils/totp'
import { makeToken } from '../helpers'

/*
 * Double authentication (opt-in, per account): the code of an authenticator app after the password,
 * once each; recovery codes; what it takes to change it; the ways back when the phone is lost.
 */
const PASSWORD = 'Secret123'
const admin = { Authorization: `Bearer ${makeToken('admin')}` }
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` })
const ids: Record<string, string> = {}

/** Each request from an address of its own: the limit per address (tested elsewhere) stays out of the way */
let address = 0
const login = (body: object, ua = 'Mozilla/5.0 (iPhone)') => request(app).post('/api/auth/login')
  .set('User-Agent', ua).set('X-Forwarded-For', `198.51.100.${++address % 250}`).send(body)
const signIn = async (username: string, code?: string) => (await login({ username, password: PASSWORD, code })).body.data
/** The app's code now; `later`: the one of the next half-minute (a clock slightly ahead), as one only serves once */
const codeOf = (key: string, later = 0) => totpCode(key, totpStep() + later)
/** As if the last code taken was an old one */
const later = (id: string) => query('UPDATE users SET totp_last_step = 1 WHERE id = $1', [id])
const reasons = async (id: string) => (await query<{ reason: string }>(
  'SELECT reason FROM login_events WHERE user_id = $1 ORDER BY created_at', [id])).rows.map((r) => r.reason)

/** Switches it on for an account, as Réglages does */
async function switchOn(username: string) {
  const session = await signIn(username)
  const { key } = (await request(app).post('/api/auth/two-factor/setup').set(bearer(session.accessToken)).send({ password: PASSWORD })).body.data
  const res = await request(app).post('/api/auth/two-factor/enable').set(bearer(session.accessToken)).send({ code: codeOf(key) })
  expect(res.status).toBe(200)
  return { key: key as string, codes: res.body.data.recoveryCodes as string[], token: res.body.data.accessToken as string }
}

// New accounts for each test: what is counted per account starts again
const NAMES = ['deux-facteurs', 'telephone-perdu', 'patronne']
const forget = async () => {
  await query('DELETE FROM login_events WHERE username = ANY($1)', [NAMES])
  await query('DELETE FROM users WHERE username = ANY($1)', [NAMES])
}
beforeEach(async () => {
  await forget()
  const hash = await bcrypt.hash(PASSWORD, 4)
  for (const name of NAMES) {
    ids[name] = (await query<{ id: string }>(
      `INSERT INTO users (username, email, password, role) VALUES ($1, $2, $3, $4) RETURNING id`,
      [name, `${name}@2fa.test`, hash, name === 'patronne' ? 'admin' : 'user'])).rows[0].id
  }
})
afterAll(forget)

describe('Switching it on', () => {
  it('asks the password, then a code of the app; nothing changes at the sign-in before that', async () => {
    const { accessToken } = await signIn('deux-facteurs')
    const auth = bearer(accessToken)
    const setup = (password: string) => request(app).post('/api/auth/two-factor/setup').set(auth).send({ password })
    const enable = (code: string) => request(app).post('/api/auth/two-factor/enable').set(auth).send({ code })
    expect((await request(app).get('/api/auth/two-factor').set(auth)).body.data).toEqual({ enabled: false, since: null, recoveryCodes: 0 })

    expect((await setup('Mauvais123')).body.code).toBe('WRONG_PASSWORD')
    expect((await enable('123456')).status).toBe(422)          // no key yet
    const { key, uri } = (await setup(PASSWORD)).body.data
    expect(uri).toContain(`secret=${key}`)
    expect(uri).toContain('Nexus:deux-facteurs')
    // The key is not readable in the database
    const kept = (await query<{ totp_secret: string }>('SELECT totp_secret FROM users WHERE id = $1', [ids['deux-facteurs']])).rows[0].totp_secret
    expect(kept).not.toContain(key)

    expect((await enable(codeOf(key, 5))).body).toMatchObject({ success: false, code: 'WRONG_CODE' })
    expect((await signIn('deux-facteurs')).accessToken).toBeTruthy()

    const other = await signIn('deux-facteurs')
    const res = await enable(` ${codeOf(key).slice(0, 3)} ${codeOf(key).slice(3)} `)
    expect(res.status).toBe(200)
    expect(new Set(res.body.data.recoveryCodes).size).toBe(8)
    for (const code of res.body.data.recoveryCodes) expect(code).toMatch(/^([a-hjkmnp-z2-9]{4}-){3}[a-hjkmnp-z2-9]{4}$/)
    // This device goes on with its new token; the one signed in with the password alone is out
    expect((await request(app).get('/api/auth/two-factor').set(bearer(res.body.data.accessToken))).body.data)
      .toEqual({ enabled: true, since: expect.any(String), recoveryCodes: 8 })
    expect((await request(app).get('/api/auth/me').set(bearer(other.accessToken))).status).toBe(401)
    expect((await request(app).post('/api/auth/refresh').send({ refreshToken: other.refreshToken })).status).toBe(401)

    // Already on: neither a new key nor a second « enable » replaces it
    const again = bearer(res.body.data.accessToken)
    expect((await request(app).post('/api/auth/two-factor/setup').set(again).send({ password: PASSWORD })).status).toBe(409)
    expect((await request(app).post('/api/auth/two-factor/enable').set(again).send({ code: codeOf(key, 1) })).status).toBe(409)
  })
})

describe('Signing in', () => {
  it('asks for the code once the password is right, takes each code once, and writes it in the journal', async () => {
    const { key } = await switchOn('deux-facteurs')
    await query('DELETE FROM login_events WHERE user_id = $1', [ids['deux-facteurs']])

    // A wrong password says nothing of the code, even with a good one
    expect((await login({ username: 'deux-facteurs', password: 'Mauvais123', code: codeOf(key, 1) })).body).toEqual({ success: false, error: 'Invalid credentials' })
    const asked = await login({ username: 'deux-facteurs', password: PASSWORD })
    expect([asked.status, asked.body]).toEqual([200, { success: true, data: { codeRequired: true } }])
    expect(await reasons(ids['deux-facteurs'])).toEqual(['password', 'code'])

    const wrong = await login({ username: 'deux-facteurs', password: PASSWORD, code: codeOf(key, 7) })
    expect([wrong.status, wrong.body.code]).toEqual([401, 'WRONG_CODE'])
    expect(await reasons(ids['deux-facteurs'])).toEqual(['password', 'code', 'badcode'])

    // The code that switched it on already served
    expect((await login({ username: 'deux-facteurs', password: PASSWORD, code: codeOf(key) })).body.code).toBe('CODE_USED')
    const code = codeOf(key, 1)
    const good = await login({ username: 'deux-facteurs', password: PASSWORD, code })
    expect(good.body.data.user.username).toBe('deux-facteurs')
    expect((await request(app).get('/api/auth/me').set(bearer(good.body.data.accessToken))).status).toBe(200)
    expect((await login({ username: 'deux-facteurs', password: PASSWORD, code })).body.code).toBe('CODE_USED')
  })

  it('« right password, no code » leaves the journal when the code comes from the same device', async () => {
    const { key } = await switchOn('deux-facteurs')
    const id = ids['deux-facteurs']
    await query('DELETE FROM login_events WHERE user_id = $1', [id])
    const from = (body: object, ip: string) => request(app).post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 (iPhone)').set('X-Forwarded-For', ip).send({ username: 'deux-facteurs', password: PASSWORD, ...body })
    await from({}, '203.0.113.20')
    await from({}, '203.0.113.99')               // someone else, who stops there
    expect((await from({ code: codeOf(key, 1) }, '203.0.113.20')).status).toBe(200)
    expect(await reasons(id)).toEqual(['code', 'ok'])
    const res = await request(app).get(`/api/users/logins?user=${id}`).set(admin)
    expect(res.body.data.map((e: { success: boolean; reason: string; ip: string }) => [e.success, e.reason, e.ip])).toEqual([
      [true, 'ok', '203.0.113.20'], [false, 'code', '203.0.113.99']])
  })

  it('a code sent twice at the same time opens one session', async () => {
    const { key } = await switchOn('deux-facteurs')
    const code = codeOf(key, 1)
    const both = await Promise.all([login({ username: 'deux-facteurs', password: PASSWORD, code }), login({ username: 'deux-facteurs', password: PASSWORD, code })])
    expect(both.map((r) => r.status).sort()).toEqual([200, 401])
  })

  it('after 5 wrong codes no more is taken, wherever they come from; a recovery code still opens, once', async () => {
    const { key, codes } = await switchOn('deux-facteurs')
    const tries = await Promise.all(Array.from({ length: 8 }, () => login({ username: 'deux-facteurs', password: PASSWORD, code: codeOf(key, 9) })))
    expect(tries.map((r) => r.status).sort()).toEqual([401, 401, 401, 401, 401, 429, 429, 429])
    expect((await login({ username: 'deux-facteurs', password: PASSWORD, code: codeOf(key, 1) })).status).toBe(429)
    // The others are not concerned
    expect((await signIn('telephone-perdu')).accessToken).toBeTruthy()

    const typed = codes[2].toUpperCase().replace(/-/g, ' ')
    expect((await login({ username: 'deux-facteurs', password: PASSWORD, code: typed })).status).toBe(200)
    expect((await login({ username: 'deux-facteurs', password: PASSWORD, code: codes[2] })).body.code).toBe('WRONG_CODE')
    expect((await login({ username: 'deux-facteurs', password: PASSWORD, code: 'abcd-efgh-jkmn-pqrs' })).body.code).toBe('WRONG_CODE')
    const { rows } = await query<{ recovery_codes: string[] }>('SELECT recovery_codes FROM users WHERE id = $1', [ids['deux-facteurs']])
    expect(rows[0].recovery_codes).toHaveLength(7)
    expect(JSON.stringify(rows)).not.toContain(codes[0].replace(/-/g, ''))
  })
})

describe('Once it is on', () => {
  it('new recovery codes and switching it off both ask the password and a code', async () => {
    const { key, codes, token } = await switchOn('deux-facteurs')
    const post = (what: string, body: object) => request(app).post(`/api/auth/two-factor/${what}`).set(bearer(token)).send(body)
    for (const what of ['recovery-codes', 'disable']) {
      expect((await post(what, { password: PASSWORD })).status).toBe(422)
      expect((await post(what, { password: 'Mauvais123', code: codeOf(key, 1) })).body.code).toBe('WRONG_PASSWORD')
      expect((await post(what, { password: PASSWORD, code: codeOf(key, 6) })).body.code).toBe('WRONG_CODE')
    }
    const renewed = await post('recovery-codes', { password: PASSWORD, code: codeOf(key, 1) })
    expect(renewed.body.data.recoveryCodes).toHaveLength(8)
    expect((await login({ username: 'deux-facteurs', password: PASSWORD, code: codes[0] })).status).toBe(401)
    expect((await login({ username: 'deux-facteurs', password: PASSWORD, code: renewed.body.data.recoveryCodes[0] })).status).toBe(200)

    await later(ids['deux-facteurs'])
    expect((await post('disable', { password: PASSWORD, code: codeOf(key, 1) })).status).toBe(200)
    expect((await signIn('deux-facteurs')).accessToken).toBeTruthy()
    expect((await post('disable', { password: PASSWORD, code: codeOf(key, 1) })).status).toBe(409)
    const { rows } = await query('SELECT totp_secret, totp_enabled_at, totp_last_step, recovery_codes FROM users WHERE id = $1', [ids['deux-facteurs']])
    expect(rows[0]).toEqual({ totp_secret: null, totp_enabled_at: null, totp_last_step: null, recovery_codes: [] })
  })

  it('phone lost: an admin switches it off for a « user » account, never for an administrator', async () => {
    await switchOn('telephone-perdu')
    await switchOn('patronne')
    const listed = (await request(app).get('/api/users').set(admin)).body.data as { id: string; twoFactor: boolean }[]
    expect(listed.find((a) => a.id === ids['telephone-perdu'])?.twoFactor).toBe(true)
    expect(listed.find((a) => a.id === ids['deux-facteurs'])?.twoFactor).toBe(false)
    expect(JSON.stringify(listed)).not.toMatch(/totp|recovery/i)

    const off = (name: string, as: { Authorization: string }) => request(app).delete(`/api/users/${ids[name]}/two-factor`).set(as)
    expect((await off('telephone-perdu', { Authorization: `Bearer ${makeToken('user')}` })).status).toBe(403)
    expect((await off('patronne', admin)).status).toBe(403)
    expect(await signIn('patronne')).toEqual({ codeRequired: true })
    expect((await off('telephone-perdu', admin)).status).toBe(200)
    expect((await signIn('telephone-perdu')).accessToken).toBeTruthy()
  })

  it('JWT_SECRET changed: the app’s codes can no longer be checked, a recovery code still opens', async () => {
    const { key, codes } = await switchOn('deux-facteurs')
    const secret = process.env.JWT_SECRET
    try {
      process.env.JWT_SECRET = 'a_new_secret_after_a_fresh_installation'
      await expect(takeCode(ids['deux-facteurs'], codeOf(key, 1))).rejects.toMatchObject({ code: 'WRONG_CODE' })
      await expect(takeCode(ids['deux-facteurs'], codes[0])).resolves.toBeUndefined()
    } finally { process.env.JWT_SECRET = secret }
  })
})

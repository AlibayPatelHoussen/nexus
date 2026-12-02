import os from 'os'
import path from 'path'
import request from 'supertest'
import * as webpush from 'web-push'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { sendPush, vapidSubject } from '../../src/services/push'
import { makeToken } from '../helpers'

process.env.VAPID_FILE = path.join(os.tmpdir(), `nexus-vapid-${process.pid}.json`)
let userId = ''
let auth: Record<string, string> = {}
const sub = (n: number) => ({ endpoint: `https://push.example.com/send/device-${n}-abcdefghij`, keys: { p256dh: 'BPublicKeyOfTheDevice', auth: 'authsecret' } })

beforeAll(async () => {
  const { rows } = await query<{ id: string }>(
    `INSERT INTO users (username, email, password, role) VALUES ('push-user', 'push@test.io', 'x', 'admin')
     ON CONFLICT (username) DO UPDATE SET role = 'admin' RETURNING id`)
  userId = rows[0].id
  auth = { Authorization: `Bearer ${makeToken('admin', 'access', userId)}` }
  await query('DELETE FROM push_subscriptions WHERE user_id = $1', [userId])
})
afterEach(() => jest.restoreAllMocks())

describe('Push notifications', () => {
  it('gives the server public key (keys generated once)', async () => {
    const a = await request(app).get('/api/push/key').set(auth)
    const b = await request(app).get('/api/push/key').set(auth)
    expect(a.status).toBe(200)
    expect(a.body.data.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/)
    expect(b.body.data.publicKey).toBe(a.body.data.publicKey)
    expect((await request(app).get('/api/push/key')).status).toBe(401)
  })

  it('registers devices and refuses odd subscriptions', async () => {
    expect((await request(app).post('/api/push/subscribe').set(auth).send({ subscription: sub(1) })).status).toBe(201)
    expect((await request(app).post('/api/push/subscribe').set(auth).send({ subscription: sub(1) })).status).toBe(201)   // same device again
    expect((await request(app).post('/api/push/subscribe').set(auth).send({ subscription: sub(2) })).status).toBe(201)
    expect((await request(app).post('/api/push/subscribe').set(auth).send({ subscription: { endpoint: 'http://evil', keys: {} } })).status).toBe(422)
    expect((await request(app).get('/api/push/key').set(auth)).body.data.devices).toBe(2)
  })

  it('sends to every device and forgets the ones that unsubscribed (410)', async () => {
    const send = jest.spyOn(webpush, 'sendNotification').mockImplementation(async (s) => {
      if (s.endpoint.includes('device-2')) throw Object.assign(new Error('Gone'), { statusCode: 410 })
      return { statusCode: 201, body: '', headers: {} }
    })
    expect(await sendPush([userId], { title: 'Téléchargement terminé', body: 'One Piece · chapitre 1' })).toBe(1)
    expect(send).toHaveBeenCalledTimes(2)
    expect(JSON.parse(String(send.mock.calls[0][1]))).toEqual({ title: 'Téléchargement terminé', body: 'One Piece · chapitre 1' })
    expect((await request(app).get('/api/push/key').set(auth)).body.data.devices).toBe(1)
  })

  it('reports why a send failed instead of "no device"', async () => {
    await request(app).post('/api/push/subscribe').set(auth).send({ subscription: sub(3) })
    jest.spyOn(webpush, 'sendNotification').mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403, body: '{"reason":"BadJwtToken"}' }))
    const res = await request(app).post('/api/push/test').set(auth)
    expect(res.body.data).toEqual(expect.objectContaining({ devices: 2, sent: 0 }))
    expect(res.body.data.errors[0]).toMatch(/403.*BadJwtToken/)
    await request(app).post('/api/push/unsubscribe').set(auth).send({ endpoint: sub(3).endpoint })
  })

  it('never signs as localhost (Apple refuses it)', () => {
    const env = { s: process.env.VAPID_SUBJECT, f: process.env.FRONTEND_URL }
    delete process.env.VAPID_SUBJECT
    process.env.FRONTEND_URL = 'https://nexus.example.org/'
    expect(vapidSubject()).toBe('https://nexus.example.org')
    process.env.FRONTEND_URL = 'http://localhost:5173'
    expect(vapidSubject()).not.toMatch(/localhost/)
    process.env.VAPID_SUBJECT = 'mailto:me@example.org'
    expect(vapidSubject()).toBe('mailto:me@example.org')
    process.env.VAPID_SUBJECT = 'mailto:admin@localhost'
    expect(vapidSubject()).not.toMatch(/localhost/)
    process.env.VAPID_SUBJECT = env.s; process.env.FRONTEND_URL = env.f
    if (env.s === undefined) delete process.env.VAPID_SUBJECT
  })

  it('not to the device that did it (a transfer sent from this iPhone)', async () => {
    const { rows } = await query<{ id: string }>(
      `INSERT INTO refresh_tokens (user_id, token, expires_at) VALUES ($1, 'push-test-session', NOW() + INTERVAL '1 day') RETURNING id`, [userId])
    const sid = rows[0].id
    await query(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, session_id) VALUES ($1, $2, 'k', 'a', $3)`,
      [userId, sub(4).endpoint, sid])
    const send = jest.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, body: '', headers: {} })
    expect(await sendPush([userId], { title: 'Fichier reçu', body: 'x' }, { exceptSession: sid })).toBe(1)
    expect(send.mock.calls.map((c) => c[0].endpoint)).toEqual([sub(1).endpoint])
    expect(await sendPush([userId], { title: 'Fichier reçu', body: 'x' })).toBe(2)
    await query('DELETE FROM refresh_tokens WHERE id = $1', [sid])
  })

  it('unsubscribes a device', async () => {
    await request(app).post('/api/push/unsubscribe').set(auth).send({ endpoint: sub(1).endpoint })
    expect((await request(app).get('/api/push/key').set(auth)).body.data.devices).toBe(0)
  })
})

import bcrypt from 'bcryptjs'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { makeToken } from '../helpers'

let id = ''
const auth = () => ({ Authorization: `Bearer ${makeToken('user', 'access', id)}` })

beforeAll(async () => {
  await query(`DELETE FROM users WHERE username IN ('renommage', 'nouveau_nom', 'pris', 'devine') OR email IN ('renommage@test.local', 'pris@test.local', 'devine@test.local')`)
  const hash = await bcrypt.hash('Secret123', 4)
  id = (await query<{ id: string }>(
    `INSERT INTO users (username, email, password, role) VALUES ('renommage', 'renommage@test.local', $1, 'user') RETURNING id`, [hash])).rows[0].id
  await query(`INSERT INTO users (username, email, password, role) VALUES ('pris', 'pris@test.local', $1, 'user')`, [hash])
})
afterAll(async () => {
  await query(`DELETE FROM users WHERE email IN ('renommage@test.local', 'pris@test.local')`)
})

describe('The current password asked again in the settings', () => {
  it('wrong ones are limited per account, for the name and the password alike; the session and the others go on', async () => {
    const guess = (i: number) => (i % 2
      ? request(app).patch('/api/auth/password').set(auth()).send({ currentPassword: `Essai${i}`, newPassword: 'Nouveau123' })
      : request(app).patch('/api/auth/username').set(auth()).send({ currentPassword: `Essai${i}`, username: 'nouveau_nom' }))
    const limited = (await query<{ id: string }>(
      `INSERT INTO users (username, email, password, role) SELECT 'devine', 'devine@test.local', password, 'user' FROM users WHERE id = $1 RETURNING id`, [id])).rows[0].id
    const mine = id
    try {
      id = limited
      for (let i = 0; i < 10; i++) {
        const res = await guess(i)
        expect(res.status).toBe(401)
        expect(res.body.code).toBe('WRONG_PASSWORD')
      }
      for (const i of [10, 11]) expect((await guess(i)).status).toBe(429)
      // Even with the right one now
      expect((await request(app).patch('/api/auth/password').set(auth()).send({ currentPassword: 'Secret123', newPassword: 'Nouveau123' })).status).toBe(429)
      expect((await request(app).get('/api/auth/me').set(auth())).status).toBe(200)
      id = mine
      expect((await guess(0)).status).toBe(401)
    } finally {
      id = mine
      await query('DELETE FROM users WHERE id = $1', [limited])
    }
  })
})

describe('PATCH /api/auth/username', () => {
  it('needs the current password, a valid and free name', async () => {
    const send = (body: object) => request(app).patch('/api/auth/username').set(auth()).send(body)
    expect((await send({ username: 'nouveau_nom', currentPassword: 'mauvais' })).status).toBe(401)
    expect((await send({ username: 'a b', currentPassword: 'Secret123' })).status).toBe(422)
    expect((await send({ username: 'PRIS', currentPassword: 'Secret123' })).status).toBe(409)
    expect((await send({ username: 'pris@test.local', currentPassword: 'Secret123' })).status).toBe(422)
    expect((await request(app).patch('/api/auth/username').send({ username: 'x' })).status).toBe(401)
  })

  it('renames the account: new token, login with the new name', async () => {
    const res = await request(app).patch('/api/auth/username').set(auth()).send({ username: ' nouveau_nom ', currentPassword: 'Secret123' })
    expect(res.status).toBe(200)
    expect(res.body.data.user).toMatchObject({ id, username: 'nouveau_nom' })
    const me = await request(app).get('/api/auth/me').set({ Authorization: `Bearer ${res.body.data.accessToken}` })
    expect(me.body.data.username).toBe('nouveau_nom')
    expect((await request(app).post('/api/auth/login').send({ username: 'nouveau_nom', password: 'Secret123' })).status).toBe(200)
    expect((await request(app).post('/api/auth/login').send({ username: 'renommage', password: 'Secret123' })).status).toBe(401)
  })
})

import request from 'supertest'
import { app } from '../../src/index'
import { logger } from '../../src/utils/logger'
import { makeToken } from '../helpers'

describe('Interface errors sent to the server log', () => {
  let warn: jest.SpyInstance
  beforeEach(() => { warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger) })
  afterEach(() => warn.mockRestore())

  const logged = () => warn.mock.calls.map((c) => String(c[0])).filter((m) => m.startsWith('Interface error'))

  it('logs the error with the account, the page, the version and the stack', async () => {
    const res = await request(app).post('/api/client-errors')
      .set('Authorization', `Bearer ${makeToken('admin')}`)
      .send({
        kind: 'render', message: 'TypeError: x is undefined', url: '/cinema', commit: 'abc123',
        stack: 'TypeError: x is undefined\n    at Shelf (Shelf.tsx:12)\n    at Page (Page.tsx:3)',
        componentStack: '\n    at Shelf\n    at CinemaPage',
      })
    expect(res.status).toBe(204)
    const [entry] = logged()
    expect(entry).toMatch(/^Interface error \(render\) \[\w+\] TypeError: x is undefined — \/cinema \(interface abc123\)\n/)
    expect(entry).toContain('\n    at Shelf (Shelf.tsx:12)')
    expect(entry).toContain('\n    Composants :\n    at Shelf\n    at CinemaPage')
  })

  it('before signing in: anonymous; a message on one line, cut, no control characters', async () => {
    const res = await request(app).post('/api/client-errors')
      .send({ message: `Error: one\nFAKE LOG LINE\u001b[31m ${'x'.repeat(2000)}`, kind: 'promise\n<b>' })
    expect(res.status).toBe(204)
    const [entry] = logged()
    const first = entry.split('\n')[0]
    expect(first).toContain('[anonyme] Error: one FAKE LOG LINE')
    expect(first).toContain('(promiseb)')
    expect(first).not.toContain('\u001b')
    expect(first.length).toBeLessThan(700)
    expect(entry.split('\n')).toHaveLength(1)
  })

  it('refuses an empty report', async () => {
    expect((await request(app).post('/api/client-errors').send({})).status).toBe(400)
    expect((await request(app).post('/api/client-errors').send({ message: 42 })).status).toBe(400)
    expect(logged()).toHaveLength(0)
  })
})

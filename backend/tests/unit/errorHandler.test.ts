import type { Request, Response } from 'express'
import { errorHandler } from '../../src/middleware/errorHandler'
import { AppError } from '../../src/utils/errors'

function answer(err: unknown, headersSent = false) {
  const sent: { status?: number; body?: Record<string, unknown>; cut: boolean } = { cut: false }
  const res = {
    headersSent,
    status(code: number) { sent.status = code; return this },
    json(body: Record<string, unknown>) { sent.body = body; return this },
    destroy() { sent.cut = true },
  }
  errorHandler(err as Error, {} as Request, res as unknown as Response, () => {})
  return sent
}

describe('errorHandler', () => {
  it('an answer that has begun is cut, never written twice', () => {
    expect(answer(new Error('read failed'), true)).toEqual({ cut: true })
  })

  it('a value the database cannot read is the request’s fault (400), never a 500', () => {
    for (const code of ['22P02', '22003', '2201W', '2201X']) {
      const pg = Object.assign(new Error('invalid input syntax for type uuid: "x"'), { code })
      expect(answer(pg)).toEqual({ cut: false, status: 400, body: { success: false, error: 'Requête invalide' } })
    }
    // Anything else of the database stays an error of the server
    expect(answer(Object.assign(new Error('relation missing'), { code: '42P01' })).status).toBe(500)
  })

  it('operational errors keep their status, their code and their message', () => {
    expect(answer(new AppError('Protégé', 403, true, 'PROTECTED_FILE'))).toEqual({
      cut: false, status: 403, body: { success: false, error: 'Protégé', code: 'PROTECTED_FILE' },
    })
  })

  it('file errors are explained (a file refused by the system is not a server error)', () => {
    const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES', path: '/media/films/a.mkv' })
    expect(answer(denied).status).toBe(403)
  })
})

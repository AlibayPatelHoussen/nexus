import { Router, Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import type { Request } from '../types/http'
import { verifyToken } from '../middleware/auth'
import { logger } from '../utils/logger'

/**
 * Errors of the interface (a page that crashed, an error nothing caught), sent by the browser
 * (frontend `services/clientErrors.ts`) so they are in the server's log with the rest. Before
 * signing in too (the login page): then anonymous. A few per minute per address; the text is cut,
 * the message on one line and each line of the stack indented, so it never reads as another entry.
 */
const router = Router()

const limiter = rateLimit({
  windowMs: 60_000,
  limit: Number(process.env.CLIENT_ERRORS_MAX) || 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
})

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(CONTROL, ' ').slice(0, max) : '')
const oneLine = (v: unknown, max: number) => text(v, max).replace(/\s+/g, ' ').trim()
const lines = (v: unknown, count: number) => text(v, 6000).split('\n').map((l) => l.trim()).filter(Boolean)
  .slice(0, count).map((l) => `    ${l.slice(0, 300)}`)

router.post('/', limiter, (req: Request, res: Response) => {
  const b = (req.body ?? {}) as Record<string, unknown>
  const message = oneLine(b.message, 500)
  if (!message) { res.status(400).json({ success: false, error: 'message manquant' }); return }
  const auth = req.headers.authorization
  const who = (auth?.startsWith('Bearer ') && verifyToken(auth.slice(7), 'access')?.username) || 'anonyme'
  const kind = oneLine(b.kind, 20).replace(/[^a-z-]/gi, '') || 'error'
  const where = oneLine(b.url, 300)
  const commit = oneLine(b.commit, 40)
  const stack = lines(b.stack, 12)
  const component = lines(b.componentStack, 8)
  logger.warn([
    `Interface error (${kind}) [${who}] ${message} — ${where || '?'} (interface ${commit || '?'})`,
    ...stack,
    ...(component.length ? ['    Composants :', ...component] : []),
  ].join('\n'))
  res.status(204).end()
})

export default router

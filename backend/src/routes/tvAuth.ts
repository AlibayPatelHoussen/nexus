import { Router, Response } from 'express'
import type { Request } from '../types/http'
import asyncHandler from 'express-async-handler'
import { authenticate } from '../middleware/auth'
import { tvCodeLimiter, tvPollLimiter, tvTypedLimiter } from '../middleware/rateLimit'
import { answer, askCode, disconnectTv, listTvs, pendingTv, poll, readTv } from '../services/tv/login'
import { clientInfo } from '../utils/device'
import { ValidationError } from '../utils/errors'
import { logger } from '../utils/logger'

/** Televisions signing in by a code typed on the phone (services/tv/login.ts), and the account's own ones. */
const router = Router()

/** What a question without its secret held, for the log: the names only, never one that could be the secret itself. */
const heldBy = (req: Request) => {
  const names = Object.keys(req.body ?? {}).slice(0, 5).map((n) => (/^[\w.-]{1,30}$/.test(n) ? n : `… (${n.length})`))
  return `${req.get('content-type') ?? 'no type'}, ${req.get('content-length') ?? 'no length'}, names: ${names.join(' ') || 'none'}`
}

// ─── The television (nobody is signed in on it yet) ───────────────────────────
router.post('/code', tvCodeLimiter, asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json({ success: true, data: await askCode(readTv(req.body), clientInfo(req), req.body?.address) })
}))
router.post('/poll', tvPollLimiter, asyncHandler(async (req: Request, res: Response) => {
  // Its secret in a header too: a television whose body got lost on the way is known all the same
  const data = await poll(req.get('X-Nexus-Device') || req.body?.deviceCode)
  if (data.status === 'expired' && data.why === 'missing') logger.warn(`Television waiting without its secret (${heldBy(req)})`)
  res.json({ success: true, data })
}))

// ─── The phone, signed in ─────────────────────────────────────────────────────
/** The television behind a code, before « Connecter ». */
router.get('/code/:code', authenticate, tvTypedLimiter, (req: Request, res: Response) => {
  res.json({ success: true, data: pendingTv(req.params.code, clientInfo(req)) })
})
router.post('/code/:code', authenticate, tvTypedLimiter, (req: Request, res: Response) => {
  if (typeof req.body?.accept !== 'boolean') throw new ValidationError('accept is required')
  res.json({ success: true, data: answer(req.params.code, req.user!.userId, req.body.accept) })
})

router.get('/', authenticate, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await listTvs(req.user!.userId) })
}))
router.delete('/:id', authenticate, asyncHandler(async (req: Request, res: Response) => {
  await disconnectTv(req.user!.userId, req.params.id)
  res.json({ success: true })
}))

export default router

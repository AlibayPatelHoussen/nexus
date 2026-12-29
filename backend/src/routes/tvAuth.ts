import { Router, Response } from 'express'
import type { Request } from '../types/http'
import asyncHandler from 'express-async-handler'
import { authenticate } from '../middleware/auth'
import { tvCodeLimiter, tvPollLimiter, tvTypedLimiter } from '../middleware/rateLimit'
import { answer, askCode, disconnectTv, listTvs, pendingTv, poll, readTv } from '../services/tv/login'
import { clientInfo } from '../utils/device'
import { ValidationError } from '../utils/errors'

/** Televisions signing in by a code typed on the phone (services/tv/login.ts), and the account's own ones. */
const router = Router()

// ─── The television (nobody is signed in on it yet) ───────────────────────────
router.post('/code', tvCodeLimiter, asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json({ success: true, data: await askCode(readTv(req.body), clientInfo(req), req.body?.address) })
}))
router.post('/poll', tvPollLimiter, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await poll(req.body?.deviceCode) })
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

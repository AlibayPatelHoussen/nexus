import { Router, Request, Response } from 'express'
import asyncHandler from 'express-async-handler'
import { authenticate, requireAdmin, requireMedia } from '../middleware/auth'
import { SystemService } from '../services/system'
import { getScreen, setScreen } from '../services/serverScreen'

const router = Router()

router.use(authenticate)

router.get('/stats', requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const stats = await SystemService.getStats()
  // « user » accounts: the storage only (Aperçu shows them nothing else)
  res.json({ success: true, data: req.user!.role === 'admin' ? stats : SystemService.storageOnly(stats) })
}))

// The system journal can hold anything (paths, IPs, other services): admins only
router.get('/logs', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  const lines = parseInt(req.query.lines as string || '100')
  const logs = await SystemService.getLogs(lines)
  res.json({ success: true, data: logs })
}))

// Réglages › Serveur: the screen plugged into the server, on / off (a root unit does it: services/serverScreen.ts)
router.get('/screen', requireAdmin, (_req: Request, res: Response) => {
  res.json({ success: true, data: getScreen() })
})

router.put('/screen', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await setScreen((req.body as { on?: unknown } | undefined)?.on) })
}))

export default router

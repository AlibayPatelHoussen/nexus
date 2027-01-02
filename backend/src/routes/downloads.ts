import { Router, Response } from 'express'
import type { Request } from '../types/http'
import asyncHandler from 'express-async-handler'
import { authenticate, requireAdmin, requireMedia } from '../middleware/auth'
import { scriptLimiter } from '../middleware/rateLimit'
import {
  actOn, assertOwner, createDownload, deleteDownload, downloadSettings, listDownloads, openTarget, setDownloadSettings,
  startSearch, type CreateInput,
} from '../services/downloads'
import { ValidationError } from '../utils/errors'
import { catalogueInfo, refreshCatalogue } from '../services/catalogue'
import { SITE_NAMES, setSite, siteInfo } from '../services/sites'
import { checkDueFollows, followTarget, getFollow, listFollows, setFollow, setFollowAlert, type FollowInput } from '../services/follows'
import { checkInfo, startCheck, stopCheck, tapCheck } from '../services/siteCheck'
import { detailsWithLibrary, libraryTarget } from '../services/libraryDownload'

// « Téléchargements »: every account searches and downloads; a « user » account sees and
// acts on its own downloads only, admins on all. Automatic downloads (one per title, shared
// like the library): every account. Rebuilding the catalogue, checking every follow now: admins.
const router = Router()
router.use(authenticate, requireMedia)

/** Starts the four scripts; results arrive over Socket.io (download:search_result). */
router.post('/search', scriptLimiter, asyncHandler((req: Request, res: Response) => {
  const data = startSearch(req.body?.query, req.user!.userId)
  res.status(202).json({ success: true, data })
}))

router.get('/details', scriptLimiter, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await detailsWithLibrary(req.query.id) })
}))

// « Télécharger automatiquement les nouveautés » (off unless switched on)
router.get('/follows', asyncHandler(async (req: Request, res: Response) => {
  if (req.query.id) { res.json({ success: true, data: await getFollow(req.query.id, req.user!.userId) }); return }
  res.json({ success: true, data: await listFollows() })
}))

// Where a library title comes from (its « Télécharger » button, its follow switch)
router.get('/follows/media/:mediaId', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await followTarget(req.params.mediaId, req.user!.userId) })
}))

// « Télécharger » on a library title: the same title on one site (?source=), by default the one its files came from
router.get('/media/:mediaId/target', asyncHandler(async (req: Request, res: Response) => {
  const account = req.user!.role === 'admin' ? null : req.user!.userId
  res.json({ success: true, data: await libraryTarget(req.params.mediaId, req.query.source, account) })
}))

router.put('/follows', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await setFollow((req.body ?? {}) as FollowInput, req.user!.userId) })
}))

// « Me prévenir » on a title someone switched on: this account is told when its new episodes / chapters are downloaded
router.put('/follows/alert', asyncHandler(async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { id?: unknown; on?: unknown }
  res.json({ success: true, data: await setFollowAlert(body.id, body.on, req.user!.userId) })
}))

router.post('/follows/check', requireAdmin, asyncHandler(async (_req: Request, res: Response) => {
  res.json({ success: true, data: { queued: await checkDueFollows(true) } })
}))

// anime-sama catalogue: size, last update, rebuild now
// The addresses of the films site and of movix (they move; their scripts follow them, an admin can paste the new one)
for (const name of SITE_NAMES) {
  router.get(`/${name}-site`, requireAdmin, asyncHandler(async (_req: Request, res: Response) => {
    res.json({ success: true, data: await siteInfo(name) })
  }))
  router.put(`/${name}-site`, requireAdmin, asyncHandler(async (req: Request, res: Response) => {
    res.json({ success: true, data: await setSite(name, req.body?.url) })
  }))
}

// scan-manga's Cloudflare check, passed by an admin on the server's browser shown in Nexus
router.get('/check', requireAdmin, asyncHandler(async (_req: Request, res: Response) => {
  res.json({ success: true, data: await checkInfo() })
}))
router.post('/check/start', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  await startCheck(req.user!.userId, req.body?.id)
  res.status(202).json({ success: true })
}))
router.post('/check/tap', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  tapCheck(req.user!.userId, req.body?.x, req.body?.y)
  res.json({ success: true })
}))
router.post('/check/stop', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  stopCheck(req.user!.userId, req.body?.id)
  res.json({ success: true })
}))

// How many downloads run at once (admins, Réglages › Bibliothèque)
router.get('/settings', requireAdmin, asyncHandler(async (_req: Request, res: Response) => {
  res.json({ success: true, data: await downloadSettings() })
}))
router.put('/settings', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await setDownloadSettings(req.body ?? {}) })
}))

router.get('/catalogue', asyncHandler(async (_req: Request, res: Response) => {
  res.json({ success: true, data: await catalogueInfo() })
}))

router.post('/catalogue/refresh', requireAdmin, asyncHandler(async (_req: Request, res: Response) => {
  void refreshCatalogue()
  res.status(202).json({ success: true, data: await catalogueInfo() })
}))

router.get('/', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await listDownloads(req.user!.role === 'admin' ? undefined : req.user!.userId) })
}))

router.post('/', asyncHandler(async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as CreateInput
  res.status(201).json({ success: true, data: await createDownload(body, req.user!.userId) })
}))

router.get('/:id/open', asyncHandler(async (req: Request, res: Response) => {
  await assertOwner(req.params.id, req.user!)
  res.json({ success: true, data: await openTarget(req.params.id) })
}))

router.post('/:id/:action', asyncHandler(async (req: Request, res: Response) => {
  const action = req.params.action
  if (action !== 'pause' && action !== 'resume' && action !== 'cancel' && action !== 'retry') {
    throw new ValidationError('Action inconnue')
  }
  await assertOwner(req.params.id, req.user!)
  res.json({ success: true, data: await actOn(req.params.id, action) })
}))

router.delete('/:id', asyncHandler(async (req: Request, res: Response) => {
  await assertOwner(req.params.id, req.user!)
  await deleteDownload(req.params.id)
  res.json({ success: true })
}))

export default router

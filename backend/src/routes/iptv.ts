import { Router, Response } from 'express'
import type { Request } from '../types/http'
import asyncHandler from 'express-async-handler'
import { authenticate, authenticateStream, queryToken, requireAdmin, requireIptv } from '../middleware/auth'
import { NotFoundError, ValidationError } from '../utils/errors'
import {
  addFavorite, assertChannelId, checkChannel, checkList, facets, favorites, forgetPage, getChannel, getSettings, listChannels, playable,
  recentChannels, recordWatch, refreshCatalogue, refreshState, removeFavorite, reorderFavorites, saveSettings, STATUSES, streamOf, summary,
  type ChannelFilters,
} from '../services/iptv'
import { checkRun, stopCheckRun } from '../services/iptvChecks'
import { openUrl, relay, sealUrl } from '../services/iptvProxy'
import { convertStream, convertedPlaylist, convertedSegment } from '../services/iptvConvert'
import { AuthService } from '../services/auth'
import { vpnStatus } from '../services/iptvVpn'
import { addMine, importMine, listMine, removeMine } from '../services/iptvMyChannels'

const router = Router()
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

// ─── Playback (relay) — media elements send the stream token in the URL ────────────
function playParams(req: Request) {
  const id = assertChannelId(req.params.id)
  const s = Number(req.params.s)
  if (!Number.isInteger(s) || s < 0 || s > 20) throw new ValidationError('Flux inconnu')
  return { id, s }
}
const relayPath = (req: Request, id: string, s: number) => (abs: string) => {
  const said = queryToken(req)
  const token = said ? `&token=${encodeURIComponent(said)}` : ''
  return `/api/iptv/play/${encodeURIComponent(id)}/${s}/seg?a=${sealUrl(id, s, abs)}${token}`
}

router.get('/play/:id/:s/index.m3u8', authenticateStream, requireIptv, asyncHandler(async (req: Request, res: Response) => {
  const { id, s } = playParams(req)
  const stream = await streamOf(id, s)
  if (!stream) throw new NotFoundError('Flux')
  // A web page (a YouTube, Twitch or Dailymotion live): the stream behind it, found now or a moment ago
  const target = await playable(stream, true)
  const sent = await relay(req, res, { id, s, url: target.url, stream: target, relayPath: relayPath(req, id, s), entry: true })
  if (!sent) forgetPage(stream)
}))

router.get('/play/:id/:s/seg', authenticateStream, requireIptv, asyncHandler(async (req: Request, res: Response) => {
  const { id, s } = playParams(req)
  const url = openUrl(id, s, req.query.a)
  if (!url) { res.status(403).end(); return }
  const stream = await streamOf(id, s)
  if (!stream) throw new NotFoundError('Flux')
  // The headers of the stream (for a page: those found with it; a segment never starts a look-up)
  await relay(req, res, { id, s, url, stream: await playable(stream, false), relayPath: relayPath(req, id, s) })
}))

// ─── A stream that plays with sound only: its picture converted by the server ─────
/** What the stream holds; when it has a picture the browser cannot read, its live conversion
 *  (answers once the converted stream is ready, or says why there is none).
 *  ?probe=1: only what it holds, nothing is started. */
router.post('/play/:id/:s/convert', authenticateStream, requireIptv, asyncHandler(async (req: Request, res: Response) => {
  const { id, s } = playParams(req)
  if (!(await streamOf(id, s))) throw new NotFoundError('Flux')
  res.json({ success: true, data: await convertStream(id, s, AuthService.generateStreamToken(req.user!), req.query.probe !== '1') })
}))

router.get('/play/:id/:s/converted/index.m3u8', authenticateStream, requireIptv, asyncHandler(async (req: Request, res: Response) => {
  const { id, s } = playParams(req)
  const text = await convertedPlaylist(id, s, queryToken(req))
  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl')
  res.setHeader('Cache-Control', 'no-store')
  res.send(text)
}))

router.get('/play/:id/:s/converted/:file', authenticateStream, requireIptv, (req: Request, res: Response) => {
  const { id, s } = playParams(req)
  const file = convertedSegment(id, s, req.params.file)
  if (!file) throw new NotFoundError('Segment')
  res.setHeader('Content-Type', 'video/mp2t')
  res.setHeader('Cache-Control', 'no-store')
  res.sendFile(file, { dotfiles: 'allow' })
})

// ─── Catalogue ───────────────────────────────────────────────────────────────
// The IPTV: accounts that have it
router.use(authenticate, requireIptv)

router.get('/summary', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await summary(req.user!.userId) })
}))

router.get('/facets', asyncHandler(async (_req: Request, res: Response) => {
  res.json({ success: true, data: await facets() })
}))

/** What a list asks for, from its address (GET) or its body (POST) */
const readFilters = (q: Record<string, unknown>): ChannelFilters => ({
  q: str(q.q), country: str(q.country), category: str(q.category), language: str(q.language),
  status: STATUSES.find((x) => x === q.status) ?? 'all', sort: q.sort === '-name' ? '-name' : q.sort === 'name' ? 'name' : 'top',
  page: Number(q.page) || 1, limit: Number(q.limit) || 60,
})

router.get('/channels', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await listChannels(req.user!.userId, readFilters(req.query)) })
}))

router.get('/channels/:id', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await getChannel(req.user!.userId, assertChannelId(req.params.id)) })
}))

/** Checks every stream of the channel now (at most once a minute). */
router.post('/channels/:id/check', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await checkChannel(req.user!.userId, assertChannelId(req.params.id)) })
}))

// ─── The channels of a list checked now, one list at a time (admins) ─────────
/** How far the last one is (null: none since Nexus started) */
router.get('/checks', requireAdmin, (_req: Request, res: Response) => { res.json({ success: true, data: checkRun() }) })
/** { q?, country?, category?, language?, status? }: the list as it is shown */
router.post('/checks', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.status(202).json({ success: true, data: await checkList(readFilters(req.body ?? {})) })
}))
router.delete('/checks', requireAdmin, (_req: Request, res: Response) => { res.json({ success: true, data: stopCheckRun() }) })

// ─── Favourites / history ────────────────────────────────────────────────────
router.get('/favorites', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await favorites(req.user!.userId) })
}))
router.put('/favorites/order', asyncHandler(async (req: Request, res: Response) => {
  await reorderFavorites(req.user!.userId, req.body?.ids)
  res.json({ success: true, data: await favorites(req.user!.userId) })
}))
router.put('/favorites/:id', asyncHandler(async (req: Request, res: Response) => {
  await addFavorite(req.user!.userId, assertChannelId(req.params.id))
  res.json({ success: true })
}))
router.delete('/favorites/:id', asyncHandler(async (req: Request, res: Response) => {
  await removeFavorite(req.user!.userId, assertChannelId(req.params.id))
  res.json({ success: true })
}))

router.get('/history', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await recentChannels(req.user!.userId, Number(req.query.limit) || 30) })
}))
router.post('/history/:id', asyncHandler(async (req: Request, res: Response) => {
  // { stream?, again? }: the stream that plays, known to work from then on
  const stream = Number.isInteger(req.body?.stream) && req.body.stream >= 0 && req.body.stream < 100 ? Number(req.body.stream) : undefined
  await recordWatch(req.user!.userId, assertChannelId(req.params.id), { stream, again: req.body?.again === true })
  res.json({ success: true })
}))

// ─── Settings / refresh ──────────────────────────────────────────────────────
router.get('/settings', asyncHandler(async (req: Request, res: Response) => {
  const settings = await getSettings()
  // The guide's address may hold a subscription's name and password: admins only
  const shown = req.user?.role === 'admin' ? settings : { ...settings, epgUrl: settings.epgUrl ? '' : null }
  res.json({ success: true, data: { settings: shown, refresh: await refreshState() } })
}))
router.put('/settings', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await saveSettings(req.body ?? {}) })
}))
/** The IPTV's VPN: off, or up / down and where the IPTV comes out (country, IP). Admins. */
router.get('/vpn', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await vpnStatus(req.query.refresh === '1') })
}))

// ─── « Mes chaînes » (admins): added with their stream address, never sent back ─────
router.get('/my-channels', requireAdmin, asyncHandler(async (_req: Request, res: Response) => {
  res.json({ success: true, data: await listMine() })
}))
/** One channel: { name, url, country?, logo? } (shown at once, like the others) */
router.post('/my-channels', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json({ success: true, data: await addMine(req.body) })
}))
/** Several at once: { content } (an M3U list, pasted or from a file) */
router.post('/my-channels/import', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json({ success: true, data: await importMine(req.body) })
}))
router.delete('/my-channels/:id', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  await removeMine(req.params.id)
  res.json({ success: true })
}))

/** Downloads the catalogue again now (answers at once; the state is in GET /settings). */
router.post('/refresh', requireAdmin, asyncHandler(async (_req: Request, res: Response) => {
  void refreshCatalogue().catch(() => {})
  res.status(202).json({ success: true, data: await refreshState() })
}))

export default router

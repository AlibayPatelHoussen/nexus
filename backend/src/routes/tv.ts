import { Router, Response } from 'express'
import type { NextFunction } from 'express'
import type { Request } from '../types/http'
import asyncHandler from 'express-async-handler'
import { query } from '../config/database'
import { authenticate, authenticateStream, requireAdmin, requireIptv, requireMedia } from '../middleware/auth'
import { probeLimiter, tvLinkLimiter } from '../middleware/rateLimit'
import { addFavorite, assertChannelId, removeFavorite } from '../services/iptv'
import { AuthService } from '../services/auth'
import { MediaService } from '../services/media'
import { titleOf } from '../services/filmVersions'
import { readable, resolveReadable, subtitleTrack } from '../services/readableFile'
import { androidApk, androidReady, linkOpens, newLink } from '../services/tv/android'
import { addressesFor, publicAddress, rokuZip } from '../services/tv/app'
import { trackCues } from '../services/tv/cues'
import { capsOf, noteTrouble, startTv } from '../services/tv/device'
import { installRoku, rokus, updateRoku } from '../services/tv/install'
import { live, readLive } from '../services/tv/live'
import { listOf, menuOf, needOf, pageOf, searchHint, searchPage } from '../services/tv/pages'
import { previewPicture } from '../services/tv/pictures'
import { play, previewsOf, readPlay } from '../services/tv/play'
import { chooseVersion, season, titlePage } from '../services/tv/title'
import { webAddresses } from '../services/tv/web'
import { contentDisposition } from '../utils/contentDisposition'
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors'

/*
 * What the televisions' app shows and plays (app-tv/, its API.md): pages ready to be drawn, how to play a title or a
 * channel, where it was left. Opened by any session; a television's opens little else (TV_PATHS, middleware/auth.ts).
 */
const router = Router()

async function sendAndroid(req: Request, res: Response): Promise<void> {
  const app = await androidApk(addressesFor(req))
  res.setHeader('Content-Type', 'application/vnd.android.package-archive')
  res.setHeader('Content-Disposition', contentDisposition('nexus-tv.apk'))
  res.setHeader('Cache-Control', 'no-store')
  res.send(app)
}

/**
 * `/tv/482915`, typed on a television that has no app yet: the file, under a name that ends in .apk whatever asks for it.
 * Outside /api, without an account: the six digits, given by the phone, serve for an hour.
 */
export const tvLinkRoutes = Router()
tvLinkRoutes.get(/^\/(\d{6})(\/nexus-tv\.apk)?\/?$/, tvLinkLimiter, asyncHandler(async (req: Request, res: Response) => {
  const [code, file] = [req.params[0], req.params[1]]
  res.setHeader('Cache-Control', 'no-store')
  if (!linkOpens(code)) { res.status(404).type('text/plain').send('Cette adresse n’existe pas ou ne sert plus : le téléphone en donne une nouvelle dans Réglages › Télévision.'); return }
  if (!file) { res.redirect(302, `/tv/${code}/nexus-tv.apk`); return }
  await sendAndroid(req, res)
}))

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const mediaId = (v: unknown): string => {
  if (typeof v !== 'string' || !UUID.test(v)) throw new NotFoundError('Media')
  return v
}

/** One picture of the player's bar: drawn by the television from its address, the token in it. */
router.get('/preview', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const file = await resolveReadable(req)
  await readable(file)
  const picture = await previewPicture(file, Number(req.query.i))
  if (!picture) throw new NotFoundError('Picture')
  res.setHeader('Content-Type', 'image/webp')
  res.setHeader('Cache-Control', 'private, max-age=86400')
  res.send(picture)
}))

/** The Roku app, for whoever installs it by hand from a browser (http://<the Roku's address>) */
router.get('/app/roku', authenticateStream, asyncHandler(async (req: Request, res: Response) => {
  const app = await rokuZip(addressesFor(req))
  res.setHeader('Content-Type', 'application/zip')
  res.setHeader('Content-Disposition', contentDisposition('nexus-roku.zip'))
  res.setHeader('Cache-Control', 'no-store')
  res.send(app)
}))

/** The Android app, for the television that renews its own (the first time: an address typed on it, `/tv/482915`) */
router.get('/app/android', authenticateStream, asyncHandler(sendAndroid))

router.use(authenticate)
/** Pages that belong to the media or to the IPTV: what the account needs for this one */
const need = (what: 'media' | 'iptv') => (req: Request, res: Response, next: NextFunction) => (what === 'iptv' ? requireIptv : requireMedia)(req, res, next)

/** The app opens: what this television can play is said once, the menu comes back. */
router.post('/start', asyncHandler(async (req: Request, res: Response) => {
  const user = req.user!
  const { update } = await startTv(user.sid, req.body)
  const menu = await menuOf(user)
  const home = ['accueil', 'iptv'].find((id) => menu.some((m) => m.id === id)) ?? 'reglages'
  res.json({ success: true, data: { user: { name: user.username, initial: (user.username[0] ?? '?').toUpperCase() }, menu, home, search: searchHint(user), addresses: addressesFor(req), update } })
}))

// ─── The app itself: put on a Roku by Nexus, from the phone, then renewed from the television ────
router.get('/app/rokus', requireAdmin, asyncHandler(async (_req: Request, res: Response) => {
  res.json({ success: true, data: await rokus() })
}))
router.post('/app/install', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await installRoku(req, req.body) })
}))
/** « Mettre à jour »: the television says its address on the network, its app starts again once replaced. */
router.post('/app/update', asyncHandler(async (req: Request, res: Response) => {
  if (!req.user!.tv) throw new ForbiddenError('Depuis la télévision seulement')
  await updateRoku(req, req.body?.ip)
  res.json({ success: true })
}))

/** « Android TV »: the short address to type on the television, where the app is for an hour */
router.post('/app/link', asyncHandler(async (req: Request, res: Response) => {
  await androidReady()
  const { code, expiresIn } = newLink()
  const at = publicAddress(req) ?? addressesFor(req)[0] ?? `${req.protocol}://${req.get('host')}`
  // (« https:// » is not typed: Nexus sends http to it)
  res.json({ success: true, data: { address: `${at.replace(/^https?:\/\//, '')}/tv/${code}`, expiresIn } })
}))

/** « LG/Samsung TV »: what to type once in « Media Station X », which then opens the app at each start */
router.get('/app/web', (req: Request, res: Response) => { res.json({ success: true, data: webAddresses(req) }) })

// ─── What to watch ───────────────────────────────────────────────────────────
router.get('/page/:id', (req: Request, res: Response, next: NextFunction) => need(needOf(req.params.id))(req, res, next),
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ success: true, data: await pageOf(req.user!, req.params.id) })
  }))

router.get('/list', (req: Request, res: Response, next: NextFunction) => need(req.query.of === 'iptv' ? 'iptv' : 'media')(req, res, next),
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ success: true, data: await listOf(req.user!, req.query) })
  }))

router.get('/search', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await searchPage(req.user!, typeof req.query.q === 'string' ? req.query.q : '') })
}))

router.get('/title/:id', requireMedia, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await titlePage(req.user!, mediaId(req.params.id), await capsOf(req.user!.sid)) })
}))
router.get('/title/:id/episodes', requireMedia, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await season(req.user!.userId, mediaId(req.params.id), req.query) })
}))
/** « VF » on a title's page: the version, or the language of a series */
router.post('/title/:id/choose', requireMedia, asyncHandler(async (req: Request, res: Response) => {
  await chooseVersion(req.user!.userId, mediaId(req.params.id), req.body?.choose)
  res.json({ success: true })
}))

/** « Ma liste » and the favourite channels: in (`on`) or out, whatever it was. */
router.post('/favorite', asyncHandler(async (req: Request, res: Response) => {
  const { id, on, channel } = (req.body ?? {}) as { id?: unknown; on?: unknown; channel?: unknown }
  if (typeof on !== 'boolean') throw new ValidationError('on is invalid')
  const { userId } = req.user!
  if (channel === true) {
    requireIptv(req, res, () => {})
    if (on) await addFavorite(userId, assertChannelId(id))
    else await removeFavorite(userId, assertChannelId(id))
  } else {
    requireMedia(req, res, () => {})
    const title = await titleOf(mediaId(id))
    const { rows } = await query<{ n: number }>(
      `SELECT (SELECT COUNT(*) FROM favorites WHERE user_id = $1 AND media_item_id = m.id)::int AS n FROM media_items m WHERE m.id = $2`, [userId, title])
    if (!rows[0]) throw new NotFoundError('Media')
    if ((rows[0].n > 0) !== on) await MediaService.toggleFavorite(userId, title)
  }
  res.json({ success: true, data: { on } })
}))

// ─── The player ──────────────────────────────────────────────────────────────
router.post('/play', requireMedia, probeLimiter, asyncHandler(async (req: Request, res: Response) => {
  const asked = readPlay(req.body)
  await noteTrouble(req.user!.sid, `${asked.failed.at(-1) ?? 'the end'} of ${asked.episodeId ?? asked.id}`, req.body?.why)
  res.json({ success: true, data: await play(req.user!, asked, await capsOf(req.user!.sid)) })
}))

router.post('/progress', requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const { id, episodeId, position, duration } = (req.body ?? {}) as Record<string, unknown>
  const [at, of] = [Number(position), Number(duration ?? 0)]
  if (!Number.isFinite(at) || at < 0 || !Number.isFinite(of) || of < 0 || at > 1e6 || of > 1e6) throw new ValidationError('position is invalid')
  await MediaService.saveProgress(req.user!.userId, mediaId(id), Math.round(at), Math.round(of), episodeId == null ? undefined : mediaId(episodeId))
  res.json({ success: true })
}))

/** The subtitles shown, as moments and their text (a track inside a big file takes a while the first time) */
router.get('/cues', requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const file = await resolveReadable(req)
  await readable(file)
  const track = await subtitleTrack(req, file)
  const cues = await trackCues(file, track).catch((err: Error) => {
    throw new AppError(`Sous-titres illisibles : ${err.message.split('\n')[0].slice(0, 200)}`, 422)
  })
  if (!cues) throw new NotFoundError('Subtitle')
  res.setHeader('Cache-Control', 'private, max-age=300')
  res.json({ success: true, data: cues })
}))

/** The pictures of the bar, asked again when they were not ready at the first opening */
router.get('/previews', requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const file = await resolveReadable(req)
  await readable(file)
  res.json({ success: true, data: await previewsOf(file, encodeURIComponent(AuthService.generateStreamToken(req.user!))) })
}))

router.post('/live', requireIptv, asyncHandler(async (req: Request, res: Response) => {
  const asked = readLive(req.body)
  await noteTrouble(req.user!.sid, `stream ${asked.tried.at(-1) ?? '?'} of ${asked.id}`, req.body?.why)
  res.json({ success: true, data: await live(req.user!, asked, await capsOf(req.user!.sid)) })
}))

export default router

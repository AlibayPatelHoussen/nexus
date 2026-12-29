import { Router, Response } from 'express'
import type { Request } from '../types/http'
import asyncHandler from 'express-async-handler'
import { query } from '../config/database'
import path from 'path'
import { cachedImage, isRemote, validSignature } from '../services/images'
import { isInsideDir } from '../services/files'
import { flagPicture, isShape, shapedFile, type Shape } from '../services/tv/pictures'

const LOCAL_IMAGE = /\.(jpe?g|png|webp|gif|avif)$/i
const libraryRoots = () => [process.env.MEDIA_ROOT || '/media', process.env.YOUTUBE_PATH, process.env.FILMS_PATH,
  process.env.SERIES_PATH, process.env.ANIMES_PATH, process.env.MANGA_PATH].filter((v): v is string => !!v)

/** `?shape=poster`: the picture as a television draws it (services/tv/pictures.ts); null: as it is */
const shapeOf = (req: Request): Shape | null => (isShape(req.query.shape) ? req.query.shape : null)

/** The picture cut for the television; false when it could not be (then sent as it is). */
async function sendShaped(res: Response, source: string, shape: Shape): Promise<boolean> {
  let made: { file: string; type: string }
  try { made = await shapedFile(source, shape) } catch { return false }
  res.setHeader('Content-Type', made.type)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'public, max-age=604800, immutable')
  res.sendFile(made.file, { dotfiles: 'allow' }, (err) => { if (err && !res.headersSent) res.status(404).end() })
  return true
}

/** A local image of the library (never anything else on the disk). */
async function sendLocal(res: Response, file: string, shape: Shape | null) {
  if (!path.isAbsolute(file) || !LOCAL_IMAGE.test(file)) { res.status(404).end(); return }
  for (const root of libraryRoots()) {
    if (await isInsideDir(root, file)) {
      if (shape && await sendShaped(res, file, shape)) return
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable')
      res.sendFile(file, { dotfiles: 'allow' }, (err) => { if (err && !res.headersSent) res.status(404).end() })
      return
    }
  }
  res.status(404).end()
}

// Public on purpose: <img> tags cannot send an Authorization header, and only
// artwork of titles already in the library (looked up by UUID) can be served.
const router = Router()

const UUID = /^[0-9a-f-]{36}$/i

async function send(res: Response, url: string | null | undefined, shape: Shape | null, trusted = false) {
  if (url && !trusted && url.startsWith('/') && !url.startsWith('/api/')) { await sendLocal(res, url, shape); return }
  if (!url || !isRemote(url)) { res.status(404).end(); return }
  try {
    const { file, type } = await cachedImage(url, trusted)
    if (shape && await sendShaped(res, file, shape)) return
    // A cached file written before types were checked is never sent as anything but a picture
    res.setHeader('Content-Type', /^image\/(jpeg|png|webp|gif|avif)$/.test(type) ? type : 'application/octet-stream')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
    // The ?v= parameter changes with the source URL, so the response can be cached long
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable')
    res.sendFile(file, { dotfiles: 'allow' })
  } catch {
    res.status(404).end()
  }
}

const MEDIA_FIELDS: Record<string, string> = {
  poster: 'poster_path', backdrop: 'backdrop_path', keyart: 'key_art_path', logo: 'logo_path', herobackdrop: 'hero_backdrop_path',
}
router.get('/media/:id/:field', asyncHandler(async (req: Request, res: Response) => {
  if (!UUID.test(req.params.id) || !Object.hasOwn(MEDIA_FIELDS, req.params.field)) { res.status(404).end(); return }
  const col = MEDIA_FIELDS[req.params.field]
  const { rows } = await query(`SELECT ${col} AS url FROM media_items WHERE id = $1`, [req.params.id])
  await send(res, rows[0]?.url as string | undefined, shapeOf(req))
}))

router.get('/episode/:id', asyncHandler(async (req: Request, res: Response) => {
  if (!UUID.test(req.params.id)) { res.status(404).end(); return }
  const { rows } = await query('SELECT thumbnail_path AS url FROM episodes WHERE id = $1', [req.params.id])
  await send(res, rows[0]?.url as string | undefined, shapeOf(req))
}))

// A country's flag, for the television's channels (Roku has no emoji)
router.get('/flag/:code', asyncHandler(async (req: Request, res: Response) => {
  const picture = await flagPicture(req.params.code)
  if (!picture) { res.status(404).end(); return }
  res.setHeader('Content-Type', 'image/png')
  res.setHeader('Cache-Control', 'public, max-age=2592000, immutable')
  res.send(picture)
}))

// Artwork of download search results: only URLs signed by this server
router.get('/remote', asyncHandler(async (req: Request, res: Response) => {
  const { u, s } = req.query
  if (!validSignature(u, s)) { res.status(404).end(); return }
  await send(res, u, shapeOf(req), true)
}))

export default router

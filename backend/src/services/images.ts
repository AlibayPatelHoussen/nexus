import sharp from 'sharp'
import axios from 'axios'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { logger } from '../utils/logger'
import { assertPublicLiteral, publicHttpAgent, publicHttpsAgent } from '../utils/netGuard'
import { slotLimiter } from '../utils/slots'

/**
 * Image proxy + disk cache for posters, backdrops and episode stills.
 *
 * External artwork is never loaded by the browser directly:
 * - AniList serves covers from s{N}.anilist.co (blocked by our CSP before),
 * - MangaDex forbids hotlinking its covers,
 * - caching avoids downloading the same image again on every page view.
 */
/** Where the images are kept (cleaned every day: services/cacheCleanup.ts). */
export const imageCacheDir = () => process.env.IMAGE_CACHE_DIR || path.resolve(__dirname, '../../cache/images')
const MAX_BYTES = 15 * 1024 * 1024
/** A page opened for the first time asks for a dozen big pictures: converted all at once, they held up every file being
 * read (a film got 0.1 MB/s) */
const inSlot = slotLimiter(2)
const ALLOWED_HOSTS = [
  /^image\.tmdb\.org$/,
  /^([a-z0-9-]+\.)*anilist\.co$/,
  /^([a-z0-9-]+\.)*mangadex\.org$/,
  /^([a-z0-9-]+\.)*kitsu\.io$/,
  // comics-tracker.net's covers (comicstracker.py)
  /^(images\.)?comics-tracker\.net$/,
  ...(process.env.IMAGE_PROXY_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean)
    .map((h) => new RegExp(`^${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\*', '.*')}$`)),
]

export const isRemote = (url: unknown): url is string => typeof url === 'string' && /^https?:\/\//i.test(url)

export function isAllowed(url: string): boolean {
  try {
    const u = new URL(url)
    return (u.protocol === 'https:' || u.protocol === 'http:') && ALLOWED_HOSTS.some((re) => re.test(u.hostname))
  } catch { return false }
}

/** Short stable version of a URL: changes when the artwork changes (cache busting). */
export const urlVersion = (url: string) => crypto.createHash('sha1').update(url).digest('hex').slice(0, 10)

/** URL the browser should use for a stored artwork (proxied when remote). */
export function proxied(kind: 'media' | 'episode', id: string, field: string, url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null
  // Local artwork (YouTube thumbnail next to the video) is served by the same route
  const local = url.startsWith('/') && !url.startsWith('/api/')
  if (!isRemote(url) && !local) return url      // data: URIs…
  const suffix = kind === 'media' ? `/${field}` : ''
  return `/api/images/${kind}/${id}${suffix}?v=${urlVersion(url)}`
}

// ─── Signed URLs: artwork of download search results (any site) ────────────
// The server signs the URLs it hands out itself, so /api/images/remote cannot
// be used as an open proxy by anyone else.
const signKey = () => `img:${process.env.JWT_SECRET ?? ''}`
const signature = (url: string) => crypto.createHmac('sha256', signKey()).update(url).digest('base64url').slice(0, 32)

export function signedImage(url: unknown): string | null {
  if (!isRemote(url)) return typeof url === 'string' && url ? url : null
  return `/api/images/remote?u=${encodeURIComponent(url)}&s=${signature(url)}`
}

export function validSignature(url: unknown, sig: unknown): url is string {
  if (!isRemote(url) || typeof sig !== 'string' || url.length > 4000) return false
  const a = Buffer.from(signature(url)), b = Buffer.from(sig)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/**
 * A poster address sent by a browser (download, follow), as it will be stored and signed again
 * later: only one this server signed itself (/api/images/remote?u=…&s=…) or one of an allowed image
 * host. Anything else is dropped (null): signing it would turn the proxy into an open one.
 */
export function acceptPoster(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > 4000) return null
  if (value.startsWith('/api/images/remote?')) {
    const q = new URL(value, 'http://x').searchParams
    const u = q.get('u')
    return validSignature(u, q.get('s')) ? u : null
  }
  return isRemote(value) && !/\s/.test(value) && isAllowed(value) ? value.slice(0, 2000) : null
}

const inflight = new Map<string, Promise<{ file: string; type: string }>>()

const DAY = 24 * 60 * 60_000

/**
 * A cached file served again: its date moves to now (once a day at most), so the daily clean-up
 * keeps what is still looked at and lets go of the rest first.
 */
export async function markUsed(file: string) {
  try {
    const st = await fs.promises.stat(file)
    if (Date.now() - st.mtimeMs > DAY) { const now = new Date(); await fs.promises.utimes(file, now, now) }
  } catch { /* gone in between */ }
}

/** Tests and the E2E server fetch their images from this machine; a real server never does. */
const allowLocal = () => process.env.NODE_ENV !== 'production' || process.env.IMAGE_PROXY_ALLOW_LOCAL === '1'

/** Picture types served as they come; anything else is converted by sharp or refused. */
const RASTER = /^image\/(jpeg|png|webp|gif|avif)$/

/** Download (once) and return the cached file of an allowed (or signed) remote image. */
export function cachedImage(url: string, trusted = false): Promise<{ file: string; type: string }> {
  if (!trusted && !isAllowed(url)) return Promise.reject(new Error(`host not allowed: ${url}`))
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('protocol')
    // Never the server itself or the local network (the address is checked again at each connection
    // and each redirect, whatever name leads there: utils/netGuard.ts)
    if (!allowLocal()) assertPublicLiteral(u)
  } catch (err) {
    return Promise.reject(new Error(`bad image url (${(err as Error).message}): ${url}`))
  }
  const key  = crypto.createHash('sha1').update(url).digest('hex')
  const file = path.join(imageCacheDir(), key.slice(0, 2), key)
  const meta = `${file}.type`

  const existing = inflight.get(key)
  if (existing) return existing

  const job = (async () => {
    try {
      const [type] = await Promise.all([fs.promises.readFile(meta, 'utf8'), fs.promises.access(file)])
      void markUsed(file)
      return { file, type }
    } catch { /* not cached yet */ }

    const guarded = !allowLocal()
    const res = await axios.get<ArrayBuffer>(url, {
      responseType: 'arraybuffer',
      timeout: 15_000,
      maxContentLength: MAX_BYTES,
      maxRedirects: 3,
      ...(guarded ? {
        httpAgent: publicHttpAgent, httpsAgent: publicHttpsAgent,
        beforeRedirect: (opts: Record<string, unknown>) => {
          const next = new URL(String(opts.href ?? `${opts.protocol}//${opts.hostname}`))
          if (next.protocol !== 'https:' && next.protocol !== 'http:') throw new Error('protocol')
          assertPublicLiteral(next)
        },
      } : {}),
      // No Referer: image CDNs (MangaDex) refuse hotlinked requests coming from other sites
      headers: { 'User-Agent': 'Nexus/1.0 (self-hosted media center)', Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
      validateStatus: (s) => s === 200,
    })
    const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
    if (!type.startsWith('image/')) throw new Error(`not an image (${type || 'no content-type'}): ${url}`)

    let body: Buffer = Buffer.from(res.data)
    let outType = type
    // Only plain pictures are served as they come. SVG (TMDB title logos) and any other type are
    // redrawn by sharp as a PNG, never served as sent: an SVG or HTML opened from our origin could run
    // scripts. What sharp cannot read is refused.
    if (!RASTER.test(type)) {
      body = await inSlot(() => sharp(body, { density: 288, limitInputPixels: 50_000_000 })
        .resize({ width: 1200, withoutEnlargement: true }).png({ compressionLevel: 9 }).toBuffer())
      outType = 'image/png'
    }
    // TMDB full-resolution artwork (key art, backdrops: up to 4000 px, several MB):
    // downscaled once to what a 3x iPhone / 2x desktop needs, logos keep their alpha
    if (/\/t\/p\/original\//.test(url) && /^image\/(jpeg|png|webp)$/.test(type)) {
      try {
        const img = sharp(body)
        const { width = 0, height = 0, hasAlpha } = await img.metadata()
        const max = height > width ? 1290 : 2560
        if (width > max) {
          body = await inSlot(() => (hasAlpha
            ? img.resize({ width: max }).png({ compressionLevel: 9 })
            : img.resize({ width: max }).jpeg({ quality: 84, mozjpeg: true })).toBuffer())
          if (!hasAlpha) outType = 'image/jpeg'
        }
      } catch (err) { logger.warn(`Image resize skipped (${(err as Error).message}): ${url}`) }
    }

    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await fs.promises.writeFile(tmp, body)
    await fs.promises.rename(tmp, file)
    await fs.promises.writeFile(meta, outType)
    return { file, type: outType }
  })()

  inflight.set(key, job)
  job.catch((err: Error) => logger.warn(`Image proxy: ${err.message}`)).finally(() => inflight.delete(key))
  return job
}

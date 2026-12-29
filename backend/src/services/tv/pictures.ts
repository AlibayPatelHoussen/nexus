import sharp from 'sharp'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { logger } from '../../utils/logger'
import { sharedRun, slotLimiter } from '../../utils/slots'
import { markUsed } from '../images'
import { sheetFile, trickplay } from '../trickplay'

/*
 * Pictures as a television draws them (`&shape=…` on /api/images/…): cut to the very size of their
 * place and their corners already round. A Roku stick has little memory and cannot round a picture by
 * itself (only its latest models can), and a TV on Wi-Fi should not download a 2560 px backdrop for a
 * card of 410. Named shapes, not free sizes: nobody makes the server draw thousands of sizes.
 * Each one is made once and kept (cache/tv-images, trimmed by services/cacheCleanup.ts).
 */

interface ShapeSpec { w: number; h: number; round?: number; how: 'cover' | 'logo' | 'inside' }
/** About 1.17 × the size drawn on a 1920 × 1080 screen: still sharp when the focus enlarges it */
export const SHAPES = {
  poster:  { w: 300, h: 450, round: 24, how: 'cover' },
  wide:    { w: 480, h: 270, round: 26, how: 'cover' },
  episode: { w: 440, h: 248, round: 25, how: 'cover' },
  /** Behind a library page, a title's page */
  back:    { w: 1280, h: 720, how: 'cover' },
  /** « À la une » */
  hero:    { w: 1920, h: 1080, how: 'cover' },
  /** A title's logo, at the bottom left of its place whatever its proportions */
  logo:    { w: 840, h: 214, how: 'logo' },
  channel: { w: 256, h: 124, how: 'inside' },
} as const satisfies Record<string, ShapeSpec>
export type Shape = keyof typeof SHAPES
export const isShape = (v: unknown): v is Shape => typeof v === 'string' && Object.hasOwn(SHAPES, v)

/** The address of an artwork of Nexus in this shape (null: no artwork, or not one of Nexus's addresses). */
export const shaped = (address: string | null | undefined, shape: Shape): string | null =>
  address?.startsWith('/api/images/') ? `${address}${address.includes('?') ? '&' : '?'}shape=${shape}` : null

export const tvImageDir = () => process.env.TV_IMAGE_CACHE_DIR || path.resolve(__dirname, '../../../cache/tv-images')
/** Increased when the shapes change: the pictures kept before are made again */
const VERSION = 1

const runs = new Map<string, Promise<{ file: string; type: string }>>()
const inSlot = slotLimiter(Number(process.env.TV_IMAGE_PARALLEL) || 3)

const roundMask = (w: number, h: number, r: number) =>
  Buffer.from(`<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><rect width="${w}" height="${h}" rx="${r}" ry="${r}"/></svg>`)
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 }

async function draw(source: string, spec: ShapeSpec): Promise<Buffer> {
  const img = sharp(source, { limitInputPixels: 80_000_000 }).rotate()
  if (spec.how === 'logo') {
    return img.resize({ width: spec.w, height: spec.h, fit: 'contain', position: 'left bottom', background: CLEAR }).webp({ quality: 90, effort: 2 }).toBuffer()
  }
  if (spec.how === 'inside') return img.resize({ width: spec.w, height: spec.h, fit: 'inside', withoutEnlargement: true }).webp({ quality: 90, effort: 2 }).toBuffer()
  // (a poster where a wide picture is expected: cut around what stands out in it)
  const { width = 0, height = 0 } = await img.metadata()
  const position = spec.w > spec.h && height > width ? sharp.strategy.attention : 'centre'
  const cut = img.resize({ width: spec.w, height: spec.h, fit: 'cover', position })
  if (!spec.round) return cut.flatten({ background: '#000' }).jpeg({ quality: 82, mozjpeg: true }).toBuffer()
  return cut.ensureAlpha().composite([{ input: roundMask(spec.w, spec.h, spec.round), blend: 'dest-in' }]).webp({ quality: 82, effort: 2 }).toBuffer()
}

/** `source` (a picture on the disk) in this shape: the file to send and its type. */
export function shapedFile(source: string, shape: Shape): Promise<{ file: string; type: string }> {
  return sharedRun(runs, `${shape}|${source}`, async () => {
    const spec: ShapeSpec = SHAPES[shape]
    const st = await fs.promises.stat(source)
    const key = crypto.createHash('sha1').update(`${VERSION}|${shape}|${source}|${st.size}`).digest('hex')
    const jpeg = spec.how === 'cover' && !spec.round
    const file = path.join(tvImageDir(), key.slice(0, 2), `${key}.${jpeg ? 'jpg' : 'webp'}`)
    const type = jpeg ? 'image/jpeg' : 'image/webp'
    if (await fs.promises.access(file).then(() => true, () => false)) { void markUsed(file); return { file, type } }
    const body = await inSlot(() => draw(source, spec))
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await fs.promises.writeFile(tmp, body)
    await fs.promises.rename(tmp, file)
    return { file, type }
  })
}

// ─── The player's bar: one picture at a time ──────────────────────────────────
/*
 * The web cuts the pictures out of sheets of 100 (services/trickplay.ts) itself; a sheet is larger than
 * what a small Roku can hold. The television asks for the picture of a moment, cut and rounded here.
 * The sheet being looked at stays open for a minute: moving along the bar asks for its neighbours.
 */
const PREVIEW = { w: 352, h: 198, round: 20 }
/** The place of a picture of these proportions (a wide film: less high; a video held upright: narrower) */
export function previewSize(aspect: number): { width: number; height: number } {
  const a = aspect > 0 ? aspect : 16 / 9
  return a >= PREVIEW.w / PREVIEW.h
    ? { width: PREVIEW.w, height: Math.round(PREVIEW.w / a) }
    : { width: Math.round(PREVIEW.h * a), height: PREVIEW.h }
}

interface Sheet { data: Buffer; width: number; height: number; channels: 1 | 2 | 3 | 4 }
const sheets = new Map<string, { at: number; sheet: Promise<Sheet> }>()
const SHEET_MS = 60_000

function openSheet(file: string): Promise<Sheet> {
  const now = Date.now()
  for (const [k, s] of sheets) if (now - s.at > SHEET_MS) sheets.delete(k)
  const hit = sheets.get(file)
  if (hit) { hit.at = now; return hit.sheet }
  // (about 10 MB each once decoded)
  while (sheets.size >= 3) sheets.delete(sheets.keys().next().value as string)
  const sheet = inSlot(async () => {
    const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true })
    return { data, width: info.width, height: info.height, channels: info.channels }
  })
  sheets.set(file, { at: now, sheet })
  sheet.catch(() => sheets.delete(file))
  return sheet
}

/** The picture number `n` of a video's bar (WebP, round corners); null when there is none. */
export async function previewPicture(video: string, n: number): Promise<Buffer | null> {
  const state = await trickplay(video)
  if (!state.ready || !Number.isInteger(n) || n < 0 || n >= state.info.count) return null
  const { cols, rows, aspect } = state.info
  const file = await sheetFile(video, Math.floor(n / (cols * rows)) + 1)
  if (!file) return null
  const { data, width, height, channels } = await openSheet(file)
  const w = Math.floor(width / cols), h = Math.floor(height / rows), at = n % (cols * rows)
  const size = previewSize(aspect)
  return sharp(data, { raw: { width, height, channels } })
    .extract({ left: (at % cols) * w, top: Math.floor(at / cols) * h, width: w, height: h })
    .resize({ width: size.width, height: size.height, fit: 'fill' }).ensureAlpha()
    .composite([{ input: roundMask(size.width, size.height, PREVIEW.round), blend: 'dest-in' }])
    .webp({ quality: 74, effort: 1 }).toBuffer()
}

/** Forget the sheets kept open (when nobody has asked for a minute). */
const sweeper = setInterval(() => {
  const now = Date.now()
  for (const [k, s] of sheets) if (now - s.at > SHEET_MS) sheets.delete(k)
}, SHEET_MS)
sweeper.unref()

// ─── Flags ────────────────────────────────────────────────────────────────────
/** A country's flag (« France » above its channels): Roku has no emoji. Null: no such country. */
export async function flagPicture(code: string): Promise<Buffer | null> {
  const iso = code.toLowerCase() === 'uk' ? 'gb' : code.toLowerCase()
  if (!/^[a-z]{2}$/.test(iso)) return null
  let svg: string
  try {
    svg = path.join(path.dirname(require.resolve('flag-icons/package.json')), 'flags', '4x3', `${iso}.svg`)
    await fs.promises.access(svg)
  } catch { return null }
  try {
    return await inSlot(() => sharp(svg, { density: 96 }).resize({ width: 72, height: 48, fit: 'cover' }).ensureAlpha()
      .composite([{ input: roundMask(72, 48, 9), blend: 'dest-in' }]).png({ compressionLevel: 9 }).toBuffer())
  } catch (err) {
    logger.warn(`Flag ${iso}: ${(err as Error).message}`)
    return null
  }
}

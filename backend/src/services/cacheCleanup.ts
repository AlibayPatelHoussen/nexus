import crypto from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import { query } from '../config/database'
import { purgeExpiredSessions } from './push'
import { logger } from '../utils/logger'
import { imageCacheDir, isRemote } from './images'
import { pageCacheDir } from './pageImages'
import { trickplayDir } from './trickplay'
import { tvImageDir } from './tv/pictures'

/**
 * The caches empty themselves, once a day (after a start, then every 24 h):
 *
 * - images (`cache/images`, artwork downloaded once): an image no title, download, follow or channel
 *   shows any more (a title deleted, a poster replaced, a search's results) goes once nobody has looked
 *   at it for IMAGE_CACHE_UNUSED_DAYS (14); above IMAGE_CACHE_MAX_MB (2 Go), the least recently looked at
 *   go first, those still shown last;
 * - mangas' pages (`cache/pages/<chapter>`, converted for the reader): a chapter gone from the library
 *   goes at once, a page not read for PAGE_CACHE_UNUSED_DAYS (30) too; above PAGE_CACHE_MAX_MB (2 Go),
 *   the least recently read first.
 *
 * - the pictures of the players' bars (`cache/trickplay/<video>`): a video not opened for
 *   TRICKPLAY_CACHE_UNUSED_DAYS (60) loses them; above TRICKPLAY_CACHE_MAX_MB (2 Go), the least recently
 *   opened first (made again when it is opened);
 *
 * - the pictures cut for the televisions (`cache/tv-images`): one no television asked for in
 *   TV_IMAGE_CACHE_UNUSED_DAYS (30) goes; above TV_IMAGE_CACHE_MAX_MB (1 Go), the least recently asked first.
 *
 * A cached file's date is the last time it was served (`markUsed`). Files being written (`.tmp`)
 * are left alone for an hour.
 */

const DAY = 24 * 60 * 60_000
const HOUR = 60 * 60_000
const MB = 1024 * 1024
const num = (v: string | undefined, d: number) => (v !== undefined && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d)

interface Entry { file: string; size: number; used: number; shown: boolean }
export interface CleanResult { removed: number; freed: number; kept: number; bytes: number }

const sha1 = (s: string) => crypto.createHash('sha1').update(s).digest('hex')

/** Cache keys of the images Nexus still shows somewhere. */
async function shownImages(): Promise<Set<string>> {
  const { rows } = await query<{ url: string | null }>(`
    SELECT unnest(ARRAY[poster_path, backdrop_path, key_art_path, logo_path, hero_backdrop_path]) AS url FROM media_items
    UNION SELECT thumbnail_path FROM episodes
    UNION SELECT poster_url FROM downloads
    UNION SELECT poster_url FROM follows
    UNION SELECT logo FROM iptv_channels
    UNION SELECT logo FROM iptv_my_channels`)
  return new Set(rows.map((r) => r.url).filter(isRemote).map(sha1))
}

async function list(dir: string): Promise<string[]> {
  return (await fs.readdir(dir).catch(() => [])).map((n) => path.join(dir, n))
}

/** Removes files (and an image's `.type` beside it); returns what is left within `maxBytes`. */
async function trim(entries: Entry[], expired: (e: Entry) => boolean, maxBytes: number, extra: (file: string) => string[] = () => []) {
  const out: CleanResult = { removed: 0, freed: 0, kept: 0, bytes: 0 }
  const drop = async (e: Entry) => {
    await Promise.all([e.file, ...extra(e.file)].map((f) => fs.rm(f, { force: true })))
    out.removed++
    out.freed += e.size
  }
  const left: Entry[] = []
  for (const e of entries) {
    if (expired(e)) await drop(e)
    else left.push(e)
  }
  let total = left.reduce((a, e) => a + e.size, 0)
  if (total > maxBytes) {
    // The least recently used first, those still shown after the others; down to 90 % (room for a while)
    left.sort((a, b) => Number(a.shown) - Number(b.shown) || a.used - b.used)
    while (total > maxBytes * 0.9 && left.length) {
      const e = left.shift()!
      await drop(e)
      total -= e.size
    }
  }
  out.kept = left.length
  out.bytes = total
  return out
}

export async function cleanImageCache(now = Date.now()): Promise<CleanResult> {
  const shown = await shownImages()
  const unused = num(process.env.IMAGE_CACHE_UNUSED_DAYS, 14) * DAY
  const entries: Entry[] = []
  for (const sub of await list(imageCacheDir())) {
    for (const file of await list(sub)) {
      const st = await fs.stat(file).catch(() => null)
      if (!st?.isFile()) continue
      const name = path.basename(file)
      if (name.endsWith('.tmp')) { if (now - st.mtimeMs > HOUR) await fs.rm(file, { force: true }); continue }
      if (name.endsWith('.type')) {
        // Its image gone (removed by hand, a write cut short): the type alone serves nothing
        if (!(await fs.stat(file.slice(0, -5)).catch(() => null))) await fs.rm(file, { force: true })
        continue
      }
      entries.push({ file, size: st.size, used: st.mtimeMs, shown: shown.has(name) })
    }
  }
  return trim(entries, (e) => !e.shown && now - e.used > unused, num(process.env.IMAGE_CACHE_MAX_MB, 2048) * MB, (f) => [`${f}.type`])
}

/** Pictures cut for the televisions (services/tv/pictures.ts): made again when one is asked for. */
export async function cleanTvImageCache(now = Date.now()): Promise<CleanResult> {
  const entries: Entry[] = []
  for (const sub of await list(tvImageDir())) {
    for (const file of await list(sub)) {
      const st = await fs.stat(file).catch(() => null)
      if (!st?.isFile()) continue
      if (file.endsWith('.tmp')) { if (now - st.mtimeMs > HOUR) await fs.rm(file, { force: true }); continue }
      entries.push({ file, size: st.size, used: st.mtimeMs, shown: true })
    }
  }
  const unused = num(process.env.TV_IMAGE_CACHE_UNUSED_DAYS, 30) * DAY
  return trim(entries, (e) => now - e.used > unused, num(process.env.TV_IMAGE_CACHE_MAX_MB, 1024) * MB)
}

export async function cleanPageCache(now = Date.now()): Promise<CleanResult> {
  const root = pageCacheDir()
  const dirs = (await fs.readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory()).map((d) => d.name)
  const ids = dirs.filter((d) => /^[0-9a-f-]{36}$/i.test(d))
  const { rows } = ids.length
    ? await query<{ id: string }>('SELECT id::text FROM chapters WHERE id = ANY($1::uuid[])', [ids])
    : { rows: [] as { id: string }[] }
  const alive = new Set(rows.map((r) => r.id))
  const out: CleanResult = { removed: 0, freed: 0, kept: 0, bytes: 0 }
  const entries: Entry[] = []
  for (const d of dirs) {
    const dir = path.join(root, d)
    const files = await list(dir)
    if (!alive.has(d)) {
      // A chapter no longer in the library: its pages go at once
      for (const f of files) out.freed += (await fs.stat(f).catch(() => null))?.size ?? 0
      out.removed += files.length
      await fs.rm(dir, { recursive: true, force: true })
      continue
    }
    for (const file of files) {
      const st = await fs.stat(file).catch(() => null)
      if (!st?.isFile()) continue
      if (file.endsWith('.tmp')) { if (now - st.mtimeMs > HOUR) await fs.rm(file, { force: true }); continue }
      entries.push({ file, size: st.size, used: st.mtimeMs, shown: true })
    }
  }
  const unused = num(process.env.PAGE_CACHE_UNUSED_DAYS, 30) * DAY
  const r = await trim(entries, (e) => now - e.used > unused, num(process.env.PAGE_CACHE_MAX_MB, 2048) * MB)
  // Chapters whose pages all went: their empty folder too
  for (const d of dirs) await fs.rmdir(path.join(root, d)).catch(() => {})
  return { removed: out.removed + r.removed, freed: out.freed + r.freed, kept: r.kept, bytes: r.bytes }
}

/** Bars' pictures: a folder per video, its info.json's date = the last time the video was opened. */
export async function cleanTrickplayCache(now = Date.now()): Promise<CleanResult> {
  const out: CleanResult = { removed: 0, freed: 0, kept: 0, bytes: 0 }
  const videos: { dir: string; size: number; used: number }[] = []
  for (const dir of await list(trickplayDir())) {
    const files = await list(dir)
    let size = 0
    for (const f of files) size += (await fs.stat(f).catch(() => null))?.size ?? 0
    const info = await fs.stat(path.join(dir, 'info.json')).catch(() => null)
    // Being made (.tmp-<pid>), or left by a stop in the middle: an hour, then it goes
    const used = info?.mtimeMs ?? (await fs.stat(dir).catch(() => null))?.mtimeMs ?? 0
    if (!info && now - used < HOUR) continue
    videos.push({ dir, size, used: info ? used : 0 })
  }
  const drop = async (v: (typeof videos)[number]) => {
    await fs.rm(v.dir, { recursive: true, force: true })
    out.removed++
    out.freed += v.size
  }
  const unused = num(process.env.TRICKPLAY_CACHE_UNUSED_DAYS, 60) * DAY
  const left: typeof videos = []
  for (const v of videos) {
    if (now - v.used > unused) await drop(v)
    else left.push(v)
  }
  let total = left.reduce((a, v) => a + v.size, 0)
  const max = num(process.env.TRICKPLAY_CACHE_MAX_MB, 2048) * MB
  if (total > max) {
    left.sort((a, b) => a.used - b.used)
    while (total > max * 0.9 && left.length) {
      const v = left.shift()!
      await drop(v)
      total -= v.size
    }
  }
  out.kept = left.length
  out.bytes = total
  return out
}

export async function cleanCaches() {
  for (const [name, clean] of [['images', cleanImageCache], ['pages', cleanPageCache], ['trickplay', cleanTrickplayCache],
    ['tv-images', cleanTvImageCache]] as const) {
    try {
      const r = await clean()
      if (r.removed) logger.info(`Cache ${name}: ${r.removed} file(s) removed (${Math.round(r.freed / MB)} Mo), ${r.kept} kept (${Math.round(r.bytes / MB)} Mo)`)
    } catch (err) {
      logger.warn(`Cache ${name} clean-up: ${(err as Error).message}`)
    }
  }
  // Device sessions past their end, with their notifications
  await purgeExpiredSessions().catch((err: Error) => logger.warn(`Sessions clean-up: ${err.message}`))
}

let timer: NodeJS.Timeout | null = null

/** Every day, the first time 15 minutes after a start (not in tests; CACHE_CLEANUP=off to switch it off). */
export function startCacheCleaner() {
  if (timer || process.env.CACHE_CLEANUP === 'off' || process.env.NODE_ENV === 'test') return
  timer = setInterval(() => { void cleanCaches() }, DAY)
  timer.unref()
  setTimeout(() => { void cleanCaches() }, 15 * 60_000).unref()
}

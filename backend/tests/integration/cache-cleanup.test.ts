import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { query } from '../../src/config/database'
import { cleanImageCache, cleanPageCache } from '../../src/services/cacheCleanup'
import { cachedImage } from '../../src/services/images'

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-cache-'))
const IMAGES = path.join(ROOT, 'images')
const PAGES = path.join(ROOT, 'pages')
const DAY = 24 * 60 * 60_000
const SHOWN = 'https://image.tmdb.org/t/p/w500/nexus-cache-test-shown.jpg'
const keyOf = (url: string) => crypto.createHash('sha1').update(url).digest('hex')

/** A cached image of `url`, `size` bytes, last served `days` ago */
function image(url: string, days: number, size = 100) {
  const key = keyOf(url)
  const file = path.join(IMAGES, key.slice(0, 2), key)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.alloc(size))
  fs.writeFileSync(`${file}.type`, 'image/jpeg')
  const t = new Date(Date.now() - days * DAY)
  fs.utimesSync(file, t, t)
  return file
}
function page(chapter: string, name: string, days: number, size = 100) {
  const file = path.join(PAGES, chapter, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.alloc(size))
  const t = new Date(Date.now() - days * DAY)
  fs.utimesSync(file, t, t)
  return file
}
const there = (f: string) => fs.existsSync(f)

let mediaId: string
let chapterId: string
beforeAll(async () => {
  process.env.IMAGE_CACHE_DIR = IMAGES
  process.env.PAGE_CACHE_DIR = PAGES
  const m = await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path, poster_path) VALUES ('manga', 'Cache test', $1, $2) RETURNING id`,
    [path.join(ROOT, 'manga'), SHOWN])
  mediaId = m.rows[0].id
  const c = await query<{ id: string }>(
    `INSERT INTO chapters (media_item_id, chapter_number, folder_path) VALUES ($1, 1, $2) RETURNING id`, [mediaId, path.join(ROOT, 'manga', 'c1')])
  chapterId = c.rows[0].id
})
afterAll(async () => {
  await query('DELETE FROM media_items WHERE id = $1', [mediaId])
  delete process.env.IMAGE_CACHE_DIR
  delete process.env.PAGE_CACHE_DIR
  delete process.env.IMAGE_CACHE_MAX_MB
  delete process.env.PAGE_CACHE_MAX_MB
  fs.rmSync(ROOT, { recursive: true, force: true })
})

describe('Image cache clean-up', () => {
  it('keeps what a title shows and what was looked at lately; lets go of the rest', async () => {
    const shown = image(SHOWN, 200)                                        // a poster of the library, not looked at for long
    const recent = image('https://image.tmdb.org/t/p/w500/search-result.jpg', 2)   // a search's result, 2 days ago
    const old = image('https://image.tmdb.org/t/p/w500/deleted-title.jpg', 30)     // a title deleted a month ago
    const orphanType = path.join(IMAGES, 'ab', `${'ab'.padEnd(40, '0')}.type`)
    fs.mkdirSync(path.dirname(orphanType), { recursive: true }); fs.writeFileSync(orphanType, 'image/png')
    const tmp = path.join(IMAGES, 'ab', 'x.123.tmp'); fs.writeFileSync(tmp, 'x')
    fs.utimesSync(tmp, new Date(Date.now() - 2 * 60 * 60_000), new Date(Date.now() - 2 * 60 * 60_000))

    const r = await cleanImageCache()
    expect(there(shown) && there(`${shown}.type`)).toBe(true)
    expect(there(recent)).toBe(true)
    expect(there(old) || there(`${old}.type`)).toBe(false)
    expect(there(orphanType) || there(tmp)).toBe(false)
    expect(r.removed).toBe(1)
  })

  it('above the size allowed: the least recently looked at first, those still shown last', async () => {
    process.env.IMAGE_CACHE_MAX_MB = String(250 / 1024 / 1024)          // 250 bytes
    try {
      const shown = image(SHOWN, 300, 100)
      const a = image('https://image.tmdb.org/t/p/w500/a.jpg', 1, 100)
      const b = image('https://image.tmdb.org/t/p/w500/b.jpg', 3, 100)
      await cleanImageCache()
      expect(there(b)).toBe(false)          // the oldest of those no title shows
      expect(there(a)).toBe(true)
      expect(there(shown)).toBe(true)
    } finally { delete process.env.IMAGE_CACHE_MAX_MB }
  })

  it('an image served again counts as looked at (its date moves to now)', async () => {
    const file = image('https://image.tmdb.org/t/p/w500/served.jpg', 40)
    await cachedImage('https://image.tmdb.org/t/p/w500/served.jpg')
    await new Promise((r) => setTimeout(r, 100))
    expect(Date.now() - fs.statSync(file).mtimeMs).toBeLessThan(60_000)
  })
})

describe('Manga page cache clean-up', () => {
  it('a chapter gone from the library: its pages go; pages not read for a month go; the rest stays', async () => {
    const fresh = page(chapterId, '1-800-abc.webp', 3)
    const stale = page(chapterId, '2-800-abc.webp', 45)
    const gone = page('00000000-0000-4000-8000-000000000000', '1-800-abc.webp', 1)
    await cleanPageCache()
    expect(there(fresh)).toBe(true)
    expect(there(stale)).toBe(false)
    expect(there(path.dirname(gone))).toBe(false)
  })
})

// @ts-expect-error the interface is typed without Node: only this test reads something of it
import { Blob as NodeBlob } from 'node:buffer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Chapter } from '@/types'

/*
 * « Hors ligne » against a device with a given room: a chapter is marked as kept only when all of its
 * pages are really there.
 */
const PAGES = 4
const PAGE_BYTES = 100
let room = Infinity
const store = new Map<string, Response>()
const sizes = new Map<string, number>()
const used = () => [...sizes.values()].reduce((a, b) => a + b, 0)
const cache = {
  async match(key: string) { return store.get(key)?.clone() },
  async put(key: string, res: Response) {
    const size = (await res.clone().blob()).size
    if (used() - (sizes.get(key) ?? 0) + size > room) throw new DOMException('full', 'QuotaExceededError')
    store.set(key, res); sizes.set(key, size)
  },
  async keys() { return [...store.keys()].map((k) => ({ url: `https://nexus.test${k}` })) },
  async delete(req: string | { url: string }) {
    const key = typeof req === 'string' ? req : new URL(req.url).pathname
    sizes.delete(key)
    return store.delete(key)
  },
}

const chapters: Chapter[] = [1, 2, 3].map((n) => ({
  id: `c${n}`, mediaItemId: 'm', chapterNumber: n, title: null, folderPath: `/m/${n}`, pageCount: PAGES, language: null,
}))
const media = { id: 'm', type: 'manga', title: 'Manga', chapters }
/** What the server answers for one page (200 by default) */
let pageStatus: (url: string) => number = () => 200
const fetched: string[] = []

vi.mock('./api', () => ({ api: { get: vi.fn(async (url: string) => {
  const chapter = /chapters\/(\w+)\/pages/.exec(url)?.[1]
  return { data: chapter
    ? { type: 'images', data: Array.from({ length: PAGES }, (_, i) => ({ name: `${i + 1}.jpg`, url: `/p/${chapter}/${i + 1}` })) }
    : { data: media } }
}) } }))
vi.mock('./streamToken', () => ({ getStreamToken: async () => 't', withStreamToken: (u: string) => u }))

let offline: typeof import('./offlineManga')
let index: typeof import('./offlineIndex')

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  store.clear(); sizes.clear(); fetched.length = 0
  room = Infinity
  pageStatus = () => 200
  // Node ≥ 26 makes a page's Blob with the global one: jsdom's, which its own Response cannot read
  vi.stubGlobal('Blob', NodeBlob)
  vi.stubGlobal('caches', { open: async () => cache })
  vi.stubGlobal('isSecureContext', true)
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: new Promise(() => {}) } })
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url)
    return new Response('x'.repeat(PAGE_BYTES), { status: pageStatus(url), headers: { 'Content-Type': 'image/webp' } })
  })
  offline = await import('./offlineManga')
  index = await import('./offlineIndex')
})
const kept = () => Object.keys(index.readIndex().chapters).sort()
const pagesOf = (id: string) => [...store.keys()].filter((k) => k.includes(`/${id}/page/`)).length
const enable = async () => { await offline.enableOffline(media as never, 'all', null); await offline.syncOffline('m') }

describe('Mangas « Hors ligne » on the device', () => {
  it('keeps every page of the chapters', async () => {
    await enable()
    expect(kept()).toEqual(['c1', 'c2', 'c3'])
    for (const id of kept()) expect(pagesOf(id)).toBe(PAGES)
    expect(offline.getState().waiting).toEqual({})
  })

  it('no room left: the chapter is not marked, says why, and gives its room back; goes on once there is some', async () => {
    // Room for the title and one chapter and a half
    room = JSON.stringify(media).length + PAGES * PAGE_BYTES * 1.5 + 200
    await enable()
    expect(kept()).toEqual(['c1'])
    expect(offline.getState().waiting).toEqual({ m: 'Plus de place sur cet appareil' })
    expect(pagesOf('c1')).toBe(PAGES)
    expect(pagesOf('c2')).toBe(0)
    room = Infinity
    await offline.syncOffline('m')
    expect(kept()).toEqual(['c1', 'c2', 'c3'])
    expect(offline.getState().waiting).toEqual({})
  })

  it('a page the server cannot give is named, not taken for a missing connection', async () => {
    pageStatus = (url) => (url.startsWith('/p/c2/3') ? 500 : 200)
    await enable()
    expect(kept()).toEqual(['c1'])
    expect(offline.getState().waiting).toEqual({ m: 'Page 3 : erreur 500' })
  })

  it('pages the system took back since: only they are downloaded again', async () => {
    await enable()
    for (const k of [...store.keys()]) if (k.endsWith('/c2/page/3')) { store.delete(k); sizes.delete(k) }
    fetched.length = 0
    offline.startOfflineSync()
    await vi.waitFor(() => { expect(pagesOf('c2')).toBe(PAGES); expect(kept()).toEqual(['c1', 'c2', 'c3']) })
    expect(fetched).toEqual([expect.stringContaining('/p/c2/3')])
  })
})

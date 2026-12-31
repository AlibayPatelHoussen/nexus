import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Told } from '../src/player/video'

const LG_2023 = 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.0.0 Safari/537.36'
const LG_2016 = LG_2023.replace('94', '38')

/** The players of hls.js that were made */
let made: FakeHls[] = []
class FakeHls {
  static Events = { ERROR: 'error' }
  static ErrorTypes = { MEDIA_ERROR: 'media' }
  static isSupported = () => true
  url = ''
  mended = 0
  gone = false
  private trouble: (event: string, data: object) => void = () => {}
  constructor(public how: { startPosition: number }) { made.push(this) }
  on(_: string, trouble: (event: string, data: object) => void) { this.trouble = trouble }
  loadSource(url: string) { this.url = url }
  attachMedia() {}
  recoverMediaError() { this.mended++ }
  destroy() { this.gone = true }
  fails(type: string) { this.trouble('error', { fatal: true, type, details: 'fragLoadError' }) }
}

let told: string[] = []

async function on(agent: string) {
  vi.resetModules()
  Object.defineProperty(navigator, 'userAgent', { value: agent, configurable: true })
  document.body.innerHTML = '<div id="video"></div>'
  const { Video } = await import('../src/player/video')
  const video = new Video((what: Told, why: string) => told.push(why ? `${what}: ${why}` : what))
  /** What the television's own player says */
  const says = (event: string, more: Record<string, unknown> = {}) => {
    const box = document.querySelector('video')!
    for (const name in more) Object.defineProperty(box, name, { value: more[name], configurable: true, writable: true })
    box.dispatchEvent(new Event(event))
  }
  return { video, says, src: () => document.querySelector('video')?.getAttribute('src') ?? null }
}

/** The file of hls.js, when a page asks for it */
const hlsComes = async () => {
  const file = [...document.head.querySelectorAll('script')].pop()!
  ;(window as { Hls?: unknown }).Hls = FakeHls
  file.onload?.(new Event('load'))
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  told = []
  made = []
  document.head.innerHTML = ''
  delete (window as { Hls?: unknown }).Hls
  vi.stubGlobal('MediaSource', { isTypeSupported: () => true })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const own = HTMLMediaElement.prototype
  own.play = () => Promise.resolve()
  own.pause = () => {}
  own.load = () => {}
  own.canPlayType = () => ''
})

describe('a file played as it is', () => {
  it('begins where it was left', async () => {
    const { video, says, src } = await on(LG_2023)
    video.play('/film.mkv', 'mkv', 600)
    expect([src(), video.position, video.seen]).toEqual(['/film.mkv', 600, false])
    says('loadedmetadata', { duration: 7200, currentTime: 0 })
    expect(document.querySelector('video')!.currentTime).toBe(600)
    says('playing')
    expect([told, video.seen, video.position]).toEqual([['playing'], true, 600])
  })

  it('an error tells what the television says of it', async () => {
    const { video, says } = await on(LG_2023)
    video.play('/film.mkv', 'mkv', 0)
    says('error', { error: { code: 4, message: 'Format error of http://nexus.exemple.fr/film.mkv' } })
    expect(told).toEqual(['broken: error 4 Format error of … at 0'])
  })

  it('what is said of the one before is forgotten', async () => {
    const { video, says } = await on(LG_2023)
    video.play('/film.mkv', 'mkv', 0)
    video.stop()
    says('playing')
    says('ended')
    expect(told).toEqual([])
  })

  it('a pause nobody asked for is told', async () => {
    const { video, says } = await on(LG_2023)
    video.play('/film.mkv', 'mkv', 0)
    says('playing')
    video.paused = true
    says('pause')
    video.paused = false
    says('pause')
    expect(told).toEqual(['playing', 'paused'])
  })
})

describe('a converted film', () => {
  it('goes through hls.js, then the television’s own player', async () => {
    const { video, src } = await on(LG_2023)
    video.play('/index.m3u8', 'hls', 30)
    await hlsComes()
    expect([src(), made[0].url, made[0].how.startPosition]).toEqual([null, '/index.m3u8', 30])
    made[0].fails('media')
    expect([made[0].mended, told]).toEqual([1, []])
    made[0].fails('media')
    expect([made[0].gone, src(), told]).toEqual([true, '/index.m3u8', []])
  })

  it('the other way round on an LG of 2016, and after 12 seconds without a picture', async () => {
    const { video, src } = await on(LG_2016)
    video.play('/index.m3u8', 'hls', 0)
    expect(src()).toBe('/index.m3u8')
    vi.advanceTimersByTime(12_000)
    await hlsComes()
    expect([src(), made.length]).toEqual([null, 1])
    made[0].fails('network')
    expect(told).toEqual(['broken: nothing came at 0 · hls.js fragLoadError   at 0'])
  })

  it('once it played, it is not begun again another way', async () => {
    const { video, says } = await on(LG_2023)
    video.play('/index.m3u8', 'hls', 0)
    await hlsComes()
    says('playing', { currentTime: 5 })
    made[0].fails('network')
    expect(told).toEqual(['playing', 'broken: hls.js fragLoadError   at 5'])
  })
})

it('a channel goes through the television’s own player first', async () => {
  const { video, src } = await on(LG_2023)
  video.play('/live.m3u8', 'hls', null)
  expect(src()).toBe('/live.m3u8')
})

describe('the sounds of a file', () => {
  const french = { index: 0, langs: ['fr', 'fre', 'fra'], count: 2 }
  const other = { index: 1, langs: ['en', 'eng'], count: 2 }

  it('the one asked is turned on', async () => {
    const { video, says } = await on(LG_2023)
    const audioTracks = [{ enabled: true, language: 'fre' }, { enabled: false, language: 'eng' }]
    video.sound(other)
    video.play('/film.mkv', 'mkv', 0)
    says('loadedmetadata', { audioTracks })
    expect(audioTracks.map((one) => one.enabled)).toEqual([false, true])
    says('playing')
    video.sound(french)
    expect(audioTracks.map((one) => one.enabled)).toEqual([true, false])
    expect(told).toEqual(['playing'])
  })

  it('by its language when the television counts them otherwise', async () => {
    const { video, says } = await on(LG_2023)
    const audioTracks = [{ enabled: true, language: 'fr' }, { enabled: false, language: 'fr' }, { enabled: false, language: 'EN' }]
    video.sound(other)
    video.play('/film.mkv', 'mkv', 0)
    says('playing', { audioTracks })
    expect(audioTracks.map((one) => one.enabled)).toEqual([false, false, true])
  })

  it('a television that shows none of them says so, unless it is the first', async () => {
    const { video, says } = await on(LG_2023)
    video.sound(french)
    video.play('/film.mkv', 'mkv', 0)
    says('playing', { audioTracks: undefined })
    expect(told).toEqual(['playing'])
    video.sound(other)
    expect(told).toEqual(['playing', 'one sound'])
  })
})

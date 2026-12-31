import { beforeEach, describe, expect, it, vi } from 'vitest'

const LG = (chrome: number) => `Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome}.0.0.0 Safari/537.36 WebAppManager`
const SAMSUNG = (tizen: string, chrome: number) => `Mozilla/5.0 (SMART-TV; LINUX; Tizen ${tizen}) AppleWebKit/537.36 (KHTML, like Gecko) ${chrome}.0.0.0/${tizen} TV Safari/537.36`
const OLD_LG = 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/538.2 (KHTML, like Gecko) Large Screen Safari/538.2 LG Browser/7.00.00'

/** The page, opened by another television */
async function on(agent: string, tracks = false) {
  vi.resetModules()
  Object.defineProperty(navigator, 'userAgent', { value: agent, configurable: true })
  if (tracks) Object.defineProperty(HTMLMediaElement.prototype, 'audioTracks', { value: [], configurable: true })
  else delete (HTMLMediaElement.prototype as { audioTracks?: unknown }).audioTracks
  const { television } = await import('../src/television')
  const { capsOf } = await import('../src/player/caps')
  return { television, caps: capsOf() }
}

beforeEach(() => {
  localStorage.clear()
  // (jsdom plays nothing)
  HTMLVideoElement.prototype.canPlayType = () => ''
})

describe('which television this is', () => {
  it('an LG, by the engine of its pages', async () => {
    expect((await on(LG(38))).television).toMatchObject({ lg: true, samsung: false, year: 2016, name: 'Télévision LG', model: 'LG (2016)' })
    expect((await on(LG(79))).television.year).toBe(2021)
    expect((await on(LG(94))).television.year).toBe(2023)
    expect((await on(LG(126))).television.year).toBe(2025)
    expect((await on(OLD_LG)).television).toMatchObject({ lg: true, year: 2014 })
  })

  it('a Samsung, by its Tizen', async () => {
    expect((await on(SAMSUNG('4.0', 56))).television).toMatchObject({ lg: false, samsung: true, year: 2018, model: 'Samsung (2018)' })
    expect((await on(SAMSUNG('6.5', 85))).television.year).toBe(2022)
    expect((await on(SAMSUNG('9.0', 120))).television.year).toBe(2025)
  })

  it('an ordinary browser is only a television', async () => {
    expect((await on('Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0 Safari/537.36')).television).toMatchObject({ lg: false, samsung: false, year: 0, model: '' })
  })
})

describe('what it plays', () => {
  it('both read films in MKV and Dolby sound, whatever their page says', async () => {
    for (const agent of [LG(53), LG(120), SAMSUNG('4.0', 56), SAMSUNG('9.0', 120)]) {
      const { caps } = await on(agent)
      expect(caps.containers).toEqual(expect.arrayContaining(['mp4', 'mkv', 'ts', 'avi']))
      expect(caps.audio).toEqual(expect.arrayContaining(['aac', 'aac6', 'mp3', 'ac3', 'eac3']))
      expect(caps.video).toEqual(expect.arrayContaining(['h264', 'hevc', 'hevc10', 'mpeg2']))
      // A sound some would leave out without a word: Nexus makes it again
      expect(caps.audio.filter((one) => /dts|truehd|flac|pcm/.test(one))).toEqual([])
    }
  })

  it('AV1 and Opus on the ones that have them', async () => {
    const has = async (agent: string) => {
      const { caps } = await on(agent)
      return [caps.video.indexOf('av1') >= 0, caps.audio.indexOf('opus') >= 0]
    }
    expect(await has(LG(38))).toEqual([false, false])
    expect(await has(LG(53))).toEqual([false, true])
    expect(await has(LG(68))).toEqual([true, true])
    expect(await has(SAMSUNG('5.0', 63))).toEqual([false, false])
    expect(await has(SAMSUNG('5.5', 69))).toEqual([true, false])
    expect(await has(SAMSUNG('6.0', 76))).toEqual([true, true])
  })

  it('another sound of a file only where it really changes', async () => {
    const tracks = async (agent: string) => (await on(agent, true)).caps.tracks
    expect(await tracks(LG(38))).toBe(false)
    expect(await tracks(LG(53))).toBe(true)
    expect(await tracks(SAMSUNG('5.0', 63))).toBe(false)
    expect(await tracks(SAMSUNG('5.5', 69))).toBe(true)
    expect(await tracks(SAMSUNG('7.0', 94))).toBe(true)
    expect(await tracks(SAMSUNG('8.0', 108))).toBe(false)
    expect((await on(LG(120), false)).caps.tracks).toBe(false)
  })

  it('a television that turned out to play one sound only says so from then on', async () => {
    await on(LG(120), true)
    const { kept } = await import('../src/net/kept')
    kept.oneSound = true
    expect((await on(LG(120), true)).caps.tracks).toBe(false)
  })
})

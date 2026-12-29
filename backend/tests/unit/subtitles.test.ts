import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  audioTracks, decodeText, listSubtitles, parseSidecarName, shiftVtt, srtToVtt, subtitleVtt, tagLang,
} from '../../src/services/subtitles'

const SRT = '1\r\n00:00:49,120 --> 00:00:50,745\r\n{\\an8}Tout est prêt ?\r\n\r\n2\r\n0:01:02,5 --> 0:01:04,000\r\n<font color="#fff">- Tu devais</font> <i>pas</i>\r\n'

describe('srtToVtt', () => {
  it('writes WebVTT times and drops tags a browser would print', () => {
    const vtt = srtToVtt(SRT)
    expect(vtt.startsWith('WEBVTT\n\n')).toBe(true)
    expect(vtt).toContain('00:00:49.120 --> 00:00:50.745')
    expect(vtt).toContain('00:01:02.500 --> 00:01:04.000')
    expect(vtt).toContain('Tout est prêt ?')
    expect(vtt).not.toContain('{\\an8}')
    expect(vtt).not.toContain('font')
    expect(vtt).toContain('<i>pas</i>')
    expect(vtt).not.toContain('\r')
  })
})

describe('shiftVtt', () => {
  it('moves cues earlier and drops those over before the stream starts', () => {
    const vtt = srtToVtt(SRT)
    const out = shiftVtt(vtt, 50)
    expect(out).toContain('Tout est prêt')              // still on at 50 s: from the start
    expect(out).toContain('00:00:00.000 --> 00:00:00.745')
    expect(out).toContain('00:00:12.500 --> 00:00:14.000')
    expect(shiftVtt(vtt, 60)).not.toContain('Tout est prêt')
    expect(shiftVtt(vtt, 0)).toBe(vtt)
    expect(shiftVtt(vtt, 60).startsWith('WEBVTT')).toBe(true)
  })

  it('keeps cue settings and short (mm:ss) times', () => {
    const out = shiftVtt('WEBVTT\n\n01:10.000 --> 01:12.000 line:90%\nSalut\n', 10)
    expect(out).toContain('00:01:00.000 --> 00:01:02.000 line:90%')
  })
})

describe('parseSidecarName', () => {
  it('reads Jellyfin names', () => {
    expect(parseSidecarName('.fr.default.srt')).toMatchObject({ lang: 'fr', default: true, forced: false })
    expect(parseSidecarName('.fre.forced.srt')).toMatchObject({ lang: 'fr', forced: true })
    expect(parseSidecarName('.en.sdh.srt')).toMatchObject({ lang: 'en', sdh: true })
    expect(parseSidecarName('.srt')).toMatchObject({ lang: null, title: null })
    expect(parseSidecarName('.VOSTFR.Netflix.srt')).toMatchObject({ lang: 'fr', title: 'Netflix' })
  })
})

describe('decodeText', () => {
  it('reads UTF-8, and Windows-1252 files', () => {
    expect(decodeText(Buffer.from('\uFEFFÉté', 'utf8'))).toBe('Été')
    expect(decodeText(Buffer.from([0xc9, 0x74, 0xe9, 0x20, 0x92]))).toBe('Été ’')
  })
})

describe('listSubtitles / subtitleVtt', () => {
  let dir: string
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-subs-'))
    fs.writeFileSync(path.join(dir, 'Film (1999).mp4'), 'not a video')
    fs.writeFileSync(path.join(dir, 'Film (1999).fr.default.srt'), SRT)
    fs.writeFileSync(path.join(dir, 'Film (1999).en.srt'), '1\n00:00:01,000 --> 00:00:02,000\nHello\n')
    fs.writeFileSync(path.join(dir, 'Film (1999) 2.fr.srt'), 'another film')
    fs.writeFileSync(path.join(dir, 'Film (1999).nfo'), '<movie/>')
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('lists the files named after the video, with their language', async () => {
    const tracks = await listSubtitles(path.join(dir, 'Film (1999).mp4'))
    expect(tracks).toEqual([
      { id: 'f:Film (1999).en.srt', label: 'Anglais', lang: 'en', default: false, forced: false },
      { id: 'f:Film (1999).fr.default.srt', label: 'Français', lang: 'fr', default: true, forced: false },
    ])
  })

  it('sends a file as WebVTT, shifted for a converted stream', async () => {
    const video = path.join(dir, 'Film (1999).mp4')
    expect(await subtitleVtt(video, 'f:Film (1999).fr.default.srt')).toContain('00:00:49.120 --> 00:00:50.745')
    expect(await subtitleVtt(video, 'f:Film (1999).fr.default.srt', 40)).toContain('00:00:09.120 --> 00:00:10.745')
    // Only the tracks of this video
    expect(await subtitleVtt(video, 'f:Film (1999) 2.fr.srt')).toBeNull()
    expect(await subtitleVtt(video, 'f:Film (1999).nfo')).toBeNull()
  })

  const ffmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()
  ;(ffmpeg ? it : it.skip)('reads the text tracks inside a video', async () => {
    const video = path.join(dir, 'inside.mkv')
    const srt = path.join(dir, 'tmp-inside.srt')
    fs.writeFileSync(srt, '1\n00:00:00,500 --> 00:00:01,500\nBonjour\n')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x36:d=2', '-i', srt,
      '-map', '0', '-map', '1', '-c:v', 'mpeg4', '-c:s', 'srt', '-metadata:s:s:0', 'language=fre',
      '-disposition:s:0', 'forced', '-y', video])
    const tracks = await listSubtitles(video)
    expect(tracks).toEqual([{ id: 'e:1', label: 'Français (forcés)', lang: 'fr', default: true, forced: true }])
    const vtt = await subtitleVtt(video, 'e:1')
    expect(vtt).toMatch(/^WEBVTT/)
    expect(vtt).toContain('Bonjour')
  }, 30_000)

  ;(ffmpeg ? it : it.skip)('does not show by itself the default track of a film in French', async () => {
    const make = (name: string, audio: string) => {
      const video = path.join(dir, name)
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x36:d=1', '-f', 'lavfi', '-i', 'anullsrc=d=1',
        '-i', path.join(dir, 'tmp-inside.srt'), '-map', '0', '-map', '1', '-map', '2', '-c:v', 'mpeg4', '-c:a', 'aac', '-c:s', 'srt',
        '-metadata:s:a:0', `language=${audio}`, '-metadata:s:s:0', 'language=fre', '-disposition:s:0', 'default', '-shortest', '-y', video])
      return video
    }
    expect((await listSubtitles(make('multi.mkv', 'fre')))[0]).toMatchObject({ lang: 'fr', default: false })
    expect((await listSubtitles(make('vo.mkv', 'eng')))[0]).toMatchObject({ lang: 'fr', default: true })
  }, 30_000)
})

describe('audioTracks', () => {
  it('any language a track says, by its two or three letters', () => {
    expect(['fre', 'ice', 'isl', 'cat', 'PER', 'und', 'mul', 'qaa', 'xx', '', null, 'commentary'].map(tagLang))
      .toEqual(['fr', 'is', 'is', 'ca', 'fa', null, null, null, null, null, null, null])
  })

  const stream = (i: number, lang?: string, extra: object = {}) => ({
    index: i, codec_type: 'audio', codec_name: 'aac', channels: 6, ...(lang ? { tags: { language: lang } } : {}), ...extra,
  })
  it('names each track by its language, the flagged one being the default', () => {
    const tracks = audioTracks({
      format: {},
      streams: [
        { index: 0, codec_type: 'video', codec_name: 'h264' },
        stream(1, 'eng'),
        stream(2, 'fre', { disposition: { default: 1 } }),
        stream(3, 'und', { tags: { language: 'und', title: 'Commentaires' }, channels: 2 }),
        stream(4),
      ],
    })
    expect(tracks.map((t) => t.label)).toEqual(['Anglais', 'Français', 'Commentaires', 'Piste 4'])
    expect(tracks.map((t) => t.index)).toEqual([0, 1, 2, 3])
    expect(tracks.map((t) => t.lang)).toEqual(['en', 'fr', null, null])
    expect(tracks.map((t) => t.default)).toEqual([false, true, false, false])
    expect(tracks[2].channels).toBe(2)
  })
  it('takes the first as default when none is flagged, and numbers twins', () => {
    const tracks = audioTracks({ format: {}, streams: [stream(0, 'fre'), stream(1, 'fra')] })
    expect(tracks.map((t) => t.label)).toEqual(['Français', 'Français 2'])
    expect(tracks.map((t) => t.default)).toEqual([true, false])
  })
})

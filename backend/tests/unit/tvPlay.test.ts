import type { ProbeResult } from '../../src/services/transcode'
import type { AudioTrack, SubtitleTrack } from '../../src/services/subtitles'
import type { FilmVersion } from '../../src/services/filmVersions'
import { containerOf, decideTv, readCaps } from '../../src/services/tv/caps'
import { cuesOf } from '../../src/services/tv/cues'
import { episodeAfter, episodeVersion, pickAudio, pickSubtitle, wantedVersions, watchState } from '../../src/services/tv/pick'
import { reads } from '../../src/services/tv/live'
import { episodeTitle, readPlay } from '../../src/services/tv/play'
import { tabsOf } from '../../src/services/tv/title'
import { previewSize, shaped } from '../../src/services/tv/pictures'

/** What a television plays and how the video reaches it. */
type S = Partial<ProbeResult['streams'][number]>
const film = (v: S | null, audios: S[] = [{ codec_name: 'aac', channels: 2 }], format = 'matroska,webm'): ProbeResult => ({
  format: { format_name: format, duration: '5400.5' },
  streams: [...(v ? [{ index: 0, codec_type: 'video', width: 1920, height: 1080, pix_fmt: 'yuv420p', ...v }] : []),
    ...audios.map((a, i) => ({ index: i + 1, codec_type: 'audio', ...a }))] as ProbeResult['streams'],
})
const h264 = { codec_name: 'h264' }
const hevc10 = { codec_name: 'hevc', pix_fmt: 'yuv420p10le' }

/** A Roku stick (1080p, no HEVC) · a Roku 4K · an Android TV 4K */
const small = readCaps({ containers: ['mkv'], video: ['h264'], audio: ['ac3'], height: 1080 })
const roku4k = readCaps({ containers: ['mkv'], video: ['h264', 'hevc', 'hevc10', 'vp9'], audio: ['ac3', 'eac3', 'aac6'], height: 2160 })
const android = readCaps({ containers: ['mkv', 'webm', 'ts'], video: ['h264', 'hevc', 'hevc10'], audio: ['ac3', 'eac3', 'opus', 'aac6'], height: 2160, tsHevc: true })

describe('what a television can play', () => {
  it('keeps the words it knows, on top of what every television plays', () => {
    const caps = readCaps({ containers: ['mkv', '../x', 3], video: 'hevc', audio: ['dts', 'dts'], height: '99999', tsHevc: 'yes' })
    expect([...caps.containers]).toEqual(['mp4', 'mkv'])
    expect([...caps.video]).toEqual(['h264'])
    expect([...caps.audio]).toEqual(['aac', 'mp3', 'dts'])
    expect([caps.height, caps.tsHevc]).toEqual([4320, false])
    expect(readCaps(null)).toMatchObject({ height: 1080, tsHevc: false })
  })

  it('MKV and WebM are told apart by the name', () => {
    expect(containerOf(film(h264), '/f/a.mkv')).toBe('mkv')
    expect(containerOf(film(h264), '/f/a.WEBM')).toBe('webm')
    expect(containerOf(film(h264, [], 'mov,mp4,m4a,3gp,3g2,mj2'), '/f/a.mp4')).toBe('mp4')
  })

  it('the file as it is whenever it can be', () => {
    expect(decideTv(film(h264), '/a.mkv', small)).toMatchObject({ mode: 'direct', container: 'mkv', duration: 5400.5 })
    expect(decideTv(film(h264, [{ codec_name: 'ac3', channels: 6 }]), '/a.mkv', small)!.mode).toBe('direct')
    expect(decideTv(film({ ...hevc10, width: 3840, height: 1600 }), '/a.mkv', roku4k)!.mode).toBe('direct')
    expect(decideTv(film(null), '/a.mp3', small)!.mode).toBe('direct')
  })

  it('a television that only plays the first sound of a file gets another one made for it', () => {
    const lg = readCaps({ containers: ['mkv'], video: ['h264'], audio: ['ac3'], tracks: false })
    const two = film(h264, [{ codec_name: 'aac', channels: 2 }, { codec_name: 'ac3', channels: 6 }])
    expect([readCaps({}).tracks, lg.tracks]).toEqual([true, false])
    expect(decideTv(two, '/a.mkv', lg)!.mode).toBe('direct')
    expect(decideTv(two, '/a.mkv', lg, 1)).toMatchObject({ mode: 'remux', audioCopy: true })
    expect(decideTv(two, '/a.mkv', small, 1)!.mode).toBe('direct')
  })

  it('the same picture in a stream when only the sound or the container is in the way', () => {
    // DTS: made again as AAC, the picture copied
    expect(decideTv(film(h264, [{ codec_name: 'dts', channels: 6 }]), '/a.mkv', small)).toMatchObject({ mode: 'remux', audioCopy: false })
    expect(decideTv(film(h264, [{ codec_name: 'ac3', channels: 6 }], 'avi'), '/a.avi', small)).toMatchObject({ mode: 'remux', audioCopy: true })
    // AAC 5.1 where only stereo is known
    expect(decideTv(film(h264, [{ codec_name: 'aac', channels: 6 }]), '/a.mkv', small)).toMatchObject({ mode: 'remux', audioCopy: false })
    // HEVC in a stream: Android's player only
    expect(decideTv(film(hevc10, [{ codec_name: 'dts' }]), '/a.mkv', android)!.mode).toBe('remux')
    expect(decideTv(film(hevc10, [{ codec_name: 'dts' }]), '/a.mkv', roku4k)!.mode).toBe('transcode')
  })

  it('made again only when the picture cannot be read', () => {
    expect(decideTv(film(hevc10), '/a.mkv', small)!.mode).toBe('transcode')
    expect(decideTv(film({ codec_name: 'h264', pix_fmt: 'yuv420p10le' }), '/a.mkv', android)!.mode).toBe('transcode')
    // 4K on a 1080p stick; a film a little taller than 1080 is fine
    expect(decideTv(film({ codec_name: 'h264', width: 3840, height: 1608 }), '/a.mkv', small)!.mode).toBe('transcode')
    expect(decideTv(film({ codec_name: 'h264', width: 1920, height: 1088 }), '/a.mkv', small)!.mode).toBe('direct')
  })

  it('a way that failed is not given again', () => {
    expect(decideTv(film(h264), '/a.mkv', small, 0, ['direct'])!.mode).toBe('remux')
    expect(decideTv(film(h264), '/a.mkv', small, 0, ['direct', 'remux'])!.mode).toBe('transcode')
    expect(decideTv(film(h264), '/a.mkv', small, 0, ['direct', 'remux', 'transcode'])).toBeNull()
  })

  it('live channels: what the stream holds, for this television', () => {
    expect(reads({ video: 'h264', audio: 'aac', plain: true }, small)).toBe(true)
    expect(reads({ video: 'mpeg2video', audio: 'mp2', plain: true }, small)).toBe(false)
    expect(reads({ video: 'hevc', audio: 'aac', plain: true }, roku4k)).toBe(false)
    expect(reads({ video: 'hevc', audio: 'aac', plain: false }, android)).toBe(true)
    expect(reads({ video: null, audio: 'aac', plain: true }, small)).toBe(true)
  })
})

const v = (id: string, o: Partial<FilmVersion>): FilmVersion => ({
  id, filePath: `/f/${id}.mkv`, fileSize: null, duration: null, label: o.languages ?? id, languages: null, quality: null, height: 1080, audio: null, main: false, ...o,
})

describe('what is played when nothing is asked', () => {
  const vf = v('a', { audio: 'fr', languages: 'VF' }), vo = v('b', { audio: 'vo', languages: 'VOSTFR', height: 2160 }), multi = v('c', { audio: 'multi', languages: 'MULTi' })
  it('versions: the one chosen, else the sound wanted in the best picture', () => {
    expect(wantedVersions([vf, vo, multi], 'b', 'fr').map((x) => x.id)).toEqual(['b'])
    expect(wantedVersions([vf, vo, multi], null, null).map((x) => x.id)).toEqual(['c', 'a'])
    expect(wantedVersions([vf, vo, multi], 'gone', 'vo').map((x) => x.id)).toEqual(['b', 'c'])
    expect(wantedVersions([vo], null, 'fr').map((x) => x.id)).toEqual(['b'])
    expect(episodeVersion([vf, vo], 'VOSTFR', 'fr')!.id).toBe('b')
    expect(episodeVersion([vf, vo], 'VO', null)!.id).toBe('a')
  })

  const t = (index: number, lang: string | null, label = lang ?? `Piste ${index + 1}`, def = index === 0): AudioTrack => ({ index, lang, label, default: def, channels: 2 })
  it('sound: this title’s choice, else French or original, else the file’s', () => {
    const tracks = [t(0, 'en'), t(1, 'fr', 'Français'), t(2, 'fr', 'Français 2')]
    expect(pickAudio(tracks, null)).toBe(0)
    expect(pickAudio(tracks, 'fr')).toBe(1)
    expect(pickAudio(tracks, 'fr', 'Français 2')).toBe(2)
    expect(pickAudio([t(0, 'fr'), t(1, 'ja')], 'vo')).toBe(1)
    expect(pickAudio([t(0, 'en')], 'fr')).toBe(0)
  })

  const s = (id: string, lang: string | null, o: Partial<SubtitleTrack> = {}): SubtitleTrack => ({ id, lang, label: id, default: false, forced: false, ...o })
  it('subtitles: the choice, else French ones when the sound is not French', () => {
    const tracks = [s('en', 'en'), s('fr-forced', 'fr', { forced: true, default: true }), s('fr', 'fr')]
    expect(pickSubtitle(tracks, null, 'fr')).toBe('fr-forced')
    expect(pickSubtitle(tracks, null, 'ja')).toBe('fr')
    expect(pickSubtitle(tracks, { off: true }, 'ja')).toBeNull()
    expect(pickSubtitle(tracks, { lang: 'en', label: 'English' }, 'fr')).toBe('en')
    expect(pickSubtitle(tracks, null, null)).toBe('fr-forced')
    expect(pickSubtitle([s('en', 'en')], null, 'fr')).toBeNull()
  })

  const e = (id: string, season: number, episodeNumber: number) => ({ id, season, episodeNumber, title: null, filePath: `/s/${id}`, duration: null })
  const show = [e('s0', 0, 1), e('s0b', 0, 2), e('e1', 1, 1), e('e2', 1, 2), e('e3', 2, 1)]
  const row = (episodeId: string, progress: number, completed: boolean) => ({ episodeId, progress, duration: 1000, completed })
  it('episodes: the one in progress, else the one after the furthest watched', () => {
    expect(watchState(show, []).next!.episode.id).toBe('e1')
    expect(watchState(show, [row('e2', 400, false), row('e1', 990, true)]).next).toMatchObject({ episode: { id: 'e2' }, resume: true })
    expect(watchState(show, [row('e2', 990, true)]).next).toMatchObject({ episode: { id: 'e3' }, resume: false })
    expect(watchState(show, ['e1', 'e2', 'e3'].map((id) => row(id, 990, true))).next).toBeNull()
    expect(episodeAfter(show, 'e2')!.id).toBe('e3')
    expect(episodeAfter(show, 's0')!.id).toBe('s0b')
    // The last special is not followed by the first episode
    expect(episodeAfter(show, 's0b')).toBeNull()
    expect(episodeAfter(show, 'e3')).toBeNull()
  })

  it('seasons: the specials last, a long one in pieces', () => {
    expect(tabsOf(show).map((x) => x.label)).toEqual(['Saison 1', 'Saison 2', 'Spéciaux'])
    const long = Array.from({ length: 120 }, (_, i) => e(`x${i}`, 1, i + 1))
    expect(tabsOf(long).map((x) => [x.label, x.episodes.length])).toEqual([['Épisodes 1 à 50', 50], ['Épisodes 51 à 100', 50], ['Épisodes 101 à 120', 20]])
    expect(tabsOf([...long, e('y', 2, 1)]).map((x) => x.label)[0]).toBe('Saison 1 · 1 à 50')
  })

  it('« S1, É4 · Le sentier »', () => {
    expect(episodeTitle({ season: 1, episodeNumber: 4, title: 'Le sentier' })).toBe('S1, É4 · Le sentier')
    expect(episodeTitle({ season: 1, episodeNumber: 4, title: 'Épisode 4' })).toBe('S1, É4')
    expect(episodeTitle({ season: 0, episodeNumber: 2, title: null })).toBe('Spécial 2')
  })
})

describe('subtitles as moments', () => {
  it('no tags nor entities, one text at a time', () => {
    const vtt = `WEBVTT

STYLE
::cue { color: red }

1
00:00:01.000 --> 00:00:03.000 line:0
<i>Bonjour</i> &amp; <c.yellow>bienvenue</c>

00:00:02.000 --> 00:00:04.500
{\\an8}Panneau&nbsp;: sortie

01:00:00.000 --> 01:00:01.000
  Fin&#33;

00:00:09.000 --> 00:00:09.000
rien
`
    expect(cuesOf(vtt)).toEqual([
      [1, 2, 'Bonjour & bienvenue'], [2, 3, 'Bonjour & bienvenue\nPanneau : sortie'], [3, 4.5, 'Panneau : sortie'], [3600, 3601, 'Fin!'],
    ])
  })
  it('the same text twice is said once', () => {
    expect(cuesOf('WEBVTT\n\n00:01.000 --> 00:02.000\nOui\n\n00:02.000 --> 00:03.000\nOui\n\n00:02.500 --> 00:03.000\nOui')).toEqual([[1, 3, 'Oui']])
  })
})

describe('what an app asks', () => {
  const id = '6f1f0a55-3c8a-4b8b-9a55-0c5a4f0c1a11'
  it('is checked', () => {
    expect(readPlay({ id, position: 12.5, failed: ['direct', 'x'], choose: 's:f:Film.fr.srt', key: 'k' }))
      .toEqual({ id, episodeId: null, restart: false, position: 12.5, choose: 's:f:Film.fr.srt', version: null, key: 'k', failed: ['direct'] })
    for (const bad of [{}, { id: 'x' }, { id, episodeId: '../a' }, { id, choose: 's:f:../../etc/passwd' }, { id, choose: 'a:-1' }, { id, choose: 5 }]) {
      expect(() => readPlay(bad)).toThrow()
    }
    expect(readPlay({ id, position: -4 }).position).toBe(0)
    expect(readPlay({ id, position: 'abc' }).position).toBeNull()
  })
  it('pictures by their shape', () => {
    expect(shaped('/api/images/media/1/poster?v=a', 'poster')).toBe('/api/images/media/1/poster?v=a&shape=poster')
    expect(shaped('data:image/png;base64,AA', 'poster')).toBeNull()
    expect(shaped(null, 'poster')).toBeNull()
    expect(previewSize(16 / 9)).toEqual({ width: 352, height: 198 })
    expect(previewSize(2.4)).toEqual({ width: 352, height: 147 })
    expect(previewSize(9 / 16)).toEqual({ width: 111, height: 198 })
  })
})

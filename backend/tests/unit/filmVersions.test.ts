import { distinctLabels, languagesInName, languagesOf, pictureShown, qualityInName, qualityOf } from '../../src/services/filmVersions'
import type { ProbeResult } from '../../src/services/transcode'

const probe = (...langs: (string | undefined)[]): ProbeResult => ({
  format: {},
  streams: [{ index: 0, codec_type: 'video', width: 1920, height: 800 },
    ...langs.map((language, i) => ({ index: i + 1, codec_type: 'audio', tags: language ? { language } : undefined }))],
})

describe('film versions: what each file is', () => {
  it('quality from the picture (width first: 1920×800 is 1080p), else from the name', () => {
    expect(qualityOf(3840, 1600)).toBe('4K')
    expect(qualityOf(2560, 1072)).toBe('1440p')
    expect(qualityOf(1920, 800)).toBe('1080p')
    expect(qualityOf(1280, 534)).toBe('720p')
    expect(qualityOf(720, 576)).toBe('576p')
    expect(qualityOf(null, null)).toBeNull()
    expect(qualityInName('Film.2010.MULTi.2160p.WEB.mkv')).toBe('4K')
    expect(qualityInName('Film.2010.1440p.mkv')).toBe('1440p')
    expect(qualityInName('Film.2010.1080p.mkv')).toBe('1080p')
    expect(qualityInName('Film 2010.mkv')).toBeNull()
  })

  it('the picture it really shows: what movix.py replaces it by has to be finer (the cases of test_movix.py, test_its_grade)', () => {
    const shows = (width: number | null, height: number | null, mbits?: number, codec = 'h264') =>
      pictureShown({ width, height, codec, bandwidth: mbits && mbits * 1e6 })
    expect([[1920, 1080], [1920, 800], [1440, 1080], [1280, 720], [1280, 536], [864, 488], [640, 360], [3840, 1608], [2560, 1068]].map(([w, h]) => shows(w, h)))
      .toEqual(['1080p', '1080p', '1080p', '720p', '720p', '480p', '360p', '4K', '1440p'])
    expect(shows(null, null, 5)).toBeNull()
    expect([shows(1920, 804, 2.2), shows(3840, 1608, 5.7, 'hevc')]).toEqual(['1080p', '4K'])
    expect([shows(1920, 1080, 0.5), shows(1920, 1080, 0.5, 'hevc')]).toEqual(['480p', '720p'])
    expect([shows(1280, 720, 0.9), shows(1280, 720, 0.9, 'mpeg4')]).toEqual(['720p', '480p'])
  })

  it('languages from the sound tracks: French + another = MULTi, French = VF, other + French subtitles = VOSTFR', () => {
    expect(languagesOf(probe('fre', 'eng'), false, null, 'x.mkv')).toBe('MULTi')
    expect(languagesOf(probe('fra'), false, null, 'x.VOSTFR.mkv')).toBe('VF')
    expect(languagesOf(probe('eng'), true, null, 'x.mkv')).toBe('VOSTFR')
    expect(languagesOf(probe('jpn'), false, null, 'x.mkv')).toBe('VO')
  })

  it('VOSTA (movix: original sound, English subtitles): said by the download or its folder, never guessed', () => {
    expect(languagesOf(probe('hin'), false, 'VOSTA', 'Film (2022).mp4')).toBe('VOSTA')
    expect(languagesOf(probe('hin'), false, null, 'VOSTA/Film_2022.mp4')).toBe('VOSTA')
    expect(languagesOf(probe(undefined), false, 'VOSTA', 'x.mp4')).toBe('VOSTA')
    expect(languagesInName('Film (2022) - VOSTA.mp4')).toBe('VOSTA')
    // French subtitles or the French sound joined it since
    expect(languagesOf(probe('hin'), true, 'VOSTA', 'Film (2022).mp4')).toBe('VOSTFR')
    expect(languagesOf(probe('hin', 'fre'), false, 'VOSTA', 'Film (2022).mp4')).toBe('MULTi')
  })

  it('no language in the file: the download’s hint, else the name and its folder', () => {
    expect(languagesOf(probe(undefined), false, 'VOSTFR', 'x.mkv')).toBe('VOSTFR')
    expect(languagesOf(probe(undefined, undefined), false, 'VF', 'x.mkv')).toBe('MULTi')
    expect(languagesOf(probe('und'), false, null, 'VOSTFR/Film_2010.mp4')).toBe('VOSTFR')
    expect(languagesOf(null, false, null, 'Film.2010.TRUEFRENCH.1080p.mkv')).toBe('VF')
    expect(languagesOf(null, false, null, 'Film.2010.MULTi.VFF.1080p.mkv')).toBe('MULTi')
    expect(languagesOf(null, false, null, 'Film (2010).mkv')).toBeNull()
    expect(languagesInName('Film (2010) - VOSTFR.mkv')).toBe('VOSTFR')
    // (a word inside a title is not a language)
    expect(languagesInName('Vostok.Multiplex.mkv')).toBeNull()
  })

  it('labels told apart, and never empty', () => {
    const v = [{ label: 'VF · 1080p' }, { label: 'VF · 1080p' }, { label: '' }, { label: 'VOSTFR' }]
    distinctLabels(v)
    expect(v.map((x) => x.label)).toEqual(['VF · 1080p (1)', 'VF · 1080p (2)', 'Version 3', 'VOSTFR'])
  })
})

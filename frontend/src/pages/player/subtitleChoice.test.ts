import { beforeEach, describe, expect, it } from 'vitest'
import type { AudioTrack, SubtitleTrack } from '@/services/playbackService'
import {
  browserPick, channelsLabel, folderOf, pickAudio, pickTrack, readAudioPref, readPref, saveAudioPref, savePref, variantOf,
} from './subtitleChoice'

const t = (id: string, lang: string | null, extra: Partial<SubtitleTrack> = {}): SubtitleTrack =>
  ({ id, label: lang === 'fr' ? 'Français' : lang === 'en' ? 'Anglais' : 'Sous-titres', lang, default: false, forced: false, ...extra })

describe('pickTrack', () => {
  it('shows nothing by itself, unless the file asks for it', () => {
    expect(pickTrack([t('f:a.fr.srt', 'fr'), t('e:2', 'en')], null)).toBeNull()
    expect(pickTrack([t('e:2', 'en'), t('f:a.fr.default.srt', 'fr', { default: true })], null)).toBe('f:a.fr.default.srt')
    // A full track asked for wins over forced ones
    expect(pickTrack([t('e:3', 'fr', { default: true, forced: true }), t('e:4', 'fr', { default: true })], null)).toBe('e:4')
    expect(pickTrack([t('e:3', 'fr', { default: true, forced: true })], null)).toBe('e:3')
  })

  it('follows the choice made in the same folder', () => {
    const tracks = [t('f:a.fr.default.srt', 'fr', { default: true }), t('f:a.en.srt', 'en')]
    expect(pickTrack(tracks, { off: true })).toBeNull()
    expect(pickTrack(tracks, { lang: 'en', label: 'Anglais' })).toBe('f:a.en.srt')
    // Language not there: what the file asks for
    expect(pickTrack(tracks, { lang: 'es', label: 'Espagnol' })).toBe('f:a.fr.default.srt')
    // Same language, full subtitles rather than forced ones
    expect(pickTrack([t('e:3', 'fr', { forced: true, label: 'Français (forcés)' }), t('e:4', 'fr')], { lang: 'fr', label: 'Français 2' })).toBe('e:4')
  })
})

describe('pickTrack with a film in French and in its original sound', () => {
  const vostfr = [t('f:a.fr.srt', 'fr'), t('f:a.fr.forced.srt', 'fr', { forced: true, label: 'Français (forcés)' })]
  it('French sound: only the forced subtitles', () => {
    expect(pickTrack(vostfr, null, 'fr')).toBe('f:a.fr.forced.srt')
    expect(pickTrack([t('f:a.fr.default.srt', 'fr', { default: true })], null, 'fr')).toBeNull()
  })
  it('original sound: French subtitles', () => {
    expect(pickTrack(vostfr, null, 'en')).toBe('f:a.fr.srt')
    expect(pickTrack([t('e:3', 'en'), t('e:4', 'fr', { default: true })], null, 'en')).toBe('e:4')
    expect(pickTrack([t('e:3', 'en')], null, 'en')).toBeNull()
  })
  it('a choice made for that sound wins', () => {
    expect(pickTrack(vostfr, { off: true }, 'en')).toBeNull()
    expect(pickTrack(vostfr, { lang: 'fr', label: 'Français' }, 'fr')).toBe('f:a.fr.srt')
  })
})

const a = (index: number, lang: string | null, extra: Partial<AudioTrack> = {}): AudioTrack =>
  ({ index, label: lang ?? `Piste ${index + 1}`, lang, default: false, channels: 6, ...extra })

describe('pickAudio', () => {
  const multi = [a(0, 'fr', { default: true }), a(1, 'en')]
  it('plays the file\'s own track until a sound was chosen', () => {
    expect(pickAudio(multi, null)).toBe(0)
    expect(pickAudio([a(0, 'en'), a(1, 'fr', { default: true })], null)).toBe(1)
    expect(pickAudio([a(0, 'fr', { default: true })], 'vo')).toBe(0)
  })
  it('then the sound chosen last: French or original', () => {
    expect(pickAudio(multi, 'vo')).toBe(1)
    expect(pickAudio(multi, 'fr')).toBe(0)
    expect(pickAudio([a(0, 'fr', { default: true }), a(1, null)], 'vo')).toBe(1)
    expect(pickAudio([a(0, 'en', { default: true }), a(1, 'ja')], 'fr')).toBe(0)
  })
  it('names the sound', () => {
    expect(variantOf(multi[0])).toBe('fr')
    expect(variantOf(multi[1])).toBe('vo')
    expect([1, 2, 6, 8, 3, null].map(channelsLabel)).toEqual(['Mono', 'Stéréo', '5.1', '7.1', '3 canaux', undefined])
  })
})

describe('preference', () => {
  beforeEach(() => localStorage.clear())

  it('is kept per folder', () => {
    savePref('/media/series/Show/Season 01/Show S01E01.mp4', t('f:x', 'fr'))
    expect(readPref('/media/series/Show/Season 01/Show S01E02.mp4')).toEqual({ lang: 'fr', label: 'Français' })
    expect(readPref('/media/series/Show/Season 02/Show S02E01.mp4')).toBeNull()
    savePref('/media/series/Show/Season 01/Show S01E02.mp4', null)
    expect(readPref('/media/series/Show/Season 01/Show S01E03.mp4')).toEqual({ off: true })
    expect(folderOf('/a/b.mp4')).toBe('/a')
  })

  it('is kept per sound for a film in French and in its original sound', () => {
    const film = '/media/films/Heat (1995) [tmdbid-949]/Heat (1995).mp4'
    savePref(film, null, 'fr')
    savePref(film, t('f:x', 'fr'), 'vo')
    expect(readPref(film, 'fr')).toEqual({ off: true })
    expect(readPref(film, 'vo')).toEqual({ lang: 'fr', label: 'Français' })
    expect(readPref(film)).toBeNull()
  })

  it('remembers the sound chosen, for every film', () => {
    expect(readAudioPref()).toBeNull()
    saveAudioPref('vo')
    expect(readAudioPref()).toBe('vo')
  })
})

describe('browserPick', () => {
  it('outside the browser’s own player, a track the browser turned on is not the viewer’s choice', () => {
    // Chromium turns « Anglais » on next to the « Français » the player chose
    expect(browserPick(['en', 'fr'], 'fr', false)).toBeUndefined()
    expect(browserPick(['en'], 'fr', false)).toBeUndefined()
    expect(browserPick(['en'], null, false)).toBeUndefined()
  })

  it('in the iPhone’s full screen, the track chosen in its menu', () => {
    expect(browserPick(['en'], 'fr', true)).toBe('en')
    expect(browserPick([], 'fr', true)).toBeNull()
    expect(browserPick(['en'], null, true)).toBe('en')
  })

  it('the player’s track still shown: it stays', () => {
    expect(browserPick(['fr'], 'fr', true)).toBeUndefined()
    expect(browserPick(['en', 'fr'], 'fr', true)).toBeUndefined()
    expect(browserPick([], null, true)).toBeUndefined()
  })
})

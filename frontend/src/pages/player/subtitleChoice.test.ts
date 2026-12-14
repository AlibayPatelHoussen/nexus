import { beforeEach, describe, expect, it } from 'vitest'
import type { SubtitleTrack } from '@/services/playbackService'
import { folderOf, pickTrack, readPref, savePref } from './subtitleChoice'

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
})

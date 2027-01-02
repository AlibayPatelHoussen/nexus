import { describe, expect, it } from 'vitest'
import type { LibraryFile } from '@/services/downloadsService'
import { chapterInLibrary, chapterIndex, episodeItems, filmChoice, filmLang, inLibrary, libraryIndex, libraryLangs, nextSeason, seasonNumberOf, seasonPlans } from './library'

const eps = [
  { season: 1, episode: 1, langs: ['VF'] },
  { season: 1, episode: 2, langs: ['VF', 'VOSTFR'] },
  { season: 1, episode: 3, langs: [] },
]

describe('episodes already in the library', () => {
  const index = libraryIndex(eps)

  it('counts in their own language, both for MULTi, every one when unknown', () => {
    expect(inLibrary(index, 1, 1, 'VF')).toBe(true)
    expect(inLibrary(index, 1, 1, 'VOSTFR')).toBe(false)
    expect(inLibrary(index, 1, 2, 'VOSTFR')).toBe(true)
    expect(inLibrary(index, 1, 3, 'VOSTFR')).toBe(true)
    expect(inLibrary(index, 1, 4, 'VF')).toBe(false)
    expect(inLibrary(index, 2, 1, 'VF')).toBe(false)
  })

  it('any language when none is asked (torrents), nothing without a library or a season', () => {
    expect(inLibrary(index, 1, 1)).toBe(true)
    expect(inLibrary(null, 1, 1, 'VF')).toBe(false)
    expect(inLibrary(index, null, 1, 'VF')).toBe(false)
    expect(libraryIndex([])).toBeNull()
  })

  it('tells the languages it has', () => {
    expect(libraryLangs(index, 1, 2)).toBe('VF, VOSTFR')
    expect(libraryLangs(index, 1, 3)).toBe('')
    expect(libraryLangs(index, 1, 9)).toBeNull()
  })
})

describe('the episodes to choose, and « Toutes les saisons »', () => {
  const index = libraryIndex(eps)
  const ep = (n: number, over = {}) => ({ n, label: `E${n}`, downloaded: [] as string[], available: true, langs: ['VF', 'VOSTFR'], ...over })
  const one = { id: 1, label: 'Saison 1', more: { VF: '4K' }, episodes: [ep(1), ep(4, { downloaded: ['VF'] }), ep(5), ep(6, { langs: ['VOSTFR'] }), ep(7, { available: false, langs: null, air_date: '2999-01-12' })] }
  const two = { id: 2, label: 'Saison 2', episodes: [ep(1, { available: false })] }

  it('there: for the site’s script or the library; not to be had: not out yet, another language', () => {
    expect(episodeItems(one, 'VF', index).map((i) => [i.n, i.done, i.off])).toEqual([
      [1, true, undefined], [4, true, undefined], [5, false, undefined],
      [6, false, 'pas disponible en VF (seulement VOSTFR)'], [7, false, 'pas encore disponible (sortie le 12 janvier 2999)']])
    expect(episodeItems(undefined, 'VF', index)).toEqual([])
  })

  it('what each season has, what is missing; a season with nothing to get is left out', () => {
    expect(seasonPlans([one, two], 'VF', index)).toEqual([{ id: '1', label: 'Saison 1', all: [1, 4, 5], missing: [5], more: '4K' }])
    expect(seasonPlans([one], 'VOSTFR', null)).toEqual([{ id: '1', label: 'Saison 1', all: [1, 4, 5, 6], missing: [1, 4, 5, 6], more: null }])
  })
})

describe('« Remplacer » a film', () => {
  const file = (id: string, langs: string[], shows: string | null, replaceable = true): LibraryFile => ({ id, label: id, langs, shows, size: 1, replaceable })
  const what = (files: LibraryFile[], lang: string, picture = '1080p') => {
    const c = filmChoice(files, lang, picture)
    return [c.file?.id ?? null, c.action, c.blocked]
  }

  it('its file in the language, when what is asked is finer (a picture not known always gives way)', () => {
    const files = [file('vf', ['VF'], '720p'), file('vostfr', ['VOSTFR'], '1080p')]
    expect(what(files, 'VF')).toEqual(['vf', 'replace', null])
    expect(what(files, 'VOSTFR')).toEqual(['vostfr', 'replace', 'as-good'])
    expect(what(files, 'VOSTFR', '4K')).toEqual(['vostfr', 'replace', null])
    expect(what([file('x', [], null)], 'VOSTFR')).toEqual(['x', 'replace', null])
    expect(what([file('x', ['VF'], '4K')], 'VF', '4K')).toEqual(['x', 'replace', 'as-good'])
  })

  it('not there in it: it joins the film; an original sound without subtitles gives way, or gets them', () => {
    expect(what([file('vf', ['VF'], '360p')], 'VOSTFR')).toEqual([null, 'add', null])
    expect(what([file('vo', ['VO'], '720p')], 'VOSTFR')).toEqual(['vo', 'replace', null])
    expect(what([file('multi', ['VF', 'VO'], '1080p')], 'VOSTFR')).toEqual([null, 'add', null])
  })

  it('a « user » account: its own version rather than another’s, else it is told', () => {
    const files = [file('theirs', ['VF'], '480p', false), file('mine', ['VF'], '480p')]
    expect(what(files, 'VF')).toEqual(['mine', 'replace', null])
    expect(what(files.slice(0, 1), 'VF')).toEqual(['theirs', 'replace', 'foreign'])
  })

  it('opens on the film’s own language, when the site has it', () => {
    const both = ['VF', 'VOSTFR']
    expect([['VF'], ['VOSTFR'], ['VO'], ['VF', 'VOSTFR'], [], ['VOSTA']].map((langs) => filmLang(file('x', langs, null), both)))
      .toEqual(['VF', 'VOSTFR', 'VOSTFR', 'VF', 'VF', 'VF'])
    expect([filmLang(file('x', ['VF'], null), ['VOSTFR']), filmLang(undefined, both), filmLang(undefined, [])]).toEqual(['VOSTFR', 'VF', ''])
  })
})

describe('chapters already in the library', () => {
  const index = chapterIndex([
    { n: 1, versions: ['VF'] },
    { n: 2, versions: ['VF Noir et blanc'] },
    { n: 3, versions: [] },
    { n: 10.5, versions: ['VF', 'VOSTFR'] },
  ])

  it('a site with one « VF »: any edition in French counts, from any site', () => {
    const has = (n: number) => chapterInLibrary(index, n, 'VF', ['VF'])
    expect([1, 2, 3, 10.5, 4].map(has)).toEqual([true, true, true, true, false])
  })

  it('a site with several editions (colour, black & white): the same one only', () => {
    const langs = ['VF', 'VFNB']
    expect([1, 2, 3].map((n) => chapterInLibrary(index, n, 'VF', langs))).toEqual([true, false, true])
    expect([1, 2, 3].map((n) => chapterInLibrary(index, n, 'VFNB', langs))).toEqual([false, true, true])
  })

  it('another language is not there; nothing without a library', () => {
    expect(chapterInLibrary(index, 1, 'VOSTFR', ['VF', 'VOSTFR'])).toBe(false)
    expect(chapterInLibrary(index, 10.5, 'VOSTFR', ['VF', 'VOSTFR'])).toBe(true)
    expect(chapterInLibrary(null, 1, 'VF', ['VF'])).toBe(false)
    expect(chapterIndex([])).toBeNull()
    expect(chapterIndex(undefined)).toBeNull()
  })
})

describe('season numbers of the sites', () => {
  it('reads movix numbers and anime-sama « saisonN », not films / OAV', () => {
    expect(seasonNumberOf(2)).toBe(2)
    expect(seasonNumberOf('3')).toBe(3)
    expect(seasonNumberOf('saison2')).toBe(2)
    expect(seasonNumberOf('film')).toBeNull()
    expect(seasonNumberOf('oav')).toBeNull()
    expect(seasonNumberOf('saison1hs')).toBeNull()
  })
})

describe('the season to open on', () => {
  const seasons = [{ number: 1, episodes: [1, 2, 3, 4] }, { number: 2, episodes: [1, 2] }, { number: 3, episodes: [] }]

  it('the one with the episode after the furthest one in the library', () => {
    expect(nextSeason(eps, seasons)).toBe(1)                                         // S1E4 comes next
    expect(nextSeason([...eps, { season: 1, episode: 4, langs: [] }], seasons)).toBe(2)
    expect(nextSeason([{ season: 2, episode: 2, langs: [] }], seasons)).toBe(3)      // a season with packs only
  })

  it('none without a library, or when it has everything', () => {
    expect(nextSeason([], seasons)).toBeNull()
    expect(nextSeason(undefined, seasons)).toBeNull()
    expect(nextSeason([{ season: 3, episode: 10, langs: [] }], seasons)).toBeNull()
  })
})

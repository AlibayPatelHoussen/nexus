import { describe, expect, it } from 'vitest'
import { chapterInLibrary, chapterIndex, inLibrary, libraryIndex, libraryLangs, nextSeason, seasonNumberOf } from './library'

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

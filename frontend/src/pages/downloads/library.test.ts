import { describe, expect, it } from 'vitest'
import { inLibrary, libraryIndex, libraryLangs, nextSeason, seasonNumberOf } from './library'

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

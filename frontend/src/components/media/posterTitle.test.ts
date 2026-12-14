import { describe, expect, it } from 'vitest'
import { posterHasTitle } from './posterTitle'

describe('posterHasTitle', () => {
  it('Coexister (2017): its posters carry the title', () => {
    expect(posterHasTitle({ type: 'film', tmdbId: 432618 })).toBe(true)
  })

  it('any other title, or the same id as a series: no', () => {
    expect(posterHasTitle({ type: 'film', tmdbId: 27205 })).toBe(false)
    expect(posterHasTitle({ type: 'serie', tmdbId: 432618 })).toBe(false)
    expect(posterHasTitle({ type: 'film', tmdbId: null })).toBe(false)
  })
})

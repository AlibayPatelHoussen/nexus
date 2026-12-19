import { describe, expect, it } from 'vitest'
import { chaptersCount, mangaPills } from './mangaKind'

describe('mangaPills', () => {
  it('names where a title comes from and how it reads', () => {
    expect(mangaPills({ type: 'manga', origin: 'manhwa', webtoon: true })).toEqual(['Manhwa', 'Webtoon'])
    expect(mangaPills({ type: 'manga', origin: 'manhua', webtoon: false })).toEqual(['Manhua'])
    expect(mangaPills({ type: 'manga', origin: 'manga', webtoon: true })).toEqual(['Manga', 'Webtoon'])
    expect(mangaPills({ type: 'manga', origin: 'manga', webtoon: false })).toEqual(['Manga'])
    expect(mangaPills({ type: 'manga', origin: 'comics', webtoon: false })).toEqual(['Comics'])
  })

  it('nothing for an unknown origin, or another kind of title', () => {
    expect(mangaPills({ type: 'manga', origin: null })).toEqual([])
    expect(mangaPills({ type: 'film', origin: 'manhwa', webtoon: true })).toEqual([])
  })
})

describe('chaptersCount', () => {
  it('a comic counts its albums or its issues, a manga its chapters', () => {
    expect(chaptersCount([{ title: 'Tome 1' }, { title: 'Tome 2' }])).toBe('2 tomes')
    expect(chaptersCount([{ title: 'Numéro 7' }])).toBe('1 numéro')
    expect(chaptersCount([{ title: null }, { title: null }, { title: null }])).toBe('3 chapitres')
    expect(chaptersCount([{ title: 'Tome 1' }, { title: 'One-shot' }])).toBe('2 chapitres')
    expect(chaptersCount([], 0)).toBe('0 chapitre')
  })
})

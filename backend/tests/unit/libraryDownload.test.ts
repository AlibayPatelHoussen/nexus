import { folderTitle, namesOf, pickResult, sameName } from '../../src/services/libraryDownload'

/** « Télécharger » on a library title: which card of a site is that title. */
describe('library title on a download site', () => {
  it('reads the name its folder gives', () => {
    expect(folderTitle('/media/series/Breaking Bad (2008) [tmdbid-1396]')).toBe('Breaking Bad')
    expect(folderTitle('/media/series/Breaking_Bad')).toBe('Breaking Bad')
    expect(folderTitle('/media/series/Breaking.Bad.S01.MULTi.1080p.WEB')).toBe('Breaking Bad')
    expect(folderTitle('/media/animes/One_Piece')).toBe('One Piece')
  })

  it('looks it up by its title, its original title, its folder’s name — each once', () => {
    expect(namesOf({ title: 'Série 48727', original_title: null, file_path: '/media/series/Breaking Bad' })).toEqual(['Série 48727', 'Breaking Bad'])
    expect(namesOf({ title: 'Arcane', original_title: 'Arcane', file_path: '/media/series/Arcane (2021) [tmdbid-94605]' })).toEqual(['Arcane'])
  })

  it('same name: equal once accents / punctuation / spaces are ignored, else one is the other plus words', () => {
    expect(sameName('Frieren : Beyond Journey’s End', 'Frieren.Beyond.Journeys.End')).toBe(2)
    expect(sameName('L’Attaque des Titans', 'L\'Attaque des Titans')).toBe(2)
    expect(sameName('Arcane', 'Arcane : League of Legends')).toBe(1)
    expect(sameName('Arcane', 'Arcanes')).toBe(0)
  })

  it('the same TMDB id wins, then the exact name, its kind, its year', () => {
    const media = { names: ['Arcane'], year: 2021, tmdb_id: 94605, kind: 'serie' as const }
    const cards = [
      { type: 'result', id: 'a', kind: 'serie', title: 'Arcane' , year: 2019 },
      { type: 'result', id: 'b', kind: 'serie', title: 'Arcane : League of Legends', tmdb_id: 94605 },
      { type: 'result', id: 'c', kind: 'anime', title: 'Arcane', year: 2021 },
    ]
    expect(pickResult(cards, media)?.id).toBe('b')
    expect(pickResult(cards, { ...media, tmdb_id: null })?.id).toBe('a')                      // same kind first
    expect(pickResult(cards, { ...media, tmdb_id: null, kind: 'anime' })?.id).toBe('c')
    expect(pickResult([{ type: 'result', id: 'd', kind: 'serie', title: 'Arcanes' }], media)).toBeNull()
  })
})

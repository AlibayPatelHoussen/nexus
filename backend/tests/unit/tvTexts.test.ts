import { topTen } from '../../src/services/tv/pages'
import { categoryName, channelLine, countryName, factsText, leftText, lengthText, plural, ratingText, shortText } from '../../src/services/tv/texts'

/** The words of the televisions' app. */
describe('texts of the television', () => {
  it('lengths', () => {
    expect([46 * 60, 112 * 60, 7200, 30, 0, null].map(lengthText)).toEqual(['46 min', '1 h 52', '2 h', '30 s', null, null])
    expect(leftText(600, 2040)).toBe('24 min restantes')
    expect(leftText(0, 66 * 60)).toBe('1 h 06 restante')
    expect(leftText(0, 126 * 60)).toBe('2 h 06 restantes')
    expect(leftText(100, 130)).toBe('1 min restante')
    expect(leftText(100, null)).toBeNull()
  })
  it('facts', () => {
    expect(factsText({ type: 'film', year: 2023, genres: ['Thriller', 'Drame'], duration: 6720 })).toBe('Film · 2023 · Thriller · 1 h 52')
    expect(factsText({ type: 'serie', year: 2025, genres: ['Drame'], seasons: 2 })).toBe('Série · 2025 · Drame · 2 saisons')
    expect(factsText({ type: 'anime', genres: null, seasons: 1 })).toBe('Anime · 1 saison')
    expect(factsText({ type: 'youtube', channel: 'Arte', duration: 720 })).toBe('Arte · 12 min')
    expect(factsText({ type: 'youtube' })).toBe('YouTube')
    expect(ratingText(8.1)).toBe('8,1')
    expect(ratingText(0)).toBeNull()
    expect(plural(1234, 'chaîne')).toBe(`${(1234).toLocaleString('fr-FR')} chaînes`)
  })
  it('a synopsis is cut after a word', () => {
    const long = shortText('mot '.repeat(200))
    expect(long.length).toBeLessThanOrEqual(261)
    expect(long.endsWith('mot…')).toBe(true)
    expect(shortText('Court.')).toBe('Court.')
    expect(shortText(null)).toBe('')
  })
  it('channels', () => {
    expect(channelLine({ country: 'FR', categories: ['documentary', 'news'] })).toBe('FR · Documentaires')
    expect(channelLine({ country: null, categories: [] })).toBe('')
    expect([countryName('FR'), countryName('UK'), countryName('ZZ', 'Ailleurs')]).toEqual(['France', 'Royaume-Uni', expect.any(String)])
    expect(categoryName('xyz', 'Autre')).toBe('Autre')
  })
  it('« Top 10 »: a 9 given by a few people is not the best', () => {
    const r = (title: string, imdb_rating: string | null, imdb_votes: number | null, rating: string | null = null) => ({ title, imdb_rating, imdb_votes, rating }) as Parameters<typeof topTen>[0][number]
    expect(topTen([r('a', '9.4', 40), r('b', '8.6', 900_000), r('c', '8.0', 300_000), r('d', null, null)]).map((x) => x.title)).toEqual(['b', 'c', 'a'])
    expect(topTen([r('a', null, null, '6'), r('b', null, null, '8'), r('c', '9', 10)]).map((x) => x.title)).toEqual(['b', 'a'])
  })
})

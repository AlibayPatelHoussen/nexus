import { genresFr, plainText } from '../../src/services/comicsInfo'
import { hyphenate, infoOf, isbn10, isbn13, isbnLookups, pickSeries } from '../../src/services/gcd'

describe('ISBNs: the GCD keeps the barcode (EAN-13) and the ISBN as printed', () => {
  it('hyphenates the French groups by their registrant ranges', () => {
    expect(hyphenate('9782365774972')).toBe('978-2-36577-497-2')     // Urban Comics
    expect(hyphenate('9782840550631')).toBe('978-2-84055-063-1')     // Delcourt (1990s)
    expect(hyphenate('9782756012345')).toBe('978-2-7560-1234-5')
    expect(hyphenate('9782205012345')).toBe('978-2-205-01234-5')     // Dargaud
    expect(hyphenate('9791026821564')).toBe('979-10-268-2156-4')     // Urban Comics, 979-10
    expect(hyphenate('9780306406157')).toBeNull()                    // not a French group
    expect(hyphenate('97823657')).toBeNull()
  })

  it('gives the ISBN-10 older albums carry', () => {
    expect(isbn10('9782840550631')).toBe('2840550636')
    expect(isbn10('9780306406157')).toBe('0306406152')
    expect(isbn10('9791026821564')).toBeNull()
  })

  it('and the ISBN-13 of an ISBN-10', () => {
    expect(isbn13('2840550636')).toBe('9782840550631')
    expect(isbn13('080442957X')).toBe('9780804429573')
    expect(isbn13('9791026821564')).toBe('9791026821564')
    expect(isbn13('abc')).toBeNull()
  })

  it('asks the barcode first, then the ISBN hyphenated as it should be, then the ISBN-10', () => {
    expect(isbnLookups('9782840550631')).toEqual([{ barcode: '9782840550631' }, { isbn: '978-2-84055-063-1' }, { isbn: '2-84055-063-6' }])
    expect(isbnLookups('9791026821564')).toEqual([{ barcode: '9791026821564' }, { isbn: '979-10-268-2156-4' }])
    expect(isbnLookups('9780306406157')).toEqual([{ barcode: '9780306406157' }])
    expect(isbnLookups('2840550636')[0]).toEqual({ barcode: '9782840550631' })
    expect(isbnLookups('')).toEqual([])
  })
})

describe('GCD answers', () => {
  it('an issue: every story genre once, the first comic story synopsis', () => {
    expect(infoOf({ id: 1, stories: [
      { type: { name: 'cover' }, genre: 'superhero', synopsis: 'The cover.' },
      { type: { name: 'comic story' }, genre: 'superhero; science fiction', synopsis: '' },
      { type: { name: 'comic story' }, genre: 'Crime', synopsis: ' Batman meets… ' },
    ] })).toEqual({ genres: ['superhero', 'science fiction', 'crime'], synopsis: 'Batman meets…' })
    expect(infoOf({ id: 2 })).toEqual({ genres: [], synopsis: null })
  })

  it('a series of the same name only; its year, then the most issues, decide', () => {
    const hits = [
      { id: 1, name: 'Absolute Flash Annual', year_began: 2025, issue_count: 1 },
      { id: 2, name: 'Absolute Flash', year_began: 2025, issue_count: 12 },
      { id: 3, name: 'The Absolute Flash', year_began: 1990, issue_count: 40 },
    ]
    expect(pickSeries(hits, 'Absolute Flash', 2025)?.id).toBe(2)
    expect(pickSeries(hits, 'Absolute Flash', null)?.id).toBe(3)
    expect(pickSeries(hits, 'Flash', 2025)).toBeNull()
  })
})

describe('genres and synopses in French', () => {
  it('Google Books categories and GCD genres', () => {
    expect(genresFr(['Comics & Graphic Novels / Superheroes', 'Comics & Graphic Novels / General'])).toEqual(['Super-héros'])
    expect(genresFr(['superhero', 'science fiction', 'humor', 'superhero'])).toEqual(['Super-héros', 'Science-fiction', 'Humour'])
    expect(genresFr(['Comics & Graphic Novels'])).toEqual([])
  })

  it('a synopsis without its markup, paragraphs kept', () => {
    expect(plainText('<p>Les cousins <b>Bone</b>&nbsp;sont chassés…</p><p>Une aventure.</p>')).toBe('Les cousins Bone sont chassés…\n\nUne aventure.')
    expect(plainText('  ')).toBeNull()
    expect(plainText(null)).toBeNull()
  })
})

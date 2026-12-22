import { pickManga, scoreMangaTitle, type MangaDexResult, mangaKind } from '../../src/services/scanner'

const manga = (id: string, title: Record<string, string>, altTitles: Record<string, string>[] = []): MangaDexResult =>
  ({ id, attributes: { title, altTitles } })

// Order of a MangaDex answer where the spin-offs come first
const onePiece = [
  manga('ace',   { en: 'One Piece: Ace’s Story—The Manga' }),
  manga('party', { en: 'One Piece Party' }),
  manga('main',  { en: 'One Piece' }, [{ ja: 'ワンピース' }, { fr: 'One Piece' }]),
  manga('color', { en: 'One Piece (Official Colored)' }),
]

describe('MangaDex matching', () => {
  it('picks the series itself, not a spin-off that starts the same way', () => {
    expect(pickManga('One Piece', onePiece)?.id).toBe('main')
  })

  it('finds the series through its alternative titles', () => {
    const res = [manga('ace', { en: 'One Piece: Ace’s Story—The Manga' }), manga('main', { 'ja-ro': 'Wan Pīsu' }, [{ en: 'One Piece' }])]
    expect(pickManga('One Piece', res)?.id).toBe('main')
  })

  it('ignores punctuation, accents and case', () => {
    expect(scoreMangaTitle('one piece aces story the manga', onePiece[0])).toBe(100)
    expect(scoreMangaTitle('Pokémon', manga('p', { en: 'pokemon' }))).toBe(100)
  })

  it('still picks the spin-off when that is the folder', () => {
    expect(pickManga('One Piece - Ace’s Story', onePiece)?.id).toBe('ace')
  })

  it('picks other entries of the franchise when they are the folder', () => {
    expect(pickManga('One Piece Party', onePiece)?.id).toBe('party')
    expect(pickManga('One Piece (Official Colored)', onePiece)?.id).toBe('color')
  })

  it('manga, manhwa or manhua from what the catalogues say; a webtoon is a long strip', () => {
    const md = (originalLanguage?: string, ...tags: string[]) => ({ attributes: { originalLanguage, tags: tags.map((en) => ({ attributes: { name: { en } } })) } })
    expect(mangaKind(md('ko', 'Action', 'Long Strip'))).toEqual({ origin: 'manhwa', webtoon: true })      // Solo Leveling, Tower of God
    expect(mangaKind(md('ja', 'Action'))).toEqual({ origin: 'manga', webtoon: false })
    expect(mangaKind(md('zh-hk', 'Web Comic'))).toEqual({ origin: 'manhua', webtoon: true })
    expect(mangaKind(md('fr'))).toEqual({ origin: 'manga', webtoon: false })
    // MangaDex does not say (or does not answer): AniList's country of origin
    expect(mangaKind(md(), { countryOfOrigin: 'KR' })).toEqual({ origin: 'manhwa', webtoon: false })
    expect(mangaKind(null, { countryOfOrigin: 'CN' })).toEqual({ origin: 'manhua', webtoon: false })
    expect(mangaKind(null, null)).toEqual({ origin: null, webtoon: false })
    // MangaDex wins when both speak
    expect(mangaKind(md('ko'), { countryOfOrigin: 'JP' }).origin).toBe('manhwa')
  })

  // « Boruto » (anime-sama's name for Boruto: Naruto Next Generations, 80 chapters downloaded)
  const md = (id: string, title: Record<string, string>, extra: { alt?: Record<string, string>[]; tags?: string[]; last?: string | null } = {}): MangaDexResult =>
    ({ id, attributes: { title, altTitles: extra.alt ?? [], lastChapter: extra.last ?? null, tags: (extra.tags ?? []).map((en) => ({ attributes: { name: { en } } })) } })
  const boruto = [
    md('kawaki', { en: 'Kawaki’s Childhood (Fan colored)' }, { alt: [{ en: 'Boruto' }], tags: ['Oneshot', 'Fan Colored'], last: '1' }),
    md('tbv', { en: 'Boruto: Two Blue Vortex' }, { alt: [{ ja: 'BORUTO-ボルト- -TWO BLUE VORTEX-' }] }),
    md('nng-color', { en: 'Boruto: Naruto Next Generations (Fan Colored)' }, { tags: ['Fan Colored'], last: '80' }),
    md('nng', { en: 'Boruto: Naruto Next Generations' }, { alt: [{ ja: 'BORUTO-ボルト- -NARUTO NEXT GENERATIONS-' }], last: '80' }),
  ]

  it('« Boruto »: never a fan-coloured one-shot because its other name is « Boruto »; the folder’s 80 chapters pick the series', () => {
    expect(pickManga('Boruto', boruto, 80)?.id).toBe('nng')
  })

  it('derived works (fan colored, doujinshi, one-shot, anthology) only when the folder asks for them', () => {
    expect(pickManga('Kawaki’s Childhood (Fan colored)', boruto, 1)?.id).toBe('kawaki')
    expect(pickManga('Boruto Naruto Next Generations (Fan Colored)', boruto, 80)?.id).toBe('nng-color')
    expect(pickManga('Boruto Naruto Next Generations', boruto, 80)?.id).toBe('nng')
  })

  it('a finished work with fewer chapters than the folder cannot be it', () => {
    const res = [md('short', { en: 'Boruto: Saga' }, { last: '12' }), md('long', { en: 'Boruto: Naruto Next Generations' })]
    expect(pickManga('Boruto', res, 80)?.id).toBe('long')
  })

  it('near ties go to MangaDex’s relevance order (no chapter to tell them apart)', () => {
    const [, tbv, , nng] = boruto
    expect(pickManga('Boruto', [nng, tbv])?.id).toBe('nng')
    expect(pickManga('Boruto', [tbv, nng])?.id).toBe('tbv')
  })

  // What MangaDex really answers for « Boruto » (the owner's sheet): the one-shot first, no last chapter
  const real = [
    md('kawaki', { en: 'Kawaki’s Childhood (Fan colored)' }, { alt: [{ en: 'Boruto' }], tags: ['Oneshot', 'Fan Colored'] }),
    md('nng', { en: 'Boruto: Naruto Next Generations' }, { last: '80' }),
    md('nng-color', { en: 'Boruto: Naruto Next Generations (Fan Colored)' }, { tags: ['Fan Colored'] }),
    md('tbv', { en: 'Boruto - Two Blue Vortex' }, { alt: [{ en: 'Boruto: Two Blue Vortex' }] }),
  ]

  it('the real answer for « Boruto »: the series, with or without the folder’s chapters (a derived work never wins a tie)', () => {
    expect(pickManga('Boruto', real, 80)?.id).toBe('nng')
    expect(pickManga('Boruto', real)?.id).toBe('nng')
  })

  it('the names anime-sama gives the work make it certain', () => {
    expect(pickManga(['Boruto', 'Boruto : Naruto Next Generations', 'Boruto-Naruto Next Generations'], real, 2)?.id).toBe('nng')
    expect(pickManga(['Boruto - Two Blue Vortex', 'Boruto: Two Blue Vortex'], real)?.id).toBe('tbv')
  })

  it('falls back to the first result when nothing matches', () => {
    expect(pickManga('Berserk', onePiece)?.id).toBe('ace')
    expect(pickManga('Berserk', [])).toBeNull()
  })

  it('a title from scan-manga has its own cover and synopsis: another work is not taken for it', () => {
    expect(pickManga('Berserk', onePiece, 0, true)).toBeNull()
    expect(pickManga(['Boruto', 'Boruto : Naruto Next Generations'], real, 0, true)?.id).toBe('nng')
  })
})

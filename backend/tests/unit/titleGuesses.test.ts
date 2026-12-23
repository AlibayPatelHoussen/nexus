import { sameTitle, titleGuesses } from '../../src/utils/titleGuesses'

/** « Titre {2020} | Titre 2020 » */
const read = (name: string, kind: 'film' | 'show') =>
  titleGuesses(name, kind).map((g) => `${g.title}${g.year ? ` {${g.year}}` : ''}`)

describe('titleGuesses: a film’s file or folder', () => {
  it.each([
    // A dash inside a word is the title's
    ['X-Men (2000)',                                             'X-Men {2000}'],
    ['Ant-Man (2015).mkv',                                       'Ant-Man {2015}'],
    ['WALL-E.2008.MULTi.1080p.BluRay.x264-GRP.mkv',              'WALL-E {2008}'],
    ['Kick-Ass (2010)',                                          'Kick-Ass {2010}'],
    ['Spider-Man.No.Way.Home.2021.TRUEFRENCH.1080p.WEB.H264-X.mkv', 'Spider-Man No Way Home {2021}'],
    // « Titre - Sous-titre »
    ['Mission - Impossible (1996)',                              'Mission - Impossible {1996}'],
    ['Dune - Deuxième partie (2024)',                            'Dune - Deuxième partie {2024}'],
    ['Avatar - De feu et de cendres (2025)',                     'Avatar - De feu et de cendres {2025}'],
    // Numbers that look like a year
    ['1917 (2019)',                                              '1917 {2019}'],
    ['1917.2019.MULTi.1080p.mkv',                                '1917 {2019}'],
    ['1917.mkv',                                                 '1917'],
    ['2012.2009.FRENCH.mkv',                                     '2012 {2009}'],
    ['Blade Runner 2049 (2017)',                                 'Blade Runner 2049 {2017}'],
    ['Blade.Runner.2049.2017.MULTi.VFF.1080p.mkv',               'Blade Runner 2049 {2017}'],
    ['Blade Runner 2049.mkv',                                    'Blade Runner 2049'],
    ['Wonder.Woman.1984.2020.FRENCH.720p.mkv',                   'Wonder Woman 1984 {2020}'],
    ["2001, l'odyssée de l'espace (1968)",                       "2001, l'odyssée de l'espace {1968}"],
    ['Les 2000 coups.mkv',                                       'Les 2000 coups'],
    ['Inception 1080p.mkv',                                      'Inception'],
    // Dots
    ['Mr. Nobody (2009)',                                        'Mr. Nobody {2009}'],
    ["E.T. l'extra-terrestre (1982)",                            "E.T. l'extra-terrestre {1982}"],
    ['S.W.A.T.2003.VF.mkv',                                      'S.W.A.T. {2003}'],
    ['Les Gardiens de la Galaxie Vol. 2 (2017)',                 'Les Gardiens de la Galaxie Vol. 2 {2017}'],
    // Words that are tags elsewhere
    ['The.French.Dispatch.2021.FRENCH.1080p.mkv',                'The French Dispatch {2021}'],
    ['Dune FRENCH BluRay 1080p 2021.mkv',                        'Dune {2021}'],
    ['Pardon my French (2010)',                                  'Pardon my French {2010}'],
    ['A Complete Unknown (2024)',                                'A Complete Unknown {2024}'],
    ['Open Season 2 (2008)',                                     'Open Season 2 {2008}'],
    ['Titre (2020) - VF.mkv',                                    'Titre {2020}'],
    ['Titre (VOSTFR).mkv',                                       'Titre'],
    ['Titre_2020.mp4',                                           'Titre {2020}'],
    ['Titre.2020-GROUP.mkv',                                     'Titre {2020}'],
    // Brackets
    ['[ OxTorrent.sk ] Inception 2010 FRENCH 720p BluRay x264.mkv', 'Inception {2010}'],
    ['Interstellar (2014) 1080p',                                'Interstellar {2014}'],
    ['[2014] Interstellar',                                      'Interstellar {2014}'],
    ['[REC] (2007)',                                             'REC {2007}'],
    ['(500) jours ensemble (2009)',                              '(500) jours ensemble {2009}'],
    ['Final Destination 5',                                      'Final Destination 5'],
  ])('%s → %s', (name, first) => {
    expect(read(name, 'film')[0]).toBe(first)
  })

  it('the other readings follow: a site before the title, a number that may be the year, « version longue »', () => {
    expect(read('Dromoy - Inception (2010)', 'film')).toEqual(['Dromoy - Inception {2010}', 'Inception {2010}'])
    expect(read('01. Alien (1979).mkv', 'film')).toContain('Alien {1979}')
    expect(read('2010 - Inception.mkv', 'film')).toEqual(['2010 - Inception', 'Inception {2010}'])
    expect(read('Wonder Woman 1984.mkv', 'film')).toEqual(['Wonder Woman {1984}', 'Wonder Woman 1984'])
    expect(read('Blade.Runner.1982.Final.Cut.2007.mkv', 'film')).toContain('Blade Runner {1982}')
    expect(read('Titre (Version longue) (2020)', 'film')).toContain('Titre {2020}')
    expect(read('Dune french 2021', 'film')).toContain('Dune {2021}')
    // A plain name is read one way: one question to TMDB
    expect(read('Suits (2011)', 'film')).toEqual(['Suits {2011}'])
  })

  it('never without a title', () => {
    for (const name of ['....mkv', '1080p.mkv', '[x].mkv', '(2020)', '']) expect(titleGuesses(name, 'film')).toHaveLength(1)
  })
})

describe('titleGuesses: the folder of a series, an anime, a manga', () => {
  it.each([
    ['Georgie and Mandys First Marriage S02E12-22 FINAL', 'Georgie and Mandys First Marriage'],
    ['Breaking.Bad.S01.1080p.BluRay',                     'Breaking Bad'],
    ['The Office - Saison 3',                             'The Office'],
    ['Dark Season 2 MULTI',                               'Dark'],
    ['Friends Integrale',                                 'Friends'],
    ['Mr Robot Complete Series',                          'Mr Robot'],
    ['Interstellar (2014) 1080p',                         'Interstellar {2014}'],
    ['Suits',                                             'Suits'],
    ['Final Destination 5',                               'Final Destination 5'],
    ['The Last of Us S01E01-E09',                         'The Last of Us'],
    ['Stranger Things Saisons 1-3 VOSTFR',                'Stranger Things'],
    ['9-1-1',                                             '9-1-1'],
    ['1923',                                              '1923'],
    ['Mr. Robot',                                         'Mr. Robot'],
    ['Marvel.Agents.of.S.H.I.E.L.D.S01',                  'Marvel Agents of S.H.I.E.L.D.'],
    ['11.22.63',                                          '11.22.63'],
    ['Dr. Stone',                                         'Dr. Stone'],
    ['D.Gray-man',                                        'D Gray-man'],
    ['One-Punch Man',                                     'One-Punch Man'],
    ['K-On!',                                             'K-On!'],
    ['86 - Eighty Six',                                   '86 - Eighty Six'],
    ['Breaking Bad (2008) [tmdbid-1396]',                 'Breaking Bad {2008}'],
  ])('%s → %s', (name, first) => {
    expect(read(name, 'show')[0]).toBe(first)
  })

  it('the year of a series’ folder may be a season’s: also without it', () => {
    expect(read('Charmed (2018)', 'show')).toEqual(['Charmed {2018}', 'Charmed'])
  })
})

describe('sameTitle', () => {
  it('whatever the accents, the case, the punctuation, « & », « et » and « and »', () => {
    for (const [a, b] of [
      ['Dune - Deuxième partie', 'Dune : Deuxieme Partie'], ['WALL-E', 'WALL·E'], ['S.W.A.T.', 'SWAT'], ['Spiderman', 'Spider-Man'],
      ['Fast and Furious 9', 'Fast & Furious 9'], ["Marvel's Agents", 'Marvels agents'], ['REC²', '[REC]²'],
    ]) expect([a, b, sameTitle(a, b)]).toEqual([a, b, true])
    expect(sameTitle('X-Men', 'Men of Honor')).toBe(false)
    expect(sameTitle('Alien', 'Aliens')).toBe(false)
    expect(sameTitle('', '')).toBe(false)
    expect(sameTitle(null, undefined)).toBe(false)
    expect(sameTitle('&', 'et')).toBe(false)
  })
})

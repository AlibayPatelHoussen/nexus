import { parseSourceId } from '../../src/services/downloadScripts'

/** The ids the scripts of `downloaders/` give their titles, and the only ones that are given back to them. */
describe('parseSourceId', () => {
  it.each([
    ['anisama:anime:frieren', 'anisama', 'anime'],
    ['anisama:manga:one-piece~scan_one_shot', 'anisama', 'manga'],
    // comics-tracker: albums, « Vol. N » albums, issues, a scantrad series, one album alone
    ['comics:manga:sin_city_2004~t', 'comics', 'manga'],
    ['comics:manga:the_boys_2012~v', 'comics', 'manga'],
    ['comics:manga:strange_1970~n', 'comics', 'manga'],
    ['comics:manga:absolute_batman_2026~s', 'comics', 'manga'],
    ['comics:manga:batman_ego', 'comics', 'manga'],
    ['scanmanga:manga:391-93201~One-Piece', 'scanmanga', 'manga'],
    ['movix:tv:101352', 'movix', 'serie'],
    ['movix:movie:579974', 'movix', 'film'],
    ['oxtorrent:film:130579-avatar-fire-and-ash-2025-multi-2160p', 'oxtorrent', 'film'],
    ['torrent911:serie:51-arcane-s02-multi-1080p', 'torrent911', 'serie'],
    ['youtube:dQw4w9WgXcQ', 'youtube', 'youtube'],
  ])('%s', (id, source, kind) => {
    expect(parseSourceId(id)).toEqual({ source, kind })
  })

  it.each(['comics:manga:sin_city~x', 'comics:manga:sin_city~v2', 'comics:manga:../etc~t', 'anisama:manga:One Piece', 'movix:tv:1;rm',
    'scanmanga:manga:1~../x', 'youtube:trop-court', 'inconnu:film:1', '', null, 12, { id: 'movix:tv:1' }])('refuses %p', (id) => {
    expect(() => parseSourceId(id)).toThrow('Identifiant de média invalide')
  })
})

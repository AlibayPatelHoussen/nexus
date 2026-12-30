jest.mock('../../src/config/database', () => ({ query: jest.fn() }))
jest.mock('../../src/services/downloads', () => ({
  createDownload: jest.fn(async (input: { title: string }) => ({ id: 'job-1', title: input.title })),
  getDetails: jest.fn(),
  listDownloads: jest.fn(),
  actOn: jest.fn(async () => ({ title: 'Dune', status: 'paused' })),
}))
jest.mock('../../src/services/downloadScripts', () => ({
  ...jest.requireActual('../../src/services/downloadScripts'),
  collect: jest.fn(),
}))
jest.mock('../../src/services/iptv', () => ({
  ...jest.requireActual('../../src/services/iptv'),
  listChannels: jest.fn(),
  getChannel: jest.fn(),
  addFavorite: jest.fn(),
  removeFavorite: jest.fn(),
}))
jest.mock('../../src/services/libraryDelete', () => ({ deleteMediaEverywhere: jest.fn() }))
jest.mock('../../src/services/libraryDownload', () => ({
  ...jest.requireActual('../../src/services/libraryDownload'),
  libraryTarget: jest.fn(),
  libraryEpisodes: jest.fn(async () => []),
}))

import { query } from '../../src/config/database'
import { collect } from '../../src/services/downloadScripts'
import { createDownload, getDetails, listDownloads } from '../../src/services/downloads'
import { addFavorite, getChannel, listChannels } from '../../src/services/iptv'
import { manifest, parseNumbers, ranges, resolveUser, runTool } from '../../src/services/jarvisTools'
import { kindOf, wantedKinds } from '../../src/services/jarvisFind'
import { libraryEpisodes, libraryTarget } from '../../src/services/libraryDownload'

const mQuery = query as jest.Mock
const mCollect = collect as jest.Mock
const mCreate = createDownload as jest.Mock
const mDetails = getDetails as jest.Mock

const ADMIN = { id: '11111111-1111-1111-1111-111111111111', username: 'houssen', role: 'admin' }
const USER = { id: '22222222-2222-2222-2222-222222222222', username: 'alice', role: 'user' }

/** Library titles the media_items search answers with (« télécharge One Piece »). */
let library: { id: string; type: string; title: string; original_title: string | null; year: number | null; file_path: string }[] = []

/** The users table answers for these accounts, media_items for `library`; other queries return no rows. */
function users(...accounts: typeof ADMIN[]) {
  mQuery.mockImplementation(async (sql: string, params: unknown[]) => {
    if (/FROM users WHERE lower\(username\)/.test(sql)) return { rows: accounts.filter((a) => a.username === params[0]) }
    if (/FROM users WHERE id/.test(sql)) return { rows: accounts.filter((a) => a.id === params[0]) }
    if (/FROM media_items m\s+WHERE .*version_of IS NULL/s.test(sql)) {
      const types = params[params.length - 1] as string[]
      return { rows: library.filter((m) => types.includes(m.type)) }
    }
    if (/SELECT file_path FROM media_items WHERE id/.test(sql)) return { rows: library.filter((m) => m.id === params[0]) }
    return { rows: [] }
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  library = []
  mCollect.mockResolvedValue({ events: [] })
  process.env.JARVIS_OWNER = 'Houssen'
  users(ADMIN, USER)
})

describe('parseNumbers', () => {
  const available = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12]
  it('reads single numbers, ranges, lists and « tout »', () => {
    expect(parseNumbers('3', available)).toEqual([3])
    expect(parseNumbers('1-5, 8', available)).toEqual([1, 2, 3, 4, 5, 8])
    expect(parseNumbers('8–12', available)).toEqual([8, 10, 12])
    expect(parseNumbers('tout', available)).toEqual(available)
    expect(parseNumbers('', available)).toEqual(available)
    expect(parseNumbers('1050.5', [])).toEqual([1050.5])
  })
  it('refuses nonsense', () => {
    expect(() => parseNumbers('les premiers', available)).toThrow(/Liste invalide/)
    expect(() => parseNumbers('1-99999', [])).toThrow(/trop grande/)
  })
})

describe('manifest', () => {
  it('describes every tool with roles and confirmation', () => {
    const m = manifest()
    const byName = Object.fromEntries(m.tools.map((t) => [t.name, t]))
    expect(m.name).toBe('Nexus')
    expect(byName.nexus_telecharger.roles).toEqual(['admin'])
    expect(byName.nexus_analyser_bibliotheque.roles).toEqual(['admin'])
    expect(byName.nexus_bibliotheque.roles).toEqual(['admin', 'user'])
    expect(byName.nexus_supprimer_media.confirm).toBe(true)
    expect(byName.nexus_telecharger.confirm).toBe(false)
    for (const t of m.tools) {
      expect(t.name).toMatch(/^nexus_[a-z_]+$/)
      expect(t.parameters.type).toBe('object')
      for (const r of t.parameters.required) expect(t.parameters.properties).toHaveProperty(r)
    }
  })
})

describe('users and rights', () => {
  it('maps the Jarvis owner to JARVIS_OWNER and checks the role in the database', async () => {
    expect(await resolveUser('owner')).toEqual(ADMIN)
    expect(await resolveUser(USER.id)).toEqual(USER)
    await expect(resolveUser('inconnu')).rejects.toThrow(/inconnu/)
    delete process.env.JARVIS_OWNER
    await expect(resolveUser('owner')).rejects.toThrow(/JARVIS_OWNER/)
  })

  it('keeps downloads for admins', async () => {
    expect(await runTool('nexus_telecharger', { id: 'movix:movie:1' }, USER.id))
      .toMatch(/réservée aux administrateurs/)
    expect(mCreate).not.toHaveBeenCalled()
  })

  it('turns validation errors into a sentence for the model', async () => {
    expect(await runTool('nexus_telecharger', { id: 'pas:un-id' }, 'owner')).toBe('Erreur : Identifiant de média invalide')
    expect(await runTool('nexus_telecharger', {}, 'owner')).toBe('Erreur : Donne le titre à télécharger (titre)')
    await expect(runTool('nexus_inexistant', {}, 'owner')).rejects.toThrow(/not found/)
  })
})

describe('downloads', () => {
  it('searches every source, filters by type and remembers titles', async () => {
    mCollect.mockImplementation(async (source: string) => ({ events: source === 'anisama'
      ? [{ type: 'result', id: 'anisama:anime:one-piece', source, kind: 'anime', title: 'One Piece', poster_url: 'https://img/op.jpg', langs: ['VOSTFR', 'VF'], seasons: [{ id: 'saison1', label: 'Saison 1' }] },
         { type: 'result', id: 'anisama:manga:one-piece', source, kind: 'manga', title: 'One Piece', langs: ['VF'] }]
      : source === 'movix' ? [{ type: 'error', message: 'site injoignable' }] : [] }))
    const out = await runTool('nexus_chercher_telechargement', { recherche: 'One Piece', type: 'anime' }, 'owner')
    expect(mCollect).toHaveBeenCalledTimes(8)      // anime-sama, scan-manga, comics-tracker, movix, tiprov, OxTorrent, Torrent911, YouTube
    expect(out).toContain('One Piece · anime · langues VOSTFR/VF · 1 saison(s) · id anisama:anime:one-piece')
    expect(out).not.toContain('anisama:manga')
  })

  it('downloads anime episodes: season, VOSTFR by default, ranges', async () => {
    mDetails.mockResolvedValue({ title: 'One Piece', seasons: [
      { id: 'saison1', lang: 'VF', label: 'Saison 1', episodes: [{ n: 1 }, { n: 2 }] },
      { id: 'saison1', lang: 'VOSTFR', label: 'Saison 1', episodes: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4, available: false }] },
      { id: 'saison2', lang: 'VOSTFR', label: 'Saison 2', episodes: [{ n: 1 }] },
    ] })
    const out = await runTool('nexus_telecharger', { id: 'anisama:anime:one-piece', saison: '1', episodes: 'tout' }, 'owner')
    expect(out).toBe('« One Piece » — Saison 1 (VOSTFR) : 3 épisode(s) ajouté(s) à la file.')
    expect(mCreate).toHaveBeenCalledWith(expect.objectContaining({
      id: 'anisama:anime:one-piece', season: 'saison1', lang: 'VOSTFR', episodes: [1, 2, 3], force: false,
    }), ADMIN.id)

    await runTool('nexus_telecharger', { id: 'anisama:anime:one-piece', saison: 'saison1', langue: 'vf', episodes: '2' }, 'owner')
    expect(mCreate).toHaveBeenLastCalledWith(expect.objectContaining({ season: 'saison1', lang: 'VF', episodes: [2] }), ADMIN.id)

    expect(await runTool('nexus_telecharger', { id: 'anisama:anime:one-piece', saison: '9' }, 'owner'))
      .toMatch(/Saison « 9 » introuvable/)
  })

  it('downloads manga chapters from the chosen edition', async () => {
    mDetails.mockResolvedValue({ title: 'One Piece', langs: [
      { lang: 'VFCO', label: 'Couleur', chapters: [{ n: 1 }, { n: 2 }] },
      { lang: 'VF', label: 'VF', chapters: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 1100 }] },
    ] })
    const out = await runTool('nexus_telecharger', { id: 'anisama:manga:one-piece', chapitres: '2-3, 1100' }, 'owner')
    expect(out).toBe('« One Piece » : 3 chapitre(s) ajouté(s) à la file (VF).')
    expect(mCreate).toHaveBeenLastCalledWith(expect.objectContaining({ lang: 'VF', chapters: [2, 3, 1100] }), ADMIN.id)
  })

  it('picks a good torrent version for a film', async () => {
    mCollect.mockImplementation(async (source: string) => ({ events: source === 'oxtorrent' ? [{
      type: 'result', id: 'oxtorrent:film:9', source, kind: 'film', title: 'Dune', versions: [
        { id: 'oxtorrent:film:101', resolution: '720p', language: 'FRENCH', language_family: 'VF', size: '2 Go', size_bytes: 2e9, seeders: 50 },
        { id: 'oxtorrent:film:102', resolution: '1080p', language: 'MULTI', language_family: 'MULTI', size: '8 Go', size_bytes: 8e9, seeders: 40 },
        { id: 'oxtorrent:film:103', resolution: '1080p', language: 'MULTI', language_family: 'MULTI', size: '9 Go', size_bytes: 9e9, seeders: 0 },
      ] }] : [] }))
    await runTool('nexus_chercher_telechargement', { recherche: 'Dune' }, 'owner')
    const out = await runTool('nexus_telecharger', { id: 'oxtorrent:film:9' }, 'owner')
    expect(out).toBe('« Dune » ajouté à la file (1080p · MULTI · 8 Go).')
    expect(mCreate).toHaveBeenLastCalledWith(expect.objectContaining({
      id: 'oxtorrent:film:102', item: 'oxtorrent:film:9', version: { resolution: '1080p', language: 'MULTI' },
    }), ADMIN.id)
  })

  it('Torrent911 versions go the same way', async () => {
    mCollect.mockImplementation(async (source: string) => ({ events: source === 'torrent911' ? [{
      type: 'result', id: 'torrent911:film:9-dune-2021', source, kind: 'film', title: 'Dune', versions: [
        { id: 'torrent911:film:84437-dune-720p', resolution: '720p', language: 'TRUEFRENCH', language_family: 'VF', size: '4.2Go', size_bytes: 4.2e9, seeders: 497 },
        { id: 'torrent911:film:84438-dune-1080p', resolution: '1080p', language: 'MULTI', language_family: 'MULTI', size: '10.3Go', size_bytes: 1e10, seeders: 538 },
      ] }] : [] }))
    const found = await runTool('nexus_chercher_telechargement', { recherche: 'Dune' }, 'owner')
    expect(found).toContain('2 version(s) torrent')
    expect(await runTool('nexus_details_telechargement', { id: 'torrent911:film:9-dune-2021' }, 'owner')).toContain('1080p · MULTI · 10.3Go · 538 sources')
    expect(await runTool('nexus_telecharger', { id: 'torrent911:film:9-dune-2021' }, 'owner')).toBe('« Dune » ajouté à la file (1080p · MULTI · 10.3Go).')
    expect(mCreate).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'torrent911:film:84438-dune-1080p', item: 'torrent911:film:9-dune-2021' }), ADMIN.id)
  })

  it('lists the queue', async () => {
    (listDownloads as jest.Mock).mockResolvedValue([
      { id: 'a', title: 'One Piece', status: 'running', progress: { index: 2, total: 12, percent: 41.6 }, error: null, options: { season: 'saison1' } },
      { id: 'b', title: 'Dune', status: 'failed', progress: {}, error: 'Site injoignable', options: {} },
      { id: 'c', title: 'Avatar', status: 'running', progress: { index: 1, total: 1, percent: null, note: 'Recherche de sources…' }, error: null, options: {} },
    ])
    expect(await runTool('nexus_telechargements', {}, 'owner')).toBe(
      '- One Piece (saison1) · en cours · 2/12 · 42 % · id a\n- Dune · échoué · Site injoignable · id b\n- Avatar · en cours · 1/1 · Recherche de sources… · id c')
    expect(await runTool('nexus_gerer_telechargement', { id: 'b', action: 'pause' }, 'owner')).toBe('« Dune » : mis en pause.')
  })
})

describe('IPTV', () => {
  it('finds a channel, gives its player link, adds it to favourites', async () => {
    (listChannels as jest.Mock).mockResolvedValue({ total: 1, items: [{ id: 'TF1.fr', name: 'TF1', country: 'FR', status: 'online', favorite: false }] })
    ;(getChannel as jest.Mock).mockResolvedValue({ id: 'TF1.fr', name: 'TF1', status: 'online' })
    expect(await runTool('nexus_chercher_chaine', { recherche: 'tf1' }, USER.id)).toBe('- TF1 (FR) · en ligne · id TF1.fr')
    expect(listChannels).toHaveBeenCalledWith(USER.id, expect.objectContaining({ q: 'tf1' }))
    expect(await runTool('nexus_ouvrir_chaine', { id: 'TF1.fr' }, USER.id)).toBe('Lien : /iptv/watch/TF1.fr — TF1.')
    expect(await runTool('nexus_favori_chaine', { id: 'TF1.fr' }, USER.id)).toBe('TF1 ajoutée aux favoris.')
    expect(addFavorite).toHaveBeenCalledWith(USER.id, 'TF1.fr')
  })
})

describe('manga editions', () => {
  it('honours an explicit edition and says which exist', async () => {
    mDetails.mockResolvedValue({ title: 'One Piece', langs: [
      { lang: 'VFCO', chapters: [{ n: 1 }, { n: 2 }] }, { lang: 'VF', chapters: [{ n: 1 }] }] })
    await runTool('nexus_telecharger', { id: 'anisama:manga:one-piece', chapitres: '1-2', langue: 'vfco' }, 'owner')
    expect(mCreate).toHaveBeenLastCalledWith(expect.objectContaining({ lang: 'VFCO', chapters: [1, 2] }), ADMIN.id)
    expect(await runTool('nexus_telecharger', { id: 'anisama:manga:one-piece', langue: 'EN' }, 'owner'))
      .toBe('Pas d’édition EN. Éditions : VFCO, VF')
  })
})

describe('download by title (one call)', () => {
  const ONE_PIECE = { title: 'One Piece', seasons: [
    { id: 'saison1', lang: 'VOSTFR', label: 'Saison 1', episodes: [{ n: 1 }, { n: 2 }, { n: 3 }] },
    { id: 'saison1', lang: 'VF', label: 'Saison 1', episodes: [{ n: 1 }, { n: 2 }] },
    { id: 'saison2', lang: 'VOSTFR', label: 'Saison 2', episodes: [{ n: 62 }, { n: 63 }] },
    { id: 'film', lang: 'VOSTFR', label: 'Films', episodes: [{ n: 1 }, { n: 2 }] },
  ] }
  const sites = (source: string) => ({ events: source === 'anisama'
    ? [{ type: 'result', id: 'anisama:anime:one-piece', source, kind: 'anime', title: 'One Piece', poster_url: 'https://img/op.jpg' },
       { type: 'result', id: 'anisama:anime:one-piece-heart-of-gold', source, kind: 'anime', title: 'One Piece Heart of Gold' }]
    : source === 'movix'
      ? [{ type: 'result', id: 'movix:tv:37854', source, kind: 'serie', title: 'One Piece', year: 1999 },
         { type: 'result', id: 'movix:tv:111110', source, kind: 'serie', title: 'ONE PIECE', year: 2023 },
         { type: 'result', id: 'movix:movie:900667', source, kind: 'film', title: 'One Piece Film Red', year: 2022 }]
      : [] })

  it('« l’épisode 2 de One Piece »: finds the anime, its season and VOSTFR, says what else bears that name', async () => {
    mCollect.mockImplementation(async (source: string) => sites(source))
    mDetails.mockResolvedValue(ONE_PIECE)
    const out = await runTool('nexus_telecharger', { titre: 'One Piece', episodes: '2' }, 'owner')
    expect(out).toBe('« One Piece » — Saison 1 (VOSTFR) : 1 épisode(s) ajouté(s) à la file.\n'
      + 'Choisi : One Piece (anime, anime-sama). Autres titres du même nom : ONE PIECE (série, 2023, movix), '
      + 'One Piece (série, 1999, movix) — si ce n’est pas le bon, redemande avec type et annee.')
    expect(mCreate).toHaveBeenCalledWith(expect.objectContaining({
      id: 'anisama:anime:one-piece', title: 'One Piece', season: 'saison1', lang: 'VOSTFR', episodes: [2], force: false,
    }), ADMIN.id)
    // Only the sites of series and animes were asked
    expect(mCollect.mock.calls.map((c) => c[0]).sort()).toEqual(['anisama', 'movix'])
  })

  it('a made-up id or a title given as id still finds the title; the season holding the episode', async () => {
    mCollect.mockImplementation(async (source: string) => sites(source))
    mDetails.mockResolvedValue(ONE_PIECE)
    await runTool('nexus_telecharger', { id: 'episode1', titre: 'one piece', episodes: '63' }, 'owner')
    expect(mCreate).toHaveBeenLastCalledWith(expect.objectContaining({ season: 'saison2', episodes: [63] }), ADMIN.id)
    await runTool('nexus_telecharger', { id: 'One Piece', episodes: 1 }, 'owner')
    expect(mCreate).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'anisama:anime:one-piece', season: 'saison1' }), ADMIN.id)
  })

  it('type and year pick the other work', async () => {
    mCollect.mockImplementation(async (source: string) => sites(source))
    mDetails.mockResolvedValue({ title: 'ONE PIECE', seasons: [{ id: 1, langs: ['VF', 'VOSTFR'], label: 'Saison 1', episodes: [{ n: 1 }, { n: 2 }] }] })
    const out = await runTool('nexus_telecharger', { titre: 'One Piece', type: 'serie', annee: '2023', saison: '1' }, 'owner')
    expect(out).toMatch(/^« ONE PIECE » — Saison 1 \(VF\) : 2 épisode\(s\)/)
    expect(mCreate).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'movix:tv:111110', season: '1', episodes: [1, 2] }), ADMIN.id)
    expect(await runTool('nexus_telecharger', { titre: 'One Piece', type: 'serie', annee: '2010', episodes: '1' }, 'owner'))
      .toMatch(/^« One Piece » existe, mais pas en 2010 : ONE PIECE \(série, 2023, movix\), One Piece \(série, 1999, movix\)/)
  })

  it('asks which episodes or chapters instead of taking everything', async () => {
    mCollect.mockImplementation(async (source: string) => sites(source))
    mDetails.mockResolvedValue(ONE_PIECE)
    const out = await runTool('nexus_telecharger', { titre: 'One Piece', type: 'anime' }, 'owner')
    expect(out).toMatch(/^« One Piece » : Saison 1 \(épisodes 1-3\), Saison 2 \(épisodes 62-63\), Films \(épisodes 1-2\)\. Demande à l’utilisateur/)
    expect(mCreate).not.toHaveBeenCalled()

    mDetails.mockResolvedValue({ title: 'One Piece', langs: [{ lang: 'VF', label: 'VF', chapters: [{ n: 1 }, { n: 2 }, { n: 3 }] }] })
    expect(await runTool('nexus_telecharger', { id: 'anisama:manga:one-piece' }, 'owner'))
      .toMatch(/^« One Piece » : VF \(langue VF\) chapitres 1-3\. Demande à l’utilisateur quels chapitres/)
    expect(await runTool('nexus_telecharger', { id: 'anisama:manga:one-piece', chapitres: '9' }, 'owner'))
      .toBe('Aucun chapitre correspondant (disponibles en VF : 1-3).')
  })

  it('« tout » without a season: the first one, and says which others exist', async () => {
    mDetails.mockResolvedValue(ONE_PIECE)
    const out = await runTool('nexus_telecharger', { id: 'anisama:anime:one-piece', episodes: 'tout' }, 'owner')
    expect(out).toBe('« One Piece » — Saison 1 (VOSTFR) : 3 épisode(s) ajouté(s) à la file. Autres saisons : '
      + 'Saison 2 (épisodes 62-63), Films (épisodes 1-2) — rappelle avec saison pour les avoir aussi.')
    expect(await runTool('nexus_telecharger', { id: 'anisama:anime:one-piece', saison: '1', episodes: '40' }, 'owner'))
      .toBe('Aucun épisode correspondant dans Saison 1 (VOSTFR) : épisodes 1-3.')
  })

  it('a library title: its own site, the files next to it, what it already has', async () => {
    const id = '33333333-3333-3333-3333-333333333333'
    library = [{ id, type: 'anime', title: 'One Piece', original_title: 'ワンピース', year: 1999, file_path: '/media/animes/One Piece' }]
    ;(libraryTarget as jest.Mock).mockResolvedValue({ sources: ['anisama', 'movix', 'oxtorrent', 'torrent911'], source: 'anisama', library: [],
      result: { id: 'anisama:anime:one-piece', source: 'anisama', kind: 'anime', title: 'One Piece' } })
    ;(libraryEpisodes as jest.Mock).mockResolvedValue([
      { season: 1, episode: 1, langs: ['VOSTFR'] }, { season: 1, episode: 2, langs: [] }, { season: 1, episode: 3, langs: ['VF'] }])
    mDetails.mockResolvedValue(ONE_PIECE)

    const out = await runTool('nexus_telecharger', { titre: 'One piece', episodes: '1-3' }, 'owner')
    expect(out).toBe('« One Piece » — Saison 1 (VOSTFR) : 1 épisode(s) ajouté(s) à la file. Déjà dans la bibliothèque : 1-2.\n'
      + 'Titre de la bibliothèque, téléchargé depuis anime-sama.')
    expect(mCreate).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'anisama:anime:one-piece', episodes: [3], media: id }), ADMIN.id)
    expect(mCollect).not.toHaveBeenCalled()       // no search: the library knew it

    expect(await runTool('nexus_telecharger', { id, episodes: '1-2' }, 'owner'))
      .toBe('« One Piece » — Saison 1 (VOSTFR) : déjà dans la bibliothèque (épisode(s) 1-2). forcer=true pour les retélécharger.\n'
        + 'Titre de la bibliothèque, téléchargé depuis anime-sama.')
    await runTool('nexus_telecharger', { id, episodes: '1-2', forcer: true }, 'owner')
    expect(mCreate).toHaveBeenLastCalledWith(expect.objectContaining({ episodes: [1, 2], force: true }), ADMIN.id)
  })

  it('a film: the latest by that name, torrents when no other site has it, nothing found said plainly', async () => {
    mCollect.mockImplementation(async (source: string) => ({ events: source === 'movix'
      ? [{ type: 'result', id: 'movix:movie:438631', source, kind: 'film', title: 'Dune', year: 2021 },
         { type: 'result', id: 'movix:movie:841', source, kind: 'film', title: 'Dune', year: 1984 }]
      : [] }))
    const out = await runTool('nexus_telecharger', { titre: 'Dune' }, 'owner')
    expect(out).toBe('« Dune » ajouté à la file des téléchargements.\nChoisi : Dune (film, 2021, movix). '
      + 'Autres titres du même nom : Dune (film, 1984, movix) — si ce n’est pas le bon, redemande avec type et annee.')
    expect(mCreate).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'movix:movie:438631' }), ADMIN.id)

    mCollect.mockImplementation(async (source: string) => ({ events: source === 'oxtorrent' ? [{
      type: 'result', id: 'oxtorrent:film:9', source, kind: 'film', title: 'Le Comte de Monte-Cristo', versions: [
        { id: 'oxtorrent:film:102', resolution: '1080p', language: 'MULTI', language_family: 'MULTI', size: '8 Go', size_bytes: 8e9, seeders: 40 }] }] : [] }))
    expect(await runTool('nexus_telecharger', { titre: 'le comte de monte cristo' }, 'owner'))
      .toMatch(/^« Le Comte de Monte-Cristo » ajouté à la file \(1080p · MULTI · 8 Go\)\./)

    mCollect.mockResolvedValue({ events: [] })
    expect(await runTool('nexus_telecharger', { titre: 'Zzyzx', episodes: '1' }, 'owner'))
      .toBe('Rien trouvé pour « Zzyzx » sur anime-sama, movix. Vérifie l’orthographe avec l’utilisateur, ou réessaie avec le titre original.')
  })

  it('reads the kinds people say', () => {
    expect(kindOf('Série')).toBe('serie')
    expect(kindOf('scans')).toBe('manga')
    expect(kindOf('animé')).toBe('anime')
    expect(kindOf('')).toBeNull()
    expect(wantedKinds({ chapters: true })).toEqual(['manga'])
    expect(wantedKinds({ episodes: true })).toEqual(['anime', 'serie'])
    expect(wantedKinds({ type: 'film', episodes: true })).toEqual(['film'])
    expect(ranges([1, 2, 3, 5, 7, 8])).toBe('1-3, 5, 7-8')
  })

  it('gives Jarvis the rules for its prompt', () => {
    expect(manifest().guide[0]).toMatch(/appelle directement nexus_telecharger avec le titre/)
  })
})

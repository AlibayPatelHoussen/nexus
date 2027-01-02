import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { _test, libraryKind } from '../../src/services/downloads'
import type { DownloadRow } from '../../src/services/downloads'
import { destFor } from '../../src/services/downloadScripts'
import { FIXTURES, makeToken } from '../helpers'

/**
 * « Télécharger » on a library title: the same title on every site (movix, OxTorrent,
 * Torrent911, anime-sama, comics-tracker), the one its files came from first, and the episodes /
 * chapters the library already has from any site. Fake scripts speak the scripts' JSON Lines protocol.
 */
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-libdl-scripts-'))
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-libdl-media-'))
const ARGS_LOG = path.join(DIR, 'args.log')

const FAKE = `
import json, sys, os
args = sys.argv[1:]
name = os.path.basename(sys.argv[0]).split('.')[0]
with open(${JSON.stringify(ARGS_LOG)}, 'a') as f:
    f.write(json.dumps([name] + args) + "\\n")
def out(**o):
    print(json.dumps(o), flush=True)
def arg(k):
    return args[args.index(k) + 1] if k in args else None
if '--search' in args:
    q = arg('--search')
    if name == 'oxtorrent' and q == 'Arcane':
        out(type='result', id='oxtorrent:group:film:arcane-2019', source='oxtorrent', kind='film', title='Arcane', year=2019, versions=[])
        out(type='result', id='oxtorrent:group:serie:arcane-legends', source='oxtorrent', kind='serie', title='Arcane Legends', tmdb_id=1, seasons=[])
        out(type='result', id='oxtorrent:group:serie:arcane', source='oxtorrent', kind='serie', title='Arcane : League of Legends', tmdb_id=94605,
            poster_url='https://image.tmdb.org/t/p/w342/arcane.jpg', seasons=[{'number': 2, 'episodes': [], 'packs': []}])
    if name == 'movix' and q == 'Frieren':
        out(type='result', id='movix:movie:1', source='movix', kind='film', title='Frieren')
        out(type='result', id='movix:tv:209867', source='movix', kind='serie', title='Frieren', poster_url='https://image.tmdb.org/t/p/w342/f.jpg')
    if name == 'movix' and q == 'Panchayat':
        out(type='result', id='movix:tv:101352', source='movix', kind='serie', title='Panchayat')
    if name == 'anisama' and q == 'Frieren':
        out(type='result', id='anisama:manga:frieren', source='anisama', kind='manga', title='Frieren')
        out(type='result', id='anisama:anime:frieren', source='anisama', kind='anime', title='Frieren')
    if name == 'anisama' and q == 'Solo Leveling':
        out(type='result', id='anisama:manga:solo-leveling', source='anisama', kind='manga', title='Solo Leveling')
    out(type='done')
elif '--details' in args:
    if name == 'comicstracker' and arg('--details') == 'comics:manga:bone_1995~t':
        out(type='details', id=arg('--details'), kind='manga', title='Bone (1995)', poster_url='https://comics-tracker.net/api/image-proxy/image/b.webp?w=600',
            langs=[{'lang': 'VF', 'label': 'VF', 'chapters': [{'n': 1, 'pages': 138, 'label': 'Tome 1', 'downloaded': True}]}])
    elif arg('--details') == 'movix:movie:7711':
        out(type='details', id=arg('--details'), kind='film', title='Retrouvé', year=2011, poster_url='https://image.tmdb.org/t/p/w342/r.jpg',
            langs=[{'lang': 'VF', 'downloaded': True, 'available': True, 'more': '4K'}, {'lang': 'VOSTFR', 'downloaded': True, 'available': True, 'more': None}])
    elif arg('--details') == 'movix:tv:94605':
        out(type='details', id=arg('--details'), kind='serie', title='Arcane', poster_url='https://image.tmdb.org/t/p/w342/a.jpg', seasons=[])
    elif arg('--details') == 'movix:tv:101352':     # an Indian series: no VF anywhere, French subtitles for one episode
        out(type='details', id=arg('--details'), kind='serie', title='Panchayat', langs=['VOSTFR', 'VOSTA'], seasons=[
            {'id': 1, 'label': 'Saison 1', 'langs': ['VOSTA'], 'episodes': [{'n': 1, 'label': 'E01', 'langs': ['VOSTA']}]},
            {'id': 2, 'label': 'Saison 2', 'langs': ['VOSTFR', 'VOSTA'], 'episodes': [{'n': 1, 'label': 'E01', 'langs': ['VOSTFR']}]}])
    else:
        out(type='error', message='Introuvable')
        sys.exit(1)
`

const admin = { Authorization: `Bearer ${makeToken('admin')}` }
const user = { Authorization: `Bearer ${makeToken('user')}` }
const series = path.join(OUT, 'series')
const animes = path.join(OUT, 'animes')
const scans = path.join(OUT, 'scans')
let arcane = ''
let frieren = ''
let bone = ''
let solo = ''

const calls = () => (fs.existsSync(ARGS_LOG) ? fs.readFileSync(ARGS_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]) : [])

/** This file's jobs only (its folder, the titles it asks for): the other suites run at the same time on the same
 *  database, and emptying the table took the job downloads.test.ts was cancelling */
const MY_SOURCES = ['anisama:anime:frieren', 'anisama:manga:bone', 'anisama:manga:frieren', 'anisama:manga:na-honjaman',
  'anisama:manga:ragnarok', 'anisama:manga:solo-leveling', 'comics:manga:bone_1995~t', 'movix:movie:94605', 'movix:tv:1',
  'movix:tv:209867', 'movix:tv:94605', 'oxtorrent:group:serie:arcane', 'oxtorrent:serie:1-arcane-s01', 'oxtorrent:serie:77-the-bear-s01',
  'scanmanga:manga:1-2~Solo-Leveling', 'torrent911:serie:51-arcane-s02-multi-1080p']
const forgetMyJobs = () => query('DELETE FROM downloads WHERE starts_with(dest_path, $1) OR source_id = ANY($2::text[])', [OUT, MY_SOURCES])
/** …those still to run (another suite's queue would start them), the finished ones set up by beforeAll stay */
const forgetMyQueue = () => query(`DELETE FROM downloads WHERE status IN ('queued', 'running') AND (starts_with(dest_path, $1) OR source_id = ANY($2::text[]))`, [OUT, MY_SOURCES])

beforeAll(async () => {
  for (const f of ['anisama', 'comicstracker', 'films', 'movix', 'oxtorrent', 'scanmanga', 'torrent911', 'youtube']) fs.writeFileSync(path.join(DIR, `${f}.py`), FAKE)
  process.env.DOWNLOADERS_DIR = DIR
  process.env.SERIES_PATH = series
  process.env.ANIMES_PATH = animes
  process.env.DOWNLOADS_SEARCH_TIMEOUT_MS = '5000'
  await forgetMyJobs()
  // Arcane: season 1 from OxTorrent (VF, MULTi, a file whose language its name does not tell)
  const show = path.join(series, 'Arcane')
  const m = await query<{ id: string }>(
    `INSERT INTO media_items (type, title, year, tmdb_id, file_path) VALUES ('serie', 'Arcane', 2021, 94605, $1) RETURNING id`, [show])
  arcane = m.rows[0].id
  // …and an episode from movix with English subtitles
  const files = ['Saison 1/Arcane.S01E01.FRENCH.1080p.mkv', 'Saison 1/Arcane.S01E02.MULTi.1080p.mkv', 'Saison 1/Arcane.S01E03.mkv', 'VOSTA/Saison_1/E04.mp4']
    .map((f) => path.join(show, f))
  for (const [i, f] of files.entries()) {
    await query('INSERT INTO episodes (media_item_id, season, episode_number, file_path) VALUES ($1, 1, $2, $3)', [arcane, i + 1, f])
  }
  await query(
    `INSERT INTO downloads (kind, source_script, source_id, title, status, progress, dest_path)
     VALUES ('serie', 'oxtorrent', 'oxtorrent:serie:1-arcane-s01', 'Arcane', 'done', $1, $2)`,
    [JSON.stringify({ files }), series])
  // Frieren: an anime nothing in Nexus downloaded
  const f = await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path) VALUES ('anime', 'Frieren', $1) RETURNING id`, [path.join(animes, 'Frieren')])
  frieren = f.rows[0].id
  // Bone: a comic downloaded from comics-tracker (its folder says which title it is)
  const folder = path.join(scans, 'Bone (1995)')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, '.nexus.json'), JSON.stringify({ comics: { id: 'comics:manga:bone_1995~t', title: 'Bone (1995)' } }))
  const b = await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path, origin) VALUES ('manga', 'Bone (1995)', $1, 'comics') RETURNING id`, [folder])
  bone = b.rows[0].id
  // Solo Leveling: put there by hand, chapter 2 in both versions, chapter 3 out of any version's folder
  const sl = path.join(scans, 'Solo Leveling')
  const s = await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path, origin) VALUES ('manga', 'Solo Leveling', $1, 'manhwa') RETURNING id`, [sl])
  solo = s.rows[0].id
  for (const [n, version, title] of [[1, 'VF', null], [2, 'VF', null], [2, 'VF Noir et blanc', null], [3, null, null], [10.5, 'VF', null], [7, 'VF', 'Tome 7']] as const) {
    await query('INSERT INTO chapters (media_item_id, chapter_number, title, language, folder_path) VALUES ($1, $2, $3, $4, $5)',
      [solo, n, title, version, path.join(sl, version ?? '', `${title ?? `Chapitre ${n}`}.cbz`)])
  }
})

// Its jobs are only looked at, never run: gone before another suite's queue (same database) starts them
afterEach(() => forgetMyQueue())

afterAll(async () => {
  await forgetMyJobs()
  await query('DELETE FROM media_renames WHERE media_item_id = $1', [arcane])
  await query('DELETE FROM media_items WHERE id = ANY($1::uuid[])', [[arcane, frieren, bone, solo]])
})

describe('Library « Télécharger »: every site', () => {
  it('opens on the site the files came from, the title found by its TMDB id, with the episodes already there', async () => {
    const res = await request(app).get(`/api/downloads/media/${arcane}/target`).set(user)
    expect(res.status).toBe(200)
    expect(res.body.data.sources).toEqual(['movix', 'oxtorrent', 'torrent911'])
    expect(res.body.data.source).toBe('oxtorrent')
    // The series with the library's TMDB id: neither the film « Arcane » nor « Arcane Legends »
    expect(res.body.data.result).toEqual(expect.objectContaining({ id: 'oxtorrent:group:serie:arcane', kind: 'serie' }))
    expect(res.body.data.result.poster_url).toMatch(/^\/api\/images\/remote\?/)
    expect(res.body.data.library).toEqual([
      { season: 1, episode: 1, langs: ['VF'] },
      { season: 1, episode: 2, langs: ['VF', 'VOSTFR'] },
      { season: 1, episode: 3, langs: [] },
      { season: 1, episode: 4, langs: ['VOSTA'] },
    ])
  })

  it('movix: straight from the TMDB id, no search', async () => {
    const res = await request(app).get(`/api/downloads/media/${arcane}/target?source=movix`).set(user)
    expect(res.status).toBe(200)
    expect(res.body.data.result).toEqual(expect.objectContaining({ id: 'movix:tv:94605', source: 'movix', kind: 'serie', title: 'Arcane' }))
    expect(calls().some((c) => c[0] === 'movix' && c.includes('--search'))).toBe(false)
  })

  it('its follow: in the language the site has, when there is no VF anywhere', async () => {
    const m = await query<{ id: string }>(
      `INSERT INTO media_items (type, title, file_path) VALUES ('serie', 'Panchayat', $1) RETURNING id`, [path.join(series, 'Panchayat')])
    try {
      const res = await request(app).get(`/api/downloads/follows/media/${m.rows[0].id}`).set(user)
      expect(res.body.data).toEqual(expect.objectContaining({ sourceId: 'movix:tv:101352', lang: 'VOSTFR', season: '2' }))
    } finally {
      await query('DELETE FROM media_items WHERE id = $1', [m.rows[0].id])
    }
  })

  it('a site without the title says so, and the sites a title cannot come from are refused', async () => {
    const res = await request(app).get(`/api/downloads/media/${arcane}/target?source=torrent911`).set(user)
    expect(res.status).toBe(200)
    expect(res.body.data.result).toBeNull()
    expect(res.body.data.error).toBe('« Arcane » est introuvable sur Torrent911')
    expect((await request(app).get(`/api/downloads/media/${arcane}/target?source=anisama`).set(user)).status).toBe(422)
    expect((await request(app).get('/api/downloads/media/nope/target').set(user)).status).toBe(404)
  })

  it('still knows where the files came from once renamed for Jellyfin', async () => {
    const renamed = path.join(series, 'Arcane (2021) [tmdbid-94605]')
    await query('UPDATE media_items SET file_path = $2 WHERE id = $1', [arcane, renamed])
    await query(
      `INSERT INTO media_renames (batch_id, media_item_id, title, from_path, to_path, seq)
       VALUES (uuid_generate_v4(), $1, 'Arcane', $2, $3, 0)`, [arcane, path.join(series, 'Arcane'), renamed])
    const res = await request(app).get(`/api/downloads/media/${arcane}/target`).set(user)
    expect(res.body.data.source).toBe('oxtorrent')
  })

  it('an anime: anime-sama first, movix by its name (filed with the series there)', async () => {
    let res = await request(app).get(`/api/downloads/media/${frieren}/target`).set(user)
    expect(res.body.data.sources).toEqual(['anisama', 'movix', 'oxtorrent', 'torrent911'])
    expect(res.body.data.source).toBe('anisama')
    expect(res.body.data.result).toEqual(expect.objectContaining({ id: 'anisama:anime:frieren', kind: 'anime' }))
    expect(res.body.data.library).toEqual([])
    res = await request(app).get(`/api/downloads/media/${frieren}/target?source=movix`).set(user)
    expect(res.body.data.result).toEqual(expect.objectContaining({ id: 'movix:tv:209867', kind: 'serie' }))
  })

  it('what its folder’s .nexus.json says when no download is known', async () => {
    fs.mkdirSync(path.join(animes, 'Frieren'), { recursive: true })
    fs.writeFileSync(path.join(animes, 'Frieren', '.nexus.json'), JSON.stringify({ source: 'torrent911', title: 'Frieren' }))
    const res = await request(app).get(`/api/downloads/media/${frieren}/target`).set(user)
    expect(res.body.data.source).toBe('torrent911')
  })

  it('a comic: comics-tracker first, straight from the id its folder gives (no search)', async () => {
    const res = await request(app).get(`/api/downloads/media/${bone}/target`).set(user)
    expect(res.status).toBe(200)
    expect(res.body.data.sources).toEqual(['comics', 'anisama'])
    expect(res.body.data.source).toBe('comics')
    expect(res.body.data.result).toEqual(expect.objectContaining({ id: 'comics:manga:bone_1995~t', source: 'comics', kind: 'manga', title: 'Bone (1995)' }))
    expect(res.body.data.result.poster_url).toMatch(/^\/api\/images\/remote\?/)
    expect(calls().some((c) => c[0] === 'comicstracker' && c.includes('--search'))).toBe(false)
  })

  it('a manga: with the chapters already there and their versions, whoever put them there', async () => {
    const res = await request(app).get(`/api/downloads/media/${solo}/target`).set(user)
    expect(res.status).toBe(200)
    expect(res.body.data.sources).toEqual(['anisama', 'scanmanga', 'comics'])
    expect(res.body.data.source).toBe('anisama')
    expect(res.body.data.result).toEqual(expect.objectContaining({ id: 'anisama:manga:solo-leveling', kind: 'manga', title: 'Solo Leveling' }))
    expect(res.body.data.chapters).toEqual([
      { n: 1, versions: ['VF'] },
      { n: 2, versions: ['VF', 'VF Noir et blanc'] },
      { n: 3, versions: [] },
      { n: 10.5, versions: ['VF'] },
    ])
    expect(res.body.data.library).toEqual([])
    // An album (« Tome 7 ») is not a chapter 7: only on comics-tracker
    const comics = await request(app).get(`/api/downloads/media/${solo}/target?source=comics`).set(user)
    expect(comics.body.data.error).toBe('« Solo Leveling » est introuvable sur comics-tracker')
    expect(comics.body.data.chapters).toEqual([{ n: 7, versions: ['VF'] }])
  })

  it('a manga’s chapters go to its folder in the library, whatever anime-sama calls the work', async () => {
    const folderOf = async (body: Record<string, unknown>) => {
      const res = await request(app).post('/api/downloads').set(admin).send({ force: true, lang: 'VF', chapters: [4], ...body })
      expect(res.status).toBe(201)
      const job = (await query<DownloadRow>('SELECT * FROM downloads WHERE id = $1', [res.body.data.id])).rows[0]
      return { dest: job.dest_path, folder: _test.argsFor(job).find((a) => a.startsWith('--folder='))?.slice(9) ?? null }
    }
    const there = path.join(scans, 'Solo Leveling (Webtoon)')
    await query('UPDATE media_items SET file_path = $2 WHERE id = $1', [solo, there])
    try {
      const mine = { dest: scans, folder: 'Solo Leveling (Webtoon)' }
      // From its page, whatever the site calls it; from Téléchargements or a follow, by its name
      expect(await folderOf({ id: 'anisama:manga:na-honjaman', title: 'Na Honjaman Lebeleob', media: solo })).toEqual(mine)
      expect(await folderOf({ id: 'anisama:manga:solo-leveling', title: 'Solo Leveling', media: solo })).toEqual(mine)
      expect(await folderOf({ id: 'anisama:manga:solo-leveling', title: 'SOLO-LEVELING' })).toEqual(mine)
      // The same from scan-manga
      expect(await folderOf({ id: 'scanmanga:manga:1-2~Solo-Leveling', title: 'Solo Leveling' })).toEqual(mine)
      // Another title, a comic of that name: their own folder (comicstracker.py finds its own)
      expect(await folderOf({ id: 'anisama:manga:ragnarok', title: 'Solo Leveling : Ragnarok' })).toEqual({ dest: destFor('manga'), folder: null })
      expect(await folderOf({ id: 'anisama:manga:bone', title: 'Bone (1995)' })).toEqual({ dest: destFor('manga'), folder: null })
      expect(await folderOf({ id: 'comics:manga:bone_1995~t', title: 'Bone (1995)', media: bone })).toEqual({ dest: destFor('manga'), folder: null })
      // The anime of the same name is not the manga
      expect(await folderOf({ id: 'anisama:manga:frieren', title: 'Frieren', media: frieren })).toEqual({ dest: destFor('manga'), folder: null })
    } finally {
      await query('UPDATE media_items SET file_path = $2 WHERE id = $1', [solo, path.join(scans, 'Solo Leveling')])
    }
  })

  it('saves the new episodes next to the title: an anime found on movix goes with the animes', async () => {
    const res = await request(app).post('/api/downloads').set(admin)
      .send({ id: 'movix:tv:209867', title: 'Frieren', lang: 'VOSTFR', season: '1', episodes: [1], media: frieren })
    expect(res.status).toBe(201)
    const row = (await query<{ kind: string; dest_path: string }>('SELECT kind, dest_path FROM downloads WHERE id = $1', [res.body.data.id])).rows[0]
    expect(row).toEqual({ kind: 'serie', dest_path: animes })
    expect(libraryKind(row as never)).toBe('anime')                       // the anime library is scanned after it
    expect(libraryKind({ kind: 'serie', dest_path: series })).toBe('serie')
    expect((await request(app).post('/api/downloads').set(admin)
      .send({ id: 'movix:tv:209867', title: 'Frieren', lang: 'VOSTFR', season: '1', episodes: [2], media: '../x' })).status).toBe(422)
  })

  it('anime-sama is told the title’s folder: its episodes join the others, not a « Frieren » of its own', async () => {
    // The owner's server: episode 4 of One Piece made a second One Piece beside the first one
    fs.mkdirSync(path.join(animes, 'Sousou no Frieren (2023) [tmdbid-209867]'), { recursive: true })
    await query('UPDATE media_items SET file_path = $2 WHERE id = $1', [frieren, path.join(animes, 'Sousou no Frieren (2023) [tmdbid-209867]')])
    try {
      const res = await request(app).post('/api/downloads').set(admin)
        .send({ id: 'anisama:anime:frieren', title: 'Frieren', lang: 'VOSTFR', season: 'saison1', episodes: [3], media: frieren })
      expect(res.status).toBe(201)
      const row = (await query<{ dest_path: string; options: Record<string, string> }>('SELECT dest_path, options FROM downloads WHERE id = $1', [res.body.data.id])).rows[0]
      expect(row.dest_path).toBe(animes)
      expect(row.options.folder).toBe('Sousou no Frieren (2023) [tmdbid-209867]')
      const job = (await query<DownloadRow>('SELECT * FROM downloads WHERE id = $1', [res.body.data.id])).rows[0]
      expect(_test.argsFor(job)).toEqual(expect.arrayContaining(['--dest', animes, '--folder=Sousou no Frieren (2023) [tmdbid-209867]']))
      // Only a plain folder name of the library (never a path, never an option)
      for (const folder of ['../x', '..', '-x', 'a/b']) {
        expect(_test.argsFor({ ...job, options: { ...job.options, folder } }).some((a) => a.startsWith('--folder'))).toBe(false)
      }
      // The same episode asked from the Downloads page (no folder): already asked
      await query(`UPDATE downloads SET status = 'done' WHERE id = $1`, [res.body.data.id])
      const again = await request(app).post('/api/downloads').set(admin)
        .send({ id: 'anisama:anime:frieren', title: 'Frieren', lang: 'VOSTFR', season: 'saison1', episodes: [3] })
      expect(again.status).toBe(409)
      expect(again.body.details).toEqual(expect.objectContaining({ duplicate: true, items: [3] }))
    } finally {
      await query('UPDATE media_items SET file_path = $2 WHERE id = $1', [frieren, path.join(animes, 'Frieren')])
    }
  })

  it('asked from Téléchargements or a follow, on any site: the show already in the library gets the episodes', async () => {
    const folderOf = async (body: Record<string, unknown>) => {
      const res = await request(app).post('/api/downloads').set(admin).send({ force: true, ...body })
      expect(res.status).toBe(201)
      const job = (await query<DownloadRow>('SELECT * FROM downloads WHERE id = $1', [res.body.data.id])).rows[0]
      const args = _test.argsFor(job)
      return { dest: job.dest_path, folder: args.find((a) => a.startsWith('--folder='))?.slice(9) ?? null }
    }
    // (renamed for Jellyfin by a test above)
    const arcaneFolder = path.basename((await query<{ file_path: string }>('SELECT file_path FROM media_items WHERE id = $1', [arcane])).rows[0].file_path)
    // movix: its id is the TMDB series, whatever movix calls it
    expect(await folderOf({ id: 'movix:tv:94605', title: 'Arcane : League of Legends', lang: 'VF', season: '2', episodes: [1] }))
      .toEqual({ dest: series, folder: arcaneFolder })
    // A torrent: the TMDB id of its card
    expect(await folderOf({ id: 'torrent911:serie:51-arcane-s02-multi-1080p', title: 'Arcane : League of Legends', tmdb_id: 94605 }))
      .toEqual({ dest: series, folder: arcaneFolder })
    // anime-sama (no TMDB id): the same name, in whichever library the show is
    expect(await folderOf({ id: 'anisama:anime:frieren', title: 'Frieren', lang: 'VOSTFR', season: 'saison1', episodes: [5] }))
      .toEqual({ dest: animes, folder: 'Frieren' })
    expect(await folderOf({ id: 'movix:tv:209867', title: 'Frieren', lang: 'VOSTFR', season: '1', episodes: [5] }))
      .toEqual({ dest: animes, folder: 'Frieren' })                          // an anime found on movix: with the animes
    // Another show of that name (another TMDB series), a show the library does not have, a film: their own folder
    expect(await folderOf({ id: 'movix:tv:1', title: 'Arcane', lang: 'VF', season: '1', episodes: [1] })).toEqual({ dest: series, folder: null })
    expect(await folderOf({ id: 'oxtorrent:serie:77-the-bear-s01', title: 'The Bear' })).toEqual({ dest: series, folder: null })
    expect(await folderOf({ id: 'movix:movie:94605', title: 'Arcane', lang: 'VF' })).toEqual({ dest: destFor('film'), folder: null })
  })
})

describe('« Remplacer » on a film of the library', () => {
  const other = { Authorization: `Bearer ${makeToken('user', 'access', FIXTURES.other.id)}` }
  const films = path.join(OUT, 'films')
  const dir = path.join(films, 'Retrouvé (2011) [tmdbid-7711]')
  let film = ''
  let version = ''
  let unknown = ''
  const targetOf = async (id: string, as = admin) => (await request(app).get(`/api/downloads/media/${id}/target`).set(as)).body.data
  const shownTo = async (id: string, as: typeof admin) => (await request(app).get(`/api/media/${id}`).set(as)).body.data.replaceable

  beforeAll(async () => {
    // Its VF put there by hand, its VOSTFR downloaded by a « user » account then renamed (under its own id)
    fs.mkdirSync(dir, { recursive: true })
    const vf = path.join(dir, 'Retrouvé (2011).mp4')
    const vostfr = path.join(dir, 'Retrouvé (2011) - VOSTFR.mp4')
    const made = path.join(films, 'VOSTFR', 'Retrouve_2011.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=s=1280x720:d=2', '-f', 'lavfi', '-i', 'sine=d=2', '-metadata:s:a:0', 'language=fre', vf])
    fs.writeFileSync(vostfr, 'x')
    const row = async (title: string, file: string, tmdb: number | null, size: number, of: string | null = null) => (await query<{ id: string }>(
      `INSERT INTO media_items (type, title, year, tmdb_id, file_path, file_size, version_of) VALUES ('film', $1, 2011, $2, $3, $4, $5) RETURNING id`,
      [title, tmdb, file, size, of])).rows[0].id
    film = await row('Retrouvé', vf, 7711, 225_000)                    // (0.9 Mb/s: a real 720p)
    version = await row('Retrouvé', vostfr, 7711, 1, film)
    unknown = await row('Film de vacances', path.join(films, 'Vacances 2011.mp4'), null, 1)
    await query(`INSERT INTO media_renames (batch_id, media_item_id, title, from_path, to_path, seq) VALUES (uuid_generate_v4(), $1, 'Retrouvé', $2, $3, 0)`, [version, made, vostfr])
    await query(
      `INSERT INTO downloads (kind, source_script, source_id, title, status, options, progress, dest_path, created_by)
       VALUES ('film', 'movix', 'movix:movie:7711', 'Retrouvé', 'done', '{"lang": "VOSTFR"}', $1, $2, $3)`, [JSON.stringify({ files: [made] }), films, FIXTURES.user.id])
  })
  afterAll(async () => {
    await query('DELETE FROM media_renames WHERE media_item_id = $1', [version])
    await query('DELETE FROM media_items WHERE id = ANY($1::uuid[])', [[version, film, unknown]])
  })

  it('the very film on movix, found by its TMDB id, and what each of its files is', async () => {
    const target = await targetOf(film)
    expect(target).toMatchObject({ sources: ['movix'], source: 'movix', library: [], chapters: [], result: { id: 'movix:movie:7711', kind: 'film', title: 'Retrouvé', year: 2011 } })
    expect(target.files).toEqual([
      { id: film, label: 'VF · 720p', langs: ['VF'], shows: '720p', size: 225_000, replaceable: true },
      { id: version, label: 'VOSTFR', langs: ['VOSTFR'], shows: null, size: 1, replaceable: true },
    ])
    expect(calls().some((c) => c[0] === 'movix' && c.includes('--search') && c.includes('Retrouvé'))).toBe(false)
    // Opened from a version: the film
    expect(await targetOf(version)).toEqual(target)
    // A 720p that weighs nothing shows less than its size says
    await query('UPDATE media_items SET file_size = 20000 WHERE id = $1', [film])
    expect((await targetOf(film)).files[0]).toMatchObject({ label: 'VF · 720p', shows: '360p' })
  })

  it('the button: an admin everywhere, a « user » account on what it downloaded', async () => {
    expect([await shownTo(film, admin), await shownTo(film, user), await shownTo(film, other)]).toEqual([true, true, undefined])
    expect((await targetOf(film, user)).files.map((f: { replaceable: boolean }) => f.replaceable)).toEqual([false, true])
  })

  it('a film TMDB does not know: nothing can take its place, not even a film of that name', async () => {
    expect(await shownTo(unknown, admin)).toBeUndefined()
    expect(await targetOf(unknown)).toMatchObject({ result: null, error: 'Nexus n’a pas reconnu ce film : impossible de savoir lequel prendre sur movix' })
  })
})

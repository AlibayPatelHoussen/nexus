import fs from 'fs'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { groupFilmVersions } from '../../src/services/filmVersions'
import { MediaScanner } from '../../src/services/scanner'
import { FIXTURES, forgetSeen, makeToken, onlyTitlesIn } from '../helpers'

const admin = { Authorization: `Bearer ${makeToken('admin')}` }
const user = { Authorization: `Bearer ${makeToken('user')}` }
const ROOT = path.join(process.env.MEDIA_ROOT!, 'film-versions')
const FILMS = path.join(ROOT, 'films')
// (TMDB ids no other test uses: grouping is library-wide)
const TMDB = 9_990_001
const OTHER = 9_990_002

const write = (f: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x') }

async function film(file: string, tmdbId: number | null, ageMinutes: number, title = 'Le Film'): Promise<string> {
  write(file)
  const { rows } = await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path, tmdb_id, file_size, poster_path, created_at)
     VALUES ('film', $1, $2, $3, 1000, 'https://image.tmdb.org/p.jpg', NOW() - make_interval(mins => $4)) RETURNING id`,
    [title, file, tmdbId, ageMinutes])
  return rows[0].id
}
const versionOf = async (id: string) =>
  (await query<{ version_of: string | null }>('SELECT version_of FROM media_items WHERE id = $1', [id])).rows[0]?.version_of
const listed = async () =>
  ((await request(app).get('/api/media?type=film&limit=200').set(user)).body.data.items as { id: string }[]).map((m) => m.id)

const env = process.env.FILMS_PATH
beforeAll(() => onlyTitlesIn(ROOT))
beforeEach(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
  await forgetSeen('Le Film')
  process.env.FILMS_PATH = FILMS
})
afterAll(async () => {
  process.env.FILMS_PATH = env
  fs.rmSync(ROOT, { recursive: true, force: true })
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
})

describe('Versions of a film', () => {
  it('two files of the same film are one title: the first added, the other its version', async () => {
    const vf = await film(path.join(FILMS, 'Le Film (2020)', 'Le.Film.2020.MULTi.1080p.mkv'), TMDB, 60)
    const vostfr = await film(path.join(FILMS, 'VOSTFR', 'Le_Film_2020.mp4'), TMDB, 10)
    const other = await film(path.join(FILMS, 'Autre (2021)', 'Autre.mkv'), OTHER, 5, 'Autre')
    const unknown = await film(path.join(FILMS, 'Inconnu.mkv'), null, 1, 'Inconnu')

    expect(await groupFilmVersions()).toBeGreaterThanOrEqual(1)
    expect(await versionOf(vostfr)).toBe(vf)
    expect(await versionOf(vf)).toBeNull()
    expect(await versionOf(other)).toBeNull()
    expect(await versionOf(unknown)).toBeNull()
    // Nothing changes a second time
    await groupFilmVersions()
    expect(await versionOf(vostfr)).toBe(vf)

    const ids = await listed()
    expect(ids).toEqual(expect.arrayContaining([vf, other, unknown]))
    expect(ids).not.toContain(vostfr)
    expect(((await request(app).get('/api/media/recent?type=film&limit=50').set(user)).body.data as { id: string }[]).map((m) => m.id)).not.toContain(vostfr)

    // The title with its versions (the title first; labels from the names when the files are not videos)
    const page = (await request(app).get(`/api/media/${vf}`).set(user)).body.data
    expect(page.versions.map((v: { id: string }) => v.id)).toEqual([vf, vostfr])
    expect(page.versions[0]).toMatchObject({ label: 'MULTi · 1080p', languages: 'MULTi', audio: 'multi', main: true })
    expect(page.versions[1]).toMatchObject({ label: 'VOSTFR', languages: 'VOSTFR', audio: 'vo', main: false })
    // The address of a version gives its film
    expect((await request(app).get(`/api/media/${vostfr}`).set(user)).body.data.id).toBe(vf)
    // A film with one file: no versions
    expect((await request(app).get(`/api/media/${other}`).set(user)).body.data.versions).toBeUndefined()
  })

  it('progress, « Ma liste » are the film’s, whichever version is watched or was before', async () => {
    const a = await film(path.join(FILMS, 'A', 'Le.Film.VF.mkv'), TMDB, 60)
    const b = await film(path.join(FILMS, 'B', 'Le.Film.VOSTFR.mkv'), TMDB, 10)
    // Watched and listed before the two were grouped
    await request(app).post(`/api/media/${b}/progress`).set(user).send({ progress: 600, duration: 6000 })
    await request(app).post(`/api/media/${b}/favorite`).set(user)

    await groupFilmVersions()
    expect((await request(app).get(`/api/media/${a}/progress`).set(user)).body.data).toMatchObject({ progress: 600 })
    const favs = (await request(app).get('/api/media/favorites').set(user)).body.data as { id: string }[]
    expect(favs.map((f) => f.id)).toContain(a)
    expect(favs.map((f) => f.id)).not.toContain(b)

    // Saved from the version's address: the film's progress, « Reprendre » shows the film
    await request(app).post(`/api/media/${b}/progress`).set(user).send({ progress: 900, duration: 6000 })
    expect((await request(app).get(`/api/media/${a}/progress`).set(user)).body.data).toMatchObject({ progress: 900 })
    expect((await request(app).get(`/api/media/${b}/progress`).set(user)).body.data).toMatchObject({ progress: 900 })
    const cont = (await request(app).get('/api/media/continue').set(user)).body.data as { id: string }[]
    expect(cont.map((m) => m.id)).toContain(a)
    expect(cont.map((m) => m.id)).not.toContain(b)
    const rows = await query('SELECT media_item_id FROM watch_history WHERE user_id = $1 AND media_item_id = ANY($2::uuid[])', [FIXTURES.user.id, [a, b]])
    expect(rows.rows).toEqual([{ media_item_id: a }])
  })

  it('« Supprimer cette version »: its file only; the film’s own file gone, the next version is the film', async () => {
    const dir = path.join(FILMS, 'Le Film (2020) [tmdbid-9990001]')
    const a = await film(path.join(dir, 'Le Film (2020).mkv'), TMDB, 60)
    write(path.join(dir, 'Le Film (2020).fr.srt'))
    const b = await film(path.join(dir, 'Le Film (2020) - VOSTFR.mkv'), TMDB, 10)
    const c = await film(path.join(dir, 'Le Film (2020) - 4K.mkv'), TMDB, 5)
    await groupFilmVersions()
    await request(app).post(`/api/media/${a}/progress`).set(user).send({ progress: 1200, duration: 6000 })

    // The film's own file: deleted alone (its subtitles with it), B becomes the film with the progress
    const res = await request(app).delete(`/api/media/${a}?only=1`).set(admin)
    expect(res.status).toBe(200)
    expect(fs.readdirSync(dir).sort()).toEqual(['Le Film (2020) - 4K.mkv', 'Le Film (2020) - VOSTFR.mkv'])
    expect(await versionOf(b)).toBeNull()
    expect(await versionOf(c)).toBe(b)
    expect((await request(app).get(`/api/media/${b}/progress`).set(user)).body.data).toMatchObject({ progress: 1200 })
    expect(await listed()).toContain(b)

    // The whole film: every version, and the folder that held only them
    expect((await request(app).delete(`/api/media/${b}`).set(admin)).status).toBe(200)
    expect(fs.existsSync(dir)).toBe(false)
    expect((await query('SELECT 1 FROM media_items WHERE id = ANY($1::uuid[])', [[b, c]])).rows).toHaveLength(0)
  })

  it('a version whose file disappears: forgotten, the film stays; the film’s own file disappears: the version takes over', async () => {
    const a = await film(path.join(FILMS, 'A', 'Le.Film.VF.mkv'), TMDB, 60)
    const b = await film(path.join(FILMS, 'B', 'Le.Film.VOSTFR.mkv'), TMDB, 10)
    await groupFilmVersions()
    await request(app).post(`/api/media/${b}/favorite`).set(user)

    fs.rmSync(path.join(FILMS, 'A'), { recursive: true })
    await MediaScanner.pruneDeleted('film')
    expect(await versionOf(b)).toBeNull()
    const favs = (await request(app).get('/api/media/favorites').set(user)).body.data as { id: string }[]
    expect(favs.map((f) => f.id)).toContain(b)
    expect((await request(app).get(`/api/media/${b}`).set(user)).body.data.versions).toBeUndefined()
  })

  it('the scanner reads every video of a film’s folder (its versions) and the folder’s TMDB id', async () => {
    const dir = path.join(FILMS, 'Le Film (2020) [tmdbid-9990001]')
    write(path.join(dir, 'Le Film (2020) - VF.mkv'))
    write(path.join(dir, 'Le Film (2020) - VOSTFR.mkv'))
    write(path.join(dir, 'Le Film (2020)-trailer.mp4'))
    write(path.join(dir, 'sample.mkv'))
    await MediaScanner.scanFilms()
    const { rows } = await query<{ file_path: string; tmdb_id: number; version_of: string | null }>(
      `SELECT file_path, tmdb_id, version_of FROM media_items WHERE file_path LIKE $1 || '%' ORDER BY file_path`, [dir])
    expect(rows.map((r) => path.basename(r.file_path))).toEqual(['Le Film (2020) - VF.mkv', 'Le Film (2020) - VOSTFR.mkv'])
    expect(rows.every((r) => r.tmdb_id === TMDB)).toBe(true)
    expect(rows.filter((r) => r.version_of === null)).toHaveLength(1)
  })
})

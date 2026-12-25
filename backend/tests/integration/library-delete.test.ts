import fs from 'fs'
import os from 'os'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { makeToken } from '../helpers'

const admin = { Authorization: `Bearer ${makeToken('admin')}` }
const user = { Authorization: `Bearer ${makeToken('user')}` }
const ROOT = path.join(process.env.MEDIA_ROOT!, 'library-delete')

const write = (f: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x') }

async function media(type: string, filePath: string, title = 'Titre test'): Promise<string> {
  const { rows } = await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path) VALUES ($1, $2, $3)
     ON CONFLICT (file_path) DO UPDATE SET title = EXCLUDED.title RETURNING id`, [type, title, filePath])
  return rows[0].id
}

const exists = async (table: string, id: string) =>
  (await query(`SELECT 1 FROM ${table} WHERE id = $1`, [id])).rows.length > 0

beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }) })
afterAll(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
})

describe('DELETE /api/media/:id — deleted everywhere', () => {
  // (its downloads and follow: tests in downloads.test.ts, which owns the downloads table)
  it('a series: its folder, its row and episodes', async () => {
    const dir = path.join(ROOT, 'series', 'Ma Série')
    const ep = path.join(dir, 'VF', 'Saison_1', 'E01.mp4')
    write(ep)
    const id = await media('serie', dir)
    const epRow = await query<{ id: string }>(
      `INSERT INTO episodes (media_item_id, season, episode_number, file_path) VALUES ($1, 1, 1, $2) RETURNING id`, [id, ep])

    const res = await request(app).delete(`/api/media/${id}`).set(admin)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ files: [dir] })
    expect(fs.existsSync(dir)).toBe(false)
    expect(fs.existsSync(path.join(ROOT, 'series'))).toBe(true)
    expect(await exists('media_items', id)).toBe(false)
    expect(await exists('episodes', epRow.rows[0].id)).toBe(false)
  })

  it('a folder’s name is taken letter by letter: « Labo_Serie » never takes « Labo Serie » with it', async () => {
    const names = ['Labo_Serie', 'Labo Serie', 'Labo-Serie', 'Labo%', 'Labo_Serie 2']
    const show: Record<string, { id: string; episode: string }> = {}
    for (const name of names) {
      const dir = path.join(ROOT, 'series', name)
      const ep = path.join(dir, 'E01.mp4')
      write(ep)
      const id = await media('serie', dir, name)
      const { rows } = await query<{ id: string }>(
        `INSERT INTO episodes (media_item_id, season, episode_number, file_path) VALUES ($1, 1, 1, $2) RETURNING id`, [id, ep])
      show[name] = { id, episode: rows[0].id }
    }
    const left = async () => {
      const there: string[] = []
      for (const n of names) if (await exists('media_items', show[n].id) && await exists('episodes', show[n].episode)) there.push(n)
      return there
    }
    expect((await request(app).delete(`/api/media/${show['Labo_Serie'].id}`).set(admin)).status).toBe(200)
    expect(await left()).toEqual(['Labo Serie', 'Labo-Serie', 'Labo%', 'Labo_Serie 2'])
    expect((await request(app).delete(`/api/media/${show['Labo%'].id}`).set(admin)).status).toBe(200)
    expect(await left()).toEqual(['Labo Serie', 'Labo-Serie', 'Labo_Serie 2'])
  })

  it('a film alone in its folder: the whole folder', async () => {
    const film = path.join(ROOT, 'films', 'Film (2024)', 'Film.2024.1080p.mkv')
    write(film)
    write(path.join(ROOT, 'films', 'Film (2024)', 'Film.srt'))
    const id = await media('film', film)
    expect((await request(app).delete(`/api/media/${id}`).set(admin)).status).toBe(200)
    expect(fs.existsSync(path.dirname(film))).toBe(false)
    expect(await exists('media_items', id)).toBe(false)
  })

  it('a film next to others (language folder, collection): only its file and what goes with it', async () => {
    const dir = path.join(ROOT, 'films', 'VF')
    const film = path.join(dir, 'Titre_2020.mp4')
    for (const f of ['Titre_2020.mp4', 'Titre_2020.fr.srt', '.Titre_2020.mp4.nexus.json', 'Titre_2020.part2.mp4', 'Autre_2019.mp4']) {
      write(path.join(dir, f))
    }
    const id = await media('film', film)
    expect((await request(app).delete(`/api/media/${id}`).set(admin)).status).toBe(200)
    expect(fs.readdirSync(dir).sort()).toEqual(['Autre_2019.mp4', 'Titre_2020.part2.mp4'])

    // A collection folder with another film in a sub-folder is not deleted whole
    const coll = path.join(ROOT, 'films', 'Collection')
    write(path.join(coll, 'Un.mkv'))
    write(path.join(coll, 'Deux', 'Deux.mkv'))
    const id2 = await media('film', path.join(coll, 'Un.mkv'))
    expect((await request(app).delete(`/api/media/${id2}`).set(admin)).status).toBe(200)
    expect(fs.existsSync(path.join(coll, 'Deux', 'Deux.mkv'))).toBe(true)
    expect(fs.existsSync(path.join(coll, 'Un.mkv'))).toBe(false)
  })

  it('files already gone: the title is still removed', async () => {
    const id = await media('film', path.join(ROOT, 'films', 'Parti.mkv'))
    expect((await request(app).delete(`/api/media/${id}`).set(admin)).status).toBe(200)
    expect(await exists('media_items', id)).toBe(false)
  })

  it('never outside the library, nor a library folder itself', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-outside-'))
    const file = path.join(outside, 'film.mkv')
    write(file)
    const id = await media('film', file)
    const res = await request(app).delete(`/api/media/${id}`).set(admin)
    expect(res.status).toBe(403)
    expect(fs.existsSync(file)).toBe(true)
    expect(await exists('media_items', id)).toBe(true)
    await query('DELETE FROM media_items WHERE id = $1', [id])
    fs.rmSync(outside, { recursive: true, force: true })

    const rootId = await media('serie', process.env.MEDIA_ROOT!)
    expect((await request(app).delete(`/api/media/${rootId}`).set(admin)).status).toBe(403)
    expect(fs.existsSync(process.env.MEDIA_ROOT!)).toBe(true)
    await query('DELETE FROM media_items WHERE id = $1', [rootId])
  })

  it('admin only', async () => {
    const film = path.join(ROOT, 'films', 'Garde.mkv')
    write(film)
    const id = await media('film', film)
    expect((await request(app).delete(`/api/media/${id}`).set(user)).status).toBe(403)
    expect(fs.existsSync(film)).toBe(true)
  })
})

describe('File manager deletion', () => {
  it('the library forgets the deleted title at once (no rescan)', async () => {
    const dir = path.join(ROOT, 'animes', 'Mon Anime')
    write(path.join(dir, 'ep01.mp4'))
    const id = await media('anime', dir)
    const res = await request(app).post('/api/files/delete').set(admin).send({ paths: [dir] })
    expect(res.status).toBe(200)
    expect(await exists('media_items', id)).toBe(false)
  })
})

describe('POST /api/media/:id/episodes|chapters/delete — some episodes / chapters only', () => {
  it('episodes: each with its versions and subtitles, the show and the other episodes stay', async () => {
    const dir = path.join(ROOT, 'series', 'Une Série')
    const vf1 = path.join(dir, 'VF', 'Saison_1', 'E01.mp4')
    const vo1 = path.join(dir, 'VOSTFR', 'Saison_1', 'E01.mp4')
    const sub = path.join(dir, 'VOSTFR', 'Saison_1', 'E01.fr.srt')
    const vf2 = path.join(dir, 'VF', 'Saison_1', 'E02.mp4')
    const vf3 = path.join(dir, 'VF', 'Saison_1', 'E03.mp4')
    for (const f of [vf1, vo1, sub, vf2, vf3]) write(f)
    const id = await media('serie', dir)
    const ep = async (n: number, f: string, of: string | null = null) => (await query<{ id: string }>(
      'INSERT INTO episodes (media_item_id, season, episode_number, file_path, version_of) VALUES ($1, 1, $2, $3, $4) RETURNING id',
      [id, n, f, of])).rows[0].id
    const e1 = await ep(1, vf1)
    const e1vo = await ep(1, vo1, e1)
    const e2 = await ep(2, vf2)
    const e3 = await ep(3, vf3)

    expect((await request(app).post(`/api/media/${id}/episodes/delete`).set(user).send({ ids: [e1] })).status).toBe(403)
    expect((await request(app).post(`/api/media/${id}/episodes/delete`).set(admin).send({ ids: [] })).status).toBe(400)

    const res = await request(app).post(`/api/media/${id}/episodes/delete`).set(admin).send({ ids: [e1, e2] })
    expect(res.status).toBe(200)
    expect(res.body.data.episodes).toBe(3)
    for (const f of [vf1, vo1, sub, vf2]) expect(fs.existsSync(f)).toBe(false)
    expect(fs.existsSync(vf3)).toBe(true)
    for (const e of [e1, e1vo, e2]) expect(await exists('episodes', e)).toBe(false)
    expect(await exists('episodes', e3)).toBe(true)
    expect(await exists('media_items', id)).toBe(true)
  })

  it('episodes of another title are never touched', async () => {
    const a = path.join(ROOT, 'series', 'A'), b = path.join(ROOT, 'series', 'B')
    write(path.join(b, 'E01.mp4'))
    const idA = await media('serie', a, 'A'), idB = await media('serie', b, 'B')
    const { rows } = await query<{ id: string }>(
      'INSERT INTO episodes (media_item_id, season, episode_number, file_path) VALUES ($1, 1, 1, $2) RETURNING id', [idB, path.join(b, 'E01.mp4')])
    expect((await request(app).post(`/api/media/${idA}/episodes/delete`).set(admin).send({ ids: [rows[0].id] })).status).toBe(404)
    expect(fs.existsSync(path.join(b, 'E01.mp4'))).toBe(true)
  })

  it('chapters: a .cbz, a folder of pages; the manga and the other chapters stay', async () => {
    const dir = path.join(ROOT, 'manga', 'Un Manga')
    const cbz = path.join(dir, 'VF', 'Chapitre 1.cbz')
    const pages = path.join(dir, 'VF', 'Chapitre 2')
    const keep = path.join(dir, 'VF', 'Chapitre 3.cbz')
    write(cbz); write(path.join(pages, '001.jpg')); write(keep)
    const id = await media('manga', dir)
    const ch = async (n: number, f: string) => (await query<{ id: string }>(
      `INSERT INTO chapters (media_item_id, chapter_number, folder_path, language) VALUES ($1, $2, $3, 'VF') RETURNING id`, [id, n, f])).rows[0].id
    const c1 = await ch(1, cbz), c2 = await ch(2, pages), c3 = await ch(3, keep)

    const res = await request(app).post(`/api/media/${id}/chapters/delete`).set(admin).send({ ids: [c1, c2] })
    expect(res.status).toBe(200)
    expect(res.body.data.chapters).toBe(2)
    expect(fs.existsSync(cbz)).toBe(false)
    expect(fs.existsSync(pages)).toBe(false)
    expect(fs.existsSync(keep)).toBe(true)
    expect(await exists('chapters', c1)).toBe(false)
    expect(await exists('chapters', c3)).toBe(true)
    expect(await exists('media_items', id)).toBe(true)
  })
})

import fs from 'fs'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { forgetPaths } from '../../src/services/libraryDelete'
import { scanShowEpisodes } from '../../src/services/scanner'
import { FIXTURES, forgetSeen, makeToken } from '../helpers'

const user = { Authorization: `Bearer ${makeToken('user')}` }
const ROOT = path.join(process.env.MEDIA_ROOT!, 'episode-versions')
const SHOW = path.join(ROOT, 'series', 'La_Serie')

const write = (f: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x') }
const file = (rel: string) => path.join(SHOW, rel)

async function show(): Promise<string> {
  const { rows } = await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path) VALUES ('serie', 'La Série', $1) RETURNING id`, [SHOW])
  return rows[0].id
}
const episodeAt = async (rel: string) =>
  (await query<{ id: string; version_of: string | null }>('SELECT id, version_of FROM episodes WHERE file_path = $1', [file(rel)])).rows[0]
const history = async (mediaId: string) =>
  (await query<{ episode_id: string; progress: number; completed: boolean }>(
    'SELECT episode_id, progress, completed FROM watch_history WHERE user_id = $1 AND media_item_id = $2 ORDER BY progress',
    [FIXTURES.user.id, mediaId])).rows

beforeEach(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
  await forgetSeen('La Série')
})
afterAll(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
})

describe('Versions of an episode (VF / VOSTFR)', () => {
  it('the same season and number in VF and in VOSTFR is one episode with two versions', async () => {
    // movix: « VF/Saison_1/E01_-_Pilote.mp4 »; numberless files are numbered per language
    for (const f of ['VF/Saison_1/E01_-_Pilote.mp4', 'VF/Saison_1/E02_-_Suite.mp4', 'VOSTFR/Saison_1/E01_-_Pilote.mp4',
      'VF/Saison_2/alpha.mp4', 'VOSTFR/Saison_2/alpha.mp4']) write(file(f))
    const id = await show()
    expect(await scanShowEpisodes(SHOW, id)).toBe(5)

    const vf1 = await episodeAt('VF/Saison_1/E01_-_Pilote.mp4')
    const vo1 = await episodeAt('VOSTFR/Saison_1/E01_-_Pilote.mp4')
    expect(vf1.version_of).toBeNull()
    expect(vo1.version_of).toBe(vf1.id)
    expect((await episodeAt('VF/Saison_1/E02_-_Suite.mp4')).version_of).toBeNull()
    expect((await episodeAt('VOSTFR/Saison_2/alpha.mp4')).version_of).toBe((await episodeAt('VF/Saison_2/alpha.mp4')).id)
    // A second scan changes nothing
    await scanShowEpisodes(SHOW, id)
    expect((await episodeAt('VOSTFR/Saison_1/E01_-_Pilote.mp4')).version_of).toBe(vf1.id)

    const page = (await request(app).get(`/api/media/${id}`).set(user)).body.data
    expect(page.episodes.map((e: { season: number; episodeNumber: number }) => `${e.season}x${e.episodeNumber}`)).toEqual(['1x1', '1x2', '2x1'])
    const first = page.episodes[0]
    expect(first.id).toBe(vf1.id)
    expect(first.versions.map((v: { id: string }) => v.id)).toEqual([vf1.id, vo1.id])
    expect(first.versions[0]).toMatchObject({ label: 'VF', languages: 'VF', audio: 'fr', main: true })
    expect(first.versions[1]).toMatchObject({ label: 'VOSTFR', languages: 'VOSTFR', audio: 'vo', main: false })
    expect(page.episodes[1].versions).toBeUndefined()
    // The series' size counts every file
    expect(page.fileSize).toBe(5)
    // The languages to choose from, with how many episodes each one has
    expect(page.versionLanguages).toEqual([{ label: 'VF', episodes: 3 }, { label: 'VOSTFR', episodes: 2 }])
  })

  it('« VOSTA/ » (movix: English subtitles) is a language too', async () => {
    for (const f of ['VF/Saison_1/E01.mp4', 'VOSTA/Saison_1/E01.mp4', 'VOSTA/Saison_1/E02.mp4']) write(file(f))
    const id = await show()
    await scanShowEpisodes(SHOW, id)
    const page = (await request(app).get(`/api/media/${id}`).set(user)).body.data
    expect(page.episodes[0].versions.map((v: { label: string; audio: string }) => [v.label, v.audio])).toEqual([['VF', 'fr'], ['VOSTA', 'vo']])
    expect(page.versionLanguages).toEqual([{ label: 'VF', episodes: 1 }, { label: 'VOSTA', episodes: 2 }])
  })

  it('anime-sama folders « Saison1 — VF » / « Saison1 — VOSTFR » too', async () => {
    for (const f of ['Saison1 — VOSTFR/Episode 1.mp4', 'Saison1 — VOSTFR/Episode 2.mp4', 'Saison1 — VF/Episode 1.mp4']) write(file(f))
    const id = await show()
    await scanShowEpisodes(SHOW, id)
    // Found in the same scan: the first by name is the episode, the other its version
    const vf = await episodeAt('Saison1 — VF/Episode 1.mp4')
    expect((await episodeAt('Saison1 — VOSTFR/Episode 1.mp4')).version_of).toBe(vf.id)
    const page = (await request(app).get(`/api/media/${id}`).set(user)).body.data
    expect(page.episodes).toHaveLength(2)
    expect(page.episodes[0].versions.map((v: { label: string }) => v.label)).toEqual(['VF', 'VOSTFR'])
  })

  it('progress and « vu » are the episode’s, whichever version is watched or was before', async () => {
    for (const f of ['VF/Saison_1/E01.mp4', 'VF/Saison_1/E02.mp4', 'VOSTFR/Saison_1/E01.mp4', 'VOSTFR/Saison_1/E02.mp4']) write(file(f))
    const id = await show()
    // Before versions: the VOSTFR of E02 was watched on its own row
    await scanShowEpisodes(SHOW, id)
    const vo2 = await episodeAt('VOSTFR/Saison_1/E02.mp4')
    const vf2 = await episodeAt('VF/Saison_1/E02.mp4')
    await query('UPDATE episodes SET version_of = NULL WHERE media_item_id = $1', [id])
    await query(
      `INSERT INTO watch_history (user_id, media_item_id, episode_id, progress, duration, completed) VALUES ($1, $2, $3, 600, 1200, FALSE)`,
      [FIXTURES.user.id, id, vo2.id])
    await scanShowEpisodes(SHOW, id)
    expect(await history(id)).toEqual([{ episode_id: vf2.id, progress: 600, completed: false }])

    // Watching a version saves the episode's progress, and reads it back
    const vf1 = await episodeAt('VF/Saison_1/E01.mp4')
    const vo1 = await episodeAt('VOSTFR/Saison_1/E01.mp4')
    await request(app).post(`/api/media/${id}/progress`).set(user).send({ progress: 300, duration: 1200, episodeId: vo1.id }).expect(200)
    const back = (await request(app).get(`/api/media/${id}/progress?episodeId=${vo1.id}`).set(user)).body.data
    expect(back).toMatchObject({ progress: 300, episodeId: vf1.id })
    expect((await history(id)).map((h) => h.episode_id)).toEqual([vf1.id, vf2.id])

    // « Marquer comme vu » on a version marks the episode
    const marked = (await request(app).post(`/api/media/${id}/episodes/watched`).set(user)
      .send({ episodeIds: [vo2.id], watched: true }).expect(200)).body.data as { episodeId: string; completed: boolean }[]
    expect(marked.find((m) => m.episodeId === vf2.id)?.completed).toBe(true)
    expect(marked.some((m) => m.episodeId === vo2.id)).toBe(false)
  })

  it('the VF deleted: the VOSTFR becomes the episode and keeps « vu »', async () => {
    for (const f of ['VF/Saison_1/E01.mp4', 'VOSTFR/Saison_1/E01.mp4', 'VF/Saison_1/E02.mp4', 'VOSTFR/Saison_1/E02.mp4']) write(file(f))
    const id = await show()
    await scanShowEpisodes(SHOW, id)
    const vf1 = await episodeAt('VF/Saison_1/E01.mp4')
    const vo1 = await episodeAt('VOSTFR/Saison_1/E01.mp4')
    const vf2 = await episodeAt('VF/Saison_1/E02.mp4')
    const vo2 = await episodeAt('VOSTFR/Saison_1/E02.mp4')
    await request(app).post(`/api/media/${id}/episodes/watched`).set(user).send({ episodeIds: [vf1.id, vf2.id], watched: true }).expect(200)

    // The file goes, then a scan (E01)
    fs.rmSync(file('VF/Saison_1/E01.mp4'))
    await scanShowEpisodes(SHOW, id)
    expect(await episodeAt('VF/Saison_1/E01.mp4')).toBeUndefined()
    expect((await episodeAt('VOSTFR/Saison_1/E01.mp4')).version_of).toBeNull()

    // Deleted from Nexus (file manager, « Supprimer »): forgetPaths (E02)
    fs.rmSync(file('VF/Saison_1/E02.mp4'))
    await forgetPaths([file('VF/Saison_1/E02.mp4')])
    expect((await episodeAt('VOSTFR/Saison_1/E02.mp4')).version_of).toBeNull()

    expect(await history(id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ episode_id: vo1.id, completed: true }),
      expect.objectContaining({ episode_id: vo2.id, completed: true }),
    ]))
    const page = (await request(app).get(`/api/media/${id}`).set(user)).body.data
    expect(page.episodes.map((e: { id: string; versions?: unknown }) => [e.id, e.versions])).toEqual([[vo1.id, undefined], [vo2.id, undefined]])
    expect(page.versionLanguages).toBeUndefined()
  })
})

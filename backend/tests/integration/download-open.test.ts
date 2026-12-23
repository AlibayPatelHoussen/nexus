import { randomUUID } from 'crypto'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { makeToken } from '../helpers'

// « Ouvrir » on a finished download: its files were renamed for Jellyfin once it finished
// (services/renamer.ts, on by default) — the title is found where they are now
const admin = { Authorization: `Bearer ${makeToken('admin')}` }
const ROOT = '/srv/nexus-test-open/series'
const OLD = `${ROOT}/Show/Saison 1/Episode 1.mkv`
const NEW = `${ROOT}/Show (2020) [tmdbid-77]/Season 01/Show S01E01.mkv`
let mediaId = ''
let episodeId = ''
let downloadId = ''

beforeAll(async () => {
  mediaId = (await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path) VALUES ('serie', 'Show', $1) RETURNING id`, [`${ROOT}/Show (2020) [tmdbid-77]`])).rows[0].id
  episodeId = (await query<{ id: string }>(
    `INSERT INTO episodes (media_item_id, season, episode_number, file_path) VALUES ($1, 1, 1, $2) RETURNING id`, [mediaId, NEW])).rows[0].id
  await query(
    `INSERT INTO media_renames (batch_id, media_item_id, title, from_path, to_path, seq, auto) VALUES ($1, $2, 'Show', $3, $4, 0, TRUE)`,
    [randomUUID(), mediaId, OLD, NEW])
  downloadId = (await query<{ id: string }>(
    `INSERT INTO downloads (kind, source_script, source_id, title, status, progress)
     VALUES ('serie', 'movix', 'movix:tv:77', 'Show', 'done', $1::jsonb) RETURNING id`,
    [JSON.stringify({ files: [OLD] })])).rows[0].id
})

afterAll(async () => {
  await query('DELETE FROM downloads WHERE id = $1', [downloadId])
  await query('DELETE FROM media_renames WHERE media_item_id = $1', [mediaId])
  await query('DELETE FROM media_items WHERE id = $1', [mediaId])
})

it('« Ouvrir » follows the files renamed for Jellyfin to the episode', async () => {
  const res = await request(app).get(`/api/downloads/${downloadId}/open`).set(admin)
  expect(res.status).toBe(200)
  expect(res.body.data).toEqual({ mediaId, episodeId, reader: 'player' })
})

it('renamed, then the episode gone from the library: still the title it was renamed into', async () => {
  await query('DELETE FROM episodes WHERE id = $1', [episodeId])
  const res = await request(app).get(`/api/downloads/${downloadId}/open`).set(admin)
  expect(res.status).toBe(200)
  expect(res.body.data).toEqual({ mediaId, reader: 'player' })
})

it('a title whose folder only looks like the download’s is not it (« _ » is a letter like another)', async () => {
  const near = (await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path) VALUES ('serie', 'Near', $1) RETURNING id`, [`${ROOT}/Ma_Serie`])).rows[0].id
  const files = (file: string) => query(`UPDATE downloads SET progress = $2::jsonb WHERE id = $1`, [downloadId, JSON.stringify({ files: [file] })])
  await files(`${ROOT}/Ma Serie/E1.mkv`)
  expect((await request(app).get(`/api/downloads/${downloadId}/open`).set(admin)).status).toBe(404)
  await files(`${ROOT}/Ma_Serie/E1.mkv`)
  expect((await request(app).get(`/api/downloads/${downloadId}/open`).set(admin)).body.data).toEqual({ mediaId: near, reader: 'player' })
  await query('DELETE FROM media_items WHERE id = $1', [near])
})

it('nothing of it in the library: « pas encore dans la bibliothèque »', async () => {
  await query(`UPDATE downloads SET progress = $2::jsonb WHERE id = $1`, [downloadId, JSON.stringify({ files: [`${ROOT}/Other/E1.mkv`] })])
  expect((await request(app).get(`/api/downloads/${downloadId}/open`).set(admin)).status).toBe(404)
})

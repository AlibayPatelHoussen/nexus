import http from 'http'
import type { AddressInfo } from 'net'
import zlib from 'zlib'
import { query } from '../../src/config/database'

/** The IMDb dataset served by a small server: whole, cut halfway, or going silent */
let mode: 'whole' | 'cut' | 'silent' = 'whole'
const FILE = '/nexus-test-imdb/film'
const gz = zlib.gzipSync(['tconst\taverageRating\tnumVotes',
  ...Array.from({ length: 200_000 }, (_, i) => `tt${10_000_000 + i}\t5.0\t10`), 'tt99800001\t8.7\t1234'].join('\n'))
const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Length': gz.length })
  if (mode === 'whole') { res.end(gz); return }
  res.write(gz.subarray(0, gz.length / 2))
  if (mode === 'cut') setTimeout(() => res.socket?.destroy(), 50)
})

let imdb: typeof import('../../src/services/imdb')
beforeAll(async () => {
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r) })
  // (read when the service loads)
  process.env.IMDB_RATINGS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/title.ratings.tsv.gz`
  imdb = await import('../../src/services/imdb')
})
beforeEach(async () => {
  await query('DELETE FROM media_items WHERE file_path = $1', [FILE])
  await query(`INSERT INTO media_items (type, title, file_path, imdb_id) VALUES ('film', 'Noté', $1, 'tt99800001')`, [FILE])
})
afterAll(async () => {
  await query('DELETE FROM media_items WHERE file_path = $1', [FILE])
  server.closeAllConnections()
  server.close()
})
const rating = async () => (await query<{ r: string | null }>('SELECT imdb_rating AS r FROM media_items WHERE file_path = $1', [FILE])).rows[0].r

describe('IMDb ratings', () => {
  it('the ratings of the library’s titles, to the last line of the file', async () => {
    mode = 'whole'
    expect(await imdb.refreshImdbRatings()).toBeGreaterThanOrEqual(1)
    expect(Number(await rating())).toBe(8.7)
  })

  it('a connection cut or silent halfway is an error, never an endless wait; the next run works', async () => {
    mode = 'cut'
    await expect(imdb.refreshImdbRatings()).rejects.toThrow()
    mode = 'silent'
    await expect(imdb.refreshImdbRatings(500)).rejects.toThrow()
    expect(await rating()).toBeNull()
    mode = 'whole'
    await imdb.refreshImdbRatings()
    expect(Number(await rating())).toBe(8.7)
  })
})

import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { makeToken } from '../helpers'

const auth = { Authorization: `Bearer ${makeToken('user')}` }
const PREFIX = '/tmp/nexus-search-test/'
const TITLES = [
  'Pokémon Xylophane', 'Spider-Man : Zorblax', "L'Été de Quorvel", 'Interstellar Vrombak',
  'Gravelorn', 'Graveloun', 'Œuvre Brakmar', '進撃の巨人 Wexlo',
]

beforeAll(async () => {
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [PREFIX])
  for (const [n, title] of TITLES.entries()) {
    await query(`INSERT INTO media_items (type, title, file_path) VALUES ('film', $1, $2)`, [title, `${PREFIX}${n}`])
  }
})
afterAll(async () => { await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [PREFIX]) })

const search = async (q: string, extra: Record<string, string> = {}) =>
  ((await request(app).get('/api/media').set(auth).query({ type: 'film', search: q, limit: '50', ...extra })).body.data.items as { title: string }[])
    .map((m) => m.title).filter((t) => TITLES.includes(t))

describe('library search', () => {
  it('does not mind accents, case, spaces or punctuation', async () => {
    expect(await search('pokemon xylophane')).toEqual(['Pokémon Xylophane'])
    expect(await search('POKÉMON')).toEqual(['Pokémon Xylophane'])
    expect(await search('spiderman zorblax')).toEqual(['Spider-Man : Zorblax'])
    expect(await search('lete de quorvel')).toEqual(["L'Été de Quorvel"])
    expect(await search('ete quorvel')).toEqual(["L'Été de Quorvel"])   // a word left out: close enough
    expect(await search('oeuvre brakmar')).toEqual(['Œuvre Brakmar'])
    expect(await search('進撃の巨人')).toEqual(['進撃の巨人 Wexlo'])  // other scripts, as typed
  })

  it('finds close spellings too, after what contains the search', async () => {
    expect(await search('interstelar vrombak')).toEqual(['Interstellar Vrombak'])
    expect(await search('pokemn xylophane')).toEqual(['Pokémon Xylophane'])
    // « Gravelorn » contains it: first, whatever the sort; « Graveloun » is only close
    expect(await search('gravelorn', { sortBy: 'title', sortDir: 'desc' })).toEqual(['Gravelorn', 'Graveloun'])
    expect(await search('zzqqxxww')).toEqual([])
    expect(await search('zorb')).toEqual(['Spider-Man : Zorblax'])   // part of a word
    // A number or a short word has to be there as it is; every word typed has to be found
    await query(`INSERT INTO media_items (type, title, file_path) VALUES ('film', 'Fast Quilbert 8', $1), ('film', 'Le Roi Arthur Plimz', $2)`,
      [`${PREFIX}x1`, `${PREFIX}x2`])
    TITLES.push('Fast Quilbert 8', 'Le Roi Arthur Plimz')
    expect(await search('fast quilbert 7')).toEqual([])
    expect(await search('fast quilbrt 8')).toEqual(['Fast Quilbert 8'])
    expect(await search('le roi lion plimz')).toEqual([])
  })

  it('punctuation alone or LIKE wildcards are taken as typed', async () => {
    expect(await search('%')).toEqual([])
    expect(await search('_')).toEqual([])
  })
})

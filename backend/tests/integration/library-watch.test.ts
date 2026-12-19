import fs from 'fs'
import os from 'os'
import path from 'path'
import axios from 'axios'
import { query } from '../../src/config/database'
import { isChange, startLibraryWatch, stopLibraryWatch, _test } from '../../src/services/libraryWatch'

const SCANS = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-watch-'))
const write = (f: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '%PDF-1.4\n') }
const row = async (folder: string) => (await query<{ id: string }>(
  'SELECT id FROM media_items WHERE file_path = $1', [path.join(SCANS, folder)])).rows[0]
const chapters = async (folder: string) => (await query<{ n: number }>(
  `SELECT COUNT(*)::int AS n FROM chapters c JOIN media_items m ON m.id = c.media_item_id WHERE m.file_path = $1`,
  [path.join(SCANS, folder)])).rows[0].n
async function until(what: () => Promise<boolean>, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await what()) return true
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

let previous: string | undefined
let mangadex: jest.SpyInstance
beforeAll(async () => {
  previous = process.env.MANGA_PATH
  process.env.MANGA_PATH = SCANS
  process.env.LIBRARY_WATCH_QUIET_MS = '300'
  mangadex = jest.spyOn(axios, 'get').mockResolvedValue({ data: { data: [] } })
  write(path.join(SCANS, 'Premier Manga', 'Chapitre 1.pdf'))
  await startLibraryWatch(['manga'])
})
afterAll(async () => {
  stopLibraryWatch()
  mangadex.mockRestore()
  process.env.MANGA_PATH = previous
  delete process.env.LIBRARY_WATCH_QUIET_MS
  await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [SCANS])
  fs.rmSync(SCANS, { recursive: true, force: true })
})

describe('Library folders watched', () => {
  it('tells hidden files and files being downloaded from real changes', () => {
    expect(isChange('Chapitre 3.pdf')).toBe(true)
    expect(isChange('One Piece')).toBe(true)
    expect(isChange('.nexus.json')).toBe(false)
    expect(isChange('Film.mkv.part')).toBe(false)
    expect(isChange('Film.mp4.aria2')).toBe(false)
    expect(isChange('video.f137.mp4.part-Frag12')).toBe(false)
  })

  it('a title copied by hand appears, then its new chapters, then it goes when deleted', async () => {
    expect(_test.watched('manga')).toBe(2)            // the library's folder and the title's
    write(path.join(SCANS, 'Copié à la main', 'Chapitre 1.pdf'))
    expect(await until(async () => !!(await row('Copié à la main')))).toBe(true)
    expect(await until(async () => !!(await row('Premier Manga')))).toBe(true)   // the one already there too

    // The new folder is watched too: a chapter added in it shows
    await until(async () => _test.watched('manga') === 3)
    write(path.join(SCANS, 'Copié à la main', 'Chapitre 2.pdf'))
    expect(await until(async () => (await chapters('Copié à la main')) === 2)).toBe(true)

    fs.rmSync(path.join(SCANS, 'Copié à la main'), { recursive: true })
    expect(await until(async () => !(await row('Copié à la main')))).toBe(true)
    expect(_test.watched('manga')).toBe(2)
  })

  it('a library folder emptied all at once (a disk gone) is not scanned: its titles stay', async () => {
    fs.rmSync(path.join(SCANS, 'Premier Manga'), { recursive: true })
    await new Promise((r) => setTimeout(r, 1500))
    expect(await row('Premier Manga')).toBeTruthy()
  })
})

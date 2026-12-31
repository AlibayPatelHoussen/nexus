import fs from 'fs'
import os from 'os'
import path from 'path'
import AdmZip from 'adm-zip'
import { archivePage, archivePageCount } from '../../src/services/chapters'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-archives-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

/** An archive of made-up pages: `stored` as our scripts write them, else deflated as most programs do */
function zip(files: Record<string, string>, { stored = false, comment = '' } = {}): Buffer {
  const z = new AdmZip()
  for (const [name, content] of Object.entries(files)) z.addFile(name, Buffer.from(content))
  if (stored) for (const e of z.getEntries()) e.header.method = 0
  if (comment) z.addZipComment(comment)
  return z.toBuffer()
}
let n = 0
const write = (data: Buffer) => { const file = path.join(dir, `${++n}.cbz`); fs.writeFileSync(file, data); return file }
const text = async (file: string, page: number) => (await archivePage(file, page))?.toString() ?? null
/** Where the archive's table of contents starts (`entry` 0), or its nth line */
function line(data: Buffer, entry = 0): number {
  let at = data.readUInt32LE(data.lastIndexOf('PK\x05\x06') + 16)
  for (let i = 0; i < entry; i++) at += 46 + data.readUInt16LE(at + 28) + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32)
  return at
}
/** The same archive with a few bytes changed */
const changed = (data: Buffer, change: (d: Buffer) => void) => { const d = Buffer.from(data); change(d); return write(d) }

describe('pages of a .cbz / .zip', () => {
  const PAGES = { '10.jpg': 'ten'.repeat(400), '2.jpg': 'two', '1.PNG': 'one' }

  it.each([['kept as they are', true], ['deflated', false]])('in reading order, %s', async (_, stored) => {
    const file = write(zip(PAGES, { stored, comment: 'made by a program that signs its archives' }))
    expect(await archivePageCount(file)).toBe(3)
    expect([await text(file, 1), await text(file, 2), await text(file, 3)]).toEqual(['one', 'two', 'ten'.repeat(400)])
    expect(await archivePage(file, 4)).toBeNull()
    expect(await archivePage(file, 0)).toBeNull()
  })

  it('leaves out what is not a page: folders, texts, hidden files, what a Mac adds', async () => {
    const file = write(zip({ 'Tome 1/': '', 'Tome 1/a.jpg': 'page', 'info.xml': 'x', '.cover.jpg': 'x', '.hidden/b.jpg': 'x', '__MACOSX/Tome 1/._a.jpg': 'x' }))
    expect(await archivePageCount(file)).toBe(1)
    expect(await text(file, 1)).toBe('page')
  })

  it('reads a file again when it changed (a chapter downloaded again)', async () => {
    const file = write(zip({ '1.jpg': 'old' }))
    expect(await text(file, 1)).toBe('old')
    fs.writeFileSync(file, zip({ '1.jpg': 'new', '2.jpg': 'more' }))
    expect(await archivePageCount(file)).toBe(2)
    expect(await text(file, 1)).toBe('new')
  })

  it('bytes left after the end of the archive change nothing', async () => {
    const file = write(Buffer.concat([zip(PAGES), Buffer.alloc(3000)]))
    expect([await archivePageCount(file), await text(file, 1)]).toEqual([3, 'one'])
  })

  it('a network disk that gives its files a few bytes at a time', async () => {
    const probe = await fs.promises.open(__filename)
    const handles = Object.getPrototypeOf(probe) as { read: (to: Buffer, offset: number, length: number, position: number) => Promise<unknown> }
    await probe.close()
    const whole = handles.read
    const reads = jest.spyOn(handles, 'read').mockImplementation(function (this: unknown, to, offset, length, position) {
      return whole.call(this, to, offset, Math.min(length, 100), position)
    })
    try {
      const file = write(zip(PAGES, { stored: true }))
      expect([await archivePageCount(file), await text(file, 3)]).toEqual([3, 'ten'.repeat(400)])
      expect(reads.mock.calls.length).toBeGreaterThan(20)
    } finally { reads.mockRestore() }
  })

  it('one page that cannot be read does not close the others', async () => {
    const data = zip({ '1.jpg': 'one', '2.jpg': 'two', '3.jpg': 'three', '4.jpg': 'four', '5.jpg': 'five'.repeat(100) })
    const file = changed(data, (d) => {
      d.writeUInt16LE(d.readUInt16LE(line(d, 1) + 8) | 1, line(d, 1) + 8)         // 2: a password
      d.writeUInt32LE(200 * 1024 * 1024, line(d, 2) + 24)                         // 3: says it weighs 200 MB
      d.writeUInt32LE(d.readUInt32LE(line(d, 3) + 42) + 1, line(d, 3) + 42)       // 4: not where it says
      d.writeUInt32LE(10, line(d, 4) + 24)                                        // 5: bigger than it says
    })
    expect(await archivePageCount(file)).toBe(5)
    expect(await text(file, 1)).toBe('one')
    await expect(archivePage(file, 2)).rejects.toThrow('password')
    await expect(archivePage(file, 3)).rejects.toThrow('209715200 bytes')
    await expect(archivePage(file, 4)).rejects.toThrow('not where the archive says')
    await expect(archivePage(file, 5)).rejects.toThrow()
  })

  it('refuses what is not an archive, a download cut short, a list of files that never ends', async () => {
    const data = zip(PAGES)
    await expect(archivePageCount(write(Buffer.from('<html>404</html>')))).rejects.toThrow()
    await expect(archivePageCount(write(data.subarray(0, data.length / 2)))).rejects.toThrow()
    await expect(archivePageCount(write(Buffer.alloc(0)))).rejects.toThrow()
    await expect(archivePageCount(changed(data, (d) => d.writeUInt16LE(60_000, d.lastIndexOf('PK\x05\x06') + 10)))).rejects.toThrow('60000 files')
    await expect(archivePageCount(path.join(dir, 'gone.cbz'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('never holds an album in memory: 300 MB opened, its list and a page read', async () => {
    // A small archive whose table of contents was moved 300 MB further (a hole, which takes no room on the disk)
    const data = zip(PAGES, { stored: true })
    const table = line(data)
    const far = 300 * 1024 * 1024
    const file = path.join(dir, 'album.cbz')
    const fd = fs.openSync(file, 'w')
    fs.writeSync(fd, data.subarray(0, table), 0, table, 0)
    const end = Buffer.from(data.subarray(table))
    end.writeUInt32LE(far, end.lastIndexOf('PK\x05\x06') + 16)
    fs.writeSync(fd, end, 0, end.length, far)
    fs.closeSync(fd)
    const before = process.memoryUsage().arrayBuffers
    expect([await archivePageCount(file), await text(file, 1)]).toEqual([3, 'one'])
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(5 * 1024 * 1024)
  })
})

import fs from 'fs'
import fsp from 'fs/promises'
import http from 'http'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import request from 'supertest'
import { app } from '../../src/index'
import { getJob, segmentFile, startJob, stopJob } from '../../src/services/transcode'
import { buildIndex } from '../../src/services/keyframes'
import { FIXTURES, makeToken } from '../helpers'

/*
 * One file that cannot be read, a disk that is full or a player that leaves in the middle must stay
 * what they are: an error for that request. They used to stop the whole server, or to keep the file open
 * (the space of a film deleted since was never given back).
 */

const DIR = path.join(process.env.MEDIA_ROOT!, 'streaming')
// (the accounts other than admins read the library's folders only)
process.env.FILMS_PATH = DIR
const FILM = path.join(DIR, 'film.mp4')
const SIZE = 24 * 1024 * 1024
const url = (file: string) => `/api/files/stream?path=${encodeURIComponent(file)}&token=${makeToken('user', 'stream')}`
const failing = (code: string) => Object.assign(new Error(`${code}: made up by the test`), { code })

let server: http.Server
beforeAll((done) => {
  fs.mkdirSync(DIR, { recursive: true })
  fs.writeFileSync(FILM, Buffer.alloc(SIZE, 7))
  server = http.createServer(app).listen(0, '127.0.0.1', done)
})
afterEach(() => { jest.restoreAllMocks() })
afterAll((done) => {
  fs.rmSync(DIR, { recursive: true, force: true })
  server.close(() => done())
})

/** The descriptors this process holds on `file` (Linux) */
const opened = (file: string) => fs.readdirSync('/proc/self/fd').filter((fd) => {
  try { return fs.readlinkSync(`/proc/self/fd/${fd}`).startsWith(file) } catch { return false }
}).length
async function until(what: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (what()) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return what()
}
/** Asks for the file and leaves after the first bytes, like a player that seeks or is closed */
const leave = (headers: Record<string, string> = {}) => new Promise<number>((resolve, reject) => {
  const { port } = server.address() as AddressInfo
  const req = http.get({ port, host: '127.0.0.1', path: url(FILM), headers }, (res) => {
    res.once('data', () => { resolve(res.statusCode!); req.destroy() })
  })
  req.on('error', (err: NodeJS.ErrnoException) => { if (err.code !== 'ECONNRESET') reject(err) })
})

describe('Files sent to the players', () => {
  it('whole, or the part asked for', async () => {
    const all = await request(app).get(url(FILM)).buffer(true).parse((res, cb) => { let n = 0; res.on('data', (d: Buffer) => { n += d.length }); res.on('end', () => cb(null, n)) })
    expect([all.status, all.headers['content-length'], all.body]).toEqual([200, String(SIZE), SIZE])
    const part = await request(app).get(url(FILM)).set('Range', 'bytes=10-19')
    expect([part.status, part.headers['content-range'], (part.body as Buffer).length]).toEqual([206, `bytes 10-19/${SIZE}`, 10])
    const none = await request(app).get(url(FILM)).set('Range', `bytes=${SIZE}-`)
    expect([none.status, none.headers['content-range']]).toEqual([416, `bytes */${SIZE}`])
    // The headers only (TVs ask for them first): nothing is read
    const head = await request(app).head(url(FILM))
    expect([head.status, head.headers['content-length']]).toEqual([200, String(SIZE)])
    expect(await until(() => opened(FILM) === 0)).toBe(true)
  })

  it('one that cannot be read is a 403 or a 404: the server goes on', async () => {
    const open = jest.spyOn(fsp, 'open').mockRejectedValue(failing('EACCES'))
    for (const what of ['stream', 'play-info', 'download']) {
      const res = await request(app).get(url(FILM).replace('/stream', `/${what}`))
      expect([what, res.status]).toEqual([what, 403])
      expect(res.body.error).toMatch(/Permission refusée/)
    }
    open.mockRestore()
    expect((await request(app).get(url(path.join(DIR, 'gone.mp4')))).status).toBe(404)
    fs.mkdirSync(path.join(DIR, 'Un dossier'), { recursive: true })
    expect((await request(app).get(url(path.join(DIR, 'Un dossier')))).status).toBe(422)
    expect((await request(app).get(url(FILM)).set('Range', 'bytes=0-0')).status).toBe(206)
  })

  it('is closed when the player leaves in the middle: a film deleted then gives its space back', async () => {
    for (let i = 0; i < 5; i++) {
      expect(await leave({ Range: `bytes=${i * 1000}-` })).toBe(206)
      expect(await leave()).toBe(200)
    }
    expect(await until(() => opened(FILM) === 0)).toBe(true)
  })

  it('a disk in error in the middle cuts this answer only', async () => {
    const real = fsp.open.bind(fsp)
    jest.spyOn(fsp, 'open').mockImplementation(async (...args) => {
      const handle = await real(...args)
      const read = handle.read.bind(handle)
      let n = 0
      // (createReadStream reads through the handle: the third piece fails)
      handle.read = ((...a: Parameters<typeof read>) => (++n > 2 ? Promise.reject(failing('EIO')) : read(...a))) as typeof handle.read
      return handle
    })
    await expect(request(app).get(url(FILM))).rejects.toThrow()
    jest.restoreAllMocks()
    expect(await until(() => opened(FILM) === 0)).toBe(true)
    expect((await request(app).get(url(FILM)).set('Range', 'bytes=0-9')).status).toBe(206)
  })
})

describe('Folder downloaded as a .zip', () => {
  it('a file deleted since the list was made cuts the download, not the server; nothing stays open', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-zip-'))
    const big = path.join(dir, 'a.bin')
    const gone = path.join(dir, 'b.bin')
    fs.writeFileSync(big, Buffer.alloc(SIZE, 1))
    fs.writeFileSync(gone, 'x')
    const zip = `/api/files/zip?dir=${encodeURIComponent(dir)}&token=${makeToken('admin', 'stream')}`
    const real = fs.createReadStream
    const spy = jest.spyOn(fs, 'createReadStream').mockImplementation(((file: string) => real(file === gone ? `${gone}.gone` : file)) as typeof fs.createReadStream)
    await expect(request(app).get(zip)).rejects.toThrow()
    spy.mockRestore()

    // Given up in the middle of a file
    const { port } = server.address() as AddressInfo
    await new Promise<void>((resolve) => {
      const req = http.get({ port, host: '127.0.0.1', path: zip }, (res) => { res.once('data', () => { req.destroy(); resolve() }) })
      req.on('error', () => {})
    })
    expect(await until(() => opened(big) === 0)).toBe(true)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

let ffmpeg = true
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }) } catch { ffmpeg = false }
const withFfmpeg = ffmpeg ? describe : describe.skip

withFfmpeg('Conversion', () => {
  it('the temporary disk full: this conversion fails, the server goes on', async () => {
    const mkv = path.join(DIR, 'remux.mkv')
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=24', '-t', '20',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '48', mkv])
    await buildIndex(mkv, 20)
    const unhandled = jest.fn()
    process.on('unhandledRejection', unhandled)
    const real = fs.promises.mkdir.bind(fs.promises)
    jest.spyOn(fs.promises, 'mkdir').mockImplementation(((p: string, o: never) => /run-\d+$/.test(p) ? Promise.reject(failing('ENOSPC')) : real(p, o)) as never)
    const job = await startJob(FIXTURES.user.id, mkv, 'remux', 0, 20)
    expect(await until(() => !!getJob(job.id)?.failed)).toBe(true)
    expect(getJob(job.id)).toMatchObject({ done: true, failed: expect.stringContaining('ENOSPC') })
    expect(await segmentFile(job, 0, 3000)).toBeNull()       // the player is told at once
    await new Promise((r) => setTimeout(r, 50))
    expect(unhandled).not.toHaveBeenCalled()
    process.off('unhandledRejection', unhandled)
    stopJob(job.id)
  }, 30_000)
})

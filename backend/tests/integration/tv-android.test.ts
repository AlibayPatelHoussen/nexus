import AdmZip from 'adm-zip'
import fs from 'fs'
import http from 'http'
import { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { androidBuild, fetchAndroid, forgetAndroid } from '../../src/services/tv/android'
import { makeToken, testAccount } from '../helpers'

/** The Android app given by Nexus: taken from GitHub, its addresses put inside, signed, typed on a television as a short address. */
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` })
const before = { ...process.env }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-tv-app-'))
let me = '', phone = {}

const built = (version: string) => {
  const zip = new AdmZip()
  zip.addFile('AndroidManifest.xml', Buffer.from(version))
  zip.addFile('classes.dex', Buffer.alloc(2000, version))
  return zip.toBuffer()
}
const file = (path: string, headers = {}) => request(app).get(path).set(headers).buffer().parse((r, done) => {
  const parts: Buffer[] = []
  r.on('data', (p: Buffer) => parts.push(p)).on('end', () => done(null, Buffer.concat(parts)))
})
/** Who signed it: the certificate is the only long part of the signature that two versions share */
const signer = (apk: Buffer) => { const at = apk.indexOf(Buffer.from('3082', 'hex'), apk.length - 6000); return apk.subarray(at, at + 600).toString('hex') }

beforeAll(async () => {
  Object.assign(process.env, { CAST_BASE_URL: 'http://192.168.1.20:3001/', FRONTEND_URL: 'https://nexus.exemple.fr', TV_APP_DIR: path.join(dir, 'cache') })
  me = await testAccount('tv-android')
  phone = bearer(makeToken('user', 'access', me))
})
beforeEach(async () => { forgetAndroid(); await query(`DELETE FROM app_settings WHERE key = 'tv_android'`) })
afterAll(async () => {
  process.env = before
  fs.rmSync(dir, { recursive: true, force: true })
  await query(`DELETE FROM app_settings WHERE key = 'tv_android'`)
  await query('DELETE FROM refresh_tokens WHERE user_id = $1', [me])
})

describe('the Android app given by Nexus', () => {
  it('is the one GitHub built from these sources, taken once', async () => {
    let asked = 0, there: Buffer | null = null
    const github = http.createServer((_req, res) => { asked++; if (there) res.end(there); else res.writeHead(404).end('Not Found') })
    await new Promise<void>((ok) => github.listen(0, '127.0.0.1', ok))
    const want = (build: string) => ({ build, url: `http://127.0.0.1:${(github.address() as AddressInfo).port}/nexus-tv-${build}.apk` })
    try {
      expect(await fetchAndroid(null)).toBe(false)
      expect(await fetchAndroid(want('aaa'))).toBe(false)
      there = Buffer.from('<html>not an app</html>')
      expect([await fetchAndroid(want('aaa')), androidBuild()]).toEqual([false, null])
      there = built('1')
      expect([await fetchAndroid(want('aaa')), androidBuild(), asked]).toEqual([true, 'aaa', 3])
      forgetAndroid()
      expect([await fetchAndroid(want('aaa')), androidBuild(), asked]).toEqual([true, 'aaa', 3])
      there = built('2')
      expect([await fetchAndroid(want('bbb')), androidBuild(), asked]).toEqual([true, 'bbb', 4])
      expect(fs.readdirSync(path.join(dir, 'cache'))).toEqual(['bbb.apk'])
    } finally { github.close() }
  })

  it('at a short address typed on the television, for an hour', async () => {
    await request(app).post('/api/tv/app/link').expect(401)
    const early = await request(app).post('/api/tv/app/link').set(phone).expect(422)
    expect(early.body.code).toBe('ANDROID_NOT_READY')

    process.env.TV_ANDROID_APK = path.join(dir, 'app.apk')
    fs.writeFileSync(process.env.TV_ANDROID_APK, built('1'))
    const { address, expiresIn } = (await request(app).post('/api/tv/app/link').set(phone).expect(200)).body.data
    expect([address, expiresIn]).toEqual([expect.stringMatching(/^nexus\.exemple\.fr\/tv\/\d{6}$/), 3600])
    const short = `/tv/${address.slice(-6)}`
    expect((await request(app).get(short).expect(302)).headers.location).toBe(`${short}/nexus-tv.apk`)
    const res = await file(`${short}/nexus-tv.apk`).expect(200)
    expect([res.headers['content-type'], res.headers['content-disposition'], res.headers['cache-control']])
      .toEqual(['application/vnd.android.package-archive', expect.stringContaining('nexus-tv.apk'), 'no-store'])
    const inside = new AdmZip(res.body as Buffer)
    expect(inside.readAsText('AndroidManifest.xml')).toBe('1')
    expect(JSON.parse(inside.readAsText('assets/nexus.json'))).toEqual({ addresses: ['http://192.168.1.20:3001', 'https://nexus.exemple.fr'], build: androidBuild() })

    // Guessed: nothing said of the others, and not for long
    const wrong = short.endsWith('1') ? '/tv/100002' : '/tv/100001'
    expect((await request(app).get(wrong).expect(404)).text).toContain('Réglages › Télévision')
    jest.useFakeTimers({ now: Date.now() + 61 * 60_000, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'queueMicrotask'] })
    try { await request(app).get(short).expect(404) } finally { jest.useRealTimers() }
  })

  it('always signed by the same key, kept sealed', async () => {
    process.env.TV_ANDROID_APK = path.join(dir, 'app.apk')
    fs.writeFileSync(process.env.TV_ANDROID_APK, built('1'))
    const token = { token: makeToken('user', 'stream', me) }
    const first = (await file(`/api/tv/app/android?token=${token.token}`).expect(200)).body as Buffer
    const { rows } = await query<{ value: { key: string } }>(`SELECT value FROM app_settings WHERE key = 'tv_android'`)
    expect(rows[0].value.key).not.toContain('PRIVATE')
    forgetAndroid() // (Nexus started again, with another version)
    fs.writeFileSync(process.env.TV_ANDROID_APK, built('2'))
    const second = (await file(`/api/tv/app/android?token=${token.token}`).expect(200)).body as Buffer
    expect(second.equals(first)).toBe(false)
    expect(signer(second)).toBe(signer(first))
    await request(app).get('/api/tv/app/android').expect(401)
  })

  it('a television with another version is told so, and takes it itself', async () => {
    process.env.TV_ANDROID_APK = path.join(dir, 'app.apk')
    fs.writeFileSync(process.env.TV_ANDROID_APK, built('3'))
    await fetchAndroid()
    const { code, deviceCode } = (await request(app).post('/api/auth/tv/code').send({ platform: 'android', name: 'Salon', model: 'Chromecast', app: '1.0' })).body.data
    await request(app).post(`/api/auth/tv/code/${code}`).set(phone).send({ accept: true }).expect(200)
    const tv = bearer((await request(app).post('/api/auth/tv/poll').send({ deviceCode })).body.data.accessToken)
    const start = async (build?: string) => (await request(app).post('/api/tv/start').set(tv).send({ app: '1.0', build, caps: {} }).expect(200)).body.data.update
    expect([await start('old'), await start(androidBuild()!), await start()]).toEqual([true, false, false])
    await file('/api/tv/app/android', tv).expect(200)
    forgetAndroid() // (the new one is not built yet: nothing to offer)
    expect(await start('old')).toBe(false)
  })
})

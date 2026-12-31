import AdmZip from 'adm-zip'
import crypto from 'crypto'
import http from 'http'
import { AddressInfo } from 'net'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { forgetDevices, probeLocation } from '../../src/services/cast'
import { rokuBuild } from '../../src/services/tv/app'
import { digest, installAnswer } from '../../src/services/tv/install'
import { makeToken, testAccount } from '../helpers'

/** The app given by Nexus: its .zip, and put on a Roku of the network by Nexus itself. */
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` })
const before = { ...process.env }
const admin = bearer(makeToken('admin'))
let me = ''

const unzip = (data: Buffer): Record<string, Buffer> => Object.fromEntries(new AdmZip(data).getEntries().map((e) => [e.entryName, e.getData()]))

const md5 = (s: string) => crypto.createHash('md5').update(s).digest('hex')
/** A Roku in developer mode: who it is, and its installer page, which checks the password as they do. */
async function fakeRoku(password: string, says: (how: string) => { status?: number; text: string }) {
  const got: { how: string; app: Buffer }[] = []
  const server = http.createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (p: Buffer) => parts.push(p)).on('end', () => {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      if (req.url === '/') { res.end(`<root><device><deviceType>urn:roku-com:device:player:1-0</deviceType><friendlyName>Roku</friendlyName><modelName>Roku TV</modelName><serialNumber>X1</serialNumber><UDN>uuid:x</UDN></device></root><!-- ${base} -->`); return }
      if (req.url === '/query/device-info') { res.end('<device-info><user-device-name>Télé du salon</user-device-name><developer-enabled>true</developer-enabled></device-info>'); return }
      const a = Object.fromEntries([...(req.headers.authorization ?? '').matchAll(/(\w+)="?([^",]+)"?/g)].map((m) => [m[1], m[2]]))
      const right = md5([md5(`rokudev:rokudev:${password}`), 'n1', a.nc, a.cnonce, 'auth', md5(`${req.method}:/plugin_install`)].join(':'))
      if (a.response !== right) { res.writeHead(401, { 'WWW-Authenticate': 'Digest qop="auth", realm="rokudev", nonce="n1"' }).end('401'); return }
      const body = Buffer.concat(parts)
      const how = /name="mysubmit"\r\n\r\n(\w+)/.exec(body.toString('latin1'))![1]
      const from = body.indexOf('\r\n\r\n', body.indexOf('name="archive"')) + 4
      got.push({ how, app: body.subarray(from, body.lastIndexOf('\r\n--')) })
      const said = says(how)
      res.writeHead(said.status ?? 200).end(said.text)
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const port = (server.address() as AddressInfo).port
  process.env.ROKU_PAGE_PORT = String(port)
  await probeLocation(`http://127.0.0.1:${port}/`)
  return { got, close: () => server.close() }
}
/** A television signed in on the test account */
async function television() {
  const { code, deviceCode } = (await request(app).post('/api/auth/tv/code').send({ platform: 'roku', name: 'Salon', model: 'Roku', app: '1.0' })).body.data
  await request(app).post(`/api/auth/tv/code/${code}`).set(bearer(makeToken('user', 'access', me))).send({ accept: true }).expect(200)
  return bearer((await request(app).post('/api/auth/tv/poll').send({ deviceCode })).body.data.accessToken)
}
const message = (type: string, text: string) => `<script>Shell.create('Roku.Message').trigger('Set message type', '${type}').trigger('Set message content', '${text}').trigger('Render', node);</script>`

beforeAll(async () => {
  Object.assign(process.env, { CAST_BASE_URL: 'http://192.168.1.20:3001/', FRONTEND_URL: 'https://nexus.exemple.fr' })
  me = await testAccount('tv-install')
})
afterAll(async () => {
  process.env = before
  await query(`DELETE FROM app_settings WHERE key = 'tv_roku'`)
  await query('DELETE FROM refresh_tokens WHERE user_id = $1', [me])
})
beforeEach(async () => { forgetDevices(); await query(`DELETE FROM app_settings WHERE key = 'tv_roku'`) })

describe('the Roku app given by Nexus', () => {
  it('a .zip with Nexus’ addresses in it, without the tools that check it', async () => {
    await request(app).get('/api/tv/app/roku').expect(401)
    const res = await request(app).get('/api/tv/app/roku').query({ token: makeToken('user', 'stream', me) }).buffer().parse((r, done) => {
      const parts: Buffer[] = []
      r.on('data', (p: Buffer) => parts.push(p)).on('end', () => done(null, Buffer.concat(parts)))
    }).expect(200)
    expect(res.headers['content-disposition']).toContain('nexus-roku.zip')
    const files = unzip(res.body)
    expect(JSON.parse(files['nexus.json'].toString())).toEqual({ addresses: ['http://192.168.1.20:3001', 'https://nexus.exemple.fr'], build: rokuBuild() })
    expect(files.manifest.toString()).toMatch(/^title=Nexus$/m)
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['source/main.brs', 'components/App.xml', 'components/screens/Player.brs', 'fonts/LICENSE.txt']))
    expect(Object.keys(files).filter((f) => /^dev\/|\.md$|node_modules/.test(f))).toEqual([])
  })

  it('put on a Roku with the password chosen on it, kept for the next time', async () => {
    const roku = await fakeRoku('salon1', () => ({ text: message('success', 'Application Received: 1234 bytes stored.') }))
    try {
      const list = await request(app).get('/api/tv/app/rokus').set(admin).expect(200)
      expect(list.body.data).toEqual([{ id: 'roku:X1', name: 'Télé du salon', model: 'Roku TV', state: 'ready', app: null }])
      const install = (body: object) => request(app).post('/api/tv/app/install').set(admin).send({ id: 'roku:X1', ...body })

      expect((await install({}).expect(422)).body.code).toBe('ROKU_PASSWORD')
      const wrong = await install({ password: 'autre' }).expect(422)
      expect(wrong.body).toMatchObject({ code: 'ROKU_PASSWORD', error: expect.stringMatching(/Mot de passe refusé/) })
      expect(roku.got).toEqual([])

      await install({ password: 'salon1' }).expect(200, { success: true, data: { name: 'Télé du salon' } })
      expect(roku.got.map((g) => g.how)).toEqual(['Replace'])
      expect(JSON.parse(unzip(roku.got[0].app)['nexus.json'].toString()).addresses).toEqual(['http://192.168.1.20:3001', 'https://nexus.exemple.fr'])
      // Sealed in the database, never sent back
      const { rows } = await query<{ value: object }>(`SELECT value FROM app_settings WHERE key = 'tv_roku'`)
      expect(JSON.stringify(rows[0].value)).not.toContain('salon1')
      expect((await request(app).get('/api/tv/app/rokus').set(admin)).body.data[0]).toMatchObject({ app: 'current' })
      await query(`UPDATE app_settings SET value = jsonb_set(value, '{roku:X1,build}', '"0123456789ab"') WHERE key = 'tv_roku'`)
      expect((await request(app).get('/api/tv/app/rokus').set(admin)).body.data[0]).toMatchObject({ app: 'old' })
      await install({}).expect(200)
      expect(roku.got).toHaveLength(2)
    } finally { roku.close() }
  }, 30_000)

  it('says why a Roku refuses', async () => {
    const roku = await fakeRoku('salon1', (how) => ({ text: message('error', how === 'Replace' ? 'Replace failed' : 'Install Failure: Compilation Failed.') }))
    const install = () => request(app).post('/api/tv/app/install').set(admin).send({ id: 'roku:X1', password: 'salon1' })
    try {
      expect((await install().expect(422)).body).toEqual({ success: false, code: 'ROKU_REFUSED', error: 'La Roku a refusé l’app : Install Failure: Compilation Failed.' })
      expect(roku.got.map((g) => g.how)).toEqual(['Replace', 'Install'])
    } finally { roku.close() }
    // Its installer page is closed: the developer mode is off
    await new Promise((ok) => setTimeout(ok, 50))
    expect((await install().expect(422)).body.code).toBe('ROKU_OFF')
  })

  it('only an admin installs, a television renews its own app, and never at an address that is not a device of the network', async () => {
    const user = bearer(makeToken('user', 'access', me)), tv = await television()
    for (const who of [user, tv]) {
      await request(app).get('/api/tv/app/rokus').set(who).expect(403)
      await request(app).post('/api/tv/app/install').set(who).send({ host: '192.168.1.9', password: 'x' }).expect(403)
    }
    await request(app).post('/api/tv/app/update').set(user).send({ ip: '192.168.1.9' }).expect(403)
    for (const host of ['127.0.0.1', '8.8.8.8', '0.0.0.0', '169.254.169.254:80', 'exemple.fr', '192.168.1.9/x', undefined]) {
      // (refused before anything is asked of it: ROKU_UNKNOWN would say that it was)
      const answers = [await request(app).post('/api/tv/app/install').set(admin).send({ host, password: 'x' }),
        await request(app).post('/api/tv/app/update').set(tv).send({ ip: host })]
      for (const { status, body } of answers) { expect([host, status]).toEqual([host, 422]); expect(body.code).not.toBe('ROKU_UNKNOWN') }
    }
  })

  it('a television learns the addresses, and that another version is there', async () => {
    const tv = await television()
    const start = async (body: object) => (await request(app).post('/api/tv/start').set(tv).send({ app: '1.0', caps: {}, ...body }).expect(200)).body.data
    expect(await start({ build: rokuBuild() })).toMatchObject({ addresses: ['http://192.168.1.20:3001', 'https://nexus.exemple.fr'], update: false })
    expect((await start({ build: '0123456789ab' })).update).toBe(true)
    expect((await start({})).update).toBe(false)
  })

  it('answers its « Digest » question, reads its pages old and new', () => {
    // RFC 7616's rules: without « qop », the older form
    expect(digest('Basic realm="x"', 'p', 'GET', '/')).toBeNull()
    expect(digest('Digest realm="rokudev", nonce="abc"', 'p', 'GET', '/x'))
      .toBe(`Digest username="rokudev", realm="rokudev", nonce="abc", uri="/x", response="${md5(`${md5('rokudev:rokudev:p')}:abc:${md5('GET:/x')}`)}"`)
    expect(installAnswer(200, message('success', 'Install Success.'))).toEqual({ error: null })
    expect(installAnswer(200, `JSON.parse('{"messages":[{"text":"Application Received: 1 bytes","text_type":"text","type":"success"}],"packages":[]}');`)).toEqual({ error: null })
    expect(installAnswer(200, `JSON.parse('{"messages":[{"text":"Install Failure: No manifest.","text_type":"text","type":"error"}]}');`)).toEqual({ error: 'Install Failure: No manifest.' })
    expect(installAnswer(200, '<font color="red">Install Failure: Compilation Failed.</font>')).toEqual({ error: 'Install Failure: Compilation Failed.' })
    expect(installAnswer(200, message('success', 'Identical to previous version -- not replacing.'))).toEqual({ error: null })
    expect(installAnswer(577, '').error).toMatch(/mises à jour/)
    expect(installAnswer(500, 'oops')).toEqual({ error: 'erreur 500' })
  })
})

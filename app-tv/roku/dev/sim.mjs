/**
 * The Roku app on a simulator, in a page of Chromium: `node sim.mjs` then
 *   curl 'localhost:3200/ctl/run'                 the app (again), as installed for the first time with ?new=1, without an address with &bare=1, in an appearance with ?look=sombre
 *   curl 'localhost:3200/ctl/key?k=down,down,ok'  the remote control (up down left right ok back play rev fwd replay options)
 *   curl 'localhost:3200/ctl/shot?f=/tmp/a.png'   the screen
 *   curl 'localhost:3200/ctl/log'                 what the app printed since the last time
 *   curl 'localhost:3200/ctl/accept'              « Connecter » on the phone, for the code on the screen (alice / User12345, or ?user=&password=)
 * NEXUS: the server the app talks to (http://localhost:3101, e2e/setup.sh); this page relays it, a browser only talks to its own origin.
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const here = path.dirname(new URL(import.meta.url).pathname)
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const { ZipFile } = require('yazl')
const PORT = Number(process.env.PORT || 3200)
const NEXUS = new URL(process.env.NEXUS || 'http://localhost:3101')
const APP = path.join(here, '..')
const LIB = { 'brs.api.js': 'brs-engine/lib/brs.api.js', 'brs.worker.js': 'brs-engine/lib/brs.worker.js', 'brs-sg.js': 'brs-scenegraph/lib/brs-sg.js' }

/** The app as it is installed (dev/ stays here) */
export function pack(extra = {}) {
  const zip = new ZipFile()
  const add = (dir) => {
    for (const e of fs.readdirSync(path.join(APP, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = path.join(dir, e.name)
      if (e.name.startsWith('.') || at === 'dev') continue
      if (e.isDirectory()) add(at); else if (!/\.md$/.test(e.name)) zip.addFile(path.join(APP, at), at)
    }
  }
  add('')
  for (const [name, text] of Object.entries(extra)) zip.addBuffer(Buffer.from(text), name)
  zip.end()
  return new Promise((ok, no) => { const parts = []; zip.outputStream.on('data', (d) => parts.push(d)).on('end', () => ok(Buffer.concat(parts))).on('error', no) })
}

const PAGE = `<!DOCTYPE html><meta charset="utf-8"><title>Roku</title><style>body{margin:0;background:#000}</style>
<canvas id="display" width="1920" height="1080"></canvas><video id="player" style="display:none" crossorigin="anonymous"></video>
<script src="lib/brs.api.js"></script><script>
window.logs = []; window.state = 'idle'
brs.subscribe('sim', (event, data) => {
  if (event === 'debug') { logs.push((data.level === 'print' ? '' : '[' + data.level + '] ') + String(data.content).trimEnd()); return }
  if (['loaded', 'started', 'closed', 'error'].includes(event)) { logs.push('— ' + event + ' ' + (typeof data === 'string' ? data : '')); state = event }
})
window.ready = (async () => {
  const assets = await (await fetch('assets/common.zip')).arrayBuffer()
  await brs.initialize({ displayMode: '1080p', locale: 'fr_CA', timeZone: 'Europe/Paris', assets, developerId: 'nexus', friendlyName: 'Salon', deviceModel: '3941X',
    extensions: new Map([[brs.SupportedExtension.SceneGraph, './brs-sg.js']]) }, { debugToConsole: false, disableKeys: true, disableGamePads: true })
  brs.redraw(false, 1920, 1080, 1)
})()
window.run = async () => { await ready; brs.terminate('again'); await new Promise((r) => setTimeout(r, 300)); brs.execute('nexus.zip', await (await fetch('app.zip?' + Date.now())).arrayBuffer(), { clearDisplayOnExit: true, muteSound: true, debugOnCrash: false }) }
</script>`

const KEYS = { up: 'up', down: 'down', left: 'left', right: 'right', ok: 'select', back: 'back', play: 'play', rev: 'rev', fwd: 'fwd', replay: 'instantreplay', options: 'info' }
let page, bare = false, code
const ISOLATED = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'no-store' }

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)
  const say = (type, body, status = 200) => res.writeHead(status, { 'Content-Type': type, ...ISOLATED }).end(body)
  try {
    if (url.pathname === '/') return say('text/html', PAGE)
    // (the address Nexus writes in the app it gives; without it, the app looks for Nexus)
    if (url.pathname === '/app.zip') return say('application/zip', await pack(bare ? {} : { 'nexus.json': JSON.stringify({ address: `http://localhost:${PORT}` }) }))
    if (url.pathname === '/assets/common.zip') return say('application/zip', fs.readFileSync(require.resolve('brs-scenegraph/package.json').replace('package.json', 'assets/common.zip')))
    if (url.pathname.startsWith('/lib/')) return say('text/javascript', fs.readFileSync(path.join(here, 'node_modules', LIB[url.pathname.slice(5)])))
    if (url.pathname === '/ctl/run') {
      bare = url.searchParams.has('bare')
      if (url.searchParams.has('new')) await page.evaluate(() => localStorage.clear())
      if (url.searchParams.has('look')) await page.evaluate((look) => localStorage.setItem('nexus.nexus.look', look), url.searchParams.get('look'))
      await page.goto(`http://localhost:${PORT}/`); await page.evaluate(() => window.run()); await page.waitForTimeout(Number(url.searchParams.get('wait') || 1500)); return say('text/plain', await log())
    }
    if (url.pathname === '/ctl/key') {
      for (const k of (url.searchParams.get('k') || '').split(',')) {
        const [name, times = 1] = k.split('*')
        for (let i = 0; i < times; i++) { await page.evaluate(([key, hold]) => brs.sendKeyPress(key, hold), [KEYS[name] ?? name, Number(url.searchParams.get('hold') || 60)]); await page.waitForTimeout(Number(url.searchParams.get('gap') || 140) + Number(url.searchParams.get('hold') || 60)) }
      }
      await page.waitForTimeout(Number(url.searchParams.get('wait') || 400)); return say('text/plain', await log())
    }
    if (url.pathname === '/ctl/shot') { if (await page.evaluate(() => state) === 'closed') return say('text/plain', 'the app is closed\n' + await log(), 409); await page.locator('#display').screenshot({ path: url.searchParams.get('f') }); return say('text/plain', await log()) }
    if (url.pathname === '/ctl/log') return say('text/plain', await log())
    if (url.pathname === '/ctl/accept') {
      const post = async (path, body, token) => (await (await fetch(NEXUS.origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })).json())
      const phone = await post('/api/auth/login', { username: url.searchParams.get('user') || 'alice', password: url.searchParams.get('password') || 'User12345' })
      const said = await post(`/api/auth/tv/code/${code}`, { accept: true }, phone.data.accessToken)
      await page.waitForTimeout(Number(url.searchParams.get('wait') || 6000)); return say('text/plain', JSON.stringify(said) + '\n' + await log())
    }
    if (url.pathname === '/ctl/eval') return say('text/plain', JSON.stringify(await page.evaluate(url.searchParams.get('js'))))
  } catch (e) { return say('text/plain', `${e.stack}\n${await log().catch(() => '')}`, 500) }
  // Nexus itself
  const up = http.request({ host: NEXUS.hostname, port: NEXUS.port, method: req.method, path: req.url, headers: { ...req.headers, host: NEXUS.host, 'accept-encoding': 'identity' } }, (r) => {
    res.writeHead(r.statusCode, { ...r.headers, ...ISOLATED }); r.pipe(res)
    if (url.pathname === '/api/auth/tv/code') { let text = ''; r.on('data', (d) => { text += d }).on('end', () => { try { code = JSON.parse(text).data?.code } catch { /* an error page */ } }) }
  })
  up.on('error', () => say('text/plain', 'down', 502)); req.pipe(up)
})
const log = () => page.evaluate(() => logs.splice(0).join('\n') + '\n')

if (process.argv[1] === new URL(import.meta.url).pathname) {
  server.listen(PORT, async () => {
    const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--autoplay-policy=no-user-gesture-required'], handleSIGTERM: false, handleSIGINT: false })
    page = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage()
    for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => browser.close().finally(() => process.exit()))
    page.on('pageerror', (e) => console.log('page:', e.message))
    page.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text()) })
    await page.goto(`http://localhost:${PORT}/`)
    console.log(`Roku on http://localhost:${PORT} (Nexus: ${NEXUS.origin})`)
  })
}

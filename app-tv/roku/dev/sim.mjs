/**
 * The Roku app on a simulator, in a page of Chromium: `node sim.mjs` then
 *   curl 'localhost:3200/ctl/run'                 the app (again), as installed for the first time with ?new=1, in an appearance with ?look=sombre,
 *                                                 without an address with ?bare=1, with others (?addresses=http://a,http://b), of another version (?build=x)
 *   curl 'localhost:3200/ctl/key?k=down,down,ok'  the remote control (up down left right ok back play rev fwd replay options)
 *   curl 'localhost:3200/ctl/shot?f=/tmp/a.png'   the screen
 *   curl 'localhost:3200/ctl/log'                 what the app printed since the last time
 *   curl 'localhost:3200/ctl/accept'              « Connecter » on the phone, for the code on the screen (alice / User12345, or ?user=&password=)
 * NEXUS: the server the app talks to (http://localhost:3101, e2e/setup.sh). e2e/run.mjs drives the same simulator (`simulator`).
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const here = path.dirname(new URL(import.meta.url).pathname)
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const { ZipFile } = require('yazl')
const APP = path.join(here, '..')
const LIB = { 'brs.api.js': 'brs-engine/lib/brs.api.js', 'brs.worker.js': 'brs-engine/lib/brs.worker.js', 'brs-sg.js': 'brs-scenegraph/lib/brs-sg.js' }

/** What a Roku does and the engine does not, written into the engine's files: [as it is, as on a Roku] */
const AS_ON_ROKU = {
  // The names of { name: … } are kept in small letters (so that Nexus receives here what a television sends)
  'brs.worker.js': [['for(const t of e)this.set(t.name,t.value,!0,r)', 'for(const t of e)this.set(t.name,t.value,this.modeCaseSensitive,r)']],
  // A field that holds a node is told again, its observers called, each time a field of that node changes (the engine: for a ContentNode only)
  'brs-sg.js': [['contentChildrenChanged(e){}heldContentChanged(e){}', `contentChildrenChanged(e){}heldContentChanged(e){}
    addParentField(f) { if (f.getName().toLowerCase() !== 'focusedchild') (this.holders ??= new Set()).add(f) }
    removeParentField(f) { this.holders?.delete(f) }
    static {
      const write = this.prototype.setValue
      this.prototype.setValue = function (...what) {
        this.notified = false
        write.apply(this, what)
        if (!this.notified || this.telling || !this.holders?.size || this.shouldRendezvous()) return
        this.telling = true
        try { for (const f of [...this.holders]) { f.notifyObservers(); f.getContainer()?.fanOutFieldToObservingTasks(f.getName().toLowerCase()) } } finally { this.telling = false }
      }
    }
    `],
  // The row that has the focus is cut at its own height (the engine lets what leaves it be seen: a shadow)
  ['try{this.renderRowContent(e,n,i.rowItemWidth,a,i.itemRect,i)}finally{', `const own=e===this.focusIndex&&!this.motion?.rowMoved&&i.draw2D;own&&own.pushClip({x:i.rect.x-1e5,y:d,width:2e5,height:h});try{this.renderRowContent(e,n,i.rowItemWidth,a,i.itemRect,i)}finally{own&&own.popClip();`]],
}
function asOnRoku(file, name) {
  let text = file.toString()
  for (const [engine, roku] of AS_ON_ROKU[name] ?? []) {
    if (text.split(engine).length !== 2) throw new Error(`${name} has changed: AS_ON_ROKU (dev/sim.mjs) must follow`)
    text = text.replace(engine, () => roku)
  }
  return text
}

/** The app as it is installed (dev/ stays here) */
export function pack(extra) {
  const zip = new ZipFile()
  const add = (dir) => {
    for (const e of fs.readdirSync(path.join(APP, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = path.join(dir, e.name)
      if (e.name.startsWith('.') || at === 'dev') continue
      if (e.isDirectory()) add(at); else if (!/\.md$/.test(e.name)) zip.addFile(path.join(APP, at), at)
    }
  }
  add('')
  for (const [name, text] of Object.entries(extra ?? {})) zip.addBuffer(Buffer.from(text), name)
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
const ISOLATED = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'no-store' }

/**
 * A Roku with the app on it. `run` opens the app as Nexus gives it (`inside`: its nexus.json, null for none), `keys` is the
 * remote control ('down*2,ok'), `asked` what the app asked Nexus (« GET /api/tv/start »…), `code` the one on its screen.
 */
export async function simulator({ nexus, port = 0, chromiumPath, control }) {
  const NEXUS = new URL(nexus)
  const tv = { asked: [], code: null, inside: undefined }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, tv.origin)
    const say = (type, body, status = 200) => res.writeHead(status, { 'Content-Type': type, ...ISOLATED }).end(body)
    try {
      if (url.pathname === '/') return say('text/html', PAGE)
      if (url.pathname === '/app.zip') return say('application/zip', await pack(tv.inside && { 'nexus.json': JSON.stringify(tv.inside) }))
      if (url.pathname === '/assets/common.zip') return say('application/zip', fs.readFileSync(require.resolve('brs-scenegraph/package.json').replace('package.json', 'assets/common.zip')))
      if (url.pathname.startsWith('/lib/')) return say('text/javascript', asOnRoku(fs.readFileSync(path.join(here, 'node_modules', LIB[url.pathname.slice(5)])), url.pathname.slice(5)))
      if (control && url.pathname.startsWith('/ctl/')) return say('text/plain', await control(tv, url.pathname.slice(5), url.searchParams))
    } catch (e) { return say('text/plain', `${e.stack}\n${await tv.log().catch(() => '')}`, 500) }
    // Nexus itself: relayed, a browser only talks to its own origin
    tv.asked.push(`${req.method} ${url.pathname}`)
    const up = http.request({ host: NEXUS.hostname, port: NEXUS.port, method: req.method, path: req.url, headers: { ...req.headers, host: NEXUS.host, 'accept-encoding': 'identity' } }, (r) => {
      res.writeHead(r.statusCode, { ...r.headers, ...ISOLATED }); r.pipe(res)
      if (url.pathname === '/api/auth/tv/code') { let text = ''; r.on('data', (d) => { text += d }).on('end', () => { try { tv.code = JSON.parse(text).data?.code ?? null } catch { /* an error page */ } }) }
    })
    up.on('error', () => (res.headersSent ? res.destroy() : say('text/plain', 'down', 502))); req.pipe(up)
  })
  await new Promise((ok, no) => server.on('error', no).listen(port, ok))
  tv.origin = `http://localhost:${server.address().port}`
  const browser = await chromium.launch({ executablePath: chromiumPath || undefined, args: ['--autoplay-policy=no-user-gesture-required'], handleSIGTERM: false, handleSIGINT: false })
  const page = tv.page = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage()
  await page.goto(tv.origin)

  tv.log = () => page.evaluate(() => logs.splice(0).join('\n') + '\n')
  /** idle, loaded, started; closed or error once the app has left */
  tv.state = () => page.evaluate(() => state)
  /** `fresh`: as installed for the first time; `kept`: what the television has in memory (look, address…) */
  tv.run = async ({ inside = { addresses: [tv.origin] }, fresh = false, kept = {} } = {}) => {
    tv.inside = inside; tv.code = null; tv.asked.length = 0
    await page.evaluate(([fresh, kept]) => { if (fresh) localStorage.clear(); for (const [k, v] of Object.entries(kept)) localStorage.setItem('nexus.nexus.' + k, v) }, [fresh, kept])
    await page.goto(tv.origin); await page.evaluate(() => window.run())
  }
  tv.keys = async (keys, { hold = 60, gap = 140 } = {}) => {
    for (const k of keys.split(',').filter(Boolean)) {
      const [name, times = 1] = k.split('*')
      for (let i = 0; i < times; i++) { await page.evaluate(([key, hold]) => brs.sendKeyPress(key, hold), [KEYS[name] ?? name, hold]); await page.waitForTimeout(gap + hold) }
    }
  }
  tv.shot = (file) => page.locator('#display').screenshot({ path: file })
  tv.close = async () => { await browser.close(); server.closeAllConnections(); server.close() }
  return tv
}

// ── By hand ──────────────────────────────────────────
async function control(tv, what, q) {
  const wait = (ms) => tv.page.waitForTimeout(Number(q.get('wait') || ms))
  if (what === 'run') {
    const inside = q.has('bare') ? null : { addresses: q.get('addresses')?.split(',') ?? [tv.origin], build: q.get('build') ?? undefined }
    await tv.run({ inside, fresh: q.has('new'), kept: q.has('look') ? { look: q.get('look') } : {} }); await wait(1500)
  } else if (what === 'key') {
    await tv.keys(q.get('k') || '', { hold: Number(q.get('hold') || 60), gap: Number(q.get('gap') || 140) }); await wait(400)
  } else if (what === 'shot') {
    if (await tv.state() === 'closed') return 'the app is closed\n' + await tv.log()
    await tv.shot(q.get('f'))
  } else if (what === 'accept') {
    const post = async (path, body, token) => (await (await fetch(NEXUS + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })).json())
    const phone = await post('/api/auth/login', { username: q.get('user') || 'alice', password: q.get('password') || 'User12345' })
    const said = await post(`/api/auth/tv/code/${tv.code}`, { accept: true }, phone.data.accessToken)
    await wait(6000); return JSON.stringify(said) + '\n' + await tv.log()
  } else if (what === 'eval') return JSON.stringify(await tv.page.evaluate(q.get('js')))
  return tv.log()
}

const NEXUS = new URL(process.env.NEXUS || 'http://localhost:3101').origin
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const tv = await simulator({ nexus: NEXUS, port: Number(process.env.PORT || 3200), chromiumPath: process.env.E2E_CHROMIUM, control })
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => tv.close().finally(() => process.exit()))
  tv.page.on('pageerror', (e) => console.log('page:', e.message))
  tv.page.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text()) })
  console.log(`Roku on ${tv.origin} (Nexus: ${NEXUS})`)
}

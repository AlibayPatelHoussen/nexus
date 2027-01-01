/**
 * The app on an Android TV (television.sh, or a real one: `adb connect <address>`), against the test Nexus of e2e/setup.sh
 * started with TV_ANDROID_APK=<the app built here>: `node television.mjs [folder of its pictures] [first step]`.
 * Installed as Nexus gives it (its address inside, signed), connected with the code, driven by keys. Every step is seen
 * on the television (what it says aloud) or in Nexus' database. SLOW=2: the waits, for a television without KVM.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const E2E = process.env.E2E_DIR || '/tmp/nexus-e2e'
const ROOT = new URL('../../..', import.meta.url).pathname
const [OUT = '/tmp/television', FIRST] = process.argv.slice(2)
const SLOW = Number(process.env.SLOW || 1)
const cfg = JSON.parse(fs.readFileSync(`${E2E}/config.json`, 'utf8'))
const APP = 'app.nexus.tv'
const ADB = process.env.ANDROID_HOME ? `${process.env.ANDROID_HOME}/platform-tools/adb` : 'adb'
fs.mkdirSync(OUT, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const adb = (...a) => execFileSync(ADB, a, { maxBuffer: 1e8 })
const shell = (c) => adb('shell', c).toString().trim()
const sql = (q) => execFileSync(cfg.psql[0], [...cfg.psql.slice(1), q]).toString().trim()
const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(cfg.base + path, {
    // (closed each time: adb holds this script longer than Nexus holds a connection)
    method, headers: { Connection: 'close', ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body),
  })
  const said = await r.json()
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(said)}`)
  return said.data
}
const login = async (username, password) => (await api('/api/auth/login', { method: 'POST', body: { username, password } })).accessToken
const alice = () => login('alice', 'User12345')

// ── The television: what it shows, what it says ──────
let n = 0
const shot = (name) => fs.writeFileSync(`${OUT}/${String(++n).padStart(2, '0')}-${name}.png`, adb('exec-out', 'screencap', '-p'))
const KEYS = { up: 19, down: 20, left: 21, right: 22, ok: 23, back: 4, pause: 127 }
const keys = async (list, settle = 900) => {
  for (const one of list.split(',')) {
    const [name, times = 1] = one.split('*')
    for (let i = 0; i < times; i++) { shell(`input keyevent ${KEYS[name]}`); await sleep(120) }
  }
  await sleep(settle * SLOW)
}
/** What is written, and last what it says aloud (the description of the app's live region) */
async function said() {
  for (let i = 0; i < 15; i++) {
    try {
      // (nothing is given while it moves)
      if (/dumped/.test(shell('uiautomator dump /data/local/tmp/said.xml 2>&1')))
        return [...shell('cat /data/local/tmp/said.xml').matchAll(/(?:content-desc|text)="([^"]+)"/g)].map((m) => m[1].replaceAll('&amp;', '&'))
    } catch { /* again */ }
    await sleep(300)
  }
  throw new Error('nobody knows what the television says')
}
async function until(what, see, seconds = 30) {
  for (const end = Date.now() + seconds * 1000 * SLOW; Date.now() < end; await sleep(400)) {
    const there = await see()
    if (there) return there
  }
  shot('failed')
  console.error(shell('logcat -d -t 600').split('\n').filter((l) => /nexus|FATAL|ExoPlayer|MediaCodec/i.test(l)).slice(-60).join('\n'))
  throw new Error(`never seen: ${what}\nthe television says: ${(await said()).join(' | ')}`)
}
const hears = (what, seconds) => until(String(what), async () => (await said()).join(' | ').match(what), seconds)
const front = () => shell('dumpsys activity activities | grep ResumedActivity || true').split('\n')[0]
const open = () => until('the app, open', () => {
  try { shell(`am start -W -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -n ${APP}/.MainActivity`) } catch { return false } // (being replaced)
  return front().includes(APP)
})
const crashed = () => {
  const lines = shell('logcat -d -b crash').split('\n').filter((l) => l.includes(APP))
  if (lines.length) throw new Error(lines.join('\n'))
}

/** A page of the menu, wherever one is */
const PAGES = ['Recherche', 'Accueil', 'Films', 'Séries', 'Animes', 'YouTube', 'Ma liste', 'IPTV', 'Réglages']
async function page(name) {
  let seen = await said()
  for (let i = 0; i < 8 && !seen.includes('Recherche'); i++) { // (Back opens it)
    if (front().includes(APP)) await keys('back', 700)
    else await open()
    seen = await said()
  }
  const there = PAGES.filter((p) => seen.includes(p))
  const way = there.indexOf(name) - there.indexOf(seen.at(-1))
  await keys(`${way < 0 ? 'up' : 'down'}*${Math.abs(way)}`, 400)
  const on = (await said()).at(-1)
  if (on !== name) throw new Error(`the menu is on ${on}, not ${name}`)
  await keys('ok', 2500)
}
const ofAlice = (table, more = '', what = 'count(*)') => Number(sql(`SELECT ${what} FROM ${table} t JOIN users u ON u.id = t.user_id WHERE u.username = 'alice' ${more}`))

const steps = {
  async library() {
    let admin = await login('admin', 'Admin1234')
    for (const kind of ['films', 'series']) await api(`/api/media/scan/${kind}`, { method: 'POST', token: admin })
    await until('the films', () => Number(sql(`SELECT count(*) FROM media_items WHERE type = 'film'`)) > 5, 90)
    admin = await login('admin', 'Admin1234') // (access tokens last 40 s there)
    await api('/api/iptv/refresh', { method: 'POST', token: admin }).catch(() => {}) // (already on its way)
    await until('the channels', () => Number(sql('SELECT count(*) FROM iptv_channels')) >= 14, 60)
    return 'films, series and channels are there'
  },

  async install() {
    const { token } = await api('/api/auth/stream-token', { token: await alice() })
    const answer = await fetch(`${cfg.base}/api/tv/app/android?token=${token}`)
    const given = Buffer.from(await answer.arrayBuffer())
    if (!answer.ok) throw new Error(given.toString())
    fs.writeFileSync(`${OUT}/nexus-tv.apk`, given)
    adb('install', '-r', `${OUT}/nexus-tv.apk`)
    shell('logcat -c')
    await open()
    return `installed as Nexus gives it: ${(given.length / 1e6).toFixed(1)} MB, its signature accepted by Android ${shell('getprop ro.build.version.release')}`
  },

  async code() {
    const code = (await hears(/le code ((?:\w ){5}\w)/, 60))[1].replaceAll(' ', '')
    shot('code')
    await api(`/api/auth/tv/code/${code}`, { method: 'POST', token: await alice(), body: { accept: true } })
    await until('its session', () => sql(`SELECT count(*) FROM tv_devices WHERE platform = 'android' AND caps IS NOT NULL`) !== '0')
    await hears(/Lecture|Films/, 40)
    await sleep(1500); shot('home')
    return `connected with the code; it plays ${sql(`SELECT caps->'video' || (caps->'audio') FROM tv_devices ORDER BY created_at DESC LIMIT 1`)}`
  },

  async film() {
    const before = ofAlice('watch_history')
    await page('Films'); shot('films')
    await keys('ok', 2500); shot('title')
    await keys('ok', 3500); shot('film')
    await keys('back*2', 1500)
    await until('the moment of the film, kept', () => ofAlice('watch_history') > before)
    return 'a film played, its moment kept'
  },

  /** A film that this television does not read as it is: found by its name, converted by Nexus while it is watched */
  async converted() {
    const hevc = sql(`SELECT caps->'video' FROM tv_devices ORDER BY created_at DESC LIMIT 1`).includes('hevc')
    const [file, what] = hevc ? ['Remux Test', 'its AC-3 sound'] : ['Hevc Test', 'its HEVC picture']
    const [id, title] = sql(`SELECT id || '|' || title FROM media_items WHERE file_path LIKE '%${file}%'`).split('|')
    await page('Recherche')
    shell(`input text '${title.replace(/ /g, '%s')}'`)
    await hears(/Films et séries/, 20)
    await keys('right*6', 600); shot('search')
    await keys('ok', 2500); await keys('ok', 3000); shot('converting')
    const at = (where) => ofAlice('watch_history', `AND t.media_item_id = '${id}' AND t.progress ${where}`) > 0
    await until('the converted film', () => at('> 5'), 90)
    shot('converted')
    // Paused, its start chosen with an arrow: « OK » goes there
    await keys('ok', 300); await keys('left*4', 300)
    await hears(/0:00, OK pour y aller/); shot('choosing')
    if (!at('> 5')) throw new Error('gone back without « OK »')
    await keys('ok*2', 300) // (the second one a pause, which keeps its moment)
    await until('the film again from its start', () => at('< 9'))
    return `« ${title} »: ${what} converted while it played, its start chosen with an arrow then « OK »`
  },

  async channel() {
    await page('IPTV'); shot('iptv')
    await keys('ok', 1000)
    await until('the channel', () => ofAlice('iptv_history') > 0, 60)
    await sleep(3000 * SLOW); shot('channel')
    // Paused (nothing can be heard here while it plays), its controls put away: an arrow shows the channels around, and nothing more
    const around = /EN PAUSE.*Érable TV\. /, heard = async () => (await said()).join(' | ')
    const asked = () => ofAlice('iptv_history', '', 'sum(plays)'), once = asked()
    await until('the channel, paused', async () => { await keys('pause'); return around.test(await heard()) })
    await keys('back'); await until('the channel alone', async () => !around.test(await heard()))
    await keys('up'); await hears(around); shot('around')
    if (asked() !== once) throw new Error('a channel asked without « OK »')
    return 'a channel played, the ones around shown with an arrow'
  },

  /** Another version on the server: the television says so, sends the person to where it is allowed, then goes on by itself */
  async update() {
    const { withFile } = createRequire(import.meta.url)(`${ROOT}/backend/dist/services/tv/apk.js`)
    const env = fs.readFileSync(`${E2E}/env`, 'utf8')
    const now = /^TV_ANDROID_APK=(.+)$/m.exec(env)[1]
    const next = `${OUT}/next.apk`
    fs.writeFileSync(next, withFile(fs.readFileSync(now), `assets/${Date.now()}`, Buffer.from('another version')))
    fs.writeFileSync(`${E2E}/env`, env.replace(/^TV_ANDROID_APK=.+$/m, `TV_ANDROID_APK=${next}`))
    execFileSync('bash', [`${ROOT}/e2e/setup.sh`, 'restart-backend'], { stdio: 'ignore' })
    const put = () => shell(`dumpsys package ${APP} | grep lastUpdateTime`)
    const before = put()
    shell(`am force-stop ${APP}`); await open()
    await hears(/Lecture|Films/, 40)
    await page('Réglages'); await hears(/une nouvelle est prête/)
    await keys('down*2', 600); shot('update')
    if (shell(`appops get ${APP} REQUEST_INSTALL_PACKAGES`).includes('allow')) await keys('ok')
    else {
      await keys('ok', 3000)
      await until('the page of the system', () => /settings/i.test(front())); shot('not-allowed')
      await keys('ok', 2000); shot('allowed')
      await keys('back', 2000) // (Android 11 and later: the app was closed, and opens again)
    }
    await until('the new version', async () => {
      if (/packageinstaller/i.test(front())) { await sleep(900 * SLOW); shot('asked'); await keys('down,right*2,ok', 1500) } // (before Android 12)
      return put() !== before
    }, 90)
    await open()
    await hears(/Lecture|Films/, 40)
    await page('Réglages')
    if (/une nouvelle est prête/.test((await said()).join())) throw new Error('still the version before')
    return 'updated by itself, still connected'
  },

  async settings() {
    await page('Réglages')
    await keys('right*2,ok', 600); shot('settings')
    await keys('down,ok', 1500)
    await hears(/Connecte cette télévision/); shot('out')
    return 'dark, then signed out'
  },
}

const names = Object.keys(steps)
for (const name of names.slice(Math.max(0, names.indexOf(FIRST)))) {
  console.log(`✅ ${await steps[name]()}`)
  crashed()
}
console.log(`Pictures: ${OUT}`)

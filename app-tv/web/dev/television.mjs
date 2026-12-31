/**
 * An LG or a Samsung on this computer: Nexus' page (built) in Chromium, which says it is their browser and gets the keys of
 * their remote control, by their numbers. e2e/run.mjs drives it. Alone, every screen in pictures, dark then light, towards
 * the test Nexus of e2e/setup.sh: `node television.mjs [lg|samsung] [folder] [1280x720]`.
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const sleep = (ms) => new Promise((go) => { setTimeout(go, ms) })

const BRANDS = {
  lg: { back: 461, agent: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.4606.128 Safari/537.36 WebAppManager' },
  samsung: { back: 10009, agent: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36' },
}
const KEYS = { left: 37, up: 38, right: 39, down: 40, ok: 13, play: 415, pause: 19, stop: 413, rew: 412, ff: 417, chup: 33, chdown: 34, space: 32 }

export async function television({ nexus, brand = 'lg', path = '/tele/', size = '1920x1080', chromiumPath = process.env.E2E_CHROMIUM }) {
  const [width, height] = size.split('x').map(Number)
  // (a video starts by itself there, no finger needed)
  const browser = await chromium.launch({ executablePath: chromiumPath || undefined, args: ['--autoplay-policy=no-user-gesture-required'] })
  const page = await browser.newPage({ viewport: { width, height }, userAgent: BRANDS[brand].agent })
  /** What the page asked Nexus: « GET /api/tv/page/accueil » */
  const asked = []
  const errors = []
  page.on('request', (r) => { const { origin, pathname } = new URL(r.url()); if (origin === new URL(nexus).origin) asked.push(`${r.method()} ${pathname}`) })
  page.on('pageerror', (e) => errors.push(e.stack || e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })

  const press = (code) => page.evaluate((keyCode) => {
    for (const type of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, keyCode }))
  }, code)
  const tv = {
    page, asked, errors,
    /** 'left,down*2,ok' */
    async keys(list, wait = 200) {
      for (const one of list.split(',')) {
        const [name, times = 1] = one.split('*')
        for (let i = 0; i < times; i++) { await press(name === 'back' ? BRANDS[brand].back : KEYS[name]); await sleep(wait) }
      }
    },
    /** On a keyboard plugged into it */
    async type(text) { for (const c of text.toUpperCase()) { await press(c.charCodeAt(0)); await sleep(60) } },
    until: (seen, arg, timeout = 15_000) => page.waitForFunction(seen, arg, { timeout, polling: 100 }),
    /** What it says aloud: the card, the button that has the focus */
    said: () => page.evaluate(() => document.querySelector('.spoken')?.textContent ?? ''),
    /** Its code, on the sign-in page */
    async code() {
      await tv.until(() => document.querySelectorAll('.connect-tile').length === 6)
      return page.evaluate(() => [...document.querySelectorAll('.connect-tile')].map((t) => t.textContent).join(''))
    },
    /** The video has a picture and goes on, further than `from` seconds */
    playing: (from = 0, timeout = 25_000) => tv.until((s) => { const v = document.querySelector('video'); return !!v?.videoWidth && !v.paused && v.currentTime > s + .3 }, from, timeout),
    shot: (file) => page.screenshot({ path: file }),
    close: () => browser.close(),
  }
  await page.goto(nexus + path)
  return tv
}

// ── Alone: every screen in pictures ──────────────────

if (process.argv[1] === import.meta.filename) {
  const [brand = 'lg', folder = '/tmp/tele', size] = process.argv.slice(2)
  const { base } = JSON.parse(fs.readFileSync(`${process.env.E2E_DIR || '/tmp/nexus-e2e'}/config.json`, 'utf8'))
  fs.mkdirSync(folder, { recursive: true })
  const ask = async (path, body, token) => (await (await fetch(base + path, {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
  })).json()).data

  const tv = await television({ nexus: base, brand, size })
  let n = 0
  const shot = async (name, wait = 900) => { await sleep(wait); await tv.shot(`${folder}/${String(++n).padStart(2, '0')}-${name}.png`) }
  const home = () => tv.until(() => document.querySelectorAll('.home .card').length > 3)
  try {
    const code = await tv.code(); await shot('code')
    const { accessToken } = await ask('/api/auth/login', { username: 'alice', password: 'User12345' })
    await ask(`/api/auth/tv/code/${code}`, { accept: true }, accessToken)
    for (const look of ['sombre', 'clair']) {
      await home()
      await tv.page.evaluate((name) => localStorage.setItem('nexus-tele-look', name), look)
      await tv.page.reload(); await home(); await shot(`${look}-accueil`)
      await tv.keys('down,right'); await shot(`${look}-rangees`)
      await tv.keys('back'); await tv.keys('left'); await shot(`${look}-menu`)
      await tv.keys('down,ok'); await shot(`${look}-films`)
      await tv.keys('ok'); await shot(`${look}-titre`)
      await tv.keys('back,left,down,ok'); await sleep(900); await tv.keys('ok'); await shot(`${look}-serie`)
      await tv.keys('down'); await shot(`${look}-episodes`)
      await tv.keys('back,left,down*4,ok'); await shot(`${look}-iptv`, 1500)
      await tv.keys('left,up*7,ok'); await tv.type('film'); await shot(`${look}-recherche`, 1500)
      await tv.keys('left*9,down*8,ok'); await shot(`${look}-reglages`)
      await tv.page.reload()
    }
    await home(); await tv.keys('left,down,ok'); await sleep(900); await tv.keys('ok'); await sleep(900); await tv.keys('ok')
    await tv.playing(); await shot('film', 300)
    await tv.keys('down,ok'); await shot('langue')
  } catch (e) { await shot('failed', 0); throw e } finally {
    if (tv.errors.length) console.log([...new Set(tv.errors)].join('\n'))
    await tv.close()
  }
  console.log(`${n} pictures in ${folder}`)
}

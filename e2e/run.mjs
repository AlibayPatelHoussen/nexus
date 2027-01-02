// Nexus end-to-end tests against the production build started by e2e/setup.sh.
// Usage: node e2e/run.mjs [filter]      (needs the `playwright` package)
import { createRequire } from 'node:module'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const E2E = process.env.E2E_DIR || '/tmp/nexus-e2e'
const cfg = JSON.parse(fs.readFileSync(`${E2E}/config.json`, 'utf8'))
const B = cfg.base
const SHOTS = process.env.E2E_SHOTS || `${E2E}/shots`
fs.mkdirSync(SHOTS, { recursive: true })
const filter = process.argv[2]

// ── tiny harness ─────────────────────────────────────
const results = []
const tests = []
const test = (name, fn) => tests.push({ name, fn })
const assert = (cond, msg) => { if (!cond) throw new Error(msg) }
const eq = (a, b, msg) => assert(JSON.stringify(a) === JSON.stringify(b), `${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`)
const sql = (q) => execFileSync(cfg.psql[0], [...cfg.psql.slice(1), q]).toString().trim()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function api(path, { token, method = 'GET', body, raw } = {}) {
  const res = await fetch(B + path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (raw) return res
  const text = await res.text()
  let json = null; try { json = JSON.parse(text) } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers }
}
async function login(username, password) {
  const r = await api('/api/auth/login', { method: 'POST', body: { username, password } })
  assert(r.status === 200, `login ${username} → ${r.status}`)
  return r.json.data
}

let admin, alice, browser
const errorsByPage = []

async function newPage(session, { width = 390, height = 844, theme = 'dark' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 600, hasTouch: width < 1000 })
  await ctx.addInitScript(([rt, u, t]) => {
    if (!rt) return
    localStorage.setItem('nexus_refresh_token', rt)
    localStorage.setItem('nexus-auth', JSON.stringify({ state: { user: u, theme: t, isAuth: true }, version: 0 }))
  }, [session?.refreshToken ?? null, session?.user ?? null, theme])
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errorsByPage.push(`${page.url()}: ${e.message}`))
  return page
}
/** Start playback once the player attached its source (like a user pressing play). */
async function playVideo(page) {
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1, null, { timeout: 30000 })
  await page.evaluate(() => { const v = document.querySelector('video'); v.muted = true; return v.play() })
}
const mediaId = (title) => sql(`SELECT id FROM media_items WHERE title = '${title.replace(/'/g, "''")}' LIMIT 1`)

// ═════════════════════════ API / backend ═════════════════════════

test('health reports the running build', async () => {
  const r = await api('/api/health')
  eq(r.status, 200, 'status')
  assert(r.json?.build?.commit && r.json.build.commit !== 'dev', `build commit missing: ${r.text}`)
})

test('unknown API routes are JSON 404 (not the SPA page)', async () => {
  const r = await api('/api/does-not-exist')
  eq(r.status, 404, 'status')
  assert(r.json && r.json.success === false, `body: ${r.text.slice(0, 80)}`)
})

test('SPA routes still serve index.html', async () => {
  const r = await api('/cinema')
  eq(r.status, 200, 'status')
  assert(r.text.includes('<div id="root">'), 'index.html expected')
})

test('login: good and bad credentials', async () => {
  admin = await login('admin', 'Admin1234')
  alice = await login('alice', 'User12345')
  const bad = await api('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'nope' } })
  eq(bad.status, 401, 'bad password')
})

test('stream token is issued and only works for media', async () => {
  const r = await api('/api/auth/stream-token', { token: admin.accessToken })
  eq(r.status, 200, 'status')
  assert(typeof r.json?.data?.token === 'string', 'token')
  const me = await api('/api/auth/me', { token: r.json.data.token })
  eq(me.status, 401, 'stream token on /me')
})

test('scan films / series / animes / manga (fresh library)', async () => {
  sql('DELETE FROM media_items; DELETE FROM watch_history; DELETE FROM favorites')
  for (const t of ['films', 'series', 'animes', 'manga']) {
    const r = await api(`/api/media/scan/${t}`, { method: 'POST', token: admin.accessToken })
    eq(r.status, 200, `scan ${t}`)
  }
})

test('films: metadata fetched, unknown film keeps its file name', async () => {
  const rows = sql(`SELECT title || '|' || (poster_path IS NOT NULL) || '|' || coalesce(overview,'') FROM media_items WHERE type='film' ORDER BY title`)
  const lines = rows.split('\n')
  // (« Deux Versions »: two files, one title)
  eq(lines.length, 9, `films: ${rows}`)
  assert(lines.filter((l) => l.includes('|true|Synopsis')).length === 8, `films with poster+synopsis: ${rows}`)
  assert(lines.some((l) => l.startsWith('Notfound Movie|false')), `unmatched film: ${rows}`)
})

test('series folder "… S02E12-22 FINAL" is searched by its show name', async () => {
  const reqs = await (await fetch(`${cfg.mock}/__requests`)).json()
  const q = reqs.filter((r) => r.path === '/3/search/tv').map((r) => r.query.query)
  assert(q.includes('Georgie and Mandys First Marriage'), `TMDB tv queries: ${JSON.stringify(q)}`)
  assert(!q.some((x) => /S02E12|FINAL/i.test(x)), `dirty query sent: ${JSON.stringify(q)}`)
})

test('series episodes: seasons, numbers, TMDB titles & thumbnails', async () => {
  const g = sql(`SELECT string_agg(season||'x'||episode_number||':'||coalesce(e.title,'-')||':'||(e.thumbnail_path IS NOT NULL), ',' ORDER BY season, episode_number) FROM episodes e JOIN media_items m ON m.id=e.media_item_id WHERE m.file_path LIKE '%Georgie%'`)
  eq(g, '2x12:Titre S2E12:true,2x13:Titre S2E13:true,2x14:Titre S2E14:true', 'Georgie episodes')
  const bb = sql(`SELECT string_agg(season||'x'||episode_number, ',' ORDER BY season, episode_number) FROM episodes e JOIN media_items m ON m.id=e.media_item_id WHERE m.file_path LIKE '%Breaking Bad%'`)
  eq(bb, '1x1,1x2,2x1', 'Breaking Bad episodes')
  // Animes too get their episodes' titles and pictures from their TMDB series
  const op = sql(`SELECT string_agg(season||'x'||episode_number||':'||coalesce(e.title,'-')||':'||coalesce(e.thumbnail_path,'-'), ',' ORDER BY season, episode_number) FROM episodes e JOIN media_items m ON m.id=e.media_item_id WHERE m.type='anime'`)
  assert(/^1x1:Titre S1E1:\S*\/w300\/still_1_1\.jpg,1x2:Titre S1E2:\S*\/w300\/still_1_2\.jpg$/.test(op), `One Piece episodes: ${op}`)
})

test('manga chapters (images and PDF)', async () => {
  const c = sql(`SELECT string_agg(m.title||':'||c.chapter_number, ',' ORDER BY m.title, c.chapter_number) FROM chapters c JOIN media_items m ON m.id=c.media_item_id`)
  assert(/Berserk:1(\.0)?/.test(c) && /Solo Leveling:1(\.0)?,Solo Leveling:2(\.0)?/.test(c), `chapters: ${c}`)
})

test('rescan never wipes metadata when the metadata API is down', async () => {
  const before = sql(`SELECT count(*) FROM media_items WHERE poster_path IS NOT NULL`)
  try { process.kill(Number(fs.readFileSync(`${E2E}/mock.pid`, 'utf8'))) } catch { /* already stopped */ }
  await sleep(300)
  try {
    for (const t of ['films', 'series', 'animes', 'manga']) await api(`/api/media/scan/${t}`, { method: 'POST', token: admin.accessToken })
    eq(sql(`SELECT count(*) FROM media_items WHERE poster_path IS NOT NULL`), before, 'posters after offline rescan')
    eq(sql(`SELECT count(*) FROM media_items WHERE overview IS NULL AND poster_path IS NOT NULL`), '0', 'synopsis kept')
  } finally {
    const out = fs.openSync(`${E2E}/mock.log`, 'a')
    const child = spawn(process.execPath, [new URL('./mock-metadata.mjs', import.meta.url).pathname], {
      env: { ...process.env, MOCK_PORT: new URL(cfg.mock).port }, detached: true, stdio: ['ignore', out, out],
    })
    child.unref()
    fs.writeFileSync(`${E2E}/mock.pid`, String(child.pid))
    await sleep(800)
  }
})

test('streaming: mp4 range requests, 416, access rules', async () => {
  const film = sql(`SELECT file_path FROM media_items WHERE title LIKE 'Film %' AND file_path LIKE '%.mp4' LIMIT 1`)
  const st = (await api('/api/auth/stream-token', { token: alice.accessToken })).json.data.token
  const url = `/api/files/stream?path=${encodeURIComponent(film)}&token=${st}`
  const full = await api(url, { raw: true })
  eq(full.status, 200, 'full'); eq(full.headers.get('content-type'), 'video/mp4', 'type')
  const part = await fetch(B + url, { headers: { Range: 'bytes=0-99' } })
  eq(part.status, 206, 'range'); eq(part.headers.get('content-range')?.startsWith('bytes 0-99/'), true, 'content-range')
  eq((await fetch(B + url, { headers: { Range: 'bytes=999999999-' } })).status, 416, 'bad range')
  eq((await api(`/api/files/stream?path=%2Fetc%2Fpasswd&token=${st}`)).status, 403, 'outside media root')
  eq((await api(`/api/files?path=/`, { token: alice.accessToken })).status, 403, 'file manager for user')
})

test('progress: one row per film, resume per episode', async () => {
  const film = mediaId(sql(`SELECT title FROM media_items WHERE file_path LIKE '%Demo Webm%'`))
  for (const p of [100, 250]) await api(`/api/media/${film}/progress`, { method: 'POST', token: admin.accessToken, body: { progress: p, duration: 1000 } })
  eq(sql(`SELECT count(*)||':'||max(progress) FROM watch_history w JOIN users u ON u.id=w.user_id WHERE u.username='admin' AND media_item_id='${film}'`), '1:250', 'film rows')
  const show = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Breaking Bad%'`)
  const ep = sql(`SELECT id FROM episodes WHERE media_item_id='${show}' AND season=1 AND episode_number=2`)
  await api(`/api/media/${show}/progress`, { method: 'POST', token: admin.accessToken, body: { progress: 60, duration: 240, episodeId: ep } })
  const list = (await api(`/api/media/${show}/episodes/progress`, { token: admin.accessToken })).json.data
  eq(list[0]?.episodeId, ep, 'episode progress')
})

// ═════════════════════════ UI (production build) ═════════════════════════

test('UI: login form → dashboard, no "outdated server" banner', async () => {
  const page = await newPage(null)
  await page.goto(`${B}/login`)
  await page.fill('input[autocomplete="username"], input[type="text"]', 'admin')
  await page.fill('input[type="password"]', 'Admin1234')
  await page.click('button[type="submit"]')
  await page.waitForURL('**/dashboard', { timeout: 10000 })
  await page.waitForTimeout(1500)
  assert(!(await page.$('text=Le serveur n’est pas à jour')), 'version banner should not show')
  await page.screenshot({ path: `${SHOTS}/dashboard.png` })
  await page.context().close()
})

test('UI: catalogue (hero, rows, cleaned series title)', async () => {
  const page = await newPage(admin)
  await page.goto(`${B}/cinema`, { waitUntil: 'networkidle' })
  await page.waitForSelector('button[aria-label="Plus d’infos"]')   // billboard (Apple TV)
  assert(await page.$('text=Ajouts récents'), 'recent row')
  await page.screenshot({ path: `${SHOTS}/cinema.png` })
  // iPhone: « Films ⌄ » pull-down menu at the top left
  await page.click('button[aria-label^="Section"]')
  await page.click('[role="menuitemradio"]:has-text("Séries")')
  await page.waitForTimeout(800)
  const body = await page.textContent('body')
  assert(!/S02E12-22/.test(body), 'series title still contains the folder tags')
  await page.screenshot({ path: `${SHOTS}/series.png` })
  await page.context().close()
})

test('an anime scanned before its TMDB series could be found is linked by the background enrichment (no rescan)', async () => {
  const id = sql(`SELECT id FROM media_items WHERE type='anime' LIMIT 1`)
  const before = sql(`SELECT tmdb_id || '|' || poster_path || '|' || coalesce(backdrop_path, '') FROM media_items WHERE id='${id}'`).split('|')
  // As on the owner's server: no TMDB series, the AniList cover, no logo / key art
  sql(`UPDATE media_items SET tmdb_id = NULL, imdb_id = NULL, poster_path = 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx16498.jpg',
       logo_path = NULL, key_art_path = NULL, artwork_checked_at = NULL WHERE id='${id}'`)
  sql(`UPDATE episodes SET title = NULL, overview = NULL, thumbnail_path = NULL WHERE media_item_id='${id}'`)
  eq((await api('/api/media/imdb/refresh', { method: 'POST', token: admin.accessToken })).status, 200, 'enrichment')
  const after = sql(`SELECT coalesce(tmdb_id::text, '-') || '|' || poster_path || '|' || coalesce(logo_path, '-') FROM media_items WHERE id='${id}'`).split('|')
  eq(after[0], before[0], 'TMDB series found again')
  eq(after[1], before[1], 'TMDB poster (with the title) instead of the AniList cover')
  assert(/\/logo_en_\d+\.svg$/.test(after[2]), `title logo in the same run: ${after.join('|')}`)
  // Its episodes get their titles and pictures in the same run
  eq(sql(`SELECT string_agg(coalesce(title, '-') || ':' || (thumbnail_path IS NOT NULL), ',' ORDER BY episode_number) FROM episodes WHERE media_item_id='${id}'`),
    'Titre S1E1:true,Titre S1E2:true', 'episodes filled once linked')
})

test('UI: tab bar, the selection pill is already under the chosen tab when the lens lets go', async () => {
  const page = await newPage(admin)
  await page.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  const bar = await page.waitForSelector('nav[aria-label="Onglets"] ul')
  const box = await bar.boundingBox()
  const items = await page.$$('nav[aria-label="Onglets"] li')
  const target = await items[2].boundingBox()
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + 30, y); await page.mouse.down()
  for (let i = 1; i <= 8; i++) { await page.mouse.move(box.x + 30 + (target.x + target.width / 2 - box.x - 30) * i / 8, y); await sleep(20) }
  await sleep(150)
  await page.mouse.up()
  await sleep(60)                                              // well under the old slide (≈ 400 ms)
  const at = await page.evaluate(() => {
    const pill = document.querySelector('[data-tab-pill]')
    const li = document.querySelectorAll('nav[aria-label="Onglets"] li')[2]
    return { index: pill.dataset.tabPill, pill: pill.getBoundingClientRect().left, tab: li.getBoundingClientRect().left }
  })
  eq(at.index, '2', 'pill on the chosen tab')
  assert(Math.abs(at.pill - at.tab) < 8, `pill already in place on release (pill ${at.pill}, tab ${at.tab})`)
  await page.context().close()
})

test('UI: the tab bar goes away while the keyboard is up (Jarvis, a search) and comes back whole', async () => {
  const page = await newPage(admin)
  // Jarvis answering (none in this test server): its message field shows
  await page.route('**/api/jarvis/status', (r) => r.fulfill({ json: { success: true, data: { configured: true, online: true } } }))
  await page.route('**/api/jarvis/history', (r) => r.fulfill({ json: { success: true, data: [] } }))
  await page.route('**/api/jarvis/approvals', (r) => r.fulfill({ json: { success: true, data: [] } }))
  await page.goto(`${B}/jarvis`, { waitUntil: 'networkidle' })
  const field = page.locator('textarea[aria-label="Message pour Jarvis"]')
  await field.waitFor()
  const bar = () => page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="Onglets"]')
    const form = document.querySelector('textarea[aria-label="Message pour Jarvis"]')?.closest('form')
    return { visibility: getComputedStyle(nav).visibility, inert: nav.inert, compact: document.querySelector('nav[aria-label="Onglets"] ul').getAttribute('aria-hidden') === 'true',
      // the room left under the message field (the tab bar's while it shows)
      below: document.documentElement.scrollHeight - (form.getBoundingClientRect().bottom + window.scrollY) }
  })
  const before = await bar()
  eq(before.visibility, 'visible', 'tab bar shown')
  await field.tap()
  await page.waitForFunction(() => getComputedStyle(document.querySelector('nav[aria-label="Onglets"]')).visibility === 'hidden')
  const typing = await bar()
  eq(typing.inert, true, 'never under a finger while hidden')
  assert(typing.below < 24 && before.below > 60, `the message field goes right above the keyboard (${before.below} → ${typing.below} px under it)`)
  await page.evaluate(() => document.activeElement.blur())
  await page.waitForFunction(() => getComputedStyle(document.querySelector('nav[aria-label="Onglets"]')).visibility === 'visible')
  const after = await bar()
  eq(after.compact, false, 'the whole bar back, not the small capsule')
  eq(after.inert, false, 'tappable again')
  // A search too (the files' one)
  await page.goto(`${B}/files`, { waitUntil: 'networkidle' })
  await page.locator('input[type="search"]').first().tap()
  await page.waitForFunction(() => getComputedStyle(document.querySelector('nav[aria-label="Onglets"]')).visibility === 'hidden')
  await page.evaluate(() => document.activeElement.blur())
  await page.waitForFunction(() => getComputedStyle(document.querySelector('nav[aria-label="Onglets"]')).visibility === 'visible')
  await page.context().close()
})

test('UI: touch screens feel like an app (no text selection / browser menu on long press), desktop unchanged', async () => {
  const look = async (width) => {
    const page = await newPage(admin, { width, height: width < 600 ? 844 : 900 })
    await page.goto(`${B}/cinema`, { waitUntil: 'networkidle' })
    const out = await page.evaluate(() => {
      const sel = (el) => getComputedStyle(el).userSelect || getComputedStyle(el).webkitUserSelect
      const input = document.createElement('input'); document.body.appendChild(input)
      const link = document.querySelector('a[href]')
      const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); link.dispatchEvent(e)
      return { text: sel(document.querySelector('h1, h2, p') ?? document.body), input: sel(input), menuBlocked: e.defaultPrevented }
    })
    await page.context().close()
    return out
  }
  const phone = await look(390)
  eq(phone.text, 'none', 'phone: text not selectable'); eq(phone.input, 'text', 'phone: fields stay selectable')
  eq(phone.menuBlocked, true, 'phone: no browser menu on a long press')
  const desk = await look(1440)
  assert(desk.text !== 'none', `desktop: text selectable (${desk.text})`); eq(desk.menuBlocked, false, 'desktop: right click untouched')
})

test('UI: a long synopsis is cut, « PLUS » shows it all, « MOINS » folds it (iPhone and desktop)', async () => {
  const id = sql(`SELECT id FROM media_items WHERE type='serie' AND poster_path IS NOT NULL ORDER BY title LIMIT 1`)
  const before = sql(`SELECT overview FROM media_items WHERE id='${id}'`)
  sql(`UPDATE media_items SET overview = repeat('Une longue histoire de famille au Texas, entre un jeune couple et leurs parents. ', 8) WHERE id='${id}'`)
  try {
    for (const width of [390, 1440]) {
      const page = await newPage(admin, { width, height: width < 600 ? 844 : 900 })
      await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
      const plus = page.locator('button[aria-label="Afficher tout le synopsis"]')
      await plus.waitFor({ timeout: 10000 })
      const p = await plus.locator('xpath=preceding-sibling::p').elementHandle()   // stays once PLUS is gone
      const cut = await p.evaluate((el) => el.clientHeight)
      await plus.click()
      await page.waitForFunction((el) => el.scrollHeight <= el.clientHeight + 1, p)
      assert(await p.evaluate((el) => el.clientHeight) > cut, `${width} px: the whole synopsis is shown`)
      eq(await plus.count(), 0, `${width} px: PLUS gone once open`)
      if (width === 1440) await page.screenshot({ path: `${SHOTS}/synopsis-open-${width}.png` })
      const moins = page.locator('button[aria-label="Réduire le synopsis"]')
      await moins.click()
      await plus.waitFor({ timeout: 5000 })
      eq(await p.evaluate((el) => el.clientHeight), cut, `${width} px: MOINS cuts it again`)
      await page.context().close()
    }
  } finally {
    sql(`UPDATE media_items SET overview = ${before ? `'${before.replace(/'/g, "''")}'` : 'NULL'} WHERE id='${id}'`)
  }
})

test('UI: film page → Lecture actually plays the video', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Demo Webm%'`)
  const page = await newPage(admin)
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  assert(await page.$('text=Synopsis'), 'synopsis on title page')
  await page.click('button:has-text("Lecture"), button:has-text("Reprendre")')
  await page.waitForURL(`**/player/${id}**`)
  const video = await page.waitForSelector('video', { timeout: 10000 })
  await playVideo(page)
  await page.waitForFunction(() => document.querySelector('video').currentTime > 1, null, { timeout: 15000 })
  assert(video, 'video element')
  await page.screenshot({ path: `${SHOTS}/player-film.png` })
  await page.context().close()
})

test('UI: mp4 film page opens the player with a valid stream URL', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Marty%'`)
  const page = await newPage(admin)
  const streamed = page.waitForResponse((r) => r.url().includes('/api/files/stream'), { timeout: 15000 })
  await page.goto(`${B}/player/${id}`, { waitUntil: 'domcontentloaded' })
  const res = await streamed
  assert([200, 206].includes(res.status()), `stream status ${res.status()}`)
  eq(res.headers()['content-type'], 'video/mp4', 'stream content-type')
  assert(!(await page.$('text=Lecture impossible')), 'no playback error')
  await page.context().close()
})

test('API: subtitles next to a video, as WebVTT, moved for a converted stream', async () => {
  const file = sql(`SELECT file_path FROM media_items WHERE file_path LIKE '%Marty%'`)
  const q = (p) => `${p}${p.includes('?') ? '&' : '?'}path=${encodeURIComponent(file)}`
  const list = await api(q('/api/files/subtitles'), { token: admin.accessToken })
  eq(list.status, 200, 'list')
  eq(list.json.data.map((t) => [t.label, t.lang, t.default]), [['Anglais', 'en', false], ['Français', 'fr', true]], 'tracks')
  const fr = list.json.data[1].id
  const vtt = await api(q(`/api/files/subtitle?track=${encodeURIComponent(fr)}`), { token: admin.accessToken })
  eq(vtt.status, 200, 'vtt')
  assert(vtt.headers.get('content-type').startsWith('text/vtt'), vtt.headers.get('content-type'))
  assert(vtt.text.startsWith('WEBVTT') && vtt.text.includes('00:00:00.500 --> 00:00:05.000') && vtt.text.includes('Première réplique')
    && !vtt.text.includes('an8'), vtt.text)
  const moved = await api(q(`/api/files/subtitle?track=${encodeURIComponent(fr)}&offset=5.1`), { token: admin.accessToken })
  assert(!moved.text.includes('Première') && moved.text.includes('00:00:00.100 --> 00:00:00.900'), moved.text)
  // Only the subtitles of that video: no other file through it
  const other = await api(q(`/api/files/subtitle?track=${encodeURIComponent('f:../../../etc/passwd')}`), { token: admin.accessToken })
  eq(other.status, 422, 'path in a track')
  const nfo = await api(q(`/api/files/subtitle?track=${encodeURIComponent('f:Marty.Supreme.2025.1080p.WEB.mp4')}`), { token: admin.accessToken })
  eq(nfo.status, 404, 'not a subtitle')
})

test('UI: « Sous-titres » in the player: on by itself for a VOSTFR file, choice kept for the folder', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Marty%'`)
  const page = await newPage(admin)
  const tracks = () => page.evaluate(() => Array.from(document.querySelector('video')?.textTracks ?? []).map((t) => `${t.label}:${t.mode}`).join(' '))
  await page.goto(`${B}/player/${id}`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => (document.querySelector('video')?.textTracks.length ?? 0) === 2, null, { timeout: 15000 })
  await page.waitForFunction(() => Array.from(document.querySelector('video').textTracks).some((t) => t.label === 'Français' && t.mode === 'showing'), null, { timeout: 5000 })
    .catch(async () => { throw new Error(`French not shown by itself: ${await tracks()}`) })
  // A track the browser turns on by itself (Chromium: the device's language, as the tracks arrive) goes off
  // again and is not kept as the folder's choice
  await page.evaluate(() => { Array.from(document.querySelector('video').textTracks).find((t) => t.label === 'Anglais').mode = 'showing' })
  await page.waitForFunction(() => Array.from(document.querySelector('video').textTracks).every((t) => (t.label === 'Français') === (t.mode === 'showing')), null, { timeout: 5000 })
    .catch(async () => { throw new Error(`the browser's own track kept: ${await tracks()}`) })
  eq(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('nexus-subs:')).length), 0, 'no choice saved')
  // The browser has the cues (the file read and converted by the server)
  await page.waitForFunction(() => Array.from(document.querySelector('video').textTracks).find((t) => t.mode === 'showing')?.cues?.length === 2, null, { timeout: 10000 })
  await playVideo(page)
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0.8, null, { timeout: 15000 })
  await page.evaluate(() => document.querySelector('video').pause())
  await page.screenshot({ path: `${SHOTS}/player-subtitles-on.png` })
  // Above the controls while they show (paused)
  const lifted = await page.evaluate(() => Array.from(Array.from(document.querySelector('video').textTracks).find((t) => t.mode === 'showing').cues).map((c) => c.line))
  assert(lifted.every((l) => typeof l === 'number' && l <= -2 && l > -20), `lines: ${lifted}`)
  // A tap, like a finger (a mouse click on a touch screen drops the lock button: the buttons move under the pointer)
  await page.tap('button[aria-label^="Sous-titres"]')
  await page.waitForSelector('[role="dialog"][aria-label="Sous-titres"]')
  await sleep(400)
  await page.screenshot({ path: `${SHOTS}/player-subtitles-menu.png` })
  await page.tap('[role="dialog"] button:has-text("Anglais")')
  await page.waitForFunction(() => Array.from(document.querySelector('video').textTracks).every((t) => (t.label === 'Anglais') === (t.mode === 'showing')))
    .catch(async () => { throw new Error(`English not chosen: ${await tracks()}`) })
  await page.tap('button[aria-label^="Sous-titres"]')
  await page.tap('[role="dialog"] button:has-text("Désactivés")')
  await page.waitForFunction(() => Array.from(document.querySelector('video').textTracks).every((t) => t.mode === 'disabled'))
  // Opened again: still off (an episode of the same season would be too)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => (document.querySelector('video')?.textTracks.length ?? 0) === 2, null, { timeout: 15000 })
  await sleep(500)
  assert(!/showing/.test(await tracks()), `choice not kept: ${await tracks()}`)
  await page.context().close()
})

test('UI: series page → episodes with titles → Lecture opens an episode', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Georgie%'`)
  const page = await newPage(admin)
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Titre S2E12')
  await page.screenshot({ path: `${SHOTS}/series-page.png`, fullPage: true })
  await page.click('button:has-text("Lire le premier épisode")')
  await page.waitForURL(/\/player\/.+\?ep=/)
  await page.waitForSelector('video', { timeout: 10000 })
  await page.context().close()
})

test('UI: "Reprendre" points to the episode in progress', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Breaking Bad%'`)
  const page = await newPage(admin)
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Reprendre')
  assert(/S1 É2/.test(await page.textContent('body')), 'resume S1 É2')
  await page.context().close()
})

test('UI: an anime\'s episodes have their pictures, « Reprendre » goes to the episode in progress (detail page and Animes shelf)', async () => {
  const id = sql(`SELECT id FROM media_items WHERE type='anime' LIMIT 1`)
  const ep2 = sql(`SELECT id FROM episodes WHERE media_item_id='${id}' AND episode_number = 2`)
  sql(`DELETE FROM watch_history WHERE media_item_id='${id}'`)
  const page = await newPage(admin)
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('button:has-text("Lire le premier épisode")')
  // The cards show TMDB's stills (through the image proxy), not the placeholder
  await page.waitForFunction(() => ['épisode 1 : Titre S1E1', 'épisode 2 : Titre S1E2'].every((name) =>
    [...document.querySelectorAll(`button[aria-label*="${name}"] img`)].some((i) => i.naturalWidth > 0 && i.src.includes('/api/images/episode/'))),
  null, { timeout: 15000 })
  await page.screenshot({ path: `${SHOTS}/anime-episodes.png`, fullPage: true })
  eq((await api(`/api/media/${id}/progress`, { method: 'POST', token: admin.accessToken, body: { progress: 120, duration: 1320, episodeId: ep2 } })).status, 200, 'progress')
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('button:has-text("Reprendre")')
  assert(/Reprendre · S1 É2/.test(await page.textContent('body')), 'resume S1 É2')
  await page.click('button:has-text("Reprendre")')
  await page.waitForURL(new RegExp(`/player/${id}\\?ep=${ep2}`))
  // The Animes page's « Reprendre » shelf holds it
  await page.goto(`${B}/animes`, { waitUntil: 'networkidle' })
  const shelf = page.locator('section[aria-label="Reprendre"]')
  await shelf.waitFor({ timeout: 10000 })
  assert(/One Piece/i.test(await shelf.textContent()), `Reprendre shelf: ${await shelf.textContent()}`)
  sql(`DELETE FROM watch_history WHERE media_item_id='${id}'`)
  await page.context().close()
})

test('UI: manga reader loads image pages and PDF chapters', async () => {
  const solo = sql(`SELECT id FROM media_items WHERE title LIKE '%Solo%'`)
  const ch = sql(`SELECT c.id FROM chapters c WHERE media_item_id='${solo}' ORDER BY chapter_number LIMIT 1`)
  const page = await newPage(admin)
  await page.goto(`${B}/reader/${solo}?ch=${ch}`, { waitUntil: 'networkidle' })
  await page.waitForFunction(() => [...document.images].filter((i) => i.naturalWidth > 0 && i.alt.startsWith('Page')).length >= 3, null, { timeout: 15000 })
  await page.screenshot({ path: `${SHOTS}/reader.png` })
  const ber = sql(`SELECT id FROM media_items WHERE title LIKE '%Berserk%'`)
  const pch = sql(`SELECT id FROM chapters WHERE media_item_id='${ber}' LIMIT 1`)
  // PDF pages are prepared by the server as light WebP images (poppler + sharp)
  const pdf = page.waitForResponse((r) => r.url().includes(`/api/media/chapters/${pch}/page/1`), { timeout: 15000 })
  await page.goto(`${B}/reader/${ber}?ch=${pch}`)
  const res = await pdf
  eq(res.status(), 200, 'pdf page status'); eq(res.headers()['content-type'], 'image/webp', 'pdf page type')
  await page.waitForFunction(() => [...document.images].some((i) => i.alt === 'Page 1' && i.naturalWidth > 0), null, { timeout: 30000 })
  assert(!(await page.$('iframe')), 'no PDF iframe (blank on iPhone)')
  // Coming back to chapters already read: pages come from the device, nothing is downloaded again
  const streams = []
  page.on('request', (r) => { if (/\/api\/files\/stream|\/chapters\/[^/]+\/page\//.test(r.url())) streams.push(r.url()) })
  const shown = () => page.waitForFunction(() => [...document.images].some((i) => i.alt === 'Page 1' && i.naturalWidth > 0), null, { timeout: 30000 })
  await page.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  await page.goto(`${B}/reader/${ber}?ch=${pch}`, { waitUntil: 'networkidle' }); await shown()
  await page.goto(`${B}/reader/${solo}?ch=${ch}`, { waitUntil: 'networkidle' }); await shown()
  eq(streams, [], 'pages of chapters already read are not downloaded again')
  await page.context().close()
})

test('UI: manga reading progress — a chapter read to its end is « Lu », « Continuer » opens the next one at the page left, chapters marked read by selection', async () => {
  const nested = sql(`SELECT id FROM media_items WHERE title = 'Nested Manga'`)
  const chs = sql(`SELECT id FROM chapters WHERE media_item_id='${nested}' ORDER BY chapter_number`).split('\n')
  const aliceId = sql(`SELECT id FROM users WHERE username = 'alice'`)
  sql(`DELETE FROM read_history WHERE user_id = '${aliceId}' AND media_item_id = '${nested}'`)
  const page = await newPage(alice)
  await page.addInitScript(() => localStorage.setItem('nexus-reader-mode', 'page'))
  const play = page.locator('button.bg-accent-fill', { hasText: /^(Commencer|Continuer|Relire)/ })
  const button = () => play.innerText()
  const rowOf = (n) => page.locator('[role="listitem"]', { hasText: `Chapitre ${n}` })
  await page.goto(`${B}/media/${nested}`, { waitUntil: 'networkidle' })
  eq((await button()).trim(), 'Commencer', 'nothing read yet')
  // Chapter 1 read to its last page (2 pages): read
  await play.click()
  await page.waitForURL(`**/reader/${nested}?ch=${chs[0]}*`)
  await page.waitForFunction(() => document.body.innerText.includes('Page 1 sur 2'))
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => document.body.innerText.includes('Page 2 sur 2'))
  for (let i = 0; i < 20 && sql(`SELECT count(*) FROM read_history WHERE user_id='${aliceId}' AND chapter_id='${chs[0]}' AND completed`) !== '1'; i++) await page.waitForTimeout(250)
  eq(sql(`SELECT completed FROM read_history WHERE user_id='${aliceId}' AND chapter_id='${chs[0]}'`), 't', 'the last page makes chapter 1 read')
  // Chapter 2 opened, left on its first page
  await page.goto(`${B}/media/${nested}`, { waitUntil: 'networkidle' })
  await page.waitForFunction(() => document.body.innerText.includes('Continuer · Chapitre 2'))
  assert(await rowOf(1).getByText('Lu', { exact: true }).isVisible(), 'chapter 1 shows « Lu »')
  sql(`INSERT INTO read_history (user_id, media_item_id, chapter_id, current_page) VALUES ('${aliceId}', '${nested}', '${chs[1]}', 1)`)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForFunction(() => document.body.innerText.includes('Page 2 sur 2'))   // the row of chapter 2: its page
  eq((await button()).trim(), 'Continuer · Chapitre 2', 'continue the chapter being read')
  await play.click()
  await page.waitForURL(`**/reader/${nested}?ch=${chs[1]}*page=1*`)
  await page.waitForFunction(() => document.body.innerText.includes('Page 2 sur 2'), null, { timeout: 10000 })   // opened at the page left
  // Selection: chapters 2 and 3 marked read at once
  await page.goto(`${B}/media/${nested}`, { waitUntil: 'networkidle' })
  await page.click('button:has-text("Sélectionner")')
  await rowOf(2).locator('button').first().click()
  await rowOf(3).locator('button').first().click()
  await page.click('button:has-text("Marquer comme lu (2)")')
  await page.waitForFunction(() => document.body.innerText.includes('tous lus'))
  eq((await button()).trim(), 'Relire · Chapitre 1', 'everything read')
  eq(sql(`SELECT count(*) FROM read_history WHERE user_id='${aliceId}' AND media_item_id='${nested}' AND completed`), '3', 'three chapters read')
  await page.screenshot({ path: `${SHOTS}/manga-progress.png` })
  // A long press: chapter 3 unread again
  await rowOf(3).locator('button').first().click({ button: 'right' })
  await page.click('[role="menuitem"]:has-text("Marquer comme non lu")')
  await page.waitForFunction(() => document.body.innerText.includes('Continuer · Chapitre 3'))
  sql(`DELETE FROM read_history WHERE user_id = '${aliceId}' AND media_item_id = '${nested}'`)
  await page.context().close()
})

test('UI: manga reader — a page that fails is asked again, then « Réessayer »; an expired reading token is renewed', async () => {
  const solo = mediaId('Solo Leveling')
  const ch = sql(`SELECT id FROM chapters WHERE media_item_id='${solo}' ORDER BY chapter_number LIMIT 1`)
  const page = await newPage(alice)
  await page.addInitScript(() => localStorage.setItem('nexus-reader-mode', 'vertical'))
  let broken = true
  const tokens = []
  page.on('request', (r) => { if (r.url().includes('/api/auth/stream-token')) tokens.push(r.url()) })
  await page.route(/\/api\/media\/chapters\/[^/]+\/page\/(2|3)\?/, (route) => {
    if (/\/page\/2\?/.test(route.request().url())) return broken ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false,"error":"Page illisible"}' }) : route.continue()
    // page 3: the token ran out — refused until a new one is asked (whoever asks first: the page, or the
    // prefetch of the pages after page 1, which swallowed the only refusal and left the page its old token)
    if (tokens.length < 2) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"success":false}' })
    return route.continue()
  })
  await page.goto(`${B}/reader/${solo}?ch=${ch}`, { waitUntil: 'networkidle' })
  // Page 3: refused (401), a new token, shown
  await page.waitForSelector('img[alt="Page 3"]', { timeout: 15000 })
  assert(tokens.length >= 2, `a new reading token was asked (${tokens.length})`)
  // Page 2: failed twice (once by itself), then « Réessayer »
  await page.waitForFunction(() => document.body.innerText.includes('Page 2 illisible'), null, { timeout: 15000 })
  broken = false
  await page.getByRole('button', { name: 'Réessayer' }).click()
  await page.waitForSelector('img[alt="Page 2"]', { timeout: 15000 })
  assert(!(await page.locator('text=illisible').count()), 'no page left unreadable')
  await page.context().close()
})

test('UI: manga reader — « Continuer » in vertical reading stays on its page while a tall page above it arrives', async () => {
  const solo = mediaId('Solo Leveling')
  const ch = sql(`SELECT id FROM chapters WHERE media_item_id='${solo}' ORDER BY chapter_number LIMIT 1`)
  const page = await newPage(alice)
  await page.addInitScript(() => localStorage.setItem('nexus-reader-mode', 'vertical'))
  // Like Safari: no scroll anchoring of the browser's own
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style'); st.textContent = '* { overflow-anchor: none !important }'; document.head.append(st)
  }))
  // Page 1: a long webtoon strip, arriving after the reader placed itself on page 2
  const strip = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="4000"><rect width="400" height="4000" fill="#3a6"/></svg>'
  await page.route(/\/api\/media\/chapters\/[^/]+\/page\/1\?/, async (route) => {
    await new Promise((ok) => setTimeout(ok, 1200))
    await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: strip })
  })
  await page.goto(`${B}/reader/${solo}?ch=${ch}&page=1`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('img[alt="Page 1"]', { timeout: 15000 })
  await page.waitForSelector('img[alt="Page 2"]', { timeout: 15000 })
  await page.waitForTimeout(600)
  const top = await page.evaluate(() => Math.round(document.querySelector('img[alt="Page 2"]').getBoundingClientRect().top))
  assert(Math.abs(top) < 20, `page 2 at the top of the screen (top ${top})`)
  // A webtoon's strips touch: nothing of the background between them
  const gap = await page.evaluate(() => document.querySelector('img[alt="Page 2"]').getBoundingClientRect().top - document.querySelector('img[alt="Page 1"]').getBoundingClientRect().bottom)
  assert(Math.abs(gap) < 0.1, `no space between two pages (${gap} px)`)
  await page.context().close()
})

test('library: an admin deletes one episode, then a selection; one chapter, then a selection — the title stays', async () => {
  const dir = path.join(cfg.media, 'series', 'Supprimer Test')
  const mdir = path.join(cfg.media, 'scans', 'Supprimer Manga')
  const files = [1, 2, 3, 4].map((n) => path.join(dir, `S01E0${n}.mp4`))
  const chapters = [1, 2, 3, 4].map((n) => path.join(mdir, `Chapitre ${n}.cbz`))
  for (const f of [...files, ...chapters]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x') }
  sql(`DELETE FROM media_items WHERE file_path IN ('${dir}', '${mdir}')`)
  const show = sql(`INSERT INTO media_items (type, title, file_path) VALUES ('serie', 'Supprimer Test', '${dir}') RETURNING id`).split('\n')[0]
  const manga = sql(`INSERT INTO media_items (type, title, file_path) VALUES ('manga', 'Supprimer Manga', '${mdir}') RETURNING id`).split('\n')[0]
  files.forEach((f, i) => sql(`INSERT INTO episodes (media_item_id, season, episode_number, title, file_path) VALUES ('${show}', 1, ${i + 1}, 'Épisode ${i + 1}', '${f}')`))
  chapters.forEach((f, i) => sql(`INSERT INTO chapters (media_item_id, chapter_number, folder_path, page_count) VALUES ('${manga}', ${i + 1}, '${f}', 1)`))
  const left = (table, col, id) => sql(`SELECT count(*) FROM ${table} WHERE ${col} = '${id}'`)
  try {
    const page = await newPage(admin)
    const dlg = '[role="alertdialog"]'
    // Series: one episode by its menu, then two at once
    await page.goto(`${B}/media/${show}`, { waitUntil: 'networkidle' })
    await page.locator('button[aria-label*="Saison 1 épisode 1 :"]').click({ button: 'right' })
    await page.click('[role="menuitem"]:has-text("Supprimer l’épisode…")')
    await page.click(`${dlg} button:has-text("Supprimer")`)
    await page.waitForSelector('text=L’épisode 1 supprimé')
    eq([fs.existsSync(files[0]), left('episodes', 'media_item_id', show)], [false, '3'], 'episode 1 deleted')
    await page.getByRole('button', { name: 'Sélectionner', exact: true }).click()
    await page.locator('button[aria-label*="Saison 1 épisode 2 :"]').click()
    await page.locator('button[aria-label*="Saison 1 épisode 3 :"]').click()
    await page.screenshot({ path: `${SHOTS}/episodes-delete-selection.png` })
    await page.click('button[aria-label="Supprimer la sélection"]')
    await page.waitForSelector(dlg)
    await page.screenshot({ path: `${SHOTS}/episodes-delete-confirm.png` })
    await page.click(`${dlg} button:has-text("Supprimer")`)
    await page.waitForSelector('text=Ces 2 épisodes supprimés')
    eq([fs.existsSync(files[1]), fs.existsSync(files[2]), fs.existsSync(files[3]), left('episodes', 'media_item_id', show)], [false, false, true, '1'], 'episodes 2 and 3 deleted')
    await page.waitForSelector('button[aria-label*="Saison 1 épisode 2 :"]', { state: 'detached' })
    // Manga: one chapter, then a selection
    await page.goto(`${B}/media/${manga}`, { waitUntil: 'networkidle' })
    await page.locator('[role="listitem"] button:has-text("Chapitre 1")').click({ button: 'right' })
    await page.click('[role="menuitem"]:has-text("Supprimer le chapitre…")')
    await page.click(`${dlg} button:has-text("Supprimer")`)
    await page.waitForSelector('text=Le chapitre 1 supprimé')
    await page.getByRole('button', { name: 'Sélectionner', exact: true }).click()
    await page.locator('[role="listitem"] button:has-text("Chapitre 2")').click()
    await page.locator('[role="listitem"] button:has-text("Chapitre 3")').click()
    await page.click('button[aria-label="Supprimer la sélection"]')
    await page.click(`${dlg} button:has-text("Supprimer")`)
    await page.waitForSelector('text=Ces 2 chapitres supprimés')
    eq([...chapters.map((f) => fs.existsSync(f)), left('chapters', 'media_item_id', manga), left('media_items', 'id', manga)],
      [false, false, false, true, '1', '1'], 'chapters 1-3 deleted, the manga stays')
    // A « user » account is never offered it, nor allowed it
    const fresh = await login('alice', 'User12345')     // (an earlier test may have ended alice's first session)
    const p2 = await newPage(fresh)
    await p2.goto(`${B}/media/${manga}`, { waitUntil: 'networkidle' })
    await p2.locator('[role="listitem"] button:has-text("Chapitre 4")').click({ button: 'right' })
    assert(!(await p2.isVisible('[role="menuitem"]:has-text("Supprimer")')), 'no « Supprimer » for a user')
    await p2.context().close()
    eq((await api(`/api/media/${manga}/chapters/delete`, { method: 'POST', token: fresh.accessToken, body: { ids: ['00000000-0000-0000-0000-000000000000'] } })).status, 403, 'refused to a user')
    await page.context().close()
  } finally {
    sql(`DELETE FROM media_items WHERE id IN ('${show}', '${manga}')`)
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(mdir, { recursive: true, force: true })
  }
})

test('UI: a series deleted whole, downloaded again under another name: « vu » is there again, for each account', async () => {
  const before = path.join(cfg.media, 'series', 'Retour Test')
  const after = path.join(cfg.media, 'series', 'Retour Test (2007)')
  const put = (dir, name) => { for (const n of [1, 2, 3]) { const f = path.join(dir, name(n)); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x') } }
  // (signed in again each time: access tokens only live 40 s in this environment)
  const scan = async () => eq((await api('/api/media/scan/series', { method: 'POST', token: (await login('admin', 'Admin1234')).accessToken })).status, 200, 'scan')
  const fresh = await login('alice', 'User12345')
  const of = (dir) => sql(`SELECT id FROM media_items WHERE file_path = '${dir}'`)
  const page = await newPage(admin)
  const phone = await newPage(fresh)
  const shows = (text) => phone.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout: 10000 })
  try {
    put(before, (n) => `VF/Saison_1/E0${n}.mp4`)
    await scan()
    const show = of(before)
    await phone.goto(`${B}/media/${show}`, { waitUntil: 'networkidle' })
    await phone.locator('button[aria-label*="Saison 1 épisode 1 :"]').click({ button: 'right' })
    await phone.click('[role="menuitem"]:has-text("Marquer comme vu")')
    await shows('Lire · S1 É2')
    // Deleted by the admin: long press on its poster
    await page.goto(`${B}/cinema?type=series`, { waitUntil: 'networkidle' })
    await page.locator(`button[aria-label^="${sql(`SELECT title FROM media_items WHERE id = '${show}'`)}"]:has([data-art])`).first().click({ button: 'right' })
    await page.click('[role="menuitem"]:has-text("Supprimer de la bibliothèque…")')
    const dlg = page.locator('[role="alertdialog"]')
    await dlg.getByText('Nexus retient ce que chacun a vu', { exact: false }).waitFor({ timeout: 10000 })
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/series-delete-confirm.png` })
    // (the server's own answer: the confirmation already says « supprimé », and the files go before the rows)
    const [done] = await Promise.all([page.waitForResponse((r) => r.request().method() === 'DELETE' && r.url().includes(`/api/media/${show}`)),
      dlg.getByRole('button', { name: 'Supprimer' }).click()])
    eq(done.status(), 200, 'deleted')
    eq([of(before), fs.existsSync(before)], ['', false], 'the series is gone')
    // Another site, another name, another folder
    put(after, (n) => `Season 01/Retour Test S01E0${n}.mkv`)
    await scan()
    const again = of(after)
    assert(again && again !== show, 'the series is there again')
    await phone.goto(`${B}/media/${again}`, { waitUntil: 'networkidle' })
    await shows('Lire · S1 É2')
    assert((await phone.locator('button[aria-label*="Saison 1 épisode 1 :"]').getAttribute('aria-label')).endsWith(', vu'), 'the first episode is still « vu »')
    await phone.screenshot({ path: `${SHOTS}/series-seen-again.png` })
    await page.goto(`${B}/media/${again}`, { waitUntil: 'networkidle' })
    await page.waitForFunction(() => document.body.innerText.includes('Lire le premier épisode'), null, { timeout: 10000 })
  } finally {
    await page.context().close(); await phone.context().close()
    for (const d of [before, after]) { sql(`DELETE FROM media_items WHERE file_path = '${d}'`); fs.rmSync(d, { recursive: true, force: true }) }
    sql(`DELETE FROM seen_memory WHERE user_id = '${fresh.user.id}'`)
  }
})

test('UI: series — episodes marked as watched (one, a selection, a season), the play button follows', async () => {
  const show = mediaId('Série 48727')
  const aliceId = sql(`SELECT id FROM users WHERE username = 'alice'`)
  const eps = Object.fromEntries(sql(`SELECT season || 'x' || episode_number, id FROM episodes WHERE media_item_id='${show}'`).split('\n').map((l) => l.split('|')))
  const watched = () => sql(`SELECT coalesce(string_agg(e.season || 'x' || e.episode_number, ',' ORDER BY e.season, e.episode_number), '') FROM watch_history w JOIN episodes e ON e.id = w.episode_id WHERE w.user_id='${aliceId}' AND w.media_item_id='${show}' AND w.completed`)
  sql(`DELETE FROM watch_history WHERE user_id = '${aliceId}' AND media_item_id = '${show}'`)
  const page = await newPage(alice)
  const shows = (text) => page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout: 10000 })
  const card = (season, n) => page.locator(`button[aria-label*="Saison ${season} épisode ${n} :"]`)
  await page.goto(`${B}/media/${show}`, { waitUntil: 'networkidle' })
  await shows('Lire le premier épisode')
  // One episode: long press / right click
  await card(1, 1).click({ button: 'right' })
  await page.click('[role="menuitem"]:has-text("Marquer comme vu")')
  await shows('Lire · S1 É2')
  eq(watched(), '1x1', 'S1E1 watched')
  assert(await card(1, 1).getAttribute('aria-label').then((l) => l.endsWith(', vu')), 'the card says « vu »')
  await shows('1 vu')
  // A selection
  await page.getByRole('button', { name: 'Sélectionner', exact: true }).click()
  await card(1, 2).click()
  await page.click('button:has-text("Marquer comme vu (1)")')
  await shows('Lire · S2 É1')
  eq(watched(), '1x1,1x2', 'S1E2 watched')
  // The season shown stays; the next one is picked
  await page.locator('button[aria-label^="Saison : "]').click()
  await page.click('[role="menuitemradio"]:has-text("Saison 2")')
  await shows('Titre S2E1')
  // A whole season: everything watched
  await card(2, 1).click({ button: 'right' })
  await page.click('[role="menuitem"]:has-text("Marquer la saison 2 comme vue")')
  await shows('Revoir · S1 É1')
  await shows('tous vus')
  eq(watched(), '1x1,1x2,2x1', 'everything watched')
  await page.screenshot({ path: `${SHOTS}/series-watched.png` })
  // Not watched after all
  await card(2, 1).click({ button: 'right' })
  await page.click('[role="menuitem"]:has-text("Marquer comme non vu")')
  await shows('Lire · S2 É1')
  eq(watched(), '1x1,1x2', 'S2E1 not watched any more')
  assert(eps['2x1'], 'fixtures')
  sql(`DELETE FROM watch_history WHERE user_id = '${aliceId}' AND media_item_id = '${show}'`)
  await page.context().close()
})

test('UI: manga « Pas le bon titre ? » — an admin picks the right MangaDex work, later scans keep it', async () => {
  const id = mediaId('Nested Manga')
  const before = sql(`SELECT title || '|' || mangadex_id FROM media_items WHERE id = '${id}'`)
  const page = await newPage(admin)
  try {
    await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
    await page.getByText('Pas le bon titre ?', { exact: true }).click()
    const sheet = page.locator('[role="dialog"]')
    await sheet.getByText('Version dérivée', { exact: false }).first().waitFor({ timeout: 10000 })
    assert(await sheet.getByText('Actuel').isVisible(), 'the work in use is marked')
    await page.screenshot({ path: `${SHOTS}/manga-match.png` })
    // The spin-off is chosen (here: the « wrong » one, to see it change)
    await sheet.locator('button', { hasText: 'Gaiden' }).click()
    await page.waitForSelector('text=Titre corrigé')
    eq(sql(`SELECT match_manual FROM media_items WHERE id = '${id}'`), 't', 'kept as chosen')
    assert(/Gaiden/.test(sql(`SELECT title FROM media_items WHERE id = '${id}'`)), 'the title follows the work chosen')
    // A full scan does not look it up again
    await api('/api/media/scan/manga', { method: 'POST', token: admin.accessToken })
    assert(/Gaiden/.test(sql(`SELECT title FROM media_items WHERE id = '${id}'`)), 'kept by the next scan')
  } finally {
    const [t, md] = before.split('|')
    sql(`UPDATE media_items SET title = '${t.replace(/'/g, "''")}', mangadex_id = '${md}', match_manual = FALSE WHERE id = '${id}'`)
    await page.context().close()
  }
})

test('UI: manga reader on a phone — two fingers zoom in (the bars stay their size), a double tap zooms out and in again, in both modes', async () => {
  const ber = sql(`SELECT id FROM media_items WHERE title LIKE '%Berserk%'`)
  const pch = sql(`SELECT id FROM chapters WHERE media_item_id='${ber}' LIMIT 1`)
  for (const mode of ['vertical', 'page']) {
    const page = await newPage(admin)
    await page.addInitScript((m) => localStorage.setItem('nexus-reader-mode', m), mode)
    await page.goto(`${B}/reader/${ber}?ch=${pch}`)
    await page.waitForFunction(() => [...document.images].some((i) => i.alt === 'Page 1' && i.naturalWidth > 0), null, { timeout: 30000 })
    await page.waitForTimeout(400)
    const cdp = await page.context().newCDPSession(page)
    // Two fingers moving apart around (195, 420)
    const pinch = async (from, to) => {
      const pts = (d) => [{ x: 195 - d, y: 420, id: 1 }, { x: 195 + d, y: 420, id: 2 }]
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(from) })
      for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(from + (to - from) * i / 12) }); await page.waitForTimeout(16) }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForTimeout(400)
    }
    const doubleTap = async () => { await page.touchscreen.tap(195, 420); await page.waitForTimeout(90); await page.touchscreen.tap(195, 420); await page.waitForTimeout(700) }
    const pageWidth = () => page.evaluate(() => Math.round([...document.images].find((i) => i.alt === 'Page 1').getBoundingClientRect().width))
    const state = () => page.evaluate(() => ({
      scale: window.visualViewport.scale,                                  // never the browser's own zoom
      bars: getComputedStyle(document.querySelector('.glass-media')).opacity,
      barW: Math.round(document.querySelector('.glass-media').getBoundingClientRect().width),
    }))
    const before = await state()
    eq(await pageWidth(), 390, `${mode}: page as wide as the phone`)
    await pinch(30, 75)
    eq(await pageWidth(), 975, `${mode}: two fingers: 2.5 ×`)
    eq(await state(), before, `${mode}: the browser does not zoom, the bars stay as they were`)
    await doubleTap()
    eq(await pageWidth(), 390, `${mode}: a double tap zooms out`)
    await doubleTap()
    eq(await pageWidth(), 975, `${mode}: and in again where tapped`)
    eq((await state()).bars, before.bars, `${mode}: a double tap does not toggle the bars`)
    await doubleTap()
    eq(await pageWidth(), 390, `${mode}: out again`)
    await page.touchscreen.tap(195, 420)
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.glass-media')).opacity === '0', null, { timeout: 3000 })
    await page.context().close()
  }
})

test('UI: manga offline — off by default; switched on, the next chapters stay on the phone; without a connection the app opens and they read', async () => {
  admin = await login('admin', 'Admin1234')
  const solo = sql(`SELECT id FROM media_items WHERE title LIKE '%Solo%'`)
  const chs = sql(`SELECT id FROM chapters WHERE media_item_id='${solo}' ORDER BY chapter_number`).split('\n')
  eq(chs.length, 2, 'two chapters')
  const page = await newPage(admin)
  const ctx = page.context()
  await page.goto(`${B}/media/${solo}`, { waitUntil: 'networkidle' })
  await page.evaluate(() => navigator.serviceWorker.ready)
  const sw = page.locator('[role="switch"][aria-label="Garder des chapitres pour les lire hors ligne"]')
  eq(await sw.getAttribute('aria-checked'), 'false', 'off by default')
  await page.waitForSelector('text=Rien n’est gardé')
  eq(await page.evaluate(async () => (await caches.keys()).some((k) => k.startsWith('nexus-app-'))), false, 'nothing of the app kept while off')

  await sw.click()
  await page.waitForSelector('text=/2 chapitres · [0-9]/', { timeout: 20000 })
  eq(await page.locator('button[aria-label$="(Hors ligne) : le garder même lu"]').count(), 2, 'both chapters marked (kept by the switch)')
  // The app itself, kept by the service worker
  // (polled from here: waitForFunction would take an async check's promise as « true »)
  const appKept = () => page.evaluate(async () => {
    const res = await caches.match('/__offline/state', { cacheName: 'nexus-offline-state' })
    const app = res ? (await res.json()).app : null
    return !!app && (await caches.has(app)) && !!(await caches.match('/index.html', { cacheName: app }))
  })
  for (let i = 0; i < 60 && !(await appKept()); i++) await sleep(500)
  assert(await appKept(), 'the app is kept by the service worker')

  // No connection: the app opens, the manga, its chapters, the reader
  await ctx.setOffline(true)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('text=/2 chapitres · [0-9]/', { timeout: 20000 })
  await page.screenshot({ path: `${SHOTS}/manga-offline.png` })
  await page.locator('[role="listitem"]', { hasText: 'Chapter 2' }).first().click().catch(async () => {
    await page.goto(`${B}/reader/${solo}?ch=${chs[1]}`)
  })
  await page.waitForURL(/\/reader\//, { timeout: 10000 })
  await page.waitForFunction(() => [...document.images].filter((i) => i.naturalWidth > 0 && i.alt.startsWith('Page')).length >= 3, null, { timeout: 20000 })
  // The library without a connection: the kept manga
  await page.goto(`${B}/manga`)
  await page.waitForSelector('text=Sur cet appareil', { timeout: 20000 })
  assert(!page.url().includes('/login'), 'still signed in without a connection')
  await ctx.setOffline(false)

  // Chapter 2 was read: chapter 1 left the device
  await page.goto(`${B}/media/${solo}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=/1 chapitre · [0-9]/', { timeout: 20000 })
  // Off: the pages and the app's copy leave the phone
  await sw.click()
  await page.waitForSelector('text=Rien n’est gardé')
  const appGone = () => page.evaluate(async () => !(await caches.keys()).some((k) => k.startsWith('nexus-app-')))
  for (let i = 0; i < 20 && !(await appGone()); i++) await sleep(500)
  assert(await appGone(), 'the app copy is deleted')
  const left = await page.evaluate(async () => (await (await caches.open('nexus-reader-v1')).keys()).map((r) => new URL(r.url).pathname).filter((p) => p.endsWith('/manifest') || p.includes('/media/')))
  eq(left, [], 'nothing kept for offline reading')
  await ctx.close()
})

test('UI: manga offline — one chapter chosen by hand (switch off) stays after reading, until removed', async () => {
  admin = await login('admin', 'Admin1234')
  const vin = sql(`SELECT id FROM media_items WHERE title LIKE '%Vinland%'`)
  const chs = sql(`SELECT id FROM chapters WHERE media_item_id='${vin}' ORDER BY chapter_number`).split('\n')
  const page = await newPage(admin)
  const ctx = page.context()
  await page.goto(`${B}/media/${vin}`, { waitUntil: 'networkidle' })
  await page.evaluate(() => navigator.serviceWorker.ready)
  eq(await page.locator('[role="switch"][aria-label="Garder des chapitres pour les lire hors ligne"]').getAttribute('aria-checked'), 'false', 'switch off')
  await page.click('button[aria-label="Garder « Chapitre 2 » hors ligne"]')
  await page.locator('button[aria-label="« Chapitre 2 » est sur l’appareil : le retirer"]').waitFor({ timeout: 20000 })
  await page.waitForSelector('text=/1 chapitre choisi · [0-9]/')
  eq(await page.locator('button[aria-label^="Garder « Chapitre"]').count(), 2, 'the others are not kept')
  // Without a connection: that chapter reads
  const appKept = () => page.evaluate(async () => {
    const res = await caches.match('/__offline/state', { cacheName: 'nexus-offline-state' })
    const app = res ? (await res.json()).app : null
    return !!app && (await caches.has(app)) && !!(await caches.match('/index.html', { cacheName: app }))
  })
  for (let i = 0; i < 60 && !(await appKept()); i++) await sleep(500)
  await ctx.setOffline(true)
  await page.goto(`${B}/reader/${vin}?ch=${chs[1]}`)
  await page.waitForFunction(() => [...document.images].filter((i) => i.naturalWidth > 0 && i.alt.startsWith('Page')).length >= 1, null, { timeout: 20000 })
  await ctx.setOffline(false)
  // Reading a later chapter does not take it away (chosen by hand)
  await page.goto(`${B}/reader/${vin}?ch=${chs[2]}`, { waitUntil: 'networkidle' })
  await page.goto(`${B}/media/${vin}`, { waitUntil: 'networkidle' })
  await page.locator('button[aria-label="« Chapitre 2 » est sur l’appareil : le retirer"]').waitFor({ timeout: 10000 })
  // Removed by hand: nothing left, the app copy goes too
  await page.click('button[aria-label="« Chapitre 2 » est sur l’appareil : le retirer"]')
  await page.locator('button[aria-label="Garder « Chapitre 2 » hors ligne"]').waitFor({ timeout: 10000 })
  await page.waitForSelector('text=Rien n’est gardé')
  const appGone = () => page.evaluate(async () => !(await caches.keys()).some((k) => k.startsWith('nexus-app-')))
  for (let i = 0; i < 20 && !(await appGone()); i++) await sleep(500)
  assert(await appGone(), 'the app copy is deleted')
  await ctx.close()
})

test('UI: admin pages (files, services, network, settings)', async () => {
  const page = await newPage(admin, { width: 1280, height: 800 })
  await page.goto(`${B}/files?path=${encodeURIComponent(cfg.media)}`, { waitUntil: 'networkidle' })
  await page.goto(`${B}/files`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=/\\d+ éléments?/')
  for (const p of ['services', 'network', 'settings']) {
    await page.goto(`${B}/${p}`, { waitUntil: 'networkidle' })
    await page.screenshot({ path: `${SHOTS}/${p}.png` })
  }
  await page.context().close()
})

test('UI: terminal — login shell, clean env, session survives leaving the page, reset', async () => {
  const page = await newPage(admin, { width: 1280, height: 800 })
  const screen = () => page.evaluate(() => document.querySelector('.xterm')?.textContent || '')
  const waitText = (t) => page.waitForFunction((t) => document.querySelector('.xterm')?.textContent?.includes(t), t, { timeout: 10000 })
  const run = async (cmd) => { await page.click('.xterm'); await page.keyboard.type(cmd + '\n') }
  await page.goto(`${B}/terminal`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-testid="terminal-title"]:has-text("@")', { timeout: 10000 })
  await run('echo nexus-$((40+2))')
  await waitText('nexus-42')
  // A long link spread over several rows (it cannot be tapped there on a phone): « Ouvrir … » has it whole
  const long = 'https://accounts.google.com/o/oauth2/auth?client_id=x&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth' + '&p=' + 'a'.repeat(180) + '&state=end42'
  await run(`echo '${long}'`)
  await page.waitForSelector('[data-testid="terminal-link"] a:has-text("Ouvrir accounts.google.com")', { timeout: 10000 })
  // (read again as the text arrives)
  await page.waitForFunction((l) => document.querySelector('[data-testid="terminal-link"] a')?.getAttribute('href') === l, long, { timeout: 5000 }).catch(() => {})
  eq(await page.getAttribute('[data-testid="terminal-link"] a', 'href'), long, 'the whole link')
  await page.click('[data-testid="terminal-link"] button[aria-label="Masquer"]')
  await page.waitForSelector('[data-testid="terminal-link"]', { state: 'detached' })
  // Real terminal type, no Nexus secrets in the shell environment
  await run('echo "T=$TERM S=[${JWT_SECRET}${DB_PASSWORD}] N=[${NODE_ENV}]"')
  await waitText('T=xterm-256color S=[] N=[]')
  // State kept when leaving the page and coming back
  await run('export NEXUS_KEEP=persist-$((6*7))')
  await page.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  await page.goto(`${B}/terminal`, { waitUntil: 'networkidle' })
  await waitText('export NEXUS_KEEP')               // previous output replayed
  await page.waitForSelector('[data-testid="terminal-title"]:has-text("@")')
  await run('echo got-$NEXUS_KEEP')
  await waitText('got-persist-42')
  // Font size
  await page.click('button[aria-label="Agrandir le texte"]')
  // Reset → a new shell (variable gone)
  await page.click('button[aria-label="Réinitialiser le terminal"]')
  await page.click('[role="alertdialog"] button:has-text("Réinitialiser")')
  await page.waitForFunction(() => !document.querySelector('.xterm')?.textContent?.includes('got-persist'), null, { timeout: 10000 })
  await page.waitForTimeout(800)
  await run('echo after-[$NEXUS_KEEP]')
  await waitText('after-[]')
  // exit → "Nouvelle session"
  await run('exit')
  await page.click('button:has-text("Nouvelle session")', { timeout: 10000 })
  await page.waitForTimeout(800)
  await run('echo again-$((1+1))')
  await waitText('again-2')
  assert(!(await screen()).includes('Impossible de démarrer'), 'shell started')
  await page.context().close()
})

test('UI: terminal on a phone — one finger scrolls, a long press selects, a handle goes further, « Copier » and « Coller », less', async () => {
  admin = await login('admin', 'Admin1234')
  const page = await newPage(admin)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: B })
  await page.goto(`${B}/terminal`, { waitUntil: 'networkidle' })
  const cdp = await page.context().newCDPSession(page)
  const finger = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] })
  /** One finger from a point to another, stopped before it is lifted: the text stays where it was brought */
  const slide = async (x0, y0, x1, y1) => {
    await finger('touchStart', x0, y0)
    for (let i = 1; i <= 12; i++) { await finger('touchMove', x0 + (x1 - x0) * i / 12, y0 + (y1 - y0) * i / 12); await sleep(16) }
    await sleep(200)
    await finger('touchEnd')
    await still()
  }
  const rows = () => page.evaluate(() => [...document.querySelectorAll('.xterm-rows > div')].map((r) => r.textContent.replace(/\u00a0/g, ' ').trimEnd()))
  const first = async () => Number((await rows()).find((r) => /^\d+$/.test(r)))
  const until = (t) => page.waitForFunction((t) => [...document.querySelectorAll('.xterm-rows > div')].some((r) => r.textContent.replace(/\u00a0/g, ' ').includes(t)), t, { timeout: 10000 })
  /** Nothing moves any more: the same rows at the same place, twice 200 ms apart */
  const still = () => page.waitForFunction(() => {
    const now = document.querySelector('.xterm-rows').textContent + document.querySelector('.xterm-screen').style.transform
    const same = window.__was === now
    window.__was = now
    return same
  }, null, { polling: 200, timeout: 10000 })
  /** Typed, then the keyboard goes away again (its field is left) */
  const run = async (cmd, seen) => {
    await page.evaluate(() => document.querySelector('.xterm-helper-textarea').focus())
    await page.keyboard.type(cmd)
    await until(seen)
    await page.evaluate(() => document.activeElement.blur())
    await still()
  }
  /** Where a text is on screen */
  const place = (text) => page.evaluate((text) => {
    const row = [...document.querySelectorAll('.xterm-rows > div')].find((r) => r.textContent.replace(/\u00a0/g, ' ').includes(text))
    const from = row.textContent.replace(/\u00a0/g, ' ').indexOf(text), to = from + text.length
    const range = document.createRange()
    const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    for (let n = 0, t; (t = texts.nextNode()); n += t.length) {
      if (from >= n && from < n + t.length) range.setStart(t, from - n)
      if (to > n && to <= n + t.length) range.setEnd(t, to - n)
    }
    const r = range.getBoundingClientRect()
    return { left: r.left, right: r.right, y: r.top + r.height / 2, h: row.getBoundingClientRect().height }
  }, text)
  const handle = (side) => page.evaluate((side) => {
    const el = document.querySelector(`[data-testid="terminal-selection-${side}"]`), r = el.getBoundingClientRect()
    return el.style.visibility === 'visible' ? { x: r.left, y: side === 'end' ? r.bottom + 8 : r.top - 8 } : null
  }, side)
  /** Held until the word is selected, then lifted: the menu */
  const hold = async (p) => {
    await finger('touchStart', p.left + 20, p.y)
    await page.waitForFunction(() => document.querySelector('[data-testid="terminal-selection-end"]').style.visibility === 'visible', null, { timeout: 5000 })
    eq(await page.locator('[data-testid="terminal-edit-menu"]').count(), 0, 'no menu under the finger')
    await finger('touchEnd')
    await page.waitForSelector('[data-testid="terminal-edit-menu"]', { timeout: 5000 })
  }
  const menu = (label) => page.tap(`[data-testid="terminal-edit-menu"] button:has-text("${label}")`)
  const copied = async () => {
    await page.evaluate(() => navigator.clipboard.writeText(''))
    await menu('Copier')
    await page.waitForFunction(async () => (await navigator.clipboard.readText()) !== '', null, { timeout: 5000 })
    await page.waitForSelector('[data-testid="terminal-edit-menu"]', { state: 'detached', timeout: 5000 })
    eq(await handle('end'), null, 'copied: nothing selected any more')
    return page.evaluate(() => navigator.clipboard.readText())
  }
  await page.waitForFunction(() => /[$#]\s*$/.test([...document.querySelectorAll('.xterm-rows > div')].map((r) => r.textContent).join('\n').trimEnd()), null, { timeout: 10000 })
  await run('clear; seq 1 300; echo "film : /srv/films/un.mkv fin-$((1+1))"\n', 'fin-2')

  // The text follows the finger (Chromium keeps the first 15 px of a gesture for itself: about a row), and stays there
  const { h } = await place('fin-2')
  const end = await first()
  await slide(200, 200, 200, 200 + 14 * h)
  const up = end - await first()
  assert(up === 13 || up === 14, `14 rows of finger: ${up} rows of text`)
  eq(await page.evaluate(() => document.querySelector('.xterm-screen').style.transform), '', 'on a whole row')
  eq(await page.evaluate(() => [scrollY, document.querySelector('.xterm-viewport').scrollTop]), [0, 0], 'only the terminal moved')
  await slide(200, 500, 200, 500 - 6 * h)
  const down = end - await first()
  assert(down < up && down >= up - 6, `then 6 back: ${up} → ${down}`)
  // More than half a screen away, « ↓ » goes back to the prompt
  eq(await page.locator('button[aria-label="Revenir en bas"]').count(), 0, 'not for a few rows')
  for (let i = 0; i < 2; i++) await slide(200, 200, 200, 200 + 14 * h)
  await page.tap('button[aria-label="Revenir en bas"]')
  await page.waitForSelector('button[aria-label="Revenir en bas"]', { state: 'detached', timeout: 5000 })
  await still()
  eq(await first(), end, 'back to the end')

  // A long press: the word, its handles and the menu, without the keyboard
  await hold(await place('/srv/films/un.mkv'))
  eq(await page.locator('[data-testid="terminal-edit-menu"] button').allTextContents(), ['Copier', 'Coller', 'Tout sélectionner'], 'menu')
  assert(!(await page.evaluate(() => document.activeElement?.closest('.xterm'))), 'the keyboard stays closed')
  await page.screenshot({ path: `${SHOTS}/terminal-phone-selection.png` })
  eq(await copied(), '/srv/films/un.mkv', 'the word')
  // The handle at its end, brought further
  await hold(await place('/srv/films/un.mkv'))
  const [from, word, to] = [await handle('end'), await place('/srv/films/un.mkv'), await place('fin-2')]
  await slide(from.x, from.y, from.x + to.right - word.right, from.y)
  await page.waitForSelector('[data-testid="terminal-edit-menu"]', { timeout: 5000 })
  eq(await copied(), '/srv/films/un.mkv fin-2', 'further')
  // « Coller »: what was copied goes to the prompt; a key of the bar goes back to it from anywhere
  await hold(await place('/srv/films/un.mkv'))
  await menu('Coller')
  await page.waitForFunction(() => [...document.querySelectorAll('.xterm-rows > div')].filter((r) => r.textContent.replace(/\u00a0/g, ' ').includes('un.mkv fin-2')).length === 2, null, { timeout: 5000 })
  for (let i = 0; i < 2; i++) await slide(200, 200, 200, 200 + 14 * h)
  assert(await first() < end - 24, 'scrolled again')
  await page.tap('button:text-is("Ctrl+C")')
  await until('^C')
  await page.waitForSelector('button[aria-label="Revenir en bas"]', { state: 'detached', timeout: 5000 })

  // A program that has the whole screen moves with the finger too
  await run('seq 1 400 | less\n', ':')
  await page.waitForFunction(() => document.querySelector('.xterm-rows > div').textContent.trim() === '1', null, { timeout: 10000 })
  await slide(200, 500, 200, 500 - 12 * h)
  // (each row goes to the program and comes back: a while on a busy computer)
  await page.waitForFunction(() => Number(document.querySelector('.xterm-rows > div').textContent) >= 12, null, { timeout: 10000 }).catch(() => {})
  await still()
  const less = await first()
  assert(less === 12 || less === 13, `less: 12 rows of finger from line 1 to line ${less}`)
  await run('q', '^C')
  await page.context().close()
})

test('UI: regular user — no admin pages, can still watch', async () => {
  const page = await newPage(alice)
  await page.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  await page.waitForSelector('nav[aria-label="Onglets"]')
  assert(!(await page.$('nav[aria-label="Onglets"] >> text=Terminal')), 'Terminal tab hidden for user')
  assert(!(await page.$('a[href="/files"]')), 'Fichiers hidden for user')
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Demo Webm%'`)
  await page.goto(`${B}/player/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('video')
  await playVideo(page)
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0.5, null, { timeout: 15000 })
  await page.context().close()
})

test('UI: diagnostics — outdated backend is reported, never a blank player', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Demo Webm%'`)
  const page = await newPage(admin)
  // Old backend: unknown routes answered with the SPA page (HTTP 200) and /api/health without build info
  await page.route('**/api/auth/stream-token', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }))
  await page.route('**/api/health', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"ok"}' }))
  await page.goto(`${B}/player/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Lecture impossible', { timeout: 15000 })
  assert(/backend pas à jour/.test(await page.textContent('body')), 'explains the outdated backend')
  await page.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Le serveur n’est pas à jour', { timeout: 10000 })
  // The terminal, as tall as the screen, leaves the banner its room: the page never scrolls under the tab bar
  await page.goto(`${B}/terminal`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Le serveur n’est pas à jour', { timeout: 10000 })
  await page.waitForFunction(() => document.documentElement.scrollHeight <= innerHeight, null, { timeout: 5000 })
  await page.context().close()
})

test('UI: session survives access-token expiry (refresh)', async () => {
  const page = await newPage(admin)
  await page.goto(`${B}/cinema`, { waitUntil: 'networkidle' })
  const wait = Number(process.env.E2E_EXPIRY_WAIT_MS || 45000)
  await page.waitForTimeout(wait)
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Demo Webm%'`)
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Synopsis', { timeout: 10000 })
  assert(!page.url().includes('/login'), 'should still be logged in')
  await page.context().close()
})

test('UI: dashboard live stats over WebSocket', async () => {
  const page = await newPage(admin, { width: 1280, height: 800 })
  await page.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=En ligne', { timeout: 15000 })
  await page.waitForFunction(() => /\d+\s%/.test(document.body.textContent || ''), null, { timeout: 15000 })
  await page.context().close()
})

test('UI: "Ma liste" toggles a favourite', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Marty%'`)
  const page = await newPage(admin)
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  await page.click('button[aria-label="Ajouter à ma liste"]')   // round « + » of the Apple TV header
  await page.waitForSelector('text=Ajouté à ma liste', { timeout: 10000 })
  admin = await login('admin', 'Admin1234') // access tokens only live 40 s in this environment
  const favs = (await api('/api/media/favorites', { token: admin.accessToken })).json.data
  assert(favs.some((f) => f.id === id), 'added to favourites')
  await page.context().close()
})

test('IPTV: catalogue from iptv-org and Free-TV, priority countries, filters, favourites, player', async () => {
  admin = await login('admin', 'Admin1234')
  const r = await api('/api/iptv/refresh', { token: admin.accessToken, method: 'POST' })
  assert([200, 202].includes(r.status), `refresh → ${r.status}`)
  let summary
  for (let i = 0; i < 60; i++) {
    summary = (await api('/api/iptv/summary', { token: admin.accessToken })).json?.data
    if (!summary?.refresh?.running && summary?.total > 0) break
    await sleep(500)
  }
  eq(summary.total, 16, 'channels imported: 13 from iptv-org (the nsfw one left out), one of them in two countries, + 2 only Free-TV lists')
  eq(summary.refresh.sources, ['iptv-org', 'free-tv'], 'both sources used')
  // The owner's countries first, in their order; Madagascar has no channel in any source and says so
  eq(summary.priority.map((p) => [p.code, p.count]), [['CA', 1], ['FR', 6], ['MG', 0], ['US', 2]], 'priority countries')
  eq(summary.priority[0].items.map((c) => c.name), ['Érable TV'], 'the Canadian channel comes from Free-TV')
  await api('/api/iptv/favorites/Kids.fr', { token: admin.accessToken, method: 'DELETE' })   // the test can be run again
  const fr = (await api('/api/iptv/channels?country=FR', { token: admin.accessToken })).json.data
  eq(fr.items.map((c) => c.name).sort(), ['Géo Bloquée', 'Info Direct', 'Nexus Démo', 'Petits Loups', 'Sport Direct', 'Série Non-Stop'], 'country filter')
  // « Série Non-Stop » is known as an American channel: the project's list of French streams says which ones are for France
  const series = [fr.items, (await api('/api/iptv/channels?country=US', { token: admin.accessToken })).json.data.items].map((l) => l.find((c) => c.name === 'Série Non-Stop'))
  eq(series.map((c) => [c.id, c.streams.length]), [['Serie.us@FR', 2], ['Serie.us', 1]], 'one channel in each country, with its own streams')
  assert(!JSON.stringify(fr).includes('/iptv-hls/'), 'stream addresses never reach the client')
  const demo = fr.items.find((c) => c.id === 'Demo.fr')
  eq(demo.streams.map((st) => st.source), ['free-tv', 'iptv-org'], 'a channel both sources have: Free-TV stream first')
  const info = fr.items.find((c) => c.name === 'Info Direct')
  eq(info.streams.map((st) => [st.kind, st.page]), [['page', 'https://www.youtube.com/@nexus-info-direct/live']], 'a YouTube live is a page stream')
  // Default order: the priority countries before the others (a channel found offline goes last)
  const all = (await api('/api/iptv/channels?status=all', { token: admin.accessToken })).json.data.items.filter((c) => c.status !== 'offline')
  const prio = all.map((c) => ['CA', 'FR', 'US'].includes(c.country))
  eq(prio, [...prio].sort((a, b) => b - a), `priority countries first: ${all.map((c) => c.id).join(' ')}`)
  const az = (await api('/api/iptv/channels?status=all&sort=name', { token: admin.accessToken })).json.data.items.map((c) => c.name)
  eq(az, [...az].sort((a, b) => a.localeCompare(b, 'fr')), 'sort=name is alphabetical (« Érable » with the E)')

  const page = await newPage(admin)
  await page.goto(`${B}/iptv`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Nexus Démo', { timeout: 15000 })
  // The home page: one shelf per priority country, in order, Madagascar said plainly
  const shelves = await page.$$eval('h2[id^="iptv-pays-"]', (els) => els.map((el) => el.id.slice('iptv-pays-'.length)))
  eq(shelves, ['CA', 'FR', 'MG', 'US'], 'priority country shelves')
  assert(await page.locator('section[aria-labelledby="iptv-pays-CA"]').getByText('Érable TV').count(), 'Canada shelf shows its channel')
  assert(await page.locator('section[aria-labelledby="iptv-pays-MG"]').getByText(/Aucune chaîne en accès libre/).count(), 'Madagascar: no channel, said so')
  await page.goto(`${B}/iptv/chaines`, { waitUntil: 'networkidle' })
  await page.fill('input[placeholder="Rechercher une chaîne"]', 'loups')
  await page.waitForFunction(() => !document.body.innerText.includes('Sport Direct') && document.body.innerText.includes('Petits Loups'), null, { timeout: 10000 })
  await page.click('button[aria-label="Ajouter Petits Loups aux favoris"]')
  await page.waitForSelector('text=Ajoutée aux favoris', { timeout: 10000 })
  admin = await login('admin', 'Admin1234')
  const favs = (await api('/api/iptv/favorites', { token: admin.accessToken })).json.data
  eq(favs.map((c) => c.id), ['Kids.fr'], 'favourite saved')

  // The player: the demo HLS stream relayed by the server really plays
  await page.click('button[aria-label="Regarder Petits Loups"]')
  await page.waitForURL(/\/iptv\/watch\/Kids\.fr/)
  await playVideo(page)
  await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 1, null, { timeout: 30000 })
  const hist = (await api('/api/iptv/history', { token: admin.accessToken })).json.data
  assert(hist.some((c) => c.id === 'Kids.fr'), 'recently watched')
  await page.screenshot({ path: `${SHOTS}/iptv-player.png` })

  // A channel given by its YouTube page: the server finds the live (yt-dlp, a stand-in here) and relays it
  await page.goto(`${B}/iptv/watch/${info.id}`, { waitUntil: 'domcontentloaded' })
  await playVideo(page)
  await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 1, null, { timeout: 30000 })

  // A geo-blocked stream: a clear message, never a blank player
  await page.goto(`${B}/iptv/watch/Geo.fr`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=/géo-bloqué/i', { timeout: 30000 })
  await page.context().close()
})

test('IPTV: which streams work — a list tested now, « Marchent » / « En panne », each stream of a channel in the player', async () => {
  admin = await login('admin', 'Admin1234')
  sql(`DELETE FROM iptv_stream_checks`)
  sql(`UPDATE iptv_channels SET status = 'unknown', status_reason = NULL, best_stream = NULL, checked_at = NULL`)
  const page = await newPage(admin)
  await page.goto(`${B}/iptv/chaines?country=FR`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=6 pas encore testées')
  eq(await page.locator('[role="img"][aria-label="Marche"]').count(), 0, 'nothing said of a channel never tested')
  // An admin has the list tested: five give their pictures, one is refused
  await page.click('button:has-text("Tester maintenant")')
  await page.waitForSelector('text=Test terminé : 5 marchent, 1 en panne', { timeout: 40000 })
  await page.waitForFunction(() => document.querySelectorAll('[role="img"][aria-label="Marche"]').length === 5, null, { timeout: 10000 })
  eq(sql(`SELECT COUNT(*) FROM iptv_channels WHERE country <> 'FR' AND checked_at IS NOT NULL`), '0', 'the channels of the list, no other')
  await page.screenshot({ path: `${SHOTS}/iptv-states.png` })
  const scope = (name) => page.click(`[role="radiogroup"][aria-label="Chaînes à afficher"] >> text="${name}"`)
  const names = () => page.$$eval('button[aria-label^="Regarder "]', (els) => els.map((el) => el.getAttribute('aria-label').slice(9)))
  await scope('En panne')
  await page.waitForFunction(() => document.querySelectorAll('button[aria-label^="Regarder "]').length === 1, null, { timeout: 10000 })
  eq(await names(), ['Géo Bloquée (en panne)'], 'down')
  assert(/géo-bloqué/.test(await page.textContent('button[aria-label="Regarder Géo Bloquée (en panne)"]')), 'and why')
  await scope('Marchent')
  await page.waitForFunction(() => document.querySelectorAll('button[aria-label^="Regarder "]').length === 5, null, { timeout: 10000 })
  assert(!(await names()).some((n) => /panne/.test(n)), 'those that work')
  assert(page.url().includes('status=online') && page.url().includes('country=FR'), `kept in the address: ${page.url()}`)
  // Nobody gives it for free: where a subscription's link goes
  await page.fill('input[placeholder="Rechercher une chaîne"]', 'zzz introuvable')
  await page.waitForSelector('text=/Aucune chaîne en accès libre ne correspond/', { timeout: 10000 })
  eq(await page.getAttribute('a:has-text("Ouvrir « Mes chaînes »")', 'href'), '/iptv/reglages', 'the way to « Mes chaînes »')

  // The player: its first stream is no more, the one known to work plays; the other one asked for is said down, and the picture comes back
  const plays = () => page.waitForFunction(() => { const v = document.querySelector('video'); return !!v && v.videoWidth > 0 && v.currentTime > 0.5 }, null, { timeout: 60000 })
  const streams = () => page.$$eval('[role="dialog"][aria-label="Flux"] section:first-of-type button', (els) => els.map((el) => [...el.querySelectorAll('span > span')].map((x) => x.textContent).filter(Boolean)))
  await page.goto(`${B}/iptv/watch/${encodeURIComponent('Serie.us@FR')}`, { waitUntil: 'domcontentloaded' })
  await playVideo(page); await plays()
  const open = async () => { await page.mouse.move(150, 300); await page.click('button[aria-label^="Flux de la chaîne"]'); await page.waitForSelector('[role="dialog"][aria-label="Flux"]') }
  await open()
  eq(await streams(), [['Flux 1 · 1080p', 'En panne : n’existe plus (HTTP 404)'], ['Flux 2 · 720p', 'Marche']], 'each stream and its state')
  eq(await page.textContent('[role="dialog"][aria-label="Flux"] button[aria-current="true"] span > span'), 'Flux 2 · 720p', 'the one that plays')
  await page.click('[role="dialog"][aria-label="Flux"] button:has-text("Flux 1")')
  await page.waitForSelector('text=Le flux 1 ne répond pas', { timeout: 30000 })
  await playVideo(page); await plays()
  // Its streams tested from there; the page's keys (up, down: another channel) leave the panel alone
  await open()
  await page.keyboard.press('ArrowDown')
  assert(decodeURIComponent(page.url()).endsWith('Serie.us@FR'), 'still the same channel')
  sql(`UPDATE iptv_stream_checks SET checked_at = NOW() - INTERVAL '2 hours'`)
  const tested = page.waitForResponse((r) => r.url().endsWith('/check') && r.request().method() === 'POST', { timeout: 30000 })
  await page.click('[role="dialog"][aria-label="Flux"] button:has-text("Tester les flux")')
  eq((await tested).status(), 200, 'tested')
  await page.waitForSelector('[role="dialog"][aria-label="Flux"] >> text=Dernier test à l’instant', { timeout: 10000 })
  eq(sql(`SELECT COUNT(*) FROM iptv_stream_checks WHERE checked_at > NOW() - INTERVAL '1 minute'`), '2', 'both streams asked')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[role="dialog"][aria-label="Flux"]', { state: 'detached' })
  await page.context().close()

  // Another account sees the same states, and tests nothing but the channel it watches
  const user = await login('alice', 'User12345')
  const phone = await newPage(user)
  await phone.goto(`${B}/iptv/chaines?country=FR`, { waitUntil: 'networkidle' })
  await phone.waitForSelector('text=5 marchent')
  eq(await phone.locator('button:has-text("Tester maintenant")').count(), 0, 'admins only')
  eq((await api('/api/iptv/checks', { token: user.accessToken, method: 'POST', body: {} })).status, 403, 'refused by the server too')
  await phone.context().close()
})

test('IPTV: sound without a picture — sound-only variant left out, MPEG-2 converted by the server, a radio said as such', async () => {
  admin = await login('admin', 'Admin1234')
  const shows = (min) => page.waitForFunction((t) => { const v = document.querySelector('video'); return !!v && v.videoWidth > 0 && v.currentTime > t }, min, { timeout: 60000 })
  const page = await newPage(admin)
  // A playlist whose first variant is sound only: the player keeps the variant with the picture
  await page.goto(`${B}/iptv/watch/Mix.it`, { waitUntil: 'domcontentloaded' })
  await playVideo(page)
  await shows(1)
  assert(!(await page.textContent('body')).includes('image convertie'), 'the picture is the stream’s own, not converted')
  // MPEG-2 video: a browser plays its sound only; the server converts the picture to H.264
  await page.goto(`${B}/iptv/watch/Old.it`, { waitUntil: 'domcontentloaded' })
  await playVideo(page)
  await shows(0.5)
  assert((await page.textContent('body')).includes('image convertie par le serveur'), 'played from the server’s conversion')
  await page.screenshot({ path: `${SHOTS}/iptv-player-converted.png` })
  // Opened again: this browser asks for the conversion at once, never the stream as it is first
  // (what the player asks, not its message: on a fast server it shows for a split second)
  await page.goto(`${B}/iptv/watch/Radio.it`, { waitUntil: 'domcontentloaded' })
  const asked = []
  const kind = (u) => {
    const p = new URL(u).pathname
    return p.endsWith('/Old.it/0/convert') ? 'convert' : p.endsWith('/Old.it/0/converted/index.m3u8') ? 'converted'
      : p.endsWith('/Old.it/0/index.m3u8') ? 'direct' : null
  }
  const onRequest = (r) => { const k = kind(r.url()); if (k) asked.push(k) }
  page.on('request', onRequest)
  const converted = page.waitForResponse((r) => kind(r.url()) === 'converted', { timeout: 60000 })
  await page.goto(`${B}/iptv/watch/Old.it`, { waitUntil: 'domcontentloaded' })
  await converted
  page.off('request', onRequest)
  eq(asked.slice(0, 2), ['convert', 'converted'], 'the conversion asked at once, then played')
  assert(!asked.includes('direct'), 'never the stream as it is')
  await playVideo(page)
  await shows(0.5)
  assert((await page.textContent('body')).includes('image convertie par le serveur'), 'played from the server’s conversion again')
  // A radio: no picture to convert; the sound goes on, the player says so
  const radio = await api('/api/iptv/play/Radio.it/0/convert', { token: admin.accessToken, method: 'POST' })
  eq([radio.json.data.video, radio.json.data.convert, radio.json.data.reason], [null, false, 'audio'], 'a radio has nothing to convert')
  await page.goto(`${B}/iptv/watch/Radio.it`, { waitUntil: 'domcontentloaded' })
  await playVideo(page)
  await page.waitForSelector('text=Son uniquement', { timeout: 30000 })
  await page.waitForSelector('text=/ne diffuse pas d’image/', { timeout: 5000 })
  const t = await page.evaluate(() => document.querySelector('video').currentTime)
  await page.waitForFunction((t0) => document.querySelector('video').currentTime > t0 + 1, t, { timeout: 15000 })
  await page.screenshot({ path: `${SHOTS}/iptv-player-sound-only.png` })
  await page.context().close()
})

test('IPTV: broadcast formats converted without waiting (Dolby sound, bare MPEG-TS), and on the viewer’s request', async () => {
  admin = await login('admin', 'Admin1234')
  const page = await newPage(admin)
  const plays = () => page.waitForFunction(() => { const v = document.querySelector('video'); return !!v && v.videoWidth > 0 && v.currentTime > 0.5 }, null, { timeout: 60000 })
  const isConverted = async () => (await page.evaluate(() => document.querySelector('button[aria-label="Revenir au flux direct"]') != null))
  // Interlaced H.264 with Dolby sound, as broadcast: the picture would show here but not the sound.
  // The server says what the stream holds, the player asks for the conversion at once.
  const held = (await api('/api/iptv/play/Tnt.it/0/convert?probe=1', { token: admin.accessToken, method: 'POST' })).json.data
  eq([held.video, held.audio, held.interlaced], ['h264', 'ac3', true], 'what the stream holds')
  if (!(await page.evaluate(() => MediaSource.isTypeSupported('audio/mp4; codecs="ac-3"')))) {
    await page.goto(`${B}/iptv/watch/Tnt.it`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => document.querySelector('button[aria-label="Revenir au flux direct"]') != null, null, { timeout: 60000 })
    await playVideo(page)
    await plays()
    // The converted sound is decoded (the Dolby one never was)
    await page.waitForFunction(() => (document.querySelector('video').webkitAudioDecodedByteCount ?? 1) > 0, null, { timeout: 20000 })
  }
  // A bare MPEG-TS stream: no browser reads it; no stream of the channel starts, the server converts it
  await page.goto(`${B}/iptv/watch/Ts.it`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => document.querySelector('button[aria-label="Revenir au flux direct"]') != null, null, { timeout: 60000 })
  await playVideo(page)
  await plays()
  // The viewer's own switch: a channel that plays as it is, converted on request, and back
  await page.goto(`${B}/iptv/watch/Sport.fr`, { waitUntil: 'domcontentloaded' })
  await playVideo(page)
  await plays()
  eq(await isConverted(), false, 'plays as it is')
  await page.click('button[aria-label^="Image ou son absent"]')
  await page.waitForFunction(() => document.querySelector('button[aria-label="Revenir au flux direct"]') != null, null, { timeout: 60000 })
  await playVideo(page)
  await plays()
  assert((await page.evaluate(() => document.querySelector('video').currentSrc || '')) !== '', 'converted stream loaded')
  await page.screenshot({ path: `${SHOTS}/iptv-player-asked.png` })
  await page.click('button[aria-label="Revenir au flux direct"]')
  await page.waitForFunction(() => document.querySelector('button[aria-label^="Image ou son absent"]') != null, null, { timeout: 20000 })
  await playVideo(page)
  await plays()
  // Not converted again by itself, and not remembered
  await page.goto(`${B}/iptv/watch/Sport.fr`, { waitUntil: 'domcontentloaded' })
  await playVideo(page)
  await plays()
  eq(await isConverted(), false, 'back to the stream as it is, also when the channel is opened again')
  await page.context().close()
})

test('IPTV on iPhone (Safari reads the stream itself): sound without a picture → the stream is loaded again', async () => {
  admin = await login('admin', 'Admin1234')
  const page = await newPage(admin)
  // Chromium stands in for Safari when it can read HLS by itself
  if (!(await page.evaluate(() => document.createElement('video').canPlayType('application/vnd.apple.mpegurl')))) { await page.context().close(); return }
  await page.addInitScript(() => {
    window.WebKitPlaybackTargetAvailabilityEvent = function () {}      // what the player recognises Safari by
    // Safari's glitch: the first load of a stream plays its sound without a picture, the next one shows it
    window.__loads = 0
    const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')
    const width = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoWidth')
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { get() { return src.get.call(this) }, set(v) { window.__loads++; src.set.call(this, v) } })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { get() { return window.__loads <= 1 ? 0 : width.get.call(this) } })
  })
  await page.goto(`${B}/iptv/watch/Kids.fr`, { waitUntil: 'domcontentloaded' })
  await playVideo(page)
  await page.waitForFunction(() => { const v = document.querySelector('video'); return window.__loads >= 2 && v.videoWidth > 0 && v.currentTime > 0.5 }, null, { timeout: 60000 })
  assert(!(await page.evaluate(() => document.querySelector('video').currentSrc)).includes('/converted/'), 'the stream itself, loaded again: nothing converted')
  // A radio there: no second load, said as sound only
  await page.goto(`${B}/iptv/watch/Radio.it`, { waitUntil: 'domcontentloaded' })
  await playVideo(page)
  await page.waitForSelector('text=Son uniquement', { timeout: 30000 })
  eq(await page.evaluate(() => window.__loads), 1, 'a radio is not loaded again')
  await page.context().close()

  // The other way Safari leaves a black screen: it knows the size of the picture but shows no frame.
  // Seen only where the browser was found to tell which frames it shows.
  const blind = await newPage(admin)
  await blind.addInitScript(() => {
    window.WebKitPlaybackTargetAvailabilityEvent = function () {}
    localStorage.setItem('nexus-iptv-frames', '1')
    window.__loads = 0
    const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { get() { return src.get.call(this) }, set(v) { window.__loads++; src.set.call(this, v) } })
    const frame = HTMLVideoElement.prototype.requestVideoFrameCallback
    // No frame is reported as shown during the first load
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (cb) { return frame.call(this, (...a) => { if (window.__loads > 1) cb(...a) }) }
  })
  await blind.goto(`${B}/iptv/watch/Kids.fr`, { waitUntil: 'domcontentloaded' })
  await playVideo(blind)
  await blind.waitForFunction(() => { const v = document.querySelector('video'); return window.__loads >= 2 && v.videoWidth > 0 && v.currentTime > 0.5 }, null, { timeout: 60000 })
  // Three taps on « EN DIRECT »: what the browser really plays, to report a problem
  for (let i = 0; i < 3; i++) await blind.click('text=EN DIRECT')
  await blind.waitForSelector('text=/Lecteur : Safari · flux direct · chargement n° 2/', { timeout: 10000 })
  await blind.waitForSelector('text=/affichée : oui/', { timeout: 10000 })
  await blind.waitForSelector('text=/rechargé : image connue mais non affichée/', { timeout: 10000 })
  await blind.screenshot({ path: `${SHOTS}/iptv-player-details.png` })
  await blind.context().close()

  // Interlaced broadcast video, the owner's case (sound, black screen until the app is left and
  // playback started again): Safari gets its chance; when it shows no frame the server converts.
  const safari = (shows) => `
    window.WebKitPlaybackTargetAvailabilityEvent = function () {}
    const frame = HTMLVideoElement.prototype.requestVideoFrameCallback
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (cb) { return frame.call(this, (...a) => { if (${shows} || (this.currentSrc || '').includes('/converted/')) cb(...a) }) }`
  const black = await newPage(admin)
  await black.addInitScript(safari(false))
  await black.goto(`${B}/iptv/watch/Tnt.it`, { waitUntil: 'domcontentloaded' })
  await playVideo(black)
  await black.waitForFunction(() => { const v = document.querySelector('video'); return (v.currentSrc || '').includes('/converted/') && v.videoWidth > 0 && v.currentTime > 0.5 }, null, { timeout: 90000 })
  for (let i = 0; i < 3; i++) await black.click('text=EN DIRECT')
  await black.waitForSelector('text=/h264 entrelacé · son ac3/', { timeout: 10000 })
  // Converted either at once (the server said the video is interlaced) or after the stream was
  // loaded again without a picture shown: whichever came first, the details say why
  await black.waitForSelector('text=/converti : (vidéo entrelacée|image non affichée)/', { timeout: 10000 })
  await black.context().close()
  // The same stream where Safari does show it: left as it is
  const fine = await newPage(admin)
  await fine.addInitScript(safari(true))
  await fine.goto(`${B}/iptv/watch/Tnt.it`, { waitUntil: 'domcontentloaded' })
  await playVideo(fine)
  await fine.waitForFunction(() => { const v = document.querySelector('video'); return v.videoWidth > 0 && v.currentTime > 6 }, null, { timeout: 60000 })
  assert(!(await fine.evaluate(() => document.querySelector('video').currentSrc)).includes('/converted/'), 'an interlaced stream Safari shows is not converted')
  await fine.context().close()
})

test('IPTV: « Mes chaînes » — one added with its link and several pasted show like the others (first in their country), then removed', async () => {
  admin = await login('admin', 'Admin1234')
  sql(`DELETE FROM iptv_channels WHERE mine_rank IS NOT NULL`); sql(`DELETE FROM iptv_my_channels`)
  const demo = sql(`SELECT streams->0->>'url' FROM iptv_channels WHERE id = 'Demo.fr'`)
  const page = await newPage(admin, { width: 1280, height: 860 })
  await page.goto(`${B}/iptv/reglages`, { waitUntil: 'networkidle' })
  // One, with its link
  await page.click('text=Ajouter une chaîne…')
  const sheet = page.locator('[role="dialog"]')
  await sheet.locator('input[maxlength="80"]').fill('FR - Ma chaîne test')
  await sheet.locator('input[type="url"]').first().fill(`${demo}?n=1`)
  await page.click('[role="dialog"] button[type="submit"]:visible')
  await page.waitForSelector('text=« Ma chaîne test » ajoutée')
  // Several, pasted (the separator and the film on demand are left out)
  await page.click('text=Ajouter plusieurs chaînes…')
  await page.fill('[role="dialog"] textarea', ['#EXTM3U', '#EXTINF:-1,[COLOR green]--- MA LISTE ---[/COLOR]', 'http://0.1.5.0:1224',
    '#EXTINF:-1,FR - Deuxième test', `${demo}?n=2`, '#EXTINF:-1,FR - Troisième test', `${demo}?n=3`,
    '#EXTINF:-1,Un film', 'http://example.com/movie/me/pass/1.mkv'].join('\n'))
  await page.click('[role="dialog"] button[type="submit"]:visible')
  await page.waitForSelector('text=2 chaînes ajoutées (laissées de côté : 1 film ou épisode à la demande, 1 séparateur)')
  // Like the other channels: first in France on the home page and in the list; the link never reaches the browser
  await page.goto(`${B}/iptv`, { waitUntil: 'networkidle' })
  const france = page.locator('section', { has: page.locator('h2:has-text("France")') }).first()
  const names = await france.locator('li').allTextContents()
  assert(/Ma chaîne test/.test(names[0]) && /Deuxième test/.test(names[1]) && /Troisième test/.test(names[2]), `first in France: ${names.slice(0, 4).join(' | ')}`)
  const fr = (await api('/api/iptv/channels?country=FR', { token: admin.accessToken })).json.data
  eq(fr.items.slice(0, 3).map((c) => [c.name, c.mine]), [['Ma chaîne test', true], ['Deuxième test', true], ['Troisième test', true]], 'first in the list')
  assert(!JSON.stringify(fr).includes('?n=1'), 'the link never reaches the browser')
  // A channel of the catalogue added with another link takes its logo: « FR - Nexus Démo HD » → Demo.fr's
  const named = await api('/api/iptv/my-channels', { token: admin.accessToken, method: 'POST', body: { name: 'FR - Nexus Démo HD', url: `${demo}?n=4` } })
  eq(named.status, 201, 'added by name')
  const demoLogo = (await api(`/api/iptv/channels/${named.json.data.channelId}`, { token: admin.accessToken })).json.data.logo
  assert(demoLogo && demoLogo.includes(encodeURIComponent('/iptv/logo_Demo.fr.png')), `the catalogue's logo: ${demoLogo}`)
  // Removed: it leaves the catalogue
  await page.goto(`${B}/iptv/reglages`, { waitUntil: 'networkidle' })
  await page.click('button[aria-label="Retirer Ma chaîne test"]')
  await page.click('[role="alertdialog"] button:has-text("Retirer")')
  await page.waitForSelector('text=« Ma chaîne test » retirée')
  eq(Number(sql(`SELECT COUNT(*) FROM iptv_channels WHERE mine_rank IS NOT NULL`)), 3, 'three left')
  sql(`DELETE FROM iptv_channels WHERE mine_rank IS NOT NULL`); sql(`DELETE FROM iptv_my_channels`)
  await page.context().close()
})

test('IMDb: ids from TMDB, ratings from the dataset, Top 10 ranked by IMDb', async () => {
  admin = await login('admin', 'Admin1234')       // access tokens only live 40 s in this environment
  const user = await login('alice', 'User12345')
  eq((await api('/api/media/imdb/refresh', { method: 'POST', token: user.accessToken })).status, 403, 'non-admin refused')
  const r = await api('/api/media/imdb/refresh', { method: 'POST', token: admin.accessToken })
  eq(r.status, 200, 'refresh')
  assert(r.json.data.rated > 0, `ratings stored: ${JSON.stringify(r.json.data)}`)
  // A film: IMDb id = tt + TMDB id, rating / votes from the dataset
  const [tmdb, imdb, rating, votes] = sql(`SELECT tmdb_id, imdb_id, imdb_rating, imdb_votes FROM media_items WHERE file_path LIKE '%Marty%'`).split('|')
  eq(imdb, `tt${tmdb.padStart(7, '0')}`, 'imdb id')
  // Same formula as e2e/mock-metadata.mjs (importing it would start the mock)
  const want = { rating: (50 + (Number(tmdb) * 37) % 45) / 10, votes: 1000 + (Number(tmdb) * 131) % 899000 }
  eq(Number(rating), want.rating, 'imdb rating'); eq(Number(votes), want.votes, 'imdb votes')
  // The API exposes them and the Top 10 shows the IMDb score of its first title
  const list = await api('/api/media?type=film&limit=100', { token: admin.accessToken })
  const rated = list.json.data.items.filter((m) => m.imdbRating != null)
  assert(rated.length >= 3, 'films with an IMDb rating')
  // Apple TV artwork from TMDB /images: textless key art, French logo, backdrop, served by the image proxy
  const marty = list.json.data.items.find((m) => m.filePath?.includes('Marty'))
  assert(marty?.keyArtPath && marty.logoPath && marty.heroBackdropPath, `artwork fields: ${JSON.stringify(marty)}`)
  eq(sql(`SELECT logo_path FROM media_items WHERE file_path LIKE '%Marty%'`).endsWith(`/original/logo_fr_${tmdb}.png`), true, 'French logo')
  // Animes too: their TMDB series gives a poster with the title (not the textless AniList cover) and the logo
  const op = sql(`SELECT tmdb_id || '|' || poster_path || '|' || coalesce(logo_path, '-') || '|' || coalesce(key_art_path, '-') FROM media_items WHERE type='anime' LIMIT 1`).split('|')
  assert(op[0] && /\/poster_\d+\.jpg$/.test(op[1]), `anime poster from TMDB: ${op.join('|')}`)
  // No PNG logo (Attack on Titan): its French SVG sits in a plain box (Bleach) and its PNG is
  // Japanese, so the English SVG is taken, and served as a PNG (never as SVG)
  assert(/\/logo_en_\d+\.svg$/.test(op[2]), `anime title logo: ${op.join('|')}`)
  // Its best-rated picture is a small fan picture (Attack on Titan's chibi): the sharp key art wins
  assert(/\/keyart_\d+\.jpg$/.test(op[3]), `sharp key art: ${op.join('|')}`)
  const anime = (await api('/api/media?type=anime&limit=10', { token: admin.accessToken })).json.data.items[0]
  const svgLogo = await api(anime.logoPath, { raw: true })
  eq(svgLogo.status, 200, 'SVG logo served'); eq(svgLogo.headers.get('content-type'), 'image/png', 'SVG logo turned into a PNG')
  const logo = await api(marty.logoPath, { raw: true })
  eq(logo.status, 200, 'logo served'); assert((logo.headers.get('content-type') || '').startsWith('image/'), 'logo is an image')
  const page = await newPage(admin)
  await page.goto(`${B}/cinema`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=/^IMDb \\d,\\d$/', { timeout: 10000 })
  // The billboard shows the title logo (alt = title) instead of plain text
  await page.waitForSelector('section[aria-label="À la une"] img[data-logo]', { timeout: 10000 })
  await page.context().close()
})

test('UI: search and genre "Tout voir" show a results grid', async () => {
  const page = await newPage(admin)
  await page.goto(`${B}/cinema`, { waitUntil: 'networkidle' })
  const title = sql(`SELECT title FROM media_items WHERE file_path LIKE '%Marty%'`)
  // iPhone: the magnifying glass in the bar opens the search field
  await page.click('button[aria-label^="Rechercher"]')
  await page.fill('input[placeholder^="Rechercher"]', title)
  await page.waitForSelector('text=/^1 résultat$/', { timeout: 10000 })
  await page.click('button[aria-label="Fermer la recherche"]')
  // Apple TV: the shelf title with its chevron opens the full list
  // a genre shelf (« Ma liste › » opens its own page)
  const seeAll = 'button[title^="Tout voir"]:not([title="Tout voir : Ma liste"])'
  await page.waitForSelector(seeAll, { timeout: 10000 })
  await page.click(seeAll)
  await page.waitForSelector('text=/\\d+ résultats?/', { timeout: 10000 })
  await page.context().close()
})

test('UI: file manager keeps the folder in the URL and uploads', async () => {
  const dir = `${cfg.media}/films`
  const page = await newPage(admin, { width: 1280, height: 800 })
  await page.goto(`${B}/files?path=${encodeURIComponent(dir)}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Marty Supreme (2025)')
  await page.setInputFiles('input[type="file"]', { name: 'e2e-upload.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
  await page.waitForSelector('text=1 fichier envoyé', { timeout: 10000 })
  assert(fs.existsSync(`${dir}/e2e-upload.txt`), 'uploaded file on disk')
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('text=e2e-upload.txt')
  fs.unlinkSync(`${dir}/e2e-upload.txt`)
  await page.context().close()
})

test('UI: file manager — a file dropped on the window is sent with its progress, a folder is downloaded as a .zip', async () => {
  admin = await login('admin', 'Admin1234')       // access tokens only live 40 s in this environment
  const dir = `${cfg.media}/films`
  const page = await newPage(admin, { width: 1280, height: 800 })
  await page.goto(`${B}/files?path=${encodeURIComponent(dir)}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Marty Supreme (2025)')
  // Drop a file from the computer onto the list
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer()
    d.items.add(new File(['dropped'], 'e2e-dropped.txt', { type: 'text/plain' }))
    return d
  })
  const target = page.locator('table').first()
  await target.dispatchEvent('dragenter', { dataTransfer: dt })
  await page.waitForSelector('text=Déposer dans « films »')
  await target.dispatchEvent('drop', { dataTransfer: dt })
  await page.waitForSelector('text=1 fichier envoyé dans « films »', { timeout: 10000 })
  eq(fs.readFileSync(`${dir}/e2e-dropped.txt`, 'utf8'), 'dropped', 'dropped file on disk')
  fs.unlinkSync(`${dir}/e2e-dropped.txt`)

  // A folder: « Télécharger (.zip) » in its menu, a real zip with its files
  await page.locator('tr', { hasText: 'Marty Supreme (2025)' }).click({ button: 'right' })
  // Downloaded in place (no new page)
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('text=Télécharger (.zip)')])
  const zipUrl = dl.url()
  assert(/\/api\/files\/zip\?dir=.*Marty/.test(decodeURIComponent(zipUrl)), `zip url: ${zipUrl}`)
  eq(dl.suggestedFilename(), 'Marty Supreme (2025).zip', 'zip name')
  assert(page.url().includes('/files?path='), 'the page stays on Fichiers')
  const zip = await fetch(zipUrl)
  eq(zip.status, 200, 'zip status')
  eq(zip.headers.get('content-type'), 'application/zip', 'zip type')
  const buf = fs.readFileSync(await dl.path())
  eq(buf.length, Number(zip.headers.get('content-length')), 'zip size known in advance')
  assert(buf.includes(Buffer.from('Marty Supreme (2025)/Marty.Supreme.2025.1080p.WEB.mp4')), 'the film is in the zip')
  await page.context().close()
})

test('UI: Aperçu › Transferts — sent from the iPhone, it appears at once on the computer (toast), downloaded there, then erased', async () => {
  admin = await login('admin', 'Admin1234')
  const al = await login('alice', 'User12345')
  for (const f of fs.existsSync(`${E2E}/transfers`) ? fs.readdirSync(`${E2E}/transfers`) : []) if (f !== '.incoming') fs.rmSync(`${E2E}/transfers/${f}`, { force: true })
  sql('DELETE FROM transfers')
  const desk = await newPage(admin, { width: 1280, height: 800 })
  await desk.goto(`${B}/files?path=${encodeURIComponent(cfg.media)}`, { waitUntil: 'networkidle' })   // anywhere in Nexus
  const phone = await newPage(admin)
  await phone.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  await phone.waitForSelector('text=Envoyer des fichiers')
  await phone.setInputFiles('input[type="file"]', { name: 'Photo été.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('jpeg-bytes') })
  await phone.waitForSelector('text=« Photo été.jpg » envoyé', { timeout: 10000 })
  // On the computer, without reloading: the toast, then the list in Aperçu
  await desk.waitForSelector('text=Fichier reçu', { timeout: 10000 })
  await desk.click('text=Fichier reçu')
  await desk.waitForURL(/\/dashboard#transferts/)
  const row = desk.locator('#transferts [role="listitem"]', { hasText: 'Photo été.jpg' })
  await row.waitFor()
  const [download] = await Promise.all([desk.waitForEvent('download'), row.locator('a[download]').click()])
  eq(download.suggestedFilename(), 'Photo été.jpg', 'downloaded under its own name')
  eq(fs.readFileSync(await download.path(), 'utf8'), 'jpeg-bytes', 'downloaded content')
  // The iPhone sent it: no « Fichier reçu » there
  assert(!(await phone.locator('text=Fichier reçu').count()), 'no toast on the sending device')
  // Erased on the computer → gone on the iPhone too, live
  await row.locator('button[aria-label^="Options pour"]').click()
  await desk.click('[role="menu"] >> text=Supprimer')
  await row.waitFor({ state: 'detached' })
  await phone.locator('#transferts', { hasText: 'Photo été.jpg' }).waitFor({ state: 'detached', timeout: 10000 }).catch(async () => {
    assert(!(await phone.locator('#transferts >> text=Photo été.jpg').count()), 'removed on the iPhone too')
  })
  eq(sql('SELECT COUNT(*) FROM transfers'), '0', 'no transfer left')
  // « user » accounts have no transfers
  eq((await api('/api/transfers', { token: al.accessToken })).status, 403, 'user account: 403')
  await desk.context().close(); await phone.context().close()
})

test('UI: iPhone home-screen app — a download goes to the share sheet (never a blank page), a big one to the in-app browser with its real link', async () => {
  admin = await login('admin', 'Admin1234')
  sql('DELETE FROM transfers')
  const up = await fetch(`${B}/api/transfers`, {
    method: 'POST', headers: { Authorization: `Bearer ${admin.accessToken}` },
    body: (() => { const f = new FormData(); f.append('files', new Blob(['jpeg-bytes'], { type: 'image/jpeg' }), 'Photo été.jpg'); return f })(),
  })
  eq(up.status, 201, 'transfer sent')
  const page = await newPage(admin)
  // The app from the home screen: navigator.standalone, and a share sheet that records what it gets
  await page.context().addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true })
    window.__shared = []
    window.__opened = []
    navigator.canShare = () => true
    navigator.share = async ({ files }) => { for (const f of files) window.__shared.push({ name: f.name, type: f.type, text: await f.text() }) }
    window.open = (u) => { window.__opened.push(String(u)); return null }
  })
  await page.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  const row = page.locator('#transferts [role="listitem"]', { hasText: 'Photo été.jpg' })
  await row.locator('a[download]').click()
  await page.waitForFunction(() => window.__shared.length === 1, null, { timeout: 10000 })
  eq(await page.evaluate(() => window.__shared), [{ name: 'Photo été.jpg', type: 'image/jpeg', text: 'jpeg-bytes' }], 'shared file')
  assert(page.url().endsWith('/dashboard'), `the app stays on Aperçu: ${page.url()}`)
  eq(await page.evaluate(() => window.__opened), [], 'no page opened')

  // Fichiers: a folder as .zip (size unknown) opens the in-app browser on the real link at once
  await page.goto(`${B}/files?path=${encodeURIComponent(`${cfg.media}/films`)}`, { waitUntil: 'networkidle' })
  await page.locator('[role="listitem"]', { hasText: 'Marty Supreme (2025)' }).waitFor()
  await page.click('button[aria-label="Options du dossier"]')
  await page.click('[role="menu"] >> text=Télécharger le dossier (.zip)')
  const opened = await page.evaluate(() => window.__opened)
  eq(opened.length, 1, 'one page opened')
  assert(/^\/api\/files\/zip\?dir=.*&token=/.test(opened[0]), `real link, not about:blank: ${opened[0]}`)
  sql('DELETE FROM transfers')
  await page.context().close()
})

test('UI: Réglages › Noms pour Jellyfin — preview, rename the library (rows follow), undo puts every name back', async () => {
  admin = await login('admin', 'Admin1234')
  const film = `${cfg.media}/films/Tu.ne.tueras.point.2016.MULTi.1080p.mp4`
  assert(fs.existsSync(film), 'release-named film present')
  const id = sql(`SELECT id FROM media_items WHERE file_path = '${film}'`)
  assert(id, 'film indexed')
  const old = new Date(Date.now() - 3600_000)
  for (const f of fs.readdirSync(`${cfg.media}/films`)) fs.utimesSync(`${cfg.media}/films/${f}`, old, old)
  const page = await newPage(admin)
  await page.goto(`${B}/settings`, { waitUntil: 'networkidle' })
  const auto = page.locator('[role="switch"][aria-label="Renommer automatiquement les nouveaux téléchargements"]')
  eq(await auto.getAttribute('aria-checked'), 'true', 'automatic renaming on by default')
  await page.click('button:has-text("Vérifier…")')
  const sheet = page.locator('[role="dialog"]')
  await sheet.locator('text=Tu.ne.tueras.point.2016.MULTi.1080p.mp4').waitFor({ timeout: 15000 })
  await page.screenshot({ path: `${SHOTS}/rename-preview.png` })
  await page.click('[role="dialog"] button:has-text("Renommer")')
  await page.waitForSelector('text=/\\d+ titres? renommés?/', { timeout: 30000 })
  const [title, year, tmdb] = sql(`SELECT title || '|' || COALESCE(year::text, '') || '|' || COALESCE(tmdb_id::text, '') FROM media_items WHERE id = '${id}'`).split('|')
  const base = `${title}${year ? ` (${year})` : ''}`
  const now = sql(`SELECT file_path FROM media_items WHERE id = '${id}'`)
  eq(now, `${cfg.media}/films/${base}${tmdb ? ` [tmdbid-${tmdb}]` : ''}/${base}.mp4`, 'renamed for Jellyfin')
  assert(fs.existsSync(now) && !fs.existsSync(film), 'moved on disk')
  // Undo: every name back, the rows too
  await page.click('[role="dialog"] button:has-text("Annuler ce renommage")')
  await page.waitForSelector('text=Noms d’origine remis', { timeout: 30000 })
  eq(sql(`SELECT file_path FROM media_items WHERE id = '${id}'`), film, 'row back')
  assert(fs.existsSync(film), 'file back')
  await page.context().close()
})

test('UI: Réglages › Nettoyer — a deleted film goes once said yes; a disk that is not there takes nothing with it', async () => {
  const films = `${cfg.media}/films`
  const film = `${films}/Film à retirer (1999).mp4`
  const { accessToken: token } = await login('admin', 'Admin1234')
  const scan = async () => (await api('/api/media/scan/films', { method: 'POST', token })).json.data
  const rows = (where = 'TRUE') => Number(sql(`SELECT count(*) FROM media_items WHERE type = 'film' AND ${where}`))
  const mine = `file_path = '${film}'`
  const page = await newPage(admin)
  const clean = async () => {
    await page.goto(`${B}/settings`, { waitUntil: 'networkidle' })
    await page.click('button:has-text("Nettoyer…")')
  }
  const dialog = page.locator('[role="alertdialog"], [role="dialog"]').last()
  try {
    fs.copyFileSync(`${films}/Notfound Movie 2019.mkv`, film)
    await scan()
    eq(rows(mine), 1, 'film indexed')
    const all = rows()
    // The disk is not there: its folder is empty
    fs.renameSync(films, `${films}-away`)
    fs.mkdirSync(films)
    const res = await scan()
    eq([res.unreachable, res.kept, rows()], [['film'], all, all], 'a scan without the disk forgets nothing')
    await clean()
    await dialog.getByText('le disque des médias est peut-être débranché', { exact: false }).waitFor({ timeout: 10000 })
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/clean-up-disk-away.png` })
    await dialog.getByRole('button', { name: 'Annuler' }).click()
    eq(rows(), all, 'cancelled: every title is still there')
    fs.rmdirSync(films)
    fs.renameSync(`${films}-away`, films)
    // Nothing missing: says so, asks nothing
    await clean()
    await page.waitForSelector('text=Aucun fichier manquant')
    // One film really deleted
    fs.unlinkSync(film)
    await clean()
    await dialog.getByText('Retirer 1 titre ?').waitFor({ timeout: 10000 })
    await dialog.getByRole('button', { name: 'Retirer' }).click()
    await page.waitForSelector('text=1 titre retiré de la bibliothèque')
    eq([rows(mine), rows()], [0, all - 1], 'only the deleted film went')
  } finally {
    if (fs.existsSync(`${films}-away`)) { fs.rmdirSync(films); fs.renameSync(`${films}-away`, films) }
    fs.rmSync(film, { force: true })
    sql(`DELETE FROM media_items WHERE ${mine}`)
    await page.context().close()
  }
})

test('UI: settings shows matching interface/server versions', async () => {
  const commit = (await api('/api/health')).json.build.commit
  const page = await newPage(admin, { width: 1280, height: 800 })
  await page.goto(`${B}/settings`, { waitUntil: 'networkidle' })
  await page.waitForSelector(`text=${commit}`)
  const count = await page.locator(`text=${commit}`).count()
  assert(count >= 2, `interface and server should both show ${commit}`)
  await page.context().close()
})

test('UI: change password (and back) — the other devices are signed out, this one stays', async () => {
  const s = await login('admin', 'Admin1234')
  const page = await newPage(s, { width: 1280, height: 800 })
  await page.goto(`${B}/settings`, { waitUntil: 'networkidle' })
  const inputs = page.locator('form[aria-labelledby="password-h"] input')
  const typed = () => inputs.evaluateAll((all) => all.map((el) => `${el.type}:${el.value}`))
  await inputs.nth(0).fill('Admin1234'); await inputs.nth(1).fill('NewPass123'); await inputs.nth(2).fill('NewPass123')
  // One eye per field: only the one asked is shown
  await page.click('button[aria-label="Afficher le nouveau mot de passe"]')
  eq(await typed(), ['password:Admin1234', 'text:NewPass123', 'password:NewPass123'], 'the new password shown')
  await page.click('form[aria-labelledby="password-h"] button[type="submit"]')
  await page.waitForSelector('text=Mot de passe mis à jour', { timeout: 10000 })
  await page.waitForFunction(() => !document.querySelector('#pwd-new').value)
  eq(await typed(), ['password:', 'password:', 'password:'], 'done: empty, hidden again')
  // Another device (the tests' admin session) is signed out at once
  eq((await api('/api/auth/me', { token: admin.accessToken })).status, 401, 'other device signed out')
  eq((await api('/api/auth/refresh', { method: 'POST', body: { refreshToken: admin.refreshToken } })).status, 401, 'other device refresh')
  // This one goes on (new tokens kept by the page)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('text=Utilisateurs')
  assert(page.url().endsWith('/settings'), `still signed in: ${page.url()}`)
  const s2 = await login('admin', 'NewPass123')
  await api('/api/auth/password', { method: 'PATCH', token: s2.accessToken, body: { currentPassword: 'NewPass123', newPassword: 'Admin1234' } })
  admin = await login('admin', 'Admin1234')
  await page.context().close()
})

test('UI: « user » account — médias, manga and its downloads; Aperçu shows the storage only; Réglages without the server', async () => {
  const page = await newPage(alice)
  await page.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  // Each tab draws its label twice (plain and tinted, cross-faded): the visible name is the one not hidden
  const tabs = await page.locator('nav[aria-label="Onglets"] a').evaluateAll((as) => as.map((a) => a.querySelector('span:not([aria-hidden]) > span:not([aria-hidden]) span')?.textContent?.trim() ?? a.textContent))
  eq(tabs, ['Aperçu', 'Médias', 'IPTV', 'Scans', 'Réglages'], 'tabs (the IPTV apart from Médias)')
  // The IPTV's pages light the IPTV tab, never Médias
  await page.goto(`${B}/iptv/chaines`, { waitUntil: 'networkidle' })
  await page.waitForSelector('nav[aria-label="Onglets"] a[aria-current="page"][href="/iptv"]')
  await page.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Stockage')
  await page.waitForSelector('text=Films')                       // Bibliothèque: every library's size
  for (const hidden of ['Processeur', 'Mémoire', 'Jarvis', 'Services', 'Système']) {
    eq(await page.locator(`main >> text="${hidden}"`).count(), 0, `${hidden} hidden on Aperçu`)
  }
  for (const p of ['/jarvis', '/services', '/network', '/files', '/terminal']) {
    await page.goto(B + p, { waitUntil: 'networkidle' })
    assert(page.url().endsWith('/dashboard'), `${p} sends a user back to Aperçu (${page.url()})`)
  }
  await page.goto(`${B}/settings`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Notifications')
  for (const shown of ['Apparence', 'Nom d’utilisateur', 'Mot de passe']) {
    eq(await page.locator(`h2:text-is("${shown}")`).count(), 1, `${shown} in Réglages`)
  }
  for (const hidden of ['Bibliothèque', 'Version', 'Utilisateurs', 'Appareils connectés', 'Journal des connexions']) {
    eq(await page.locator(`h2:text-is("${hidden}")`).count(), 0, `${hidden} hidden in Réglages`)
  }
  // Nor by asking the server: scans, clean-up, files outside the library
  const { accessToken: token } = await login('alice', 'User12345')
  for (const path of ['/api/media/scan', '/api/media/scan/films', '/api/media/prune']) {
    eq((await api(path, { method: 'POST', token })).status, 403, `${path} for an admin only`)
  }
  fs.mkdirSync(`${cfg.media}/scripts`, { recursive: true })
  fs.writeFileSync(`${cfg.media}/scripts/essai.py`, 'print("secret")')
  const st = (await api('/api/auth/stream-token', { token })).json.data.token
  eq((await api(`/api/files/download?path=${encodeURIComponent(`${cfg.media}/scripts/essai.py`)}&token=${st}`)).status, 403, 'the scripts beside the library')
  await page.goto(`${B}/downloads`, { waitUntil: 'networkidle' })
  assert(page.url().includes('/downloads'), 'downloads open to users')
  // Automatic downloads too (a title's page)
  const anime = sql(`SELECT id FROM media_items WHERE type = 'anime' LIMIT 1`)
  await page.goto(`${B}/media/${anime}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Téléchargement automatique')
  await page.context().close()
})

test('accounts: an admin creates an account for 1 year, sees its device and place, disconnects it', async () => {
  sql(`DELETE FROM users WHERE username = 'invite'`)
  const page = await newPage(admin, { width: 1280, height: 860 })
  await page.goto(`${B}/settings`, { waitUntil: 'networkidle' })
  await page.click('text=Ajouter un utilisateur…')
  const sheet = page.locator('[role="dialog"]')
  // The sheet gives its first field the cursor just after it opens: before that, it would take it back
  await sheet.locator('input[maxlength="50"]:focus').waitFor()
  await sheet.locator('input[maxlength="50"]').fill('invite')
  // No e-mail: its name is enough. The eye shows the password, then hides it again
  const password = sheet.locator('input[autocomplete="new-password"]')
  await password.fill('Invite123')
  eq(await password.getAttribute('type'), 'password', 'hidden at first')
  await sheet.locator('button[aria-label="Afficher le mot de passe"]').click()
  eq(await password.getAttribute('type'), 'text', 'shown')
  assert(await password.evaluate((el) => el === document.activeElement), 'the cursor stays in the field')
  await sheet.locator('button[aria-label="Masquer le mot de passe"]').click()
  eq(await password.getAttribute('type'), 'password', 'hidden again')
  // A date of your choice: until 30 June next year
  const lastDay = `${new Date().getFullYear() + 1}-06-30`
  await page.click('[role="dialog"] button:has-text("Choisir une date…")')
  await sheet.locator('input[type="date"]').fill(lastDay)
  await page.waitForSelector('[role="dialog"] >> text=Le compte se ferme le 30 juin')
  await page.click('[role="dialog"] button[type="submit"]:visible')
  await page.waitForSelector('text=Compte « invite » créé')
  const end = sql(`SELECT to_char(expires_at, 'YYYY-MM-DD HH24:MI') FROM users WHERE username = 'invite'`)
  eq(end, `${lastDay} 23:59`, 'the chosen day, to its end')
  eq(sql(`SELECT role || ',' || COALESCE(email, 'none') FROM users WHERE username = 'invite'`), 'user,none', 'a user account, without an e-mail')

  // The new account signs in from an iPhone in Lyon (through Cloudflare)
  const r = await fetch(`${B}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7', 'CF-IPCountry': 'FR', 'CF-IPCity': 'Lyon',
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    },
    body: JSON.stringify({ username: 'invite', password: 'Invite123' }),
  })
  const invite = (await r.json()).data
  eq((await api('/api/auth/me', { token: invite.accessToken })).status, 200, 'signed in')

  await page.reload({ waitUntil: 'networkidle' })
  // « iPhone · Safari », then « invite · Lyon, France · à l’instant »
  const row = page.locator('section[aria-labelledby="appareils-h"] [role="listitem"]', { hasText: 'invite · Lyon, France' })
  await row.waitFor()
  assert((await row.textContent()).includes('iPhone · Safari'), `device shown: ${await row.textContent()}`)
  await page.waitForSelector('section[aria-labelledby="journal-h"] >> text=invite · iPhone · Safari')
  // Right click on the line: « Supprimer du journal »
  const before = Number(sql(`SELECT count(*) FROM login_events WHERE username = 'invite'`))
  await page.click('section[aria-labelledby="journal-h"] [role="listitem"]:has-text("invite · iPhone · Safari")', { button: 'right' })
  await page.click('[role="menuitem"]:has-text("Supprimer du journal")')
  await page.waitForFunction(() => !document.querySelector('section[aria-labelledby="journal-h"]')?.textContent?.includes('invite · iPhone'))
  eq(Number(sql(`SELECT count(*) FROM login_events WHERE username = 'invite'`)), before - 1, 'entry removed')
  await row.locator('button:has-text("Déconnecter")').click()
  await page.click('[role="alertdialog"] button:has-text("Déconnecter")')
  await page.waitForSelector('text=Appareil déconnecté')
  eq((await api('/api/auth/me', { token: invite.accessToken })).status, 401, 'the device is signed out')
  eq((await api('/api/auth/refresh', { method: 'POST', body: { refreshToken: invite.refreshToken } })).status, 401, 'and stays out')

  // The account: correct its limit (no limit, then 1 month from today), then delete it
  await page.click('section[aria-labelledby="utilisateurs-h"] button:has-text("invite")')
  const duration = '[role="dialog"] [role="radiogroup"][aria-label="Durée du compte"]'
  await page.click(`${duration} >> text=Illimité`)
  await page.waitForSelector('text=Compte sans limite de durée')
  eq(sql(`SELECT expires_at IS NULL FROM users WHERE username = 'invite'`), 't', 'no limit')
  await page.click(`${duration} >> text=1 mois`)
  await page.waitForSelector('text=Compte ouvert jusqu’au')
  const month = Number(sql(`SELECT round(extract(epoch FROM expires_at - NOW()) / 86400) FROM users WHERE username = 'invite'`))
  assert(month >= 28 && month <= 31, `one month from today: ${month} days`)
  // Its password forgotten: another one, read with the eye. Its devices are out, the old one opens nothing any more
  const signIn = (password) => api('/api/auth/login', { method: 'POST', body: { username: 'invite', password } })
  const phone = (await signIn('Invite123')).json.data
  await sheet.locator('button:has-text("Nouveau mot de passe…")').click()
  const forgotten = sheet.locator('input[autocomplete="new-password"]')
  assert(await forgotten.evaluate((el) => el === document.activeElement), 'ready to be typed')
  await forgotten.fill('Invite456')
  await sheet.locator('button[aria-label="Afficher le mot de passe"]').click()
  eq(await forgotten.getAttribute('type'), 'text', 'shown')
  await sheet.locator('button:has-text("Enregistrer")').click()
  await page.waitForSelector('text=Nouveau mot de passe enregistré')
  await sheet.locator('button:has-text("Nouveau mot de passe…")').waitFor()
  eq((await api('/api/auth/me', { token: phone.accessToken })).status, 401, 'its device is signed out')
  eq([(await signIn('Invite123')).status, (await signIn('Invite456')).status], [401, 200], 'the old password, the new one')
  await page.click('text=Supprimer le compte…')
  await page.click('[role="alertdialog"] button:has-text("Supprimer")')
  await page.waitForSelector('text=Compte « invite » supprimé')
  eq(sql(`SELECT count(*) FROM users WHERE username = 'invite'`), '0', 'deleted')
  await page.context().close()
})

test('accounts: double authentication — switched on from the iPhone, the code after the password, a recovery code, switched off by an admin', async () => {
  const { totpCode, totpStep } = require('../backend/dist/utils/totp.js')
  const twoFactor = () => sql(`SELECT totp_enabled_at IS NOT NULL FROM users WHERE username = 'double'`)
  sql(`DELETE FROM users WHERE username = 'double'`)
  admin = await login('admin', 'Admin1234')
  const made = await api('/api/auth/register', { method: 'POST', token: admin.accessToken, body: { username: 'double', email: 'double@example.com', password: 'Double123' } })
  eq(made.status, 201, 'account created')

  // Réglages: the password, the key for the app (scanned, opened or copied), a first code, the recovery codes
  const phone = await newPage(await login('double', 'Double123'))
  await phone.goto(`${B}/settings`, { waitUntil: 'networkidle' })
  await phone.click('section[aria-labelledby="double-authentification-h"] button:has-text("Activer…")')
  const sheet = phone.locator('[role="dialog"]')
  await sheet.getByLabel('Ton mot de passe').fill('Double123')
  await phone.keyboard.press('Enter')
  const key = (await sheet.locator('p.font-mono').textContent()).replace(/ /g, '')
  assert(/^[A-Z2-7]{32}$/.test(key), `the key: ${key}`)
  eq(twoFactor(), 'f', 'nothing asked before a first code')
  const used = totpStep()
  await sheet.getByLabel('Code affiché par l’app').fill(totpCode(key, used))
  await phone.keyboard.press('Enter')
  await sheet.locator('ul[aria-label="Codes de secours"]').waitFor()
  const codes = await sheet.locator('ul[aria-label="Codes de secours"] li').allTextContents()
  eq(codes.length, 8, 'recovery codes')
  await sheet.getByRole('button', { name: 'Terminé' }).click()
  await phone.waitForSelector('text=8 restants')

  // A computer: the password, then the code (sent by itself at the sixth digit); a wrong one is said
  const pc = await newPage(null, { width: 1280, height: 800 })
  const password = async () => {
    await pc.goto(`${B}/login`, { waitUntil: 'networkidle' })
    await pc.fill('#login-username', 'double'); await pc.fill('#login-password', 'Double123')
    await pc.click('button[type="submit"]')
    await pc.waitForSelector('#login-code')
  }
  await password()
  await pc.locator('#login-code').pressSequentially(totpCode(key, used + 50))
  await pc.waitForSelector('text=Code incorrect.')
  await pc.locator('#login-code').pressSequentially(totpCode(key, used + 1))
  await pc.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 })

  // The phone lost: a recovery code, once
  await pc.context().clearCookies(); await pc.evaluate(() => localStorage.clear())
  await password()
  await pc.click('button:has-text("Utiliser un code de secours")')
  await pc.fill('#login-code', codes[3])
  await pc.keyboard.press('Enter')
  await pc.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 })
  const again = await api('/api/auth/login', { method: 'POST', body: { username: 'double', password: 'Double123', code: codes[3] } })
  eq([again.status, again.json.code], [401, 'WRONG_CODE'], 'a recovery code serves once')
  await phone.reload({ waitUntil: 'networkidle' })
  await phone.waitForSelector('text=7 restants')
  await phone.context().close(); await pc.context().close()

  // An admin switches it off (Réglages › Utilisateurs), and sees the wrong code in the journal
  const page = await newPage(admin, { width: 1280, height: 860 })
  await page.goto(`${B}/settings`, { waitUntil: 'networkidle' })
  await page.click('section[aria-labelledby="utilisateurs-h"] button:has-text("double")')
  await page.waitForSelector('[role="dialog"] >> text=Bon mot de passe, code incorrect')
  await page.click('text=Désactiver sa double authentification…')
  await page.click('[role="alertdialog"] button:has-text("Désactiver")')
  await page.waitForSelector('text=Double authentification désactivée')
  eq(twoFactor(), 'f', 'off')
  assert((await login('double', 'Double123')).accessToken, 'the password alone opens the account again')
  await page.context().close()

  // Any account, from the server's terminal
  sql(`UPDATE users SET totp_enabled_at = NOW(), totp_secret = 'x' WHERE username = 'double'`)
  const off = (name) => execFileSync('bash', [new URL('../scripts/two-factor-off.sh', import.meta.url).pathname, name], { env: { ...process.env, PATH: `${E2E}/bin:${process.env.PATH}` }, stdio: 'pipe' }).toString()
  assert(off('double@example.com').includes('désactivée pour « double »'), 'said by the script')
  eq(twoFactor(), 'f', 'off from the terminal')
  let unknown = ''
  try { off(`x' OR '1'='1`) } catch (e) { unknown = e.stdout.toString() }
  assert(unknown.includes('Aucun compte'), `an unknown name: ${unknown}`)
  sql(`DELETE FROM users WHERE username = 'double'`)
})

test('accounts: what each opens — « IPTV seulement » at the IPTV address, « Médias » without the IPTV', async () => {
  sql(`DELETE FROM users WHERE username = 'tele'`)
  // The IPTV's own address (a Cloudflare subdomain to the same Nexus); *.localhost is this machine
  const port = new URL(B).port
  const iptvUrl = `http://iptv.localhost:${port}`
  eq((await api('/api/iptv/settings', { token: admin.accessToken, method: 'PUT', body: { publicUrl: iptvUrl } })).status, 200, 'IPTV address saved')
  eq((await api('/api/health')).json.iptvUrl, iptvUrl, 'given to every page')
  try {
    // Created « IPTV seulement » in Réglages › Utilisateurs
    const page = await newPage(admin, { width: 1280, height: 860 })
    await page.goto(`${B}/settings`, { waitUntil: 'networkidle' })
    // (the accounts there: the page has settled before the form is filled)
    await page.waitForSelector('section[aria-labelledby="utilisateurs-h"] >> text=alice')
    await page.click('text=Ajouter un utilisateur…')
    const sheet = page.locator('[role="dialog"]')
    await sheet.locator('input[maxlength="50"]').fill('tele')
    await sheet.locator('input[type="email"]').fill('tele@example.com')
    await sheet.locator('input[autocomplete="new-password"]').fill('Tele12345')
    await sheet.locator('[role="radiogroup"][aria-label="Accès"] >> text="IPTV"').click()
    await page.waitForSelector('[role="dialog"] >> text=L’IPTV seulement')
    await page.click('[role="dialog"] button[type="submit"]:visible')
    await page.waitForSelector('text=Compte « tele » créé')
    eq(sql(`SELECT can_media::text || ',' || can_iptv::text FROM users WHERE username = 'tele'`), 'false,true', 'IPTV only')
    await page.waitForSelector('section[aria-labelledby="utilisateurs-h"] >> text=Utilisateur · IPTV seulement')

    const tele = await login('tele', 'Tele12345')
    eq(tele.user.access, 'iptv', 'the access, at sign-in')
    eq((await api('/api/media', { token: tele.accessToken })).json?.code, 'NO_MEDIA_ACCESS', 'no media')
    eq((await api('/api/iptv/summary', { token: tele.accessToken })).status, 200, 'the IPTV')

    // At the Nexus address: sent to the IPTV's, to sign in there
    const phone = await newPage(tele)
    await phone.goto(`${B}/`)
    await phone.waitForURL(`${iptvUrl}/login?from=nexus`)
    await phone.waitForSelector('h1:has-text("Se connecter à l’IPTV")')
    await phone.waitForSelector('text=Ton compte s’ouvre ici, à l’adresse de l’IPTV.')
    await phone.context().close()
    // Signed in there (a browser without the old session, which newPage would put back at each load)
    const tv = await newPage(null)
    await tv.goto(`${iptvUrl}/login?from=nexus`)
    await tv.fill('input[autocomplete="username"]', 'tele')
    await tv.fill('input[type="password"]', 'Tele12345')
    await tv.click('button:has-text("Se connecter")')
    await tv.waitForURL(`${iptvUrl}/iptv`)
    // The IPTV and the settings only
    const tabs = await tv.locator('nav[aria-label] a').allTextContents()
    assert(tabs.some((x) => /IPTV/.test(x)) && tabs.some((x) => /Réglages/.test(x)), `tabs: ${tabs.join('|')}`)
    assert(!tabs.some((x) => /Médias|Aperçu|Manga/.test(x)), `no media tab: ${tabs.join('|')}`)
    await tv.goto(`${iptvUrl}/cinema`)
    await tv.waitForURL(`${iptvUrl}/iptv`)

    // Changed at once to « Médias »: the IPTV closes for it
    await page.reload({ waitUntil: 'networkidle' })
    await page.click('section[aria-labelledby="utilisateurs-h"] button:has-text("tele")')
    await page.click('[role="dialog"] [role="radiogroup"][aria-label="Accès"] >> text="Médias"')
    await page.waitForSelector('text=Accès : Médias')
    eq(sql(`SELECT can_media::text || ',' || can_iptv::text FROM users WHERE username = 'tele'`), 'true,false', 'media only')
    // (the session given to the browser was signed out when it was sent to the IPTV address)
    eq((await api('/api/auth/me', { token: tele.accessToken })).status, 401, 'sent away = signed out there')
    const now = await login('tele', 'Tele12345')
    eq((await api('/api/iptv/summary', { token: now.accessToken })).json?.code, 'NO_IPTV_ACCESS', 'the IPTV is closed at once')
    eq((await api('/api/media', { token: now.accessToken })).status, 200, 'the media are open')
    await tv.reload()
    await tv.waitForSelector('text=Pas d’accès à l’IPTV')

    // An admin at the IPTV address: the IPTV only too
    const adminIptv = await newPage(null, { width: 1280, height: 860 })
    await adminIptv.goto(`${iptvUrl}/login`)
    await adminIptv.fill('input[autocomplete="username"]', 'admin')
    await adminIptv.fill('input[type="password"]', 'Admin1234')
    await adminIptv.click('button:has-text("Se connecter")')
    await adminIptv.waitForURL(`${iptvUrl}/iptv`)
    const side = await adminIptv.locator('aside a').allTextContents()
    assert(!side.some((x) => /Terminal|Fichiers|Films/.test(x)), `IPTV address sidebar: ${side.join('|')}`)
    await adminIptv.goto(`${iptvUrl}/terminal`)
    await adminIptv.waitForURL(`${iptvUrl}/iptv`)
    await Promise.all([page.context().close(), tv.context().close(), adminIptv.context().close()])
  } finally {
    await api('/api/iptv/settings', { token: admin.accessToken, method: 'PUT', body: { publicUrl: null } })
    sql(`DELETE FROM users WHERE username = 'tele'`)
  }
})

test('UI: theme toggle and no horizontal overflow on phones', async () => {
  const page = await newPage(admin, { width: 375, height: 812 })
  const show = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Georgie%'`)
  for (const p of ['/dashboard', '/cinema', '/animes', '/manga', '/files', '/services', '/network', '/settings', '/youtube', '/downloads', `/media/${show}`, `/player/${show}`]) {
    await page.goto(B + p, { waitUntil: 'networkidle' })
    await page.waitForTimeout(400)
    const w = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth])
    assert(w[0] <= w[1], `${p} overflows: ${w[0]} > ${w[1]}`)
  }
  await page.goto(`${B}/settings`, { waitUntil: 'networkidle' })
  await page.click('[role="radiogroup"][aria-label="Apparence"] >> text=Sombre')
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await page.click('[role="radiogroup"][aria-label="Apparence"] >> text=Clair')
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
  await page.click('[role="radiogroup"][aria-label="Apparence"] >> text=Auto')
  await page.waitForFunction(() => !document.documentElement.dataset.theme)
  await page.context().close()
})

test('UI: playback progress is saved while watching', async () => {
  admin = await login('admin', 'Admin1234')
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Long Webm%'`)
  sql(`DELETE FROM watch_history WHERE media_item_id='${id}'`)
  const page = await newPage(admin)
  await page.goto(`${B}/player/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('video')
  await playVideo(page)
  await page.waitForFunction(() => document.querySelector('video').currentTime > 7, null, { timeout: 20000 })
  await page.waitForTimeout(5500) // one periodic save (every 5 s)
  const saved = Number(sql(`SELECT max(progress) FROM watch_history WHERE media_item_id='${id}'`))
  assert(saved >= 6, `saved progress should follow playback, got ${saved}`)
  await page.context().close()
})

test('UI: player resumes at the saved position, "Recommencer" goes back to 0', async () => {
  admin = await login('admin', 'Admin1234')
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Long Webm%'`)
  await api(`/api/media/${id}/progress`, { method: 'POST', token: admin.accessToken, body: { progress: 35, duration: 60 } })
  const page = await newPage(admin)
  await page.goto(`${B}/player/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Reprise à')
  await page.waitForFunction(() => Math.abs(document.querySelector('video').currentTime - 35) < 2, null, { timeout: 15000 })
  await page.screenshot({ path: `${SHOTS}/player-resume.png` })
  await page.click('button:has-text("Recommencer")')
  await page.waitForFunction(() => document.querySelector('video').currentTime < 2, null, { timeout: 10000 })
  await page.context().close()
})

// ═════════════════════════ On-the-fly conversion (ffmpeg → HLS) ═════════════════════════

test('conversion: play-info picks direct / remux / transcode', async () => {
  admin = await login('admin', 'Admin1234')
  const info = async (like) => {
    const p = sql(`SELECT file_path FROM media_items WHERE file_path LIKE '${like}'`)
    return (await api(`/api/files/play-info?path=${encodeURIComponent(p)}`, { token: admin.accessToken })).json.data
  }
  eq((await info('%Marty%')).mode, 'direct', 'mp4 h264/aac')
  eq((await info('%Remux Test%')).mode, 'remux', 'mkv h264/ac3')
  const hevc = await info('%Hevc Test%')
  eq(hevc.mode, 'transcode', 'hevc'); assert(hevc.duration > 89, `duration ${hevc.duration}`)
})

test('UI: « Langue » — a film in French and in its original sound: the sound chosen, subtitles following it, kept', async () => {
  const file = sql(`SELECT file_path FROM media_items WHERE file_path ILIKE '%tueras%'`)
  const id = sql(`SELECT id FROM media_items WHERE file_path ILIKE '%tueras%'`)
  const info = await api(`/api/files/play-info?path=${encodeURIComponent(file)}`, { token: admin.accessToken })
  eq(info.json.data.audioTracks.map((t) => `${t.label}:${t.lang}:${t.default}`), ['Français:fr:true', 'Anglais:en:false'], 'sound tracks')
  const page = await newPage(admin)
  const posts = []
  page.on('request', (r) => { if (r.url().includes('/api/files/transcode?') && r.method() === 'POST') posts.push(r.url()) })
  const tracks = () => page.evaluate(() => Array.from(document.querySelector('video')?.textTracks ?? []).map((t) => `${t.label}:${t.mode}`).join(' '))
  await page.goto(`${B}/player/${id}`, { waitUntil: 'domcontentloaded' })
  // In French: the file as it is, no subtitles
  await page.waitForFunction(() => (document.querySelector('video')?.textTracks.length ?? 0) === 1, null, { timeout: 15000 })
  await page.waitForFunction(() => document.querySelector('video')?.src.includes('/api/files/stream'), null, { timeout: 15000 })
  await sleep(500)
  assert(!/showing/.test(await tracks()), `subtitles with the French sound: ${await tracks()}`)
  await page.tap('button[aria-label^="Langue"]')
  await page.waitForSelector('[role="dialog"][aria-label="Langue et sous-titres"]')
  await sleep(400)
  await page.screenshot({ path: `${SHOTS}/player-language-menu.png` })
  // Chromium has no audioTracks: the film converted with the English sound, French subtitles on
  await page.tap('[role="dialog"] section[aria-label="Langue"] button:has-text("Anglais")')
  await page.waitForFunction(() => Array.from(document.querySelector('video').textTracks).some((t) => t.label === 'Français' && t.mode === 'showing'), null, { timeout: 10000 })
    .catch(async () => { throw new Error(`French subtitles not on with the English sound: ${await tracks()}`) })
  for (let i = 0; i < 50 && !posts.length; i++) await sleep(200)
  assert(posts.length === 1 && new URL(posts[0]).searchParams.get('audio') === '1', `conversion with the English sound: ${posts}`)
  await page.waitForFunction(() => document.querySelector('video')?.src.startsWith('blob:') || document.querySelector('video')?.src.includes('/transcode/'), null, { timeout: 30000 })
  // Opened again: still in English, subtitles on
  await page.reload({ waitUntil: 'domcontentloaded' })
  for (let i = 0; i < 75 && posts.length < 2; i++) await sleep(200)
  assert(posts.length === 2 && new URL(posts[1]).searchParams.get('audio') === '1', `sound kept: ${posts}`)
  await page.waitForFunction(() => Array.from(document.querySelector('video')?.textTracks ?? []).some((t) => t.label === 'Français' && t.mode === 'showing'), null, { timeout: 10000 })
  // Back to French: the file as it is again, subtitles off
  await page.tap('button[aria-label^="Langue"]')
  await page.tap('[role="dialog"] section[aria-label="Langue"] button:has-text("Français")')
  await page.waitForFunction(() => document.querySelector('video')?.src.includes('/api/files/stream'), null, { timeout: 15000 })
  await page.waitForFunction(() => Array.from(document.querySelector('video').textTracks).every((t) => t.mode !== 'showing'), null, { timeout: 5000 })
  await page.context().close()
})

test('UI: « Version » — one film downloaded twice (VF here, VOSTFR there): one card, the version chosen, switched while watching', async () => {
  const rows = sql(`SELECT id || '|' || COALESCE(version_of::text, '') || '|' || file_path FROM media_items WHERE file_path ILIKE '%deux%versions%' ORDER BY created_at`)
    .split('\n').map((l) => l.split('|'))
  eq(rows.length, 2, `two files: ${rows.join(' ; ')}`)
  const [title, version] = [rows.find((r) => !r[1]), rows.find((r) => r[1])]
  assert(title && version && version[1] === title[0], `one is the title, the other its version: ${rows.join(' ; ')}`)
  const vf = rows.find((r) => r[2].includes('VFF'))[0]
  const vostfr = rows.find((r) => r[2].includes('/VOSTFR/'))[0]
  const list = await api('/api/media?type=film&limit=100', { token: admin.accessToken })
  const name = sql(`SELECT title FROM media_items WHERE id = '${title[0]}'`)
  eq(list.json.data.items.filter((m) => m.title === name).length, 1, 'one card')
  const detail = (await api(`/api/media/${version[0]}`, { token: admin.accessToken })).json.data
  eq(detail.id, title[0], 'the address of a version gives its film')
  eq(detail.versions.map((v) => v.label).sort(), ['VF · 720p', 'VOSTFR · 180p'], 'what each version is')

  const page = await newPage(admin)
  await page.goto(`${B}/media/${version[0]}`, { waitUntil: 'networkidle' })
  await page.waitForURL(`${B}/media/${title[0]}`)
  // French by default; chosen here, kept for this film
  const capsule = page.locator('button[aria-label^="Version :"]')
  await capsule.waitFor()
  eq(await capsule.getAttribute('aria-label'), 'Version : VF · 720p', 'the French version first')
  await capsule.tap()
  await page.waitForSelector('[role="menu"][aria-label="Version"]')
  await sleep(400)
  await page.screenshot({ path: `${SHOTS}/film-versions-menu.png` })
  await page.tap('[role="menu"] [role="menuitemradio"]:has-text("VOSTFR · 180p")')
  await page.waitForFunction(() => document.querySelector('button[aria-label^="Version :"]')?.getAttribute('aria-label') === 'Version : VOSTFR · 180p')
  await page.locator('h2:has-text("Versions")').scrollIntoViewIfNeeded()
  await sleep(300)
  await page.screenshot({ path: `${SHOTS}/film-versions-list.png` })
  await page.tap(`section[aria-label="${name}"] button:has-text("Lecture")`)
  await page.waitForURL(`${B}/player/${title[0]}?v=${vostfr}`)
  const playing = (file) => page.waitForFunction((f) => decodeURIComponent(document.querySelector('video')?.src ?? '').includes(f), file, { timeout: 15000 })
  await playing('VOSTFR/Deux_Versions_2022.mp4')
  // The original sound: French subtitles on
  await page.waitForFunction(() => Array.from(document.querySelector('video')?.textTracks ?? []).some((t) => t.label === 'Français' && t.mode === 'showing'), null, { timeout: 10000 })
  // While watching: the other version, from the same moment
  await playVideo(page)
  await page.waitForFunction(() => document.querySelector('video').currentTime > 1.5, null, { timeout: 15000 })
  await page.evaluate(() => document.querySelector('video').pause())
  await page.tap('button[aria-label^="Version : VOSTFR"]')
  await page.waitForSelector('[role="dialog"][aria-label="Langue et sous-titres"] section[aria-label="Version"]')
  await sleep(400)
  await page.screenshot({ path: `${SHOTS}/player-versions.png` })
  await page.tap('[role="dialog"] section[aria-label="Version"] button:has-text("VF · 720p")')
  await playing('Deux.Versions.2022.VFF.720p.mp4')
  await page.waitForFunction(() => document.querySelector('video').currentTime > 1, null, { timeout: 10000 })
    .catch(async () => { throw new Error(`the VF starts from the start: ${await page.evaluate(() => document.querySelector('video').currentTime)}`) })
  assert(page.url().includes(`v=${vf}`), `the address follows: ${page.url()}`)
  // Progress is the film's, never a version's
  for (let i = 0; i < 50 && sql(`SELECT count(*) FROM watch_history WHERE media_item_id = '${title[0]}'`) === '0'; i++) await sleep(200)
  eq(sql(`SELECT count(*) FROM watch_history WHERE media_item_id IN ('${title[0]}', '${version[0]}')`), '1', 'one progress, the film\'s')
  eq(sql(`SELECT count(*) FROM watch_history WHERE media_item_id = '${version[0]}'`), '0', 'none on the version')
  await page.context().close()
})

test('UI: « Version » — a series in VF and in VOSTFR: one episode each, the language chosen for the series, switched while watching', async () => {
  const show = sql(`SELECT id FROM media_items WHERE file_path LIKE '%/Deux Langues'`)
  const rows = sql(`SELECT id || '|' || COALESCE(version_of::text, '') || '|' || file_path FROM episodes WHERE media_item_id = '${show}' ORDER BY file_path`)
    .split('\n').map((l) => l.split('|'))
  eq(rows.length, 4, `four files: ${rows.join(' ; ')}`)
  const at = (part) => rows.find((r) => r[2].includes(part))
  const [vf1, vf2, vo1, vo2] = ['VF/Saison_1/E01', 'VF/Saison_1/E02', 'VOSTFR/Saison_1/E01', 'VOSTFR/Saison_1/E02'].map(at)
  assert(!vf1[1] && !vf2[1] && vo1[1] === vf1[0] && vo2[1] === vf2[0], `the VOSTFR are the VF's versions: ${rows.join(' ; ')}`)
  const detail = (await api(`/api/media/${show}`, { token: admin.accessToken })).json.data
  eq(detail.episodes.length, 2, 'two episodes')
  eq(detail.episodes.map((e) => e.versions.map((v) => v.label).join('+')), ['VF+VOSTFR', 'VF+VOSTFR'], 'each in VF and in VOSTFR')
  eq(detail.versionLanguages, [{ label: 'VF', episodes: 2 }, { label: 'VOSTFR', episodes: 2 }], 'the series\' languages')

  const page = await newPage(admin)
  await page.goto(`${B}/media/${show}`, { waitUntil: 'networkidle' })
  // French by default; the VOSTFR chosen here, for every episode of this series
  const capsule = page.locator('button[aria-label^="Version :"]')
  await capsule.waitFor()
  eq(await capsule.getAttribute('aria-label'), 'Version : VF', 'French first')
  await capsule.tap()
  await page.waitForSelector('[role="menu"][aria-label="Version"]')
  await sleep(400)
  await page.screenshot({ path: `${SHOTS}/series-versions-menu.png` })
  await page.tap('[role="menu"] [role="menuitemradio"]:has-text("VOSTFR")')
  await page.waitForFunction(() => document.querySelector('button[aria-label^="Version :"]')?.getAttribute('aria-label') === 'Version : VOSTFR')
  eq(await page.evaluate((id) => localStorage.getItem(`nexus-version-lang:${id}`), show), 'VOSTFR', 'kept for the series')
  await page.tap(`section[aria-label="${detail.title}"] button:has-text("Lire")`)
  await page.waitForURL(`${B}/player/${show}?ep=${vf1[0]}&v=${vo1[0]}`)
  const playing = (file) => page.waitForFunction((f) => decodeURIComponent(document.querySelector('video')?.src ?? '').includes(f), file, { timeout: 15000 })
  await playing('VOSTFR/Saison_1/E01')
  // The original sound: French subtitles on
  await page.waitForFunction(() => Array.from(document.querySelector('video')?.textTracks ?? []).some((t) => t.label === 'Français' && t.mode === 'showing'), null, { timeout: 10000 })
    .catch(async () => { throw new Error(`French subtitles not on with the VOSTFR: ${await page.evaluate(() => Array.from(document.querySelector('video')?.textTracks ?? []).map((t) => `${t.label}:${t.mode}`).join(','))}`) })
  // While watching: the VF (from the same moment), then the next episode stays in VF
  await playVideo(page)
  await page.waitForFunction(() => document.querySelector('video').currentTime > 1.5, null, { timeout: 15000 })
  await page.evaluate(() => document.querySelector('video').pause())
  await page.tap('button[aria-label^="Version : VOSTFR"]')
  await page.waitForSelector('[role="dialog"][aria-label="Langue et sous-titres"] section[aria-label="Version"]')
  await sleep(400)
  await page.screenshot({ path: `${SHOTS}/player-series-versions.png` })
  await page.tap('[role="dialog"] section[aria-label="Version"] button:has-text("VF")')
  await playing('VF/Saison_1/E01')
  await page.waitForFunction(() => document.querySelector('video').currentTime > 1, null, { timeout: 10000 })
  assert(page.url().includes(`v=${vf1[0]}`), `the address follows: ${page.url()}`)
  eq(await page.evaluate((id) => localStorage.getItem(`nexus-version-lang:${id}`), show), 'VF', 'the series goes on in VF')
  // Progress is the episode's, never a version's
  for (let i = 0; i < 50 && sql(`SELECT count(*) FROM watch_history WHERE episode_id = '${vf1[0]}'`) === '0'; i++) await sleep(200)
  eq(sql(`SELECT count(*) FROM watch_history WHERE episode_id IN ('${vo1[0]}', '${vo2[0]}')`), '0', 'none on a version')
  await page.goto(`${B}/player/${show}?ep=${vf2[0]}`, { waitUntil: 'domcontentloaded' })
  await playing('VF/Saison_1/E02')
  // A finished download opens the VOSTFR file itself: that episode, in VOSTFR
  await page.goto(`${B}/player/${show}?ep=${vo2[0]}`, { waitUntil: 'domcontentloaded' })
  await page.waitForURL(`${B}/player/${show}?ep=${vf2[0]}&v=${vo2[0]}`)
  await playing('VOSTFR/Saison_1/E02')
  await page.context().close()
})

test('conversion: HEVC film shows a spinner + "Préparation de la vidéo…", then plays', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Hevc Test%'`)
  sql(`DELETE FROM watch_history WHERE media_item_id='${id}'`)
  const page = await newPage(admin)
  // Every message of the player's status from the first paint (on a fast machine « Préparation de
  // la vidéo… » is gone before the page's load event)
  await page.addInitScript(() => {
    window.__statuses = []
    new MutationObserver(() => {
      for (const e of document.querySelectorAll('[role="status"]')) if (e.textContent && !window.__statuses.includes(e.textContent)) window.__statuses.push(e.textContent)
    }).observe(document, { subtree: true, childList: true, characterData: true })
  })
  const started = page.waitForResponse((r) => r.url().includes('/api/files/transcode') && r.request().method() === 'POST', { timeout: 15000 })
  await page.goto(`${B}/player/${id}`)
  await page.waitForFunction(() => window.__statuses.some((t) => t.startsWith('Préparation de la vidéo…')), null, { timeout: 15000 })
  eq((await started).status(), 201, 'transcode started')
  await page.waitForSelector('video')
  await playVideo(page)
  await page.waitForFunction(() => document.querySelector('video').currentTime > 2, null, { timeout: 30000 })
  // Spinner hidden while playing, total duration shown (not the converted part only)
  await page.waitForFunction(() => !document.querySelector('[role="status"]'), null, { timeout: 10000 })
  assert(/sur 1:30$/.test(await page.getAttribute('[role="slider"][aria-label="Position dans la vidéo"]', 'aria-valuetext')), 'full duration 1:30 displayed')
  await page.screenshot({ path: `${SHOTS}/player-transcode.png` })
  await page.context().close()
})

test('conversion: MKV h264+AC3 (audio converted) plays', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Remux Test%'`)
  const page = await newPage(admin)
  await page.goto(`${B}/player/${id}`)
  await page.waitForSelector('video')
  await playVideo(page)
  await page.waitForFunction(() => document.querySelector('video').currentTime > 2, null, { timeout: 30000 })
  await page.context().close()
})

test('conversion: the whole film is in the player at once, seeking far converts there', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Hevc Test%'`)
  const page = await newPage(admin, { width: 1280, height: 800 })
  await page.goto(`${B}/player/${id}`)
  await page.waitForSelector('video')
  await playVideo(page)
  await page.waitForFunction(() => document.querySelector('video').currentTime > 1, null, { timeout: 30000 })
  // The video element itself knows the real length (iPhone full screen shows it), not just the converted part
  const length = await page.evaluate(() => document.querySelector('video').duration)
  if (!(length > 88 && length < 92)) throw new Error(`video duration ${length}, expected the whole 90 s`)
  // Click at 80 % of the scrubber (72 s of 90 s): the player asks for that segment, the server converts it
  const segment = page.waitForResponse((r) => /\/api\/files\/transcode\/[^/]+\/seg0001[0-3]\.ts/.test(r.url()), { timeout: 15000 })
  const bar = await page.$('[role="slider"][aria-label="Position dans la vidéo"]')
  const box = await bar.boundingBox()
  await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2)
  const res = await segment
  eq(res.status(), 200, 'segment converted on demand')
  // Time displayed ≈ 72 s and keeps playing
  await page.waitForFunction(() => /^1:1\d sur 1:30$/.test(document.querySelector('[role="slider"][aria-label="Position dans la vidéo"]')?.getAttribute('aria-valuetext') || ''), null, { timeout: 30000 })
  await page.context().close()
})

test('conversion: closing the player kills ffmpeg', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Hevc Test%'`)
  const page = await newPage(admin)
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  const created = page.waitForResponse((r) => r.url().includes('/api/files/transcode?') && r.request().method() === 'POST', { timeout: 15000 })
  await page.click('button:has-text("Lecture"), button:has-text("Reprendre")')
  const jobId = (await (await created).json()).data.id
  await page.waitForSelector('video')
  await page.waitForFunction(() => document.querySelector('video').readyState >= 1, null, { timeout: 30000 })
  const stopped = page.waitForRequest((r) => r.url().includes('/api/files/transcode/') && r.method() === 'DELETE', { timeout: 10000 })
  await page.click('text=Retour')
  await stopped
  await sleep(1500)
  const left = Number(execFileSync('bash', ['-c', `pgrep -f "nexus-hl[s]/${jobId}" | wc -l`]).toString().trim())
  eq(left, 0, 'ffmpeg of this player still running')
  await page.context().close()
})

// ═════════════════════════ Artwork, manga chapters, file deletion ═════════════════════════

test('images: anime & manga covers are served by the proxy and actually load', async () => {
  admin = await login('admin', 'Admin1234')
  for (const type of ['anime', 'manga']) {
    const items = (await api(`/api/media?type=${type}&limit=50`, { token: admin.accessToken })).json.data.items
    const withPoster = items.filter((i) => i.posterPath)
    assert(withPoster.length > 0, `${type}: no poster at all`)
    assert(withPoster.every((i) => i.posterPath.startsWith('/api/images/media/')), `${type}: posters must be proxied: ${withPoster[0].posterPath}`)
    const res = await fetch(B + withPoster[0].posterPath)
    eq(res.status, 200, `${type} poster status`)
    assert(res.headers.get('content-type').startsWith('image/'), 'image content-type')
  }
  for (const [path, type] of [['/animes', 'anime'], ['/manga', 'manga']]) {
    const page = await newPage(admin)
    await page.goto(B + path, { waitUntil: 'networkidle' })
    await page.waitForFunction(() => [...document.images].filter((i) => i.src.includes('/api/images/') && i.naturalWidth > 0).length >= 2, null, { timeout: 15000 })
    await page.screenshot({ path: `${SHOTS}/covers-${type}.png` })
    await page.context().close()
  }
})

test('images: the proxy caches (second request does not reach the source)', async () => {
  const items = (await api('/api/media?type=manga&limit=50', { token: admin.accessToken })).json.data.items
  const poster = items.find((i) => i.posterPath).posterPath
  const count = async () => (await (await fetch(`${cfg.mock}/__requests`)).json()).filter((r) => r.path.startsWith('/covers/')).length
  await fetch(B + poster)
  const before = await count()
  for (let i = 0; i < 3; i++) eq((await fetch(B + poster)).status, 200, 'cached poster')
  eq(await count(), before, 'requests to the image source')
})

test('images: a missing image shows a clean placeholder', async () => {
  const id = sql(`SELECT id FROM media_items WHERE type='anime' LIMIT 1`)
  // Every picture of the title is missing (poster, and the TMDB key art / backdrops animes now have)
  const cols = ['poster_path', 'key_art_path', 'hero_backdrop_path', 'backdrop_path']
  const old = sql(`SELECT ${cols.map((c) => `coalesce(${c}, '')`).join(` || '|' || `)} FROM media_items WHERE id='${id}'`).split('|')
  sql(`UPDATE media_items SET ${cols.map((c) => `${c}='http://localhost:4010/img/missing.png'`).join(', ')} WHERE id='${id}'`)
  try {
    const page = await newPage(admin)
    await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
    await page.waitForSelector('section [role="img"]', { timeout: 10000 })
    await page.context().close()
  } finally {
    sql(`UPDATE media_items SET ${cols.map((c, i) => `${c}=${old[i] ? `'${old[i]}'` : 'NULL'}`).join(', ')} WHERE id='${id}'`)
  }
})

test('detail page: a book cover fills its whole 2:3 front (cover), never covered by the text', async () => {
  for (const width of [390, 1280]) {
    const id = sql(`SELECT id FROM media_items WHERE type='manga' AND poster_path IS NOT NULL LIMIT 1`)
    const page = await newPage(admin, { width, height: 900 })
    await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
    await page.waitForFunction(() => [...document.querySelectorAll('section img[alt]')].some((i) => i.alt && i.naturalWidth > 0))
    const r = await page.evaluate(() => {
      const img = [...document.querySelectorAll('section img')].find((i) => i.alt && i.naturalWidth > 0)
      const frame = img.parentElement.getBoundingClientRect()
      const h1 = document.querySelector('section h2').getBoundingClientRect()
      const btn = [...document.querySelectorAll('button')].find((b) => /^(Lire|Lecture|Aucun chapitre|Commencer|Continuer|Relire)/.test(b.textContent.trim())).getBoundingClientRect()
      const overlap = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)
      return {
        fit: getComputedStyle(img).objectFit,
        ratio: frame.width / frame.height,
        overTitle: overlap(frame, h1), overButton: overlap(frame, btn),
        inside: frame.left >= 0 && frame.right <= window.innerWidth,
      }
    })
    eq(r.fit, 'cover', `object-fit at ${width}px`)   // covers of another size than the book's fill it too
    assert(Math.abs(r.ratio - 2 / 3) < 0.02, `ratio ${r.ratio} at ${width}px`)
    assert(!r.overTitle && !r.overButton, `text over the artwork at ${width}px`)
    assert(r.inside, `artwork out of the screen at ${width}px`)
    await page.screenshot({ path: `${SHOTS}/detail-manga-${width}.png` })
    await page.context().close()
  }
})

test('manga: manhwa / manhua / webtoon told by MangaDex (else AniList), shown as pills and shelves', async () => {
  const kind = (name) => sql(`SELECT coalesce(origin, '-') || '|' || webtoon FROM media_items WHERE type='manga' AND file_path LIKE '%/${name}'`)
  eq(kind('Solo Leveling'), 'manhwa|true', 'a Korean long strip (MangaDex)')
  eq(kind('Oneshot Manga'), 'manhua|false', 'MangaDex does not say: AniList\'s country of origin')
  eq(kind('Nested Manga'), 'manga|false', 'a Japanese manga')
  const items = (await api('/api/media?type=manga&limit=50', { token: admin.accessToken })).json.data.items
  const solo = items.find((m) => m.title === 'Solo Leveling')
  eq([solo.origin, solo.webtoon], ['manhwa', true], 'given by the API')
  const page = await newPage(admin)
  await page.goto(`${B}/manga`, { waitUntil: 'networkidle' })
  // Its own shelves, and the pills on the cover
  await page.waitForSelector('h2:has-text("Manhwa")', { timeout: 15000 })
  await page.waitForSelector('h2:has-text("Webtoons")', { timeout: 5000 })
  await page.waitForSelector('button[aria-label="Solo Leveling, Manhwa, Webtoon"]', { timeout: 5000 })
  await page.waitForSelector('button[aria-label="Vinland Saga, Manga"]', { timeout: 5000 })   // a Japanese manga has its pill too
  await page.screenshot({ path: `${SHOTS}/manga-pills.png` })
  await page.goto(`${B}/media/${solo.id}`, { waitUntil: 'networkidle' })
  await page.locator('text=/Manhwa · Webtoon · 2 chapitres/ >> visible=true').first().waitFor({ timeout: 10000 })
  await page.screenshot({ path: `${SHOTS}/manga-pills-detail.png` })
  await page.context().close()
})

test('comics: shown as their folder says, « Comics » pill and shelf, albums by name, synopsis and genres found without key', async () => {
  const comic = () => (sql(`SELECT origin || '|' || coalesce(mangadex_id, '-') || '|' || title FROM media_items WHERE file_path LIKE '%/Bone (1995)'`))
  eq(comic(), 'comics|-|Bone (1995)', 'a comic, never matched on MangaDex')
  // In the background after the scan: Google Books (synopsis, by ISBN), then the GCD (genres, by the ISBN-10 printed on it)
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%/Bone (1995)'`)
  let media
  for (let i = 0; i < 40; i++) {
    media = (await api(`/api/media/${id}`, { token: admin.accessToken })).json.data
    if (media.overview && media.genres?.length) break
    await sleep(500)
  }
  eq(media.overview, 'Chassés de Boneville, les trois cousins Bone se perdent dans une vallée mystérieuse.', 'French synopsis from Google Books')
  eq(media.genres, ['Fantasy', 'Humour'], 'genres from the GCD')
  const page = await newPage(admin)
  await page.goto(`${B}/manga`, { waitUntil: 'networkidle' })
  await page.waitForSelector('h2:has-text("Comics")', { timeout: 15000 })
  await page.waitForSelector('button[aria-label="Bone (1995), Comics"]', { timeout: 5000 })
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  await page.locator('text=/Comics · 1995 · 2 tomes/ >> visible=true').first().waitFor({ timeout: 10000 })
  await page.locator('text=Tome 2 >> visible=true').first().waitFor({ timeout: 5000 })
  await page.locator('h2:has-text("Tomes")').first().waitFor({ timeout: 5000 })             // « Tomes », not « Chapitres »
  eq(await page.locator('text=Pas le bon titre ?').count(), 0, 'no MangaDex match to fix')
  await page.screenshot({ path: `${SHOTS}/comics-detail.png` })
  await page.context().close()
})

test('manga chapters: every folder layout is found and sorted', async () => {
  const chapters = (like) => sql(`SELECT string_agg(c.chapter_number::text || ':' || regexp_replace(c.folder_path, '^.*/', ''), ',' ORDER BY c.chapter_number) FROM chapters c JOIN media_items m ON m.id=c.media_item_id WHERE m.file_path LIKE '%/${like}'`)
  eq(chapters('Vinland Saga'), '1.0:Vinland Saga - Chapter 001.cbz,2.0:Vinland Saga - Chapter 002.cbz,10.0:Vinland Saga - Chapter 010.cbz', 'CBZ at the root')
  eq(chapters('Vagabond'), '1.0:Vagabond 01.pdf,2.0:Vagabond 02.pdf', 'PDF at the root')
  eq(chapters('Nested Manga'), '1.0:Chapitre 1,2.0:Chapitre 2,3.0:Chapitre 3', 'volume/chapter folders')
  eq(chapters('Oneshot Manga'), '1.0:Oneshot Manga', 'images at the root')
  eq(chapters('Empty Manga') || '', '', 'no chapter')
})

test('manga chapters: listed on the title page, a click opens the reader (CBZ pages load)', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%/Vinland Saga'`)
  const page = await newPage(admin)
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Chapitres')
  const rows = page.locator('[role="list"] button:has-text("Chapitre")')
  const order = (await rows.allTextContents()).map((t) => t.match(/Chapitre (\d+)/)?.[1])
  eq(order, ['1', '2', '10'], 'sorted by number')
  await rows.nth(2).click()
  await page.waitForURL('**/reader/**')
  await page.waitForFunction(() => [...document.images].filter((i) => i.alt.startsWith('Page') && i.naturalWidth > 0).length === 3, null, { timeout: 15000 })
  await page.screenshot({ path: `${SHOTS}/reader-cbz.png` })
  await page.context().close()
})

test('manga editions: colour and black & white are ONE manga with a version choice', async () => {
  eq(sql(`SELECT count(*) FROM media_items WHERE type='manga' AND file_path LIKE '%/Edition Manga%'`), '1', 'one manga')
  eq(sql(`SELECT string_agg(c.language || ':' || c.chapter_number::text, ',' ORDER BY c.language, c.chapter_number) FROM chapters c JOIN media_items m ON m.id=c.media_item_id WHERE m.file_path LIKE '%/Edition Manga'`),
    'VF:1.0,VF:2.0,VF Noir et blanc:1.0', 'chapter versions')
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%/Edition Manga'`)
  const page = await newPage(admin)
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[role="radiogroup"][aria-label="Version"]')
  const rows = page.locator('[role="list"] button:has-text("Chapitre")')
  eq(await rows.count(), 1, 'black & white chapters first (the weekly release)')
  await page.click('[role="radiogroup"][aria-label="Version"] >> text=Couleur')
  for (let i = 0; i < 50 && await rows.count() !== 2; i++) await sleep(100)
  eq(await rows.count(), 2, 'colour chapters')
  await page.click('[role="radiogroup"][aria-label="Version"] >> text=Noir et blanc')
  for (let i = 0; i < 50 && await rows.count() !== 1; i++) await sleep(100)
  await sleep(600)   // the segment's thumb slides
  await page.screenshot({ path: `${SHOTS}/manga-editions.png` })
  await rows.first().click()
  await page.waitForURL('**/reader/**')
  assert(decodeURIComponent(page.url()).includes('lang=VF Noir et blanc'), `reader opens the black & white edition: ${page.url()}`)
  await page.context().close()
})

test('manga chapters: clear message when there is none', async () => {
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%/Empty Manga'`)
  const page = await newPage(admin)
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Aucun chapitre trouvé')
  assert(await page.$('button:has-text("Analyser les chapitres")'), 'scan button')
  await page.context().close()
})

test('files: delete a non-empty folder with accents from the UI, list refreshed', async () => {
  const dir = `${cfg.media}/à supprimer`
  fs.mkdirSync(`${dir}/Saison 1 (2024)`, { recursive: true })
  fs.writeFileSync(`${dir}/Saison 1 (2024)/Épisode #1 & co.mkv`, 'x')
  const page = await newPage(admin, { width: 1280, height: 800 })
  let native = false
  page.on('dialog', (d) => { native = true; d.dismiss() })
  await page.goto(`${B}/files?path=${encodeURIComponent(cfg.media)}`, { waitUntil: 'networkidle' })
  const dlg = '[role="alertdialog"]'
  // In-app confirmation (not the browser's confirm()), "Annuler" keeps the folder
  await page.click('button[aria-label="Actions pour à supprimer"]')
  await page.click('button:has-text("Supprimer")')
  await page.waitForSelector(`${dlg} >> text=Supprimer « à supprimer » ?`)
  await page.click(`${dlg} button:has-text("Annuler")`)
  await page.waitForSelector(dlg, { state: 'detached' })
  assert(fs.existsSync(dir), 'cancel must keep the folder')
  // Escape cancels too
  await page.click('button[aria-label="Actions pour à supprimer"]')
  await page.click('button:has-text("Supprimer")')
  await page.waitForSelector(dlg)
  await page.keyboard.press('Escape')
  await page.waitForSelector(dlg, { state: 'detached' })
  assert(fs.existsSync(dir), 'Escape must keep the folder')
  // Confirm
  await page.click('button[aria-label="Actions pour à supprimer"]')
  await page.click('button:has-text("Supprimer")')
  await page.click(`${dlg} button:has-text("Supprimer")`)
  await page.waitForSelector('text=Supprimé', { timeout: 10000 })
  assert(!native, 'native confirm() used')
  await page.waitForFunction(() => !document.body.textContent.includes('à supprimer'), null, { timeout: 10000 })
  assert(!fs.existsSync(dir), 'folder still on disk')
  await page.context().close()
})

test('files: multiple delete reports the failure with its reason, deletes the rest', async () => {
  const a = `${cfg.media}/del-a`; const b = `${cfg.media}/del b é.txt`
  fs.mkdirSync(`${a}/x`, { recursive: true }); fs.writeFileSync(b, 'x')
  const page = await newPage(admin, { width: 1280, height: 800 })
  await page.goto(`${B}/files?path=${encodeURIComponent(cfg.media)}`, { waitUntil: 'networkidle' })
  // Remove one of them behind the UI's back → its deletion fails (already gone)
  for (const [i, name] of ['del-a', 'del b é.txt', 'films'].entries()) {
    await page.click(`tr:has(span:text-is("${name}"))`, i ? { modifiers: ['Control'] } : {})
  }
  await page.click('button[aria-label="Supprimer la sélection"]')
  await page.waitForSelector('[role="alertdialog"] >> text=Supprimer 3 élément(s) ?')
  await page.click('[role="alertdialog"] button:has-text("Supprimer")')
  await page.waitForSelector('text=2 élément(s) supprimé(s)', { timeout: 10000 })
  await page.waitForSelector('text=protégé', { timeout: 10000 })
  assert(!fs.existsSync(a) && !fs.existsSync(b), 'deletable entries removed')
  assert(fs.existsSync(`${cfg.media}/films`), 'protected library folder kept')
  await page.context().close()
})

test('files: permission refused → password asked, wrong then right password, cancel keeps the chown hint', async () => {
  const dir = `${cfg.media}/root-owned`
  fs.mkdirSync(dir, { recursive: true })
  const page = await newPage(admin, { width: 1280, height: 800 })
  const reason = `Impossible de supprimer « root-owned » : Nexus (utilisateur houssen) n'a pas le droit d'écrire dans « ${cfg.media} », qui appartient à root. Sur le serveur : sudo chown -R houssen: '${cfg.media}'`
  const sent = []
  // The E2E server runs as root (never refused): simulate a non-root server
  await page.route((u) => u.pathname === '/api/files' && u.searchParams.has('path'), (route) => route.request().method() === 'DELETE'
    ? route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ success: false, error: reason, code: 'NEEDS_PASSWORD' }) })
    : route.fallback())
  await page.route('**/api/files/delete-elevated', (route) => {
    const body = JSON.parse(route.request().postData())
    sent.push(body)
    if (body.password !== 'bon-mdp') return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'Mot de passe incorrect', code: 'BAD_PASSWORD' }) })
    fs.rmSync(dir, { recursive: true, force: true })
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { deleted: body.paths, failed: [] } }) })
  })
  await page.goto(`${B}/files?path=${encodeURIComponent(cfg.media)}`, { waitUntil: 'networkidle' })
  const dlg = '[role="alertdialog"]'
  const askDelete = async () => {
    await page.click('button[aria-label="Actions pour root-owned"]')
    await page.click('button:has-text("Supprimer")')
    await page.click(`${dlg} button:has-text("Supprimer")`)
    await page.waitForSelector(`${dlg} >> text=Forcer la suppression de « root-owned » ?`)
  }
  // Cancel → explanation + copyable command
  await askDelete()
  await page.click(`${dlg} button:has-text("Annuler")`)
  await page.waitForSelector('text=À lancer sur le serveur')
  assert(await page.isVisible(`code:has-text("sudo chown -R houssen: '${cfg.media}'")`), 'chown command shown')
  assert(sent.length === 0, 'nothing sent on cancel')
  // Wrong password → error in the dialog, stays open, field cleared
  await askDelete()
  const btn = `${dlg} button:has-text("Supprimer")`
  assert(await page.isDisabled(btn), 'button disabled without password')
  eq(await page.getAttribute('#confirm-password', 'type'), 'password', 'hidden at first')
  await page.fill('#confirm-password', 'faux')
  await page.click(`${dlg} button[aria-label="Afficher le mot de passe"]`)
  eq(await page.getAttribute('#confirm-password', 'type'), 'text', 'shown by its eye')
  await page.click(btn)
  await page.waitForSelector(`${dlg} [role="alert"]:has-text("Mot de passe incorrect")`)
  assert((await page.inputValue('#confirm-password')) === '', 'field cleared after a wrong password')
  // Right password (Enter submits) → deleted, dialog closed, list refreshed
  await page.fill('#confirm-password', 'bon-mdp')
  await page.press('#confirm-password', 'Enter')
  await page.waitForSelector(dlg, { state: 'detached' })
  await page.waitForSelector('text=Supprimé')
  await page.waitForSelector('button[aria-label="Actions pour root-owned"]', { state: 'detached', timeout: 10000 })
  assert(sent.length === 2 && sent[1].paths[0] === dir, 'elevated request with the path')
  await page.context().close()
})

test('youtube: videos of /media/youtube with channel, duration and thumbnail; play', async () => {
  const st = await api('/api/media/scan/youtube', { method: 'POST', token: admin.accessToken })
  eq(st.status, 200, 'youtube scan')
  const page = await newPage(admin, { width: 1280, height: 800 })
  await page.goto(`${B}/youtube`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=Vidéo de démo 3')
  assert(await page.locator('text=3:45').count(), 'duration shown')
  assert(await page.locator('text=Chaîne Démo').count(), 'channel shown')
  const loaded = await page.evaluate(() => [...document.images].filter((i) => i.naturalWidth > 0 && i.src.includes('/api/images/media/')).length)
  assert(loaded >= 3, `thumbnails loaded (${loaded})`)
  await page.click('[role=switch]')
  await page.waitForSelector('h2:has-text("Chaîne Démo")')
  await page.click('button[aria-label="Vidéo de démo 1"]')
  await page.waitForURL(/\/player\//)
  await page.waitForSelector('video')
  await page.context().close()
})

test('downloads: comics-tracker — a comic found by the search, its albums by name, one queued', async () => {
  const page = await newPage(admin, { width: 1280, height: 800 })
  await page.goto(`${B}/downloads`, { waitUntil: 'networkidle' })
  await page.fill('input[type=search]', 'bone')
  await page.keyboard.press('Enter')
  const card = page.locator('button[aria-label="Bone (1995), manga"]')
  await card.waitFor({ timeout: 10000 })
  await card.locator('span', { hasText: /^Comics$/ }).first().waitFor({ timeout: 5000 })   // its pill, not « Manga »
  eq(await card.locator('span', { hasText: /^Manga$/ }).count(), 0, 'no « Manga » pill')
  await card.click()
  // Its albums: « Tome 1 · La Forêt sans retour · 138 pages », the first one already there
  await page.locator('button[title="Tome 1 · La Forêt sans retour · 138 pages — déjà téléchargé"]').waitFor({ timeout: 10000 })
  await page.locator('button[title="Tome 2 · La Grande Course · 132 pages"]').click()
  await page.waitForSelector('text=Télécharger automatiquement les nouveaux tomes')
  await page.screenshot({ path: `${SHOTS}/comics-sheet.png` })
  await page.click('button:has-text("Télécharger 1 tome")')
  await page.waitForSelector('text=ajouté à la file')
  await page.context().close()
  let job
  for (let i = 0; i < 40 && job?.status !== 'done'; i++) {
    await sleep(500)
    job = (await api('/api/downloads', { token: admin.accessToken })).json.data.find((d) => d.source_id === 'comics:manga:bone_1995~t')
  }
  eq([job?.status, job?.source_script, job?.selection?.chapters], ['done', 'comics', [2]], 'downloaded')
})

test('downloads: scan-manga — found by the search, one chapter queued, no automatic downloads offered', async () => {
  const page = await newPage(admin)
  await page.goto(`${B}/downloads`, { waitUntil: 'networkidle' })
  await page.fill('input[type=search]', 'beware')
  await page.keyboard.press('Enter')
  const row = page.locator('button', { hasText: 'Warning! Beware of the Dog' })
  await row.waitFor({ timeout: 10000 })
  await row.locator('text=scan-manga').waitFor({ timeout: 5000 })
  await row.click()
  await page.locator('button[title^="Chapitre 2.5"]').click()
  await page.screenshot({ path: `${SHOTS}/scanmanga-sheet.png` })
  eq(await page.locator('text=Télécharger automatiquement').count(), 0, 'no follow switch')
  await page.click('button:has-text("Télécharger 1 chapitre")')
  await page.waitForSelector('text=ajouté à la file')
  await page.context().close()
  let job
  for (let i = 0; i < 40 && job?.status !== 'done'; i++) {
    await sleep(500)
    job = (await api('/api/downloads', { token: admin.accessToken })).json.data.find((d) => d.source_script === 'scanmanga')
  }
  eq([job?.status, job?.selection?.chapters], ['done', [2.5]], 'downloaded')
})

test('downloads: scan-manga — Cloudflare’s check: the chapter waits, the box is ticked on the phone, it goes on', async () => {
  admin = await login('admin', 'Admin1234')       // access tokens only live 40 s in this environment
  // What the server's Chrome shows
  const shown = await newPage(admin, { width: 500, height: 533 })
  await shown.setContent('<body style="margin:0;background:#fff;font:20px sans-serif;height:100vh;display:grid;place-content:center"><div style="border:1px solid #aaa;padding:20px 60px">☐ Je suis une personne</div></body>')
  await shown.screenshot({ path: '/tmp/nexus-e2e/check.jpg', type: 'jpeg', quality: 60 })
  await shown.context().close()
  fs.rmSync('/tmp/nexus-e2e/check.passed', { force: true })
  const made = await api('/api/downloads', { method: 'POST', token: admin.accessToken,
    body: { id: 'scanmanga:manga:11446~Warning-Beware-of-the-Dog', title: 'Warning! Beware of the Dog', lang: 'VF', chapters: [3], force: true } })
  const job = async () => (await api('/api/downloads', { token: admin.accessToken })).json.data.find((d) => d.id === made.json.data.id)
  for (let i = 0; i < 40 && (await job()).status !== 'paused'; i++) await sleep(250)
  eq((await job()).status, 'paused', 'waits')
  const page = await newPage(admin)
  await page.goto(`${B}/downloads?tab=queue`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=En attente de la vérification Cloudflare')
  await page.screenshot({ path: `${SHOTS}/check-banner.png` })
  await page.click('button:has-text("Vérifier")')
  const view = page.locator('button[aria-label^="Navigateur du serveur"]')
  await view.waitFor({ timeout: 10000 })
  await sleep(600)
  await page.screenshot({ path: `${SHOTS}/check-sheet.png` })
  const box = await view.boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForSelector('text=Vérification réussie')
  await view.waitFor({ state: 'detached' })
  eq(await page.locator('text=Vérifier scan-manga').count(), 0, 'no banner any more')
  await page.context().close()
  for (let i = 0; i < 40 && (await job()).status !== 'done'; i++) await sleep(250)
  eq((await job()).status, 'done', 'went on by itself')
})

test('downloads: one search over the six scripts, choose chapters, queue runs with live progress', async () => {
  const page = await newPage(admin, { width: 1280, height: 800 })
  await page.goto(`${B}/downloads`, { waitUntil: 'networkidle' })
  await page.fill('input[type=search]', 'one piece')
  await page.keyboard.press('Enter')
  // anime-sama answers first: its cards appear before the slower scripts have finished
  await page.waitForSelector('text=Recherche dans', { timeout: 5000 })
  await page.locator('button', { hasText: 'Animé' }).filter({ hasText: 'One Piece' }).first().waitFor({ timeout: 5000 })
  await page.locator('button', { hasText: 'Manga' }).filter({ hasText: 'One Piece' }).first().waitFor()
  await page.waitForSelector('text=One Piece Stampede', { timeout: 10000 })
  await page.waitForSelector('text=one piece — vidéo 1')
  // Fixed order, whatever script answered first: anime, manga, OxTorrent, Torrent911, films.py film, movix film, movix series, then YouTube
  await page.waitForSelector('text=Recherche dans', { state: 'detached', timeout: 10000 })
  const order = await page.evaluate(() => [...document.querySelectorAll('button[aria-label]')]
    .map((b) => b.getAttribute('aria-label')).filter((l) => /, (anime|manga|film|serie)$|vidéo \d$/.test(l)))
  eq(order, ['One Piece, anime', 'One Piece, manga', 'One Piece, serie', 'One Piece Film - Red, film', 'One Piece Stampede, film',
    'One Piece Film - Red, film', 'One Piece, serie', 'one piece — vidéo 1', 'one piece — vidéo 2', 'one piece — vidéo 3'], 'results order')
  // Filter by type
  await page.click('[role=radio]:has-text("YouTube")')
  eq(await page.locator('text=One Piece Stampede').count(), 0, 'films hidden by the YouTube filter')
  await page.click('[role=radio]:has-text("Tout")')
  // Manga: range of chapters
  await page.locator('button', { hasText: 'Manga' }).filter({ hasText: 'One Piece' }).first().click()
  await page.waitForSelector('text=Tout sélectionner')
  await page.fill('input[aria-label="Premier chapitre"]', '4')
  await page.fill('input[aria-label="Dernier chapitre"]', '5')
  await page.click('button:has-text("Choisir")')
  // The fake scripts stay where they are until this file goes: what the test looks for does not pass too fast
  const held = async (look) => {
    fs.writeFileSync(path.join(E2E, 'hold'), '')
    try { await look() } finally { fs.rmSync(path.join(E2E, 'hold'), { force: true }) }
  }
  await held(async () => {
    await page.click('button:has-text("Télécharger 2 chapitres")')
    await page.waitForSelector('text=ajouté à la file')
    await page.click('[role=radio]:has-text("File")')
    await page.waitForSelector('text=chapitres 4–5')
    await page.waitForSelector('[role=progressbar]', { timeout: 10000 })
  })
  await page.waitForSelector('text=Terminés', { timeout: 20000 })
  await page.screenshot({ path: `${SHOTS}/downloads-queue.png` })
  // Same chapters again: warned instead of downloading twice
  await page.click('[role=radio]:has-text("Rechercher")')
  await page.locator('button', { hasText: 'Manga' }).filter({ hasText: 'One Piece' }).first().click()
  await page.waitForSelector('text=Tout sélectionner')
  await page.fill('input[aria-label="Premier chapitre"]', '5'); await page.fill('input[aria-label="Dernier chapitre"]', '6')
  await page.click('button:has-text("Choisir")')
  await page.click('button:has-text("Télécharger 2 chapitres")')
  await page.waitForSelector('[role=alertdialog] >> text=Déjà téléchargé ou en file : 5')
  // Escape closes the window on top only: the alert, then the sheet under it
  await page.keyboard.press('Escape')
  await page.waitForSelector('[role=alertdialog]', { state: 'detached' })
  eq(await page.locator('[role=dialog]').count(), 1, 'the chapters are still there, to choose others')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[role=dialog]', { state: 'detached' })
  // OxTorrent: one card per series, versions inside; preferred quality applies to the checked episodes
  await page.locator('button', { hasText: '2 épisodes · 1 pack' }).first().click()
  await page.waitForSelector('text=Qualité préférée')
  await page.waitForSelector('text=Source : OxTorrent')
  eq(await page.locator('text=Télécharger automatiquement les nouveaux épisodes').count(), 0, 'no follow switch for a torrent')
  await page.click('[role=radiogroup][aria-label="Langue"] >> text=VOSTFR')
  await page.check('input[aria-label="Épisode 2"]')
  await page.waitForSelector('text=1 épisode : 720p VOSTFR')
  await page.locator('button[aria-expanded]').nth(1).click()
  await page.screenshot({ path: `${SHOTS}/downloads-torrent-series.png` })
  await held(async () => {
    await page.click('button:has-text("Télécharger 1 épisode")')
    await page.waitForSelector('text=One Piece ajouté à la file')
    await page.click('[role=radio]:has-text("File")')
    await page.waitForSelector('text=Recherche de sources…')
    await page.waitForSelector('text=S01E02 · 720p VOSTFR')
  })
  // Torrent911: the same versions sheet, its own source; the recommended version goes to the queue
  await page.click('[role=radio]:has-text("Rechercher")')
  await page.locator('button', { hasText: '2 versions · Torrent911' }).first().click()
  await page.waitForSelector('text=Source : Torrent911')
  await page.click('button:has-text("Télécharger · 1080p MULTI")')
  await page.waitForSelector('text=One Piece Film - Red ajouté à la file')
  await page.click('[role=radio]:has-text("File")')
  await page.waitForSelector('text=1080p MULTI · Torrent911')
  await page.context().close()
})

test('downloads: a torrent nobody shares ends with its reason, whole on a phone', async () => {
  const made = await api('/api/downloads', { method: 'POST', token: admin.accessToken, body: { id: 'oxtorrent:film:404-film-muet-personne', title: 'Film muet' } })
  const page = await newPage(admin)
  await page.goto(`${B}/downloads?tab=queue`, { waitUntil: 'networkidle' })
  const why = page.locator('p', { hasText: /^Personne ne partage ce torrent en ce moment : choisis une autre version$/ })
  await why.waitFor({ timeout: 10000 })
  assert(await why.evaluate((p) => p.scrollHeight <= p.clientHeight + 1 && p.scrollWidth <= p.clientWidth + 1), 'nothing of it is cut')
  await page.screenshot({ path: `${SHOTS}/downloads-torrent-nobody.png` })
  await page.context().close()
  const { accessToken: token } = await login('admin', 'Admin1234')     // (access tokens only live 40 s in this environment)
  eq((await api(`/api/downloads/${made.json.data.id}`, { method: 'DELETE', token })).status, 200, 'its row goes')
})

test('library « Télécharger »: every site, the episodes already there shown as downloaded, the next season first', async () => {
  // Breaking Bad: S1E1, S1E2, S2E1 in the library (no language in their names: downloaded in any language)
  const id = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Breaking Bad%'`)
  const page = await newPage(admin)
  await page.goto(`${B}/media/${id}`, { waitUntil: 'networkidle' })
  await page.click('button[aria-label="Télécharger d’autres épisodes"]')
  // No download made its files: movix, the series found by its TMDB id, opened on season 2 (after S2E1)
  await page.waitForSelector('[role=radiogroup][aria-label="Site"] [aria-checked="true"]:has-text("movix")')
  await page.waitForSelector('text=Source : movix')
  const chips = '[role=dialog] [role=group][aria-label="épisodes"] button'
  await page.waitForSelector(chips)
  eq(await page.$eval('[role=dialog] select', (s) => s.selectedOptions[0].textContent), 'Saison 2', 'opens on the next season')
  eq(await page.locator(`${chips}[title$="déjà téléchargé"]`).count(), 1, 'S2E1 is in the library')
  await page.click('button:has-text("Tout sélectionner")')
  await page.waitForSelector('button:has-text("Télécharger 2 épisodes")')
  await page.selectOption('[role=dialog] select', '1')
  eq(await page.locator(`${chips}[title$="déjà téléchargé"]`).count(), 2, 'S1E1 and S1E2 are in the library')
  // OxTorrent: the same series there, its episodes already in the library marked, left out of « Tout sélectionner »
  await page.click('[role=radiogroup][aria-label="Site"] >> text=OxTorrent')
  await page.waitForSelector('text=Source : OxTorrent')
  await page.waitForSelector('text=Déjà dans la bibliothèque')
  eq(await page.locator('[role=dialog] select').inputValue(), '2', 'OxTorrent opens on season 2 too')
  eq(await page.locator('text=Déjà dans la bibliothèque').count(), 1, 'S2E1 marked')
  await page.click('button:has-text("Tout sélectionner")')
  await page.waitForSelector('button:has-text("Télécharger 1 épisode")')
  assert(!(await page.isChecked('input[aria-label="Épisode 1"]')), 'the episode already there is not checked')
  await page.screenshot({ path: `${SHOTS}/library-download-torrent.png` })
  // Torrent911 does not have it: said in the sheet, which stays open for another site
  await page.click('[role=radiogroup][aria-label="Site"] >> text=Torrent911')
  await page.waitForSelector('text=Pas trouvé sur Torrent911')
  await page.waitForSelector('text=est introuvable sur Torrent911')
  await page.click('[role=radiogroup][aria-label="Site"] >> text=movix')
  await page.waitForSelector('text=Source : movix')
  await page.context().close()
})

test('movix: « Remplacer » the episodes there by a better picture, what was seen stays; « Toutes les saisons » in 4K', async () => {
  const dir = path.join(cfg.media, 'series', 'Série 9100 (2024) [tmdbid-9100]')
  const file = (s, e) => path.join(dir, `Season 0${s}`, `Série 9100 S0${s}E0${e}.mp4`)
  const there = [[1, 1], [1, 2], [2, 1]]
  for (const at of there) {
    fs.mkdirSync(path.dirname(file(...at)), { recursive: true })
    fs.copyFileSync(path.join(cfg.media, 'series', 'Breaking Bad', 'Saison 1', 'Episode 1.mp4'), file(...at))
  }
  const date = (at) => fs.statSync(file(...at)).mtimeMs
  const before = there.map(date)
  const ids = () => sql(`SELECT string_agg(e.id::text, ',' ORDER BY season, episode_number) FROM episodes e JOIN media_items m ON m.id = e.media_item_id WHERE m.file_path = '${dir}'`)
  const page = await newPage(admin)
  try {
    const { accessToken: token } = await login('admin', 'Admin1234')
    eq((await api('/api/media/scan/series', { method: 'POST', token })).status, 200, 'scan')
    const show = sql(`SELECT id FROM media_items WHERE file_path = '${dir}'`)
    const known = ids()
    eq((await api(`/api/media/${show}/progress`, { method: 'POST', token, body: { progress: 2, duration: 4, episodeId: known.split(',')[1] } })).status, 200, 'progress')
    const open = async (season) => {
      await page.goto(`${B}/media/${show}`, { waitUntil: 'networkidle' })
      await page.click('button[aria-label="Télécharger d’autres épisodes"]')
      await page.waitForSelector('text=Source : movix')
      await page.waitForSelector('button:has-text("Tout sélectionner")')
      await page.selectOption('[role=dialog] select', season)
    }
    await open('1')
    eq(await page.locator('[role=radiogroup][aria-label="Qualité"]').count(), 0, 'nothing above 1080p: no choice')
    await page.click('button:has-text("Tout sélectionner")')
    await page.click('button:has-text("Remplacer 2 épisodes")')
    const ask = page.locator('[role=alertdialog]')
    await ask.getByText('L’ancien fichier reste en place', { exact: false }).waitFor({ timeout: 10000 })
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/movix-replace.png` })
    await ask.getByRole('button', { name: 'Remplacer' }).click()
    await page.waitForSelector('text=ajouté à la file')
    await page.goto(`${B}/downloads?tab=queue`, { waitUntil: 'networkidle' })
    await page.waitForSelector('text=1 téléchargé · 1080p · 1 gardé : rien de mieux sur movix', { timeout: 20000 })
    eq(there.map((at, i) => date(at) > before[i]), [true, false, false], 'one file made again, in its place')
    eq(ids(), known, 'the same episodes')
    eq(sql(`SELECT progress FROM watch_history WHERE media_item_id = '${show}'`), '2', 'the episode being watched still is')
    // Every season at once: what is missing, in 4K where the site has it
    await open('all')
    await page.waitForSelector('text=5 épisodes en VF, dont 3 déjà là')
    await page.click('[role=radiogroup][aria-label="Qualité"] >> text=4K')
    await page.screenshot({ path: `${SHOTS}/movix-every-season.png` })
    await page.click('button:has-text("Télécharger 2 épisodes")')
    await page.waitForSelector('text=Série 9100 : 1 saison ajoutée à la file')
    await page.goto(`${B}/downloads?tab=queue`, { waitUntil: 'networkidle' })
    await page.waitForSelector('text=Saison 2 · VF · 4K · épisodes 2–3')
    await page.waitForSelector('text=2 téléchargés · 4K', { timeout: 20000 })
    await page.screenshot({ path: `${SHOTS}/movix-queue.png` })
  } finally {
    await page.context().close()
    sql(`DELETE FROM downloads WHERE source_id = 'movix:tv:9100'`)
    sql(`DELETE FROM media_items WHERE file_path = '${dir}'`)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('« Remplacer » a film: on its page the version shown, in the versions’ menu another one, from a poster without leaving the shelves', async () => {
  const dir = path.join(cfg.media, 'films', 'Film 9200 (2024) [tmdbid-9200]')
  const files = { vf: path.join(dir, 'Film 9200 (2024) VFF 720p.mp4'), vostfr: path.join(dir, 'Film 9200 (2024) VOSTFR.mp4') }
  fs.mkdirSync(dir, { recursive: true })
  fs.copyFileSync(path.join(cfg.media, 'films', 'Deux Versions (2022)', 'Deux.Versions.2022.VFF.720p.mp4'), files.vf)
  // (its French subtitles beside it, as movix leaves them: without them it is a « VO »)
  for (const ext of ['.mp4', '.fr.srt']) fs.copyFileSync(path.join(cfg.media, 'films', 'VOSTFR', `Deux_Versions_2022${ext}`), files.vostfr.replace('.mp4', ext))
  const date = (k) => fs.statSync(files[k]).mtimeMs
  const rows = () => sql(`SELECT string_agg(id::text, ',' ORDER BY file_path) FROM media_items WHERE file_path LIKE '${dir}/%'`)
  /** The file made again by what `ask` does, the other one left alone. */
  const replaced = async (one, other, ask) => {
    const [before, left] = [date(one), date(other)]
    await ask()
    await page.waitForSelector('text=ajouté à la file')
    for (let i = 0; i < 100 && date(one) === before; i++) await sleep(200)
    assert(date(one) > before, `${one}: made again, in its place`)
    eq(date(other), left, `${other}: left alone`)
    for (let i = 0; i < 50 && sql(`SELECT count(*) FROM downloads WHERE source_id = 'movix:movie:9200' AND status <> 'done'`) !== '0'; i++) await sleep(200)
  }
  const inSheet = (text) => page.locator('[role=dialog]').getByText(text, { exact: false }).waitFor({ timeout: 15000 })
  const page = await newPage(admin)
  try {
    const { accessToken: token } = await login('admin', 'Admin1234')
    eq((await api('/api/media/scan/films', { method: 'POST', token })).status, 200, 'scan')
    const known = rows()
    const film = sql(`SELECT id FROM media_items WHERE file_path LIKE '${dir}/%' AND version_of IS NULL`)
    eq(known.split(',').length, 2, `two files, one film: ${known}`)
    eq((await api(`/api/media/${film}/progress`, { method: 'POST', token, body: { progress: 2, duration: 6 } })).status, 200, 'progress')

    // Its page: « Remplacer », one tap in the sheet (what the file is, no other question)
    await page.goto(`${B}/media/${film}`, { waitUntil: 'networkidle' })
    await page.tap('button:has-text("Remplacer")')
    await inSheet('VF · 720p')
    await inSheet('L’ancien fichier reste en place')
    eq(await page.locator('[role=dialog] [role=radiogroup][aria-label="Site"]').count(), 0, 'movix only: no « Site »')
    await sleep(400)
    await page.screenshot({ path: `${SHOTS}/film-replace.png` })
    await replaced('vf', 'vostfr', () => page.tap('[role=dialog] button:has-text("Remplacer")'))

    // The other version, from its own menu: the sheet opens on its language
    await page.locator('button[aria-label="VOSTFR · 180p"]').click({ button: 'right' })
    await page.click('[role="menuitem"]:has-text("Remplacer cette version…")')
    await inSheet('VOSTFR · 180p')
    eq(await page.locator('[role=dialog] [role=radio][aria-checked="true"]:has-text("VOSTFR")').count(), 1, 'its language')
    await replaced('vostfr', 'vf', () => page.tap('[role=dialog] button:has-text("Remplacer")'))

    // From its poster: over the shelves, in 4K
    await page.goto(`${B}/cinema`, { waitUntil: 'networkidle' })
    await page.locator('button[aria-label^="Film 9200"]:has([data-art])').first().click({ button: 'right' })
    await page.click('[role="menuitem"]:has-text("Remplacer…")')
    await page.click('[role=dialog] [role=radiogroup][aria-label="Qualité"] >> text=4K')
    await replaced('vf', 'vostfr', () => page.tap('[role=dialog] button:has-text("Remplacer")'))
    eq(new URL(page.url()).pathname, '/cinema', 'still in the library')
    eq(sql(`SELECT string_agg(options->>'lang' || COALESCE(' ' || (options->>'quality'), ''), ', ' ORDER BY created_at) FROM downloads WHERE source_id = 'movix:movie:9200'`),
      'VF, VOSTFR, VF 4K', 'what was asked of movix')
    eq(rows(), known, 'the same film, the same versions')
    eq(sql(`SELECT progress FROM watch_history WHERE media_item_id = '${film}'`), '2', 'the film being watched still is')

    // Not for a film TMDB does not know, nor for a « user » account that did not download it
    const fresh = (await login('admin', 'Admin1234')).accessToken
    const unknown = sql(`SELECT id FROM media_items WHERE file_path LIKE '%Notfound Movie%'`)
    eq((await api(`/api/media/${unknown}`, { token: fresh })).json.data.replaceable, undefined, 'a film not recognised')
    const other = await login('alice', 'User12345')
    eq((await api(`/api/media/${film}`, { token: other.accessToken })).json.data.replaceable, undefined, 'another account’s film')
    const hers = await newPage(other)
    await hers.goto(`${B}/media/${film}`, { waitUntil: 'networkidle' })
    await hers.waitForSelector('button:has-text("Lecture")')
    eq(await hers.locator('button:has-text("Remplacer")').count(), 0, 'no « Remplacer » there')
    await hers.context().close()
  } finally {
    await page.context().close()
    sql(`DELETE FROM downloads WHERE source_id = 'movix:movie:9200'`)
    sql(`DELETE FROM media_items WHERE file_path LIKE '${dir}/%'`)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('library « Télécharger » on an iPhone: a manga’s chapters already there marked; the name of every site fits in « Site »', async () => {
  const page = await newPage(admin)
  const site = '[role=radiogroup][aria-label="Site"]'
  // The names that go out of their control
  const cut = () => page.$eval(site, (box) => [...box.querySelectorAll('[role=radio]')]
    .filter((r) => r.getBoundingClientRect().right > box.getBoundingClientRect().right + 0.5).map((r) => r.textContent))
  // Solo Leveling: chapters 1 and 2, put there by hand (no version folder); the site has 40
  await page.goto(`${B}/media/${sql(`SELECT id FROM media_items WHERE file_path LIKE '%/scans/Solo Leveling'`)}`, { waitUntil: 'networkidle' })
  await page.click('button:text-is("Télécharger")')
  await page.waitForSelector('text=Source : anime-sama')
  const chips = '[role=dialog] [role=group][aria-label="chapitres"] button'
  await page.waitForSelector(chips)
  eq(await page.$$eval(`${chips}[title$="déjà téléchargé"]`, (b) => b.map((x) => x.textContent.trim())), ['1', '2'], 'already in the library')
  eq(await page.locator(chips).count(), 40, 'every chapter of the site')
  await page.screenshot({ path: `${SHOTS}/library-download-manga.png` })
  // An anime: four sites
  await page.goto(`${B}/media/${sql(`SELECT id FROM media_items WHERE file_path LIKE '%/animes/One Piece'`)}`, { waitUntil: 'networkidle' })
  await page.click('button[aria-label="Télécharger d’autres épisodes"]')
  await page.waitForSelector(site)
  eq(await page.locator(`${site} [role=radio]`).allTextContents(), ['anime-sama', 'movix', 'OxTorrent', 'Torrent911'], 'sites')
  eq(await cut(), [], 'no name out of the control')
  await page.screenshot({ path: `${SHOTS}/library-download-anime.png` })
  await page.context().close()
})

test('UI: iPhone — the library search button is still there after switching tabs; the downloads search starts empty again', async () => {
  const page = await newPage(admin)
  await page.goto(`${B}/manga`, { waitUntil: 'networkidle' })
  const tab = (name) => page.click(`nav[aria-label="Onglets"] >> text=${name}`)
  // Each tab keeps its page alive: the lens of the tab shown again was left at opacity 0 (shared layoutId)
  const lensShown = async (noun, what) => {
    await sleep(700)
    const lens = page.locator(`[data-page="current"] button[aria-label="Rechercher ${noun}"]`)
    const op = await lens.evaluate((b) => { let o = 1; for (let e = b; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o })
    eq(op, 1, `${what}: the search button is visible`)
  }
  await page.waitForSelector('h1:has-text("Scans")')
  await lensShown('un titre', 'Scans')
  for (let i = 1; i <= 2; i++) {
    await tab('Médias'); await lensShown('un film', `Médias (${i})`)
    await tab('Scans'); await lensShown('un titre', `Scans again (${i})`)
  }
  // Downloads: emptying the field ends the search, nothing kept once the page is left
  await page.goto(`${B}/downloads`, { waitUntil: 'networkidle' })
  const field = '[data-page="current"] input[type=search]'
  const results = page.locator('[data-page="current"] button', { hasText: 'One Piece' })
  const search = async () => { await page.fill(field, 'one piece'); await page.keyboard.press('Enter'); await results.first().waitFor() }
  await search()
  await page.fill(field, '')
  await page.waitForSelector('[data-page="current"] >> text=Rechercher un titre')
  eq(await results.count(), 0, 'field emptied: no results left')
  // Another tab, then back to Médias (the page stayed alive behind): empty again
  await search()
  await tab('Scans'); await sleep(300); await tab('Médias')
  await page.waitForSelector('[data-page="current"] >> text=Rechercher un titre')
  eq(await page.inputValue(field), '', 'coming back from another tab: empty field')
  // Its own two sections keep it: « File d'attente » and back
  await search()
  await page.click('[data-page="current"] [role=radio]:has-text("File")')
  await page.click('[data-page="current"] [role=radio]:has-text("Rechercher")')
  await results.first().waitFor()
  eq(await page.inputValue(field), 'one piece', 'kept between « Rechercher » and « File d’attente »')
  // Left for Médias, then opened again: empty
  await page.click('a[aria-label="Retour : Médias"]')
  await page.click('[data-page="current"] a[aria-label^="Téléchargements"]')
  await page.waitForSelector('[data-page="current"] >> text=Rechercher un titre')
  eq(await page.inputValue(field), '', 'page left and opened again: empty field')
  await page.context().close()
})

test('session: the server restarting (refresh answering 502 / 500) never signs out; Nexus refusing it does', async () => {
  const s = await login('admin', 'Admin1234')
  const page = await newPage(s)
  await page.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  // The server starting again behind Cloudflare: the token is no longer good, the refresh gets Cloudflare's
  // page (502) or a server not quite up (500) — this device stays signed in, its session kept
  for (const status of [502, 500]) {
    await page.route('**/api/auth/refresh', (r) => r.fulfill({ status, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }))
    await page.route('**/api/auth/me', (r) => r.fulfill({ status: 401, contentType: 'application/json', body: '{"success":false}' }))
    await page.reload({ waitUntil: 'networkidle' })
    await sleep(1500)
    assert(!page.url().includes('/login'), `${status}: still signed in (${page.url()})`)
    eq(await page.evaluate(() => !!localStorage.getItem('nexus_refresh_token')), true, `${status}: the session kept on this device`)
    await page.unroute('**/api/auth/refresh'); await page.unroute('**/api/auth/me')
  }
  // The server back: everything works, without signing in again
  await page.goto(`${B}/settings`, { waitUntil: 'networkidle' })
  await page.waitForSelector('text=admin@e2e.io')
  eq((await api('/api/auth/refresh', { method: 'POST', body: { refreshToken: s.refreshToken } })).status, 200, 'the session is still valid on the server')
  // Nexus refusing the session (signed out elsewhere): this device is signed out
  await page.route('**/api/auth/refresh', (r) => r.fulfill({ status: 401, contentType: 'application/json', body: '{"success":false,"error":"Refresh token revoked or expired"}' }))
  await page.route('**/api/auth/me', (r) => r.fulfill({ status: 401, contentType: 'application/json', body: '{"success":false}' }))
  await page.reload()
  await page.waitForURL('**/login', { timeout: 15000 })
  await page.context().close()
})

test('televisions (app-tv/): the QR code opened on a phone signed out, « Connecter », pages and a film on the television, disconnected in Réglages', async () => {
  const ask = async () => (await api('/api/auth/tv/code', { method: 'POST', body: { platform: 'roku', name: 'Salon', model: 'Roku Express 4K', app: '1.0.0' } })).json.data
  const poll = async (deviceCode) => (await api('/api/auth/tv/poll', { method: 'POST', body: { deviceCode } })).json.data
  sql('DELETE FROM refresh_tokens WHERE id IN (SELECT session_id FROM tv_devices)')
  const first = await ask()
  eq((await poll(first.deviceCode)).status, 'waiting', 'nothing before the phone')

  // The code scanned, nobody signed in on this phone: the sign-in, then the television again
  const phone = await newPage(null)
  await phone.goto(`${B}/tv?code=${first.code}`, { waitUntil: 'networkidle' })
  await phone.waitForURL('**/login')
  await phone.waitForSelector('text=Une fois connecté, tu pourras relier ta télévision.')
  await phone.fill('#login-username', 'alice'); await phone.fill('#login-password', 'User12345')
  await phone.click('button[type="submit"]')
  await phone.waitForURL('**/tv?code=*')
  await phone.waitForSelector('text=Salon · Roku Express 4K')
  eq((await poll(first.deviceCode)).status, 'waiting', 'never accepted by itself')
  await phone.click('button:has-text("Connecter")')
  await phone.waitForSelector('text=C’est fait')
  const tv = await poll(first.deviceCode)
  eq([tv.status, tv.user.username], ['ok', 'alice'], 'the television’s session')
  const token = tv.accessToken

  // What the television draws and plays, and nothing else of Nexus
  const start = (await api('/api/tv/start', { token, method: 'POST', body: { app: '1.0.0', caps: { containers: ['mkv'], video: ['h264'], audio: ['ac3'], height: 1080 } } })).json.data
  eq(start.menu.map((m) => m.id).filter((m) => m !== 'youtube'), ['recherche', 'accueil', 'films', 'series', 'animes', 'liste', 'iptv', 'reglages'], 'menu')
  const films = (await api('/api/tv/page/films', { token })).json.data
  const card = films.shelves.flatMap((s) => s.items).find((c) => c.id === mediaId('Film 26025'))
  assert(card?.poster, `films page: ${JSON.stringify(card)}`)
  const poster = await api(card.poster, { raw: true })
  eq([poster.status, poster.headers.get('content-type')], [200, 'image/webp'], 'a poster cut for the television')
  const play = (await api('/api/tv/play', { token, method: 'POST', body: { id: card.id } })).json.data
  assert(['direct', 'remux', 'transcode'].includes(play?.mode) && play.url, `play: ${JSON.stringify(play)}`)
  for (const path of ['/api/system/overview', '/api/downloads', '/api/users', '/api/files?path=/']) {
    const r = await api(path, { token })
    eq([r.status, r.json?.code], [403, 'TV_SESSION'], `closed to a television: ${path}`)
  }

  // Réglages › Télévision: it is there, another one is typed (a wrong code first), then it goes
  await phone.goto(`${B}/settings`, { waitUntil: 'networkidle' })
  const group = phone.locator('section[aria-labelledby="television-h"]')
  await group.locator('text=Salon').first().waitFor()
  await group.locator('button:has-text("Connecter une télévision…")').click()
  const sheet = phone.locator('[role="dialog"]')
  await sheet.getByLabel('Code affiché par la télévision').pressSequentially('aaaaaa')
  await sheet.locator('text=Code inconnu ou expiré').waitFor()
  const second = await ask()
  await sheet.getByLabel('Code affiché par la télévision').pressSequentially(second.code.toLowerCase())
  await sheet.locator('text=Connecter cette télévision ?').waitFor()
  await sheet.getByRole('button', { name: 'Refuser' }).click()
  await phone.waitForSelector('text=Télévision refusée.')
  eq((await poll(second.deviceCode)).status, 'refused', 'refused')
  await group.getByRole('button', { name: 'Déconnecter Salon' }).click()
  await phone.click('[role="alertdialog"] button:has-text("Déconnecter")')
  await phone.waitForSelector('text=Télévision déconnectée')
  await sleep(100)
  eq((await api('/api/tv/page/accueil', { token })).status, 401, 'the television is out')
  await phone.context().close()
})

test('Roku app (app-tv/roku) on a simulator: its code accepted, the pages, « Ma liste », a film played, opened again, signed out', async () => {
  const dev = path.resolve(import.meta.dirname, '../app-tv/roku/dev')
  if (!fs.existsSync(`${dev}/node_modules`)) { console.log('   (skipped: npm ci --prefix app-tv/roku/dev)'); return }
  const { simulator } = await import(`${dev}/sim.mjs`)
  const tv = await simulator({ nexus: B, chromiumPath: process.env.E2E_CHROMIUM })
  /** Waits for what the app asks Nexus (from the last time on), then for the screen to settle */
  let seen = 0
  const asks = async (what, settle = 700) => {
    for (const until = Date.now() + 12_000; Date.now() < until; await sleep(50)) {
      const at = tv.asked.findIndex((q, i) => i >= seen && (what instanceof RegExp ? what.test(q) : q === what))
      if (at >= 0) { seen = at + 1; await sleep(settle); return }
    }
    await tv.shot(`${SHOTS}/roku.png`).catch(() => {})
    throw new Error(`the app never asked ${what} (${SHOTS}/roku.png)\n${tv.asked.slice(-8).join('\n')}\n${await tv.log()}`)
  }
  /** A question asked again at once: its own answer did it (on a real Roku, app-tv/roku/README.md) */
  const twice = () => tv.asked.filter((q) => / \/api\/(?!images|files|auth\/tv\/poll)/.test(q)).filter((q, i, all) => q === all[i - 1])
  try {
    // (nothing in progress: « Reprendre » would come before the films, its cards play at once)
    sql(`DELETE FROM refresh_tokens WHERE id IN (SELECT session_id FROM tv_devices); DELETE FROM watch_history WHERE user_id = (SELECT id FROM users WHERE username = 'alice')`)
    await tv.run({ fresh: true })
    await asks('POST /api/auth/tv/code', 300)
    alice = await login('alice', 'User12345')       // access tokens only live 40 s in this environment
    eq((await api(`/api/auth/tv/code/${tv.code}`, { method: 'POST', token: alice.accessToken, body: { accept: true } })).status, 200, 'accepted')
    await asks('POST /api/tv/start')
    await asks('GET /api/tv/page/accueil', 1200)
    eq(tv.asked.filter((q) => q === 'POST /api/auth/tv/code').length, 1, 'one code was enough')
    eq(sql("SELECT platform, caps->>'height', caps->>'tsHevc' FROM tv_devices"), 'roku|1080|false', 'what it can play, said at its start')

    // The menu › Films › the first film › « Ma liste », then « Lecture »
    await tv.keys('left,down,ok'); await asks('GET /api/tv/page/films', 1200)
    await tv.keys('ok'); await asks(/^GET \/api\/tv\/title\//, 1200)
    const id = tv.asked.findLast((q) => q.startsWith('GET /api/tv/title/')).split('/').pop()
    eq(twice(), [], 'each question asked once')
    const listed = () => sql(`SELECT count(*) FROM favorites f JOIN users u ON u.id = f.user_id WHERE u.username = 'alice' AND f.media_item_id = '${id}'`)
    const before = listed()
    await tv.keys('right,ok'); await asks('POST /api/tv/favorite')
    assert(listed() !== before, '« Ma liste » changed')
    await tv.keys('left,ok'); await asks('POST /api/tv/play', 200)
    await asks(/^GET \/api\/files\/(stream|hls|transcode)/, 0)
    await tv.page.waitForFunction(() => document.querySelector('video')?.currentTime > 1, null, { timeout: 12_000 })
    // Back to the start: chosen with an arrow, and nothing moves before « OK »
    await tv.keys('left'); await sleep(1000)
    const reached = await tv.page.evaluate(() => document.querySelector('video').currentTime)
    assert(reached > 1.5, `gone back without « OK »: ${reached}`)
    await tv.keys('ok'); await tv.page.waitForFunction((was) => { const now = document.querySelector('video').currentTime; return now > 1 && now < was }, reached, { timeout: 12_000 })
    await tv.keys('back*2'); await asks('POST /api/tv/progress', 500) // (the first hides the controls)
    eq(sql(`SELECT count(*) FROM watch_history w JOIN users u ON u.id = w.user_id WHERE u.username = 'alice' AND w.media_item_id = '${id}'`), '1', 'where the film was left')

    // Opened again: still signed in, the film in « Reprendre »
    await tv.run(); seen = 0
    await asks('POST /api/auth/refresh', 0)
    await asks('GET /api/tv/page/accueil', 1200)

    // Réglages › « Se déconnecter »: the session is gone, another code on the screen
    await tv.keys('left,down*9,ok'); await sleep(900) // (the last of the menu)
    await tv.keys('down,ok'); await asks('POST /api/auth/tv/code', 300)
    eq(sql('SELECT count(*) FROM tv_devices'), '0', 'the session is gone')
    eq(twice(), [], 'each question asked once, opened again')
    eq(await tv.state(), 'started', 'the app is still open')
    const log = await tv.log()
    assert(!/runtime error|syntax error|type mismatch/i.test(log), log)
  } finally { await tv.close() }
})

test('LG / Samsung app (app-tv/web), as Media Station X opens it: its code accepted, « Ma liste », a film as it is, one converted, a channel, signed out', async () => {
  // The address typed in Media Station X: what it reads there, what that says to read at each start, and the page it then opens
  const start = (await api('/msx/start.json')).json
  const screen = (await api(start.parameter.replace(`content:${B}`, ''))).json
  const link = /\|link:(.+)\]$/.exec(screen.action)?.[1]
  assert(link?.startsWith(`${B}/tele/`), `Media Station X: ${JSON.stringify([start, screen])}`)
  sql(`DELETE FROM refresh_tokens WHERE id IN (SELECT session_id FROM tv_devices); DELETE FROM watch_history WHERE user_id = (SELECT id FROM users WHERE username = 'alice')`)

  const { television } = await import('../app-tv/web/dev/television.mjs')
  const tv = await television({ nexus: B, path: link.slice(B.length), chromiumPath: process.env.E2E_CHROMIUM })
  const home = () => tv.until(() => document.querySelectorAll('.home .card').length > 3)
  /** A film typed in the search, up to its page */
  const search = async (title) => {
    await tv.keys('left,up*8,ok')
    eq(await tv.page.textContent('.field'), 'Film, série, chaîne…', 'what this account can look for')
    await tv.type(title)
    await sleep(900); await tv.keys('right*7')
    await tv.until((t) => document.querySelector('.spoken').textContent.endsWith(t), title)
    await tv.keys('ok'); await tv.until((t) => document.querySelector('.spoken').textContent.startsWith(`${t}, `) && document.querySelectorAll('.button').length > 1, title)
  }
  try {
    const code = await tv.code()
    alice = await login('alice', 'User12345') // access tokens only live 40 s in this environment
    eq((await api(`/api/auth/tv/code/${code}`, { method: 'POST', token: alice.accessToken, body: { accept: true } })).status, 200, 'accepted')
    await home()
    eq(sql("SELECT platform, name, model, caps->>'height', caps->'video' ? 'hevc' FROM tv_devices"), 'web|Télévision LG|LG (2023)|1080|t', 'what it is, what it plays')

    // A film read as it is, its subtitles drawn by the page, kept in « Ma liste », left where it was
    const film = (like) => sql(`SELECT id || '|' || title FROM media_items WHERE file_path LIKE '%${like}%'`).split('|')
    const [id, title] = film('Marty Supreme')
    const listed = () => sql(`SELECT count(*) FROM favorites f JOIN users u ON u.id = f.user_id WHERE u.username = 'alice' AND f.media_item_id = '${id}'`)
    const before = listed()
    await search(title)
    await tv.keys('right,ok'); await sleep(300)
    assert(listed() !== before, '« Ma liste » changed')
    await tv.keys('left,ok'); await tv.playing()
    await tv.until(() => /Première réplique/.test(document.querySelector('.subtitles')?.textContent))
    assert(tv.asked.some((q) => q === 'GET /api/files/stream'), 'the file itself')
    await tv.keys('back*2'); await sleep(500) // (the first hides the controls)
    eq(sql(`SELECT count(*) FROM watch_history WHERE media_item_id = '${id}' AND user_id = (SELECT id FROM users WHERE username = 'alice')`), '1', 'where the film was left')

    // Opened again: still signed in
    await tv.page.reload(); await home()
    eq(tv.asked.filter((q) => q === 'POST /api/auth/tv/code').length, 1, 'one code was enough')

    // A film that an LG reads, not this browser: it says so, Nexus converts it, also further on
    await search(film('Hevc Test')[1])
    await tv.keys('ok'); await tv.playing()
    await tv.keys('right*3'); await sleep(1500)
    const [said, now] = [await tv.said(), await tv.page.evaluate(() => document.querySelector('video').currentTime)]
    assert(/^0:3\d, OK pour y aller$/.test(said) && now < 15, `only chosen: « ${said} », the film at ${now}`)
    await tv.keys('ok'); await tv.playing(25)
    assert(tv.asked.some((q) => q.startsWith('GET /api/files/transcode/')), 'converted')
    await tv.shot(`${SHOTS}/tele.png`)
    await tv.keys('back*2'); await sleep(300)

    // A channel
    await tv.keys('left*9,down*9,up,ok'); await tv.until(() => document.querySelector('.iptv-top') && document.querySelector('.card'))
    await tv.keys('ok'); await tv.playing()
    const tuned = () => tv.asked.filter((q) => q === 'POST /api/tv/live').length, once = tuned()
    await tv.keys('back'); eq(await tv.said(), '', 'its controls hidden')
    await tv.keys('up'); await sleep(900)
    assert(await tv.said(), 'the channels around, with any arrow'); eq(tuned(), once, 'and nothing more')
    await tv.keys('back*2')

    // Réglages › « Se déconnecter »: the session is gone, another code on the screen
    await tv.keys('left*9,down*9,ok,down,right*2'); eq(await tv.said(), 'Se déconnecter', 'Réglages')
    await tv.keys('ok'); assert((await tv.code()) !== code, 'another code')
    eq(sql('SELECT count(*) FROM tv_devices'), '0', 'the session is gone')
    eq(tv.errors, [], 'nothing broke on the page')
  } catch (e) {
    await tv.shot(`${SHOTS}/tele-failed.png`).catch(() => {})
    e.message += ` (${SHOTS}/tele-failed.png)\n${await tv.said().catch(() => '')}\n${tv.asked.slice(-8).join('\n')}\n${tv.errors.join('\n')}`
    throw e
  } finally { await tv.close() }
})

test('UI: logout', async () => {
  const page = await newPage(admin, { width: 1280, height: 800 })
  await page.goto(`${B}/dashboard`, { waitUntil: 'networkidle' })
  await page.click('button[aria-label="Déconnexion"]')
  await page.waitForURL('**/login')
  await page.context().close()
})

// ── run ──────────────────────────────────────────────
// A UTF-8 locale, like a real computer: without one Chrome names every accented download « download »
// E2E_CHROMIUM: a Chromium already on this machine (when Playwright's own build for this version is not)
browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM || undefined, env: { ...process.env, LANG: process.env.LANG || 'C.UTF-8' } })
for (const t of tests) {
  if (filter && !t.name.toLowerCase().includes(filter.toLowerCase()) && !t.name.startsWith('login')) continue
  const start = Date.now()
  const limit = /expiry|Roku app|Samsung app/.test(t.name) ? 120_000 : 60_000
  let timer
  try {
    await Promise.race([t.fn(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`timeout after ${limit / 1000}s`)), limit) })])
    results.push({ name: t.name, ok: true, ms: Date.now() - start })
  } catch (e) {
    // the line of this file where it failed (several steps of a test can wait for the same thing)
    const at = (e.stack || '').split('\n').find((l) => l.includes('run.mjs:'))?.match(/run\.mjs:(\d+)/)?.[1]
    // E2E_VERBOSE=1: Playwright's whole message (what the click was waiting for)
    const msg = process.env.E2E_VERBOSE ? e.message : e.message.split('\n')[0]
    results.push({ name: t.name, ok: false, ms: Date.now() - start, err: msg + (at ? ` (run.mjs:${at})` : '') })
  } finally { clearTimeout(timer) }
  const r = results[results.length - 1]
  console.log(`${r.ok ? '✅' : '❌'} ${r.name} (${r.ms} ms)${r.ok ? '' : `\n     → ${r.err}`}`)
}
await browser.close()
if (errorsByPage.length) { console.log('\nBrowser errors:'); for (const e of errorsByPage) console.log('  ' + e) }
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed || errorsByPage.length ? 1 : 0)

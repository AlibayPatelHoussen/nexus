import { execFileSync } from 'child_process'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import request from 'supertest'
import { app } from '../../src/index'
import { query } from '../../src/config/database'
import { signedImage } from '../../src/services/images'
import {
  requeueInterrupted, setDownloadsNamespace, startDownloadWorker, stopDownloadWorker, _test, type DownloadRow,
} from '../../src/services/downloads'
import { filesToReplace } from '../../src/services/downloadFiles'
import { checkDueFollows, checkLatest, forgetLatest } from '../../src/services/follows'
import { recipients } from '../../src/services/downloadNotifications'
import { MediaScanner } from '../../src/services/scanner'
import { checkInfo } from '../../src/services/siteCheck'
import { FIXTURES, makeToken } from '../helpers'

/**
 * The real scripts need the internet: these tests use fake scripts that speak
 * the same JSON Lines protocol (search, details, download, errors, slow jobs).
 */
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-downloaders-'))
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-downloads-out-'))
const ARGS_LOG = path.join(DIR, 'args.log')

const FAKE = `
import json, sys, time, os
args = sys.argv[1:]
name = os.path.basename(sys.argv[0]).split('.')[0]
with open(${JSON.stringify(ARGS_LOG)}, 'a') as f:
    f.write(json.dumps([name] + args) + "\\n")
def out(**o):
    print(json.dumps(o), flush=True)
def arg(k):
    return args[args.index(k) + 1] if k in args else None
print("human message on stderr", file=sys.stderr)
def flag(n):
    return os.path.join(os.path.dirname(sys.argv[0]), n)
if '--verify' in args:                     # Cloudflare's check: a tap in the middle passes it
    out(type='screen', image='AAAA', width=520, height=800)
    for line in sys.stdin:
        tap = json.loads(line)
        out(type='screen', image='tap %s %s' % (tap['x'], tap['y']), width=520, height=800)
        if tap['x'] == 0.5:
            out(type='passed')              # then the chapter is read in the same window
            time.sleep(1.5)
            os.remove(flag('check'))
            out(type='done')
            sys.exit(0)
elif '--download' in args and name == 'scanmanga' and os.path.exists(flag('check')):
    time.sleep(0.5)
    out(type='error', message='Vérification', fatal=True, check=True)
    sys.exit(1)
elif '--latest' in args:                     # anime-sama's latest additions: latest.json
    try:
        cards = json.load(open(os.path.join(os.path.dirname(sys.argv[0]), 'latest.json')))
    except Exception:
        cards = []
    for c in cards:
        out(type='latest', **c)
    out(type='done')
elif '--refresh-catalogue' in args:
    d = os.path.join(os.path.dirname(sys.argv[0]), 'data'); os.makedirs(d, exist_ok=True)
    json.dump([{'title': 'A', 'slug': 'a'}, {'title': 'B', 'slug': 'b'}, {'title': 'Naruto', 'slug': 'naruto'}], open(os.path.join(d, 'catalogue.json'), 'w'))
    open(os.path.join(d, 'catalogue.updated'), 'w').write('2026-01-02T03:04:05Z\\n')
    out(type='catalogue', count=3, added=1, new_titles=['Naruto'])
    out(type='done')
elif '--search' in args:
    q = arg('--search')
    if name == 'films':
        time.sleep(30)                      # never answers in time
    if name == 'movix':
        sys.exit(3)                         # crashes
    if name == 'anisama':
        out(type='result', id='anisama:anime:one-piece', kind='anime', title='One Piece', poster_url='https://cdn.example/op.jpg')
        out(type='result', id='anisama:manga:one-piece', kind='manga', title='One Piece', poster_url='https://cdn.example/op.jpg')
    if name == 'oxtorrent':
        out(type='result', id='oxtorrent:film:82140', kind='film', title='Inception', size='4.36 GB', seeds=82, langs=['MULTI'])
    if name == 'scanmanga':
        out(type='result', id='scanmanga:manga:6764-80562~One-Piece', source='scanmanga', kind='manga', title='One Piece', langs=['VF'])
    if name == 'torrent911':
        out(type='result', id='torrent911:group:film:inception-2010', source='torrent911', kind='film', title='Inception', year=2010)
    if name == 'youtube':
        out(type='result', id='youtube:dQw4w9WgXcQ', kind='youtube', title=q, thumbnail_url='https://i.ytimg.com/vi/x/hq.jpg', duration=212)
    out(type='done')
elif '--details' in args:
    try:
        count = int(open(os.path.join(os.path.dirname(sys.argv[0]), 'count.txt')).read())
    except Exception:
        count = 2
    if arg('--details').startswith('movix:tv:'):
        try:
            aired = int(open(os.path.join(os.path.dirname(sys.argv[0]), 'aired.txt')).read())
        except Exception:
            aired = 2
        out(type='details', id=arg('--details'), kind='serie', title='Série', langs=['VF', 'VOSTFR'], seasons=[
            {'id': 1, 'label': 'Saison 1', 'episodes': [{'n': n, 'label': f'E{n:02d}', 'downloaded': [], 'available': n <= aired,
                                                         'langs': (['VF', 'VOSTFR'] if n < 4 else ['VOSTFR']) if n <= aired else None,
                                                         'air_date': '2026-01-01' if n <= aired else '2099-01-01'} for n in range(1, 5)]}])
    else:
        out(type='details', id=arg('--details'), kind='manga', title='One Piece', poster_url='https://cdn.example/op.jpg',
            langs=[{'lang': 'VF', 'chapters': [{'n': n, 'pages': 20, 'downloaded': n == 1} for n in range(1, count + 1)]}])
    out(type='done')
elif '--download' in args:
    ident = arg('--download')
    dest = arg('--dest')
    if 'slow' in ident:
        out(type='item_start', name='Lent', index=1, total=1)
        for i in range(600):
            out(type='progress', item='Lent', percent=i / 6)
            time.sleep(0.1)
    if 'fail' in ident:
        out(type='item_start', name='Episode 1', index=1, total=1)
        out(type='error', message='Aucune source', item='Episode 1', fatal=False)
        out(type='done', ok=0, failed=1, skipped=0)
        sys.exit(2)
    if 'personne' in ident:                 # a torrent nobody shares: what it waits for, then why it ended
        out(type='item_start', name='Film.2024', index=1, total=1)
        out(type='progress', item='Film.2024', percent=None, note='Recherche de sources…')
        time.sleep(1)
        out(type='error', message='Personne ne partage ce torrent en ce moment', fatal=False)
        out(type='done', ok=0, failed=1, skipped=0)
        sys.exit(2)
    if 'progressive' in ident:              # one chapter done, then still busy for a while
        os.makedirs(dest, exist_ok=True)
        for n in (1, 2):
            p = os.path.join(dest, f'Progressif {n}.pdf')
            out(type='item_start', name=f'Chapitre {n}', index=n, total=2)
            open(p, 'w').write('x')
            out(type='item_done', name=f'Chapitre {n}', path=p)
            # « …-stop »: stays busy after its first chapter until it is cancelled
            time.sleep(60 if ident.endswith('-stop') else 4)
        out(type='done', ok=2, failed=0, skipped=0)
        sys.exit(0)
    if ident.startswith('movix:') and ':77' in ident:      # « Remplacer »: 1080p for what is there, except the episode 2
        old = json.loads(next((a[10:] for a in args if a.startswith('--replace=')), '{}'))
        first, _, last = (arg('--episodes') or '1').replace(',', '-').partition('-')
        keys = [str(n) for n in range(int(first), int(last.split('-')[-1] or first) + 1)] if ':tv:' in ident else ['film']
        ok = 0
        for i, n in enumerate(keys, 1):
            out(type='item_start', name=n, index=i, total=len(keys))
            if n == '2' and n in old:
                out(type='item_skipped', name=n, reason='best', path=old[n])
                continue
            p = old.get(n) or os.path.join(dest, arg('--lang'), 'x' + n + '.mp4')
            os.makedirs(os.path.dirname(p), exist_ok=True); open(p, 'w').write('better' if n in old else 'new')
            ok += 1
            out(type='item_done', name=n, path=p, quality='1080p' if n in old else '720p')
        out(type='done', ok=ok, failed=0, skipped=len(keys) - ok)
        sys.exit(0)
    if ident.startswith(('oxtorrent:', 'torrent911:')):
        p = os.path.join(dest, 'Film (2024)', ident.replace(':', '_') + '.mkv')
        os.makedirs(os.path.dirname(p), exist_ok=True); open(p, 'w').write('x')
        out(type='item_start', name='Film.2024', index=1, total=1)
        out(type='item_done', name='Film.2024', path=p)
        out(type='done', ok=1, failed=0, skipped=0)
        sys.exit(0)
    out(type='item_start', name='Chapitre 1', index=1, total=2)
    out(type='progress', item='Chapitre 1', chapter=1, chapters_total=2, page=10, pages_total=20)
    p = os.path.join(dest, 'Chapitre 1.pdf')
    os.makedirs(dest, exist_ok=True); open(p, 'w').write('x')
    out(type='item_done', name='Chapitre 1', path=p)
    out(type='item_skipped', name='Chapitre 2', reason='exists', path=os.path.join(dest, 'Chapitre 2.pdf'))
    out(type='done', ok=1, failed=0, skipped=1)
`

const emitted: { event: string; payload: Record<string, unknown>; room?: string }[] = []
let onEmit: ((event: string) => void) | undefined
const fakeNs = {
  emit: (event: string, payload: Record<string, unknown>) => { emitted.push({ event, payload }) },
  to: (room: string) => ({ emit: (event: string, payload: Record<string, unknown>) => { emitted.push({ event, payload, room }); onEmit?.(event) } }),
}

let adminId = ''
let admin: Record<string, string> = {}
const user = { Authorization: `Bearer ${makeToken('user')}` }

async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, ms = 15000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 150))
  }
}
const statusOf = async (id: string) =>
  (await query<{ status: string }>('SELECT status FROM downloads WHERE id = $1', [id])).rows[0]?.status

beforeAll(async () => {
  for (const f of ['anisama', 'comicstracker', 'films', 'movix', 'oxtorrent', 'scanmanga', 'torrent911', 'youtube']) fs.writeFileSync(path.join(DIR, `${f}.py`), FAKE)
  process.env.DOWNLOADERS_DIR = DIR
  process.env.MANGA_PATH = path.join(OUT, 'scans')
  process.env.SERIES_PATH = path.join(OUT, 'series')
  process.env.FILMS_PATH = path.join(OUT, 'films')
  process.env.DOWNLOADS_SEARCH_TIMEOUT_MS = '3000'
  process.env.DOWNLOAD_NOTIFY_WAIT_MS = '300'
  const { rows } = await query<{ id: string }>(
    `INSERT INTO users (username, email, password, role) VALUES ('dl-admin', 'dl@test.io', 'x', 'admin')
     ON CONFLICT (username) DO UPDATE SET role = 'admin' RETURNING id`)
  adminId = rows[0].id
  admin = { Authorization: `Bearer ${makeToken('admin', 'access', adminId)}` }
  // Rows of an earlier run on the same database: a download joins the library title of its name
  await query(`DELETE FROM media_items WHERE file_path LIKE '%/nexus-downloads-out-%'`)
  setDownloadsNamespace(fakeNs as never)
  await startDownloadWorker()
})

afterAll(async () => {
  await stopDownloadWorker()
  await new Promise((r) => setTimeout(r, 300))
})

describe('Downloads: scan-manga’s Cloudflare check', () => {
  const seen = (event: string) => emitted.filter((e) => e.event === event)
  const post = (action: string, body: object, as = admin) => request(app).post(`/api/downloads/check/${action}`).set(as).send(body)

  it('the jobs wait, an admin passes it from Nexus, they go on', async () => {
    fs.writeFileSync(path.join(DIR, 'check'), '')
    const add = async (n: number) => (await request(app).post('/api/downloads').set(admin)
      .send({ id: `scanmanga:manga:${n}~Verif-${n}`, title: `Verif ${n}`, lang: 'VF', chapters: [1], force: true })).body.data.id as string
    const ids = [await add(901), await add(902), await add(903)]
    await waitFor(async () => (await Promise.all(ids.map(statusOf))).every((s) => s === 'paused'))
    const { rows } = await query<{ error: string }>('SELECT error FROM downloads WHERE id = $1', [ids[2]])
    expect(rows[0].error).toMatch(/vérification Cloudflare/)
    expect((await request(app).get('/api/downloads/check').set(admin)).body.data).toEqual({ needed: true, running: false })
    expect(seen('check:info')).toHaveLength(1)            // told once, not once per job
    // One that somebody paused stays so
    await query(`UPDATE downloads SET progress = '{}' WHERE id = $1`, [ids[2]])

    expect((await post('tap', { x: 0.5, y: 0.5 })).status).toBe(409)
    expect((await post('start', {})).status).toBe(422)
    expect((await post('start', { id: 'page-one-1' })).status).toBe(202)
    await waitFor(async () => seen('check:screen')[0])
    expect(seen('check:screen')[0]).toMatchObject({ room: `user:${adminId}`, payload: { id: 'page-one-1', width: 520 } })
    for (const bad of [{ x: 2, y: 0 }, { x: '0.5', y: 0.5 }, {}]) expect((await post('tap', bad)).status).toBe(422)
    await post('stop', { id: 'another-page' })             // a page closed late
    expect((await post('tap', { x: 0.25, y: 0.75 })).status).toBe(200)
    await waitFor(async () => seen('check:screen').some((e) => e.payload.image === 'tap 0.25 0.75'))
    expect(seen('check:end')).toHaveLength(0)
    const whenTold = new Promise((resolve) => { onEmit = (event) => { if (event === 'check:end') resolve(checkInfo()) } })
    await post('tap', { x: 0.5, y: 0.5 })
    await waitFor(async () => seen('check:end')[0])
    onEmit = undefined
    expect(seen('check:end')[0].payload).toEqual({ id: 'page-one-1', ok: true, error: null })
    expect(await whenTold).toEqual({ needed: false, running: true })   // saved before the page is told: it may ask at once
    // The page closes: the reading goes on, and nobody is asked again meanwhile
    await post('stop', { id: 'page-one-1' })
    expect((await post('start', { id: 'page-one-2' })).status).toBe(409)
    expect((await request(app).get('/api/downloads/check').set(admin)).body.data).toEqual({ needed: false, running: true })
    expect(await statusOf(ids[0])).toBe('paused')
    await waitFor(async () => (await statusOf(ids[0])) === 'done' && (await statusOf(ids[1])) === 'done')
    expect(seen('check:end')).toHaveLength(1)
    expect(await statusOf(ids[2])).toBe('paused')
    expect((await request(app).get('/api/downloads/check').set(admin)).body.data).toEqual({ needed: false, running: false })
  })

  it('closed before the end: Chrome is stopped; admins only', async () => {
    emitted.length = 0
    await post('start', { id: 'page-two-2' })
    await waitFor(async () => seen('check:screen')[0])
    await post('stop', { id: 'page-two-2' })
    await waitFor(async () => seen('check:end')[0])
    expect(seen('check:end')[0].payload.ok).toBe(false)
    for (const a of ['start', 'tap', 'stop']) expect((await post(a, { id: 'page-three-3' }, user)).status).toBe(403)
    expect((await request(app).get('/api/downloads/check').set(user)).status).toBe(403)
    await query(`DELETE FROM downloads WHERE title LIKE 'Verif %'`)
    emitted.length = 0
  })
})

describe('Downloads: access', () => {
  it('needs a token; automatic downloads for every account; rebuilding the catalogue for the admins', async () => {
    expect((await request(app).get('/api/downloads')).status).toBe(401)
    expect((await request(app).get('/api/downloads').set(user)).status).toBe(200)
    expect((await request(app).get('/api/downloads/follows').set(user)).status).toBe(200)
    expect((await request(app).put('/api/downloads/follows').set(user).send({ id: 'anisama:manga:personne', enabled: false })).status).toBe(200)
    expect((await request(app).post('/api/downloads/follows/check').set(user)).status).toBe(403)
    expect((await request(app).post('/api/downloads/catalogue/refresh').set(user)).status).toBe(403)
  })

  it('how many run at once: set by the admins (1 to 8), kept, else 2', async () => {
    const settings = () => request(app).get('/api/downloads/settings').set(admin)
    expect((await request(app).get('/api/downloads/settings').set(user)).status).toBe(403)
    expect((await request(app).put('/api/downloads/settings').set(user).send({ parallel: 4 })).status).toBe(403)
    await query(`DELETE FROM app_settings WHERE key = 'downloads'`)
    try {
      expect((await settings()).body.data).toEqual({ parallel: 2, max: 8 })
      for (const parallel of [0, 9, 2.5, 'x', null]) {
        expect((await request(app).put('/api/downloads/settings').set(admin).send({ parallel })).status).toBe(422)
      }
      expect((await request(app).put('/api/downloads/settings').set(admin).send({ parallel: 4 })).body.data).toEqual({ parallel: 4, max: 8 })
      expect(_test.maxParallel()).toBe(4)
      expect((await settings()).body.data.parallel).toBe(4)
    } finally {
      await query(`DELETE FROM app_settings WHERE key = 'downloads'`)
    }
    expect((await settings()).body.data.parallel).toBe(2)
  })

  it('a « user » account downloads too, and only sees and hears about its own downloads', async () => {
    emitted.length = 0
    const mine = await request(app).post('/api/downloads').set(user)
      .send({ id: 'anisama:manga:one-piece', title: 'One Piece', lang: 'vf', chapters: [1], force: true })
    expect(mine.status).toBe(201)
    const theirs = await request(app).post('/api/downloads').set(admin)
      .send({ id: 'anisama:manga:one-piece', title: 'One Piece', lang: 'vf', chapters: [2], force: true })
    await waitFor(async () => (await statusOf(mine.body.data.id)) === 'done' && (await statusOf(theirs.body.data.id)) === 'done')

    // The queue: its own downloads for the user, everything for the admins
    const userList = (await request(app).get('/api/downloads').set(user)).body.data.map((d: { id: string }) => d.id)
    expect(userList).toContain(mine.body.data.id)
    expect(userList).not.toContain(theirs.body.data.id)
    const adminList = (await request(app).get('/api/downloads').set(admin)).body.data.map((d: { id: string }) => d.id)
    expect(adminList).toEqual(expect.arrayContaining([mine.body.data.id, theirs.body.data.id]))

    // Another account's download looks missing
    expect((await request(app).post(`/api/downloads/${theirs.body.data.id}/retry`).set(user)).status).toBe(404)
    expect((await request(app).delete(`/api/downloads/${theirs.body.data.id}`).set(user)).status).toBe(404)
    expect((await request(app).get(`/api/downloads/${theirs.body.data.id}/open`).set(user)).status).toBe(404)

    // Live updates: the owner's room and the admins', never the other accounts'
    const rooms = (id: string) => emitted.filter((e) => e.event === 'download:status' && e.payload.id === id).map((e) => e.room)
    expect(rooms(mine.body.data.id).every((r) => JSON.stringify(r) === JSON.stringify(['admins', `user:${FIXTURES.user.id}`]))).toBe(true)
    expect(rooms(theirs.body.data.id).every((r) => JSON.stringify(r) === JSON.stringify(['admins', `user:${adminId}`]))).toBe(true)
    // « Terminé » toast: the owner only
    const finished = await waitFor(async () => {
      const f = emitted.filter((e) => e.event === 'download:finished')
      return f.length >= 2 ? f : null
    }, 5000)
    expect(finished.find((e) => e.payload.id === mine.body.data.id)?.room).toBe(`user:${FIXTURES.user.id}`)
    expect(finished.find((e) => e.payload.id === theirs.body.data.id)?.room).toBe(`user:${adminId}`)

    await request(app).delete(`/api/downloads/${mine.body.data.id}`).set(user).expect(200)
    await request(app).delete(`/api/downloads/${theirs.body.data.id}`).set(admin).expect(200)
  })
})

describe('Downloads: unified search', () => {
  it('runs the eight scripts in parallel and streams results; a slow or broken script does not block the others', async () => {
    emitted.length = 0
    const res = await request(app).post('/api/downloads/search').set(admin).send({ query: 'one piece' })
    expect(res.status).toBe(202)
    const { searchId } = res.body.data
    const done = await waitFor(async () => {
      const d = emitted.filter((e) => e.event === 'download:search_done' && e.payload.searchId === searchId)
      return d.length === 8 ? d : null
    }, 10000)
    const results = emitted.filter((e) => e.event === 'download:search_result' && e.payload.searchId === searchId)
    expect(results.map((r) => (r.payload.result as { kind: string }).kind).sort()).toEqual(['anime', 'film', 'film', 'manga', 'manga', 'youtube'])
    expect(results.map((r) => r.payload.source)).toContain('torrent911')
    // Only to the user who searched
    expect(results.every((r) => r.room === `user:${adminId}`)).toBe(true)
    // Artwork goes through the signed proxy (results arrive in any order)
    const anime = results.find((r) => (r.payload.result as { kind: string }).kind === 'anime')!.payload.result as { poster_url: string }
    expect(anime.poster_url).toMatch(/^\/api\/images\/remote\?u=.+&s=/)
    const video = results.find((r) => (r.payload.result as { kind: string }).kind === 'youtube')!.payload.result as { thumbnail_url: string }
    expect(video.thumbnail_url).toMatch(/^\/api\/images\/remote\?u=.+&s=/)
    const by = Object.fromEntries(done.map((d) => [d.payload.source, d.payload]))
    expect(by.anisama.error).toBeNull()
    expect(by.comics.error).toBeNull()           // comics-tracker: nothing for that search
    expect(by.movix.error).toBeTruthy()           // crashed
    expect(by.films.error).toMatch(/Délai/)       // timed out
  })

  it('refuses empty or odd queries', async () => {
    expect((await request(app).post('/api/downloads/search').set(admin).send({ query: '' })).status).toBe(422)
    expect((await request(app).post('/api/downloads/search').set(admin).send({ query: 'a\nb' })).status).toBe(422)
  })

  it('returns details of a title', async () => {
    const res = await request(app).get('/api/downloads/details').set(admin).query({ id: 'anisama:manga:one-piece' })
    expect(res.status).toBe(200)
    expect(res.body.data.langs[0].chapters).toHaveLength(2)
    expect((await request(app).get('/api/downloads/details').set(admin).query({ id: '../../etc' })).status).toBe(422)
  })
})

describe('Downloads: queue', () => {
  it('validates every input before anything runs', async () => {
    const bad = [
      { id: 'anisama:manga:one-piece; rm -rf /', title: 'x', chapters: [1] },
      { id: 'anisama:manga:one-piece', title: 'x', chapters: ['1;id'] },
      { id: 'anisama:manga:one-piece', title: 'x', chapters: [1], lang: 'VF --dest /etc' },
      { id: 'anisama:anime:one-piece', title: 'x', season: '../x', episodes: [1] },
      { id: 'anisama:anime:one-piece', title: 'x', episodes: [1] },          // no season
      { id: 'youtube:short', title: 'x' },
      { id: 'oxtorrent:musique:1', title: 'x' },
      { id: 'oxtorrent:film:82140/../1', title: 'x' },
      { id: 'oxtorrent:film:130579-avatar/../x', title: 'x' },
      { id: 'oxtorrent:film:130579-avatar fire', title: 'x' },
    ]
    for (const body of bad) {
      expect((await request(app).post('/api/downloads').set(admin).send(body)).status).toBe(422)
    }
  })

  it('runs a job, saves progress, lists the files and reports it live', async () => {
    emitted.length = 0
    fs.writeFileSync(ARGS_LOG, '')
    const res = await request(app).post('/api/downloads').set(admin)
      .send({ id: 'anisama:manga:one-piece', title: 'One Piece', lang: 'vf', chapters: [2, 1], poster_url: signedImage('https://cdn.example/op.jpg') })
    expect(res.status).toBe(201)
    const id = res.body.data.id
    await waitFor(async () => (await statusOf(id)) === 'done')
    const row = (await request(app).get('/api/downloads').set(admin)).body.data.find((d: { id: string }) => d.id === id)
    expect(row.progress.items_done).toBe(1)
    expect(row.progress.items_skipped).toBe(1)
    expect(row.progress.files).toHaveLength(2)
    expect(row.dest_path).toBe(path.join(OUT, 'scans'))
    expect(row.poster_url).toMatch(/^\/api\/images\/remote/)
    expect(row.finished_at).toBeTruthy()
    // Arguments passed as an array, selection compacted
    const call = JSON.parse(fs.readFileSync(ARGS_LOG, 'utf8').trim().split('\n').pop()!)
    expect(call).toEqual(['anisama', '--json', '--download', 'anisama:manga:one-piece', '--dest', path.join(OUT, 'scans'),
      '--lang', 'VF', '--chapters', '1-2'])
    expect(emitted.some((e) => e.event === 'download:progress' && e.payload.id === id)).toBe(true)
    expect(emitted.filter((e) => e.event === 'download:status' && e.payload.id === id).map((e) => e.payload.status))
      .toEqual(expect.arrayContaining(['queued', 'running', 'done']))
  })

  it('downloads a torrent whole: no season, episode or language passed to oxtorrent.py', async () => {
    fs.writeFileSync(ARGS_LOG, '')
    const res = await request(app).post('/api/downloads').set(admin)
      .send({ id: 'oxtorrent:serie:5550', title: 'The Bear', season: 'saison1', episodes: [1], lang: 'VF' })
    expect(res.status).toBe(201)
    expect(res.body.data.kind).toBe('serie')
    await waitFor(async () => (await statusOf(res.body.data.id)) === 'done')
    const call = JSON.parse(fs.readFileSync(ARGS_LOG, 'utf8').trim().split('\n').pop()!)
    expect(call).toEqual(['oxtorrent', '--json', '--download', 'oxtorrent:serie:5550', '--dest', path.join(OUT, 'series')])
  })

  it('oxtorrent.co: the id keeps the name of the torrent page', async () => {
    fs.writeFileSync(ARGS_LOG, '')
    const id = 'oxtorrent:film:130579-avatar-fire-and-ash-2025-multi-ca-hdr-2160p-web-h265-slay3r'
    const res = await request(app).post('/api/downloads').set(admin).send({ id, title: 'Avatar : De feu et de cendres' })
    expect(res.status).toBe(201)
    expect(res.body.data.kind).toBe('film')
    await waitFor(async () => (await statusOf(res.body.data.id)) === 'done')
    const call = JSON.parse(fs.readFileSync(ARGS_LOG, 'utf8').trim().split('\n').pop()!)
    expect(call).toEqual(['oxtorrent', '--json', '--download', id, '--dest', path.join(OUT, 'films')])
  })

  it('films: the title chosen in the search goes with the download, as one argument without control characters', async () => {
    fs.writeFileSync(ARGS_LOG, '')
    const id = 'films:aHR0cHM6Ly96YWd6aXYuY29tL3gvYi96YWd6aXYvNDI0NDA4ODA'
    const res = await request(app).post('/api/downloads').set(admin).send({ id, title: '-Avatar\u0007 (2009)' })
    expect(res.status).toBe(201)
    await waitFor(async () => (await statusOf(res.body.data.id)) === 'done')
    const call = JSON.parse(fs.readFileSync(ARGS_LOG, 'utf8').trim().split('\n').pop()!)
    expect(call).toEqual(['films', '--json', '--download', id, '--dest', path.join(OUT, 'films'), '--title=-Avatar (2009)'])
  })

  it('torrent versions: the version is kept, another version of the same film can replace it', async () => {
    const film = (id: string, resolution: string, extra = {}) => request(app).post('/api/downloads').set(admin).send({
      id, title: 'Film', item: 'oxtorrent:film:film 2024', part: undefined,
      version: { resolution, language: 'MULTI' }, ...extra })
    const first = await film('oxtorrent:film:701', '720p')
    expect(first.status).toBe(201)
    expect(first.body.data.options.version).toEqual({ label: '720p MULTI', resolution: '720p', language: 'MULTI' })
    await waitFor(async () => (await statusOf(first.body.data.id)) === 'done')
    const oldFile = path.join(OUT, 'films', 'Film (2024)', 'oxtorrent_film_701.mkv')
    expect(fs.existsSync(oldFile)).toBe(true)
    // Same version again: plain duplicate
    expect((await film('oxtorrent:film:701', '720p')).status).toBe(409)
    // Another version: « Déjà téléchargé en 720p MULTI », can replace
    const other = await film('oxtorrent:film:702', '1080p')
    expect(other.status).toBe(409)
    expect(other.body.error).toBe('Déjà téléchargé en 720p MULTI')
    expect(other.body.details).toEqual(expect.objectContaining({ duplicate: true, replaceable: true }))
    const replace = await film('oxtorrent:film:702', '1080p', { replace: true })
    expect(replace.status).toBe(201)
    await waitFor(async () => (await statusOf(replace.body.data.id)) === 'done')
    await waitFor(async () => !fs.existsSync(oldFile) && !(await statusOf(first.body.data.id)))
    expect(fs.existsSync(path.join(OUT, 'films', 'Film (2024)', 'oxtorrent_film_702.mkv'))).toBe(true)
    // Odd version fields are dropped, never passed on
    const odd = await request(app).post('/api/downloads').set(admin).send({
      id: 'oxtorrent:film:703', title: 'X', item: 'x;rm -rf /', part: '<b>', version: { resolution: '1080p; rm', language: 'multi --x' } })
    expect(odd.status).toBe(201)
    expect(odd.body.data.options).toEqual({})
    // Over before the next test: running beside its job, it would write its call after that one's
    await waitFor(async () => (await statusOf(odd.body.data.id)) === 'done')
  }, 20_000)   // several queue round trips: slow when ffmpeg tests run alongside on CI

  it('scan-manga: the chapters chosen are downloaded by scanmanga.py; no automatic downloads', async () => {
    const id = 'scanmanga:manga:6764-80562~Beware-of-the-Brothers'
    const res = await request(app).post('/api/downloads').set(admin).send({ id, title: 'Beware of the Brothers!', lang: 'VF', chapters: [1, 2, 2.5] })
    expect(res.status).toBe(201)
    const { rows } = await query<{ source_script: string; kind: string }>('SELECT source_script, kind FROM downloads WHERE id = $1', [res.body.data.id])
    expect(rows[0]).toEqual({ source_script: 'scanmanga', kind: 'manga' })
    const call = await waitFor(async () => fs.readFileSync(ARGS_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[])
      .find((c) => c[0] === 'scanmanga' && c.includes('--download') && c.includes(id)) ?? null, 10000)
    expect(call.slice(0, 4)).toEqual(['scanmanga', '--json', '--download', id])
    expect(call[call.indexOf('--chapters') + 1]).toBe('1-2,2.5')
    for (const bad of ['scanmanga:manga:12', 'scanmanga:manga:12~../x', 'scanmanga:manga:12~a b', 'scanmanga:anime:12~a']) {
      expect((await request(app).post('/api/downloads').set(admin).send({ id: bad, title: 'x', lang: 'VF', chapters: [1] })).status).toBe(422)
    }
    expect((await request(app).put('/api/downloads/follows').set(admin).send({ id, title: 'x', lang: 'VF', enabled: true })).status).toBe(422)
  })

  it('torrent911: downloaded whole by torrent911.py; the same film on OxTorrent is another version of it', async () => {
    fs.writeFileSync(ARGS_LOG, '')
    const send = (id: string, item: string, resolution: string) => request(app).post('/api/downloads').set(admin).send({
      id, title: 'Dune', item, version: { resolution, language: 'MULTI' }, season: 'saison1', lang: 'VF' })
    const id = 'torrent911:film:84438-dune-2021-multi-1080p'
    const t911 = await send(id, 'torrent911:group:film:dune-2021', '1080p')
    expect(t911.status).toBe(201)
    expect(t911.body.data.options).toEqual({ version: { label: '1080p MULTI', resolution: '1080p', language: 'MULTI' }, item: 'group:film:dune-2021' })
    await waitFor(async () => (await statusOf(t911.body.data.id)) === 'done')
    const call = JSON.parse(fs.readFileSync(ARGS_LOG, 'utf8').trim().split('\n').pop()!)
    expect(call).toEqual(['torrent911', '--json', '--download', id, '--dest', path.join(OUT, 'films')])
    // The same film found on OxTorrent: « Déjà téléchargé en 1080p MULTI », « Remplacer » offered
    const ox = await send('oxtorrent:film:9001', 'oxtorrent:group:film:dune-2021', '720p')
    expect(ox.status).toBe(409)
    expect(ox.body.error).toBe('Déjà téléchargé en 1080p MULTI')
    expect(ox.body.details).toEqual(expect.objectContaining({ replaceable: true, downloads: [t911.body.data.id] }))
    // A job queued before (its item kept the site) is found too
    await query(`UPDATE downloads SET options = jsonb_set(options, '{item}', '"torrent911:group:film:dune-2021"') WHERE id = $1`, [t911.body.data.id])
    expect((await send('oxtorrent:film:9001', 'oxtorrent:group:film:dune-2021', '720p')).status).toBe(409)
    // Torrent911's pages need their name: a bare number is no Torrent911 id
    expect((await request(app).post('/api/downloads').set(admin).send({ id: 'torrent911:film:84438', title: 'Dune' })).status).toBe(422)
    await query('DELETE FROM downloads WHERE id = $1', [t911.body.data.id])
  })

  it('warns about duplicates instead of downloading again (unless forced)', async () => {
    const body = { id: 'anisama:manga:one-piece', title: 'One Piece', lang: 'VF', chapters: [2, 3] }
    const dup = await request(app).post('/api/downloads').set(admin).send(body)
    expect(dup.status).toBe(409)
    expect(dup.body.details).toEqual(expect.objectContaining({ duplicate: true, items: [2] }))
    const forced = await request(app).post('/api/downloads').set(admin).send({ ...body, force: true })
    expect(forced.status).toBe(201)
    await waitFor(async () => (await statusOf(forced.body.data.id)) === 'done')
  })

  it('marks failed jobs and lets them be retried', async () => {
    const res = await request(app).post('/api/downloads').set(admin)
      .send({ id: 'anisama:anime:fail-test', title: 'Fail', season: 'saison1', lang: 'VOSTFR', episodes: [1] })
    const id = res.body.data.id
    await waitFor(async () => (await statusOf(id)) === 'failed')
    const row = (await query<{ error: string }>('SELECT error FROM downloads WHERE id = $1', [id])).rows[0]
    expect(row.error).toMatch(/Aucune source/)
    const retry = await request(app).post(`/api/downloads/${id}/retry`).set(admin)
    expect(retry.status).toBe(200)
    await waitFor(async () => (await statusOf(id)) === 'failed')
  })

  it('a torrent nobody shares: the queue says what it waits for, then why it ended', async () => {
    const res = await request(app).post('/api/downloads').set(admin).send({ id: 'oxtorrent:film:404-personne', title: 'Film muet' })
    const id = res.body.data.id
    const live = () => emitted.filter((e) => e.event === 'download:progress' && e.payload.id === id).at(-1)?.payload.progress as { note?: string } | undefined
    await waitFor(async () => live()?.note === 'Recherche de sources…')
    // The queue opened meanwhile says it too (what is saved is up to 2 s late)
    const listed = (await request(app).get('/api/downloads').set(admin)).body.data.find((d: { id: string }) => d.id === id)
    expect(listed.progress.note).toBe('Recherche de sources…')
    await waitFor(async () => (await statusOf(id)) === 'failed')
    const { rows: [row] } = await query<{ error: string; progress: Record<string, unknown> }>('SELECT error, progress FROM downloads WHERE id = $1', [id])
    expect(row.error).toBe('Personne ne partage ce torrent en ce moment')      // not behind the torrent's long name
    expect(row.progress).not.toHaveProperty('note')
  })

  it('what a script waits for goes away with the first bytes', () => {
    const p: Record<string, unknown> = {}
    _test.applyEvent(p, { type: 'item_start', name: 'Film', index: 1, total: 1 })
    _test.applyEvent(p, { type: 'progress', item: 'Film', percent: null, note: 'x'.repeat(500) })
    expect(p).toMatchObject({ item: 'Film', percent: null, note: 'x'.repeat(120) })
    _test.applyEvent(p, { type: 'progress', item: 'Film', percent: 3.1, downloaded_mb: 12, note: { not: 'a text' } })
    expect(p).toMatchObject({ percent: 3.1, downloaded_mb: 12 })
    expect(p).not.toHaveProperty('note')
  })

  it('pauses, resumes and cancels a running job (the script is stopped)', async () => {
    const res = await request(app).post('/api/downloads').set(admin)
      .send({ id: 'anisama:anime:slow-test', title: 'Lent', season: 'saison1', lang: 'VOSTFR', episodes: [1] })
    const id = res.body.data.id
    await waitFor(async () => (await statusOf(id)) === 'running')
    await waitFor(async () => emitted.some((e) => e.event === 'download:progress' && e.payload.id === id))
    expect((await request(app).post(`/api/downloads/${id}/pause`).set(admin)).status).toBe(200)
    await waitFor(async () => (await statusOf(id)) === 'paused')
    expect((await request(app).post(`/api/downloads/${id}/resume`).set(admin)).status).toBe(200)
    await waitFor(async () => (await statusOf(id)) === 'running')
    expect((await request(app).post(`/api/downloads/${id}/cancel`).set(admin)).status).toBe(200)
    await waitFor(async () => (await statusOf(id)) === 'cancelled')
    expect((await request(app).post(`/api/downloads/${id}/resume`).set(admin)).status).toBe(409)
    expect((await request(app).post(`/api/downloads/${id}/explode`).set(admin)).status).toBe(422)
    expect((await request(app).delete(`/api/downloads/${id}`).set(admin)).status).toBe(200)
    expect(await statusOf(id)).toBeUndefined()
  })

  it('puts jobs left "running" by a restart back in the queue', async () => {
    const { rows } = await query<{ id: string }>(
      `INSERT INTO downloads (kind, source_script, source_id, title, status) VALUES ('film', 'movix', 'movix:movie:1', 'x', 'running') RETURNING id`)
    await stopDownloadWorker()
    expect(await requeueInterrupted()).toBeGreaterThanOrEqual(1)
    expect(await statusOf(rows[0].id)).toBe('queued')
    await query('DELETE FROM downloads WHERE id = $1', [rows[0].id])
  })
})

describe('movix: the picture asked, and the files there that give way to a better one', () => {
  const id = 'movix:tv:7700'
  const first = path.join(OUT, 'series', 'Refaite')
  const dir = path.join(OUT, 'series', 'Refaite (2007) [tmdbid-7700]')
  const now = (n: number) => path.join(dir, 'Season 01', `Refaite S01E0${n}.mp4`)
  const post = (body: object, as = admin) => request(app).post('/api/downloads').set(as).send({ id, title: 'Refaite', lang: 'VF', season: '1', ...body })
  const rowOf = async (job: string) => (await query<DownloadRow>('SELECT * FROM downloads WHERE id = $1', [job])).rows[0]
  /** What the script was given for a job over: its episodes, the files to replace */
  const given = (ident = id) => {
    const call = fs.readFileSync(ARGS_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]).filter((c) => c.includes('--download') && c.includes(ident)).at(-1)!
    return { episodes: call[call.indexOf('--episodes') + 1], replace: JSON.parse(call.find((a) => a.startsWith('--replace='))?.slice(10) ?? '{}') as Record<string, string> }
  }
  const over = async (res: request.Response) => {
    expect(res.status).toBe(201)
    await waitFor(async () => (await statusOf(res.body.data.id)) === 'done')
    return rowOf(res.body.data.id)
  }
  const idsOf = async () => (await query<{ n: number; id: string }>(
    `SELECT episode_number AS n, id FROM episodes WHERE starts_with(file_path, $1) AND file_path LIKE '%Season 01%' ORDER BY 1`, [dir])).rows

  afterAll(stopDownloadWorker)            // as the restart test above leaves it
  beforeAll(async () => {
    await startDownloadWorker()
    // Episodes 1 to 3: the VF, downloaded by the admin. 4: the VOSTFR, by a « user » account; 8 too, its download no longer
    // in the queue. Then renamed for Jellyfin.
    const { rows: [show] } = await query<{ id: string }>(
      `INSERT INTO media_items (type, title, year, tmdb_id, file_path) VALUES ('serie', 'Refaite', 2007, 7700, $1) RETURNING id`, [dir])
    const rename = (from: string, to: string, seq: number) => query(
      `INSERT INTO media_renames (batch_id, media_item_id, title, from_path, to_path, seq) VALUES ($1, $2, 'Refaite', $3, $4, $5)`,
      ['00000000-0000-4000-8000-000000007700', show.id, from, to, seq])
    await rename(first, dir, 0)
    fs.mkdirSync(path.join(dir, 'Season 01'), { recursive: true })
    for (const n of [1, 2, 3, 4, 8]) {
      const made = path.join(n >= 4 ? 'VOSTFR' : 'VF', 'Saison_1', `E0${n}.mp4`)
      fs.writeFileSync(now(n), 'old')
      await query('INSERT INTO episodes (media_item_id, season, episode_number, file_path) VALUES ($1, 1, $2, $3)', [show.id, n, now(n)])
      await rename(path.join(dir, made), now(n), n)
    }
    const job = (lang: string, by: string, files: string[]) => query(
      `INSERT INTO downloads (kind, source_script, source_id, title, status, options, selection, progress, dest_path, created_by)
       VALUES ('serie', 'movix', $1, 'Refaite', 'done', $2, $3, $4, $5, $6)`,
      [id, JSON.stringify({ lang, season: '1', folder: 'Refaite' }), JSON.stringify({ episodes: files.map((_, i) => i + (lang === 'VF' ? 1 : 4)) }),
        JSON.stringify({ files }), path.join(OUT, 'series'), by])
    await job('VF', adminId, [1, 2, 3].map((n) => path.join(first, 'VF', 'Saison_1', `E0${n}.mp4`)))
    await job('VOSTFR', FIXTURES.user.id, [path.join(first, 'VOSTFR', 'Saison_1', 'E04.mp4')])
  })

  it('the sheet opened from the search knows the episodes there, whatever their files are called now', async () => {
    const res = await request(app).get(`/api/downloads/details?id=${id}`).set(admin)
    expect(res.body.data.library).toEqual([1, 2, 3, 4, 8].map((n) => ({ season: 1, episode: n, langs: [n >= 4 ? 'VOSTFR' : 'VF'] })))
    expect((await request(app).get('/api/downloads/details?id=movix:tv:7799').set(admin)).body.data).not.toHaveProperty('library')
  })

  it('a better picture takes the place of the file in that language; the others go beside it', async () => {
    const before = await idsOf()
    expect((await post({ episodes: [1, 2, 3, 4, 5] })).status).toBe(409)                   // there already
    const row = await over(await post({ episodes: [1, 2, 3, 4, 5], replace: true }))
    expect(row.options).toMatchObject({ lang: 'VF', season: '1', replace: true, folder: path.basename(dir) })
    // The VOSTFR of episode 4 is not the VF asked; nobody had episode 5
    expect(given()).toEqual({ episodes: '1-5', replace: { 1: now(1), 2: now(2), 3: now(3) } })
    expect([1, 2, 3, 4].map((n) => fs.readFileSync(now(n), 'utf8'))).toEqual(['better', 'old', 'better', 'old'])
    expect(row.progress).toMatchObject({ items_done: 4, items_kept: 1, qualities: { '1080p': 2, '720p': 2 }, result: { ok: 4, failed: 0, skipped: 1 } })
    expect(row.progress).not.toHaveProperty('items_skipped')
    await waitFor(async () => !MediaScanner.isRunning())
    expect((await idsOf()).filter((e) => before.some((b) => b.n === e.n))).toEqual(before)     // the same episodes: seen stays seen
  })

  it('stopped on the way: what it made is not looked for again, and still counted', async () => {
    const { rows: [half] } = await query<DownloadRow>(
      `INSERT INTO downloads (kind, source_script, source_id, title, status, options, selection, progress, dest_path, created_by)
       VALUES ('serie', 'movix', $1, 'Refaite', 'paused', $2, '{"episodes": [1, 2, 3]}', $3, $4, $5) RETURNING *`,
      [id, JSON.stringify({ lang: 'VF', season: '1', folder: path.basename(dir), replace: true }),
        JSON.stringify({ files: [now(1), now(2)], items_done: 1, items_kept: 1, qualities: { '1080p': 1 }, errors: ['x'], percent: 12 }), path.join(OUT, 'series'), adminId])
    // Asked again meanwhile, even « quand même »: two jobs never work on the same files
    const again = await post({ episodes: [3, 4], replace: true, force: true })
    expect(again.status).toBe(409)
    expect(again.body).toMatchObject({ error: 'Déjà dans la file : 3' })
    expect(again.body.details).toBeUndefined()

    const resume = async () => {
      await request(app).post(`/api/downloads/${half.id}/resume`).set(admin)
      await waitFor(async () => (await statusOf(half.id)) === 'done')
      return rowOf(half.id)
    }
    let row = await resume()
    expect(given()).toEqual({ episodes: '3', replace: { 3: now(3) } })
    expect(row.progress).toMatchObject({ items_done: 2, items_kept: 1, qualities: { '1080p': 2 }, result: { ok: 2, failed: 0, skipped: 1 } })
    expect(row.progress).not.toHaveProperty('errors')
    // Stopped once everything was done: nothing left to ask the script
    await query(`UPDATE downloads SET status = 'paused' WHERE id = $1`, [half.id])
    fs.writeFileSync(ARGS_LOG, '')
    row = await resume()
    expect(row.error).toBeNull()
    expect(row.progress).toMatchObject({ items_done: 2, result: { ok: 2, skipped: 1 } })
    expect(fs.readFileSync(ARGS_LOG, 'utf8')).not.toContain('--download')
  })

  it('a « user » account replaces what it downloaded, never another account’s files', async () => {
    const mine = { ...user }
    const others = await post({ episodes: [1, 3], replace: true }, mine)
    expect(others.status).toBe(403)
    expect(others.body.error).toBe('Seul un admin peut remplacer ce que tu n’as pas téléchargé toi-même (1, 3)')
    await over(await post({ episodes: [4], lang: 'VOSTFR', replace: true }, mine))
    expect(given()).toEqual({ episodes: '4', replace: { 4: now(4) } })
  })

  it('a file nothing names the language of: its sound tells', async () => {
    const { rows: [show] } = await query<{ id: string }>('SELECT id FROM media_items WHERE file_path = $1', [dir])
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=s=64x36:d=0.2', '-f', 'lavfi', '-i', 'sine=d=0.2',
      '-metadata:s:a:0', 'language=jpn', now(6)])
    fs.writeFileSync(now(7), 'x')
    for (const n of [6, 7]) await query('INSERT INTO episodes (media_item_id, season, episode_number, file_path) VALUES ($1, 1, $2, $3)', [show.id, n, now(n)])
    const ask = async (lang: string) => (await filesToReplace(
      { kind: 'serie', source_id: id, dest_path: path.join(OUT, 'series'), options: { lang, season: '1', folder: path.basename(dir) }, selection: { episodes: [6, 7] } }, null)).files
    expect(await ask('VF')).toEqual({ 7: now(7) })
    expect(await ask('VOSTFR')).toEqual({ 6: now(6), 7: now(7) })
  })

  it('a film: its file in that language; 4K when the site has it', async () => {
    const film = path.join(OUT, 'films', 'Refait (2010) [tmdbid-7701]', 'Refait (2010).mp4')
    fs.mkdirSync(path.dirname(film), { recursive: true })
    fs.writeFileSync(film, 'old')
    fs.writeFileSync(path.join(path.dirname(film), '.Refait (2010).mp4.nexus.json'), JSON.stringify({ source: 'movix', lang: 'VF' }))
    await query(`INSERT INTO media_items (type, title, year, tmdb_id, file_path) VALUES ('film', 'Refait', 2010, 7701, $1)`, [film])
    const ask = (body: object) => post({ id: 'movix:movie:7701', title: 'Refait', season: undefined, ...body })
    const row = await over(await ask({ quality: '4K', replace: true }))
    expect(row.options).toEqual({ lang: 'VF', quality: '4K', replace: true })
    expect(_test.argsFor(row)).toEqual(['--download', 'movix:movie:7701', '--dest', path.join(OUT, 'films'), '--lang', 'VF', '--quality', 'max'])
    expect(given('movix:movie:7701').replace).toEqual({ film })
    // The same film is there, whatever the picture asked
    expect((await ask({})).body.details).toMatchObject({ duplicate: true })
    // Another language: it joins the file there, as before
    await over(await ask({ lang: 'VOSTFR', replace: true, quality: '1080p' }))
    expect(given('movix:movie:7701').replace).toEqual({})
    // From the film's page: the version chosen there, whatever the others are
    const version = path.join(OUT, 'films', 'Refait (2010) [tmdbid-7701]', 'Refait (2010) - VF.mp4')
    fs.writeFileSync(version, 'old')
    const { rows: [{ id: chosen }] } = await query<{ id: string }>(
      `INSERT INTO media_items (type, title, year, tmdb_id, file_path, version_of)
       SELECT 'film', 'Refait', 2010, 7701, $1, id FROM media_items WHERE file_path = $2 RETURNING id`, [version, film])
    await over(await ask({ replace: true }))
    expect(given('movix:movie:7701').replace).toEqual({ film })
    const own = await over(await ask({ replace: true, media: chosen }))
    expect(own.options).toEqual({ lang: 'VF', replace: true, film: chosen })
    expect(given('movix:movie:7701').replace).toEqual({ film: version })
    expect((await ask({ replace: true, media: '../x' })).status).toBe(422)
    expect((await ask({ lang: 'VOSTA', quality: '8K' })).status).toBe(422)
    // Only movix has the choice
    const anime = await request(app).post('/api/downloads').set(admin).send({ id: 'anisama:manga:qualite', title: 'Q', lang: 'VF', chapters: [1], quality: '4K', replace: true })
    expect(anime.body.data.options).toEqual({ lang: 'VF' })
    await over(anime)
  })
})

describe('Follow a title (automatic downloads, off by default)', () => {
  // (the same database run again: no follow left by an earlier run)
  beforeAll(async () => { await query(`DELETE FROM follows WHERE source_id IN ('anisama:manga:one-piece', 'movix:tv:243875')`) })
  it('is off until switched on, then only queues what is new', async () => {
    fs.writeFileSync(path.join(DIR, 'count.txt'), '3')
    const id = 'anisama:manga:one-piece'
    expect((await request(app).get('/api/downloads/follows').set(admin).query({ id })).body.data).toBeNull()
    const on = await request(app).put('/api/downloads/follows').set(admin)
      .send({ id, title: 'One Piece', lang: 'VF', enabled: true })
    expect(on.status).toBe(200)
    expect(on.body.data).toEqual(expect.objectContaining({ enabled: true, known: [1, 2, 3], options: { lang: 'VF' } }))
    // Nothing new: nothing queued
    // (this title's jobs only: the other suites add theirs to the same table meanwhile)
    const mine = async () => (await query<{ n: number }>('SELECT COUNT(*)::int AS n FROM downloads WHERE source_id = $1', [id])).rows[0].n
    const before = await mine()
    expect(await checkDueFollows(true)).toBe(0)
    // Two chapters come out on the site
    fs.writeFileSync(path.join(DIR, 'count.txt'), '5')
    expect(await checkDueFollows(true)).toBe(2)
    const { rows } = await query<{ selection: { chapters: number[] }; status: string }>(
      'SELECT selection, status FROM downloads WHERE source_id = $1 ORDER BY created_at DESC LIMIT 1', [id])
    expect(rows[0].selection.chapters).toEqual([4, 5])
    expect(await mine()).toBe(before + 1)
    // Switched off: no more checks
    await request(app).put('/api/downloads/follows').set(admin).send({ id, enabled: false })
    fs.writeFileSync(path.join(DIR, 'count.txt'), '7')
    expect(await checkDueFollows(true)).toBe(0)
  })

  it('does not count announced episodes (movix, not out yet) as known: queued the day they come out', async () => {
    fs.writeFileSync(path.join(DIR, 'aired.txt'), '2')
    const id = 'movix:tv:243875'
    const on = await request(app).put('/api/downloads/follows').set(admin)
      .send({ id, title: 'Série', lang: 'VF', season: '1', enabled: true })
    expect(on.status).toBe(200)
    expect(on.body.data.known).toEqual([1, 2])
    expect(await checkDueFollows(true)).toBe(0)
    fs.writeFileSync(path.join(DIR, 'aired.txt'), '4')
    // Episode 4 is out in VOSTFR only: not for this VF follow yet
    expect(await checkDueFollows(true)).toBe(1)
    const { rows } = await query<{ selection: { episodes: number[] } }>(
      "SELECT selection FROM downloads WHERE source_id = $1 ORDER BY created_at DESC LIMIT 1", [id])
    expect(rows[0].selection.episodes).toEqual([3])
    await request(app).put('/api/downloads/follows').set(admin).send({ id, enabled: false })
  })

  it('anime-sama: a followed title in the latest additions is checked at once, once per new card', async () => {
    forgetLatest()
    const id = 'anisama:manga:one-piece'
    const latest = (cards: object[]) => fs.writeFileSync(path.join(DIR, 'latest.json'), JSON.stringify(cards))
    const checks = () => fs.readFileSync(ARGS_LOG, 'utf8').split('\n').filter((l) => l.includes('"--details"') && l.includes(`"${id}"`)).length
    const other = { kind: 'manga', slug: 'autre', id: 'anisama:manga:autre', path: '/catalogue/autre/scan/vf/', info: 'Chapitre 2' }
    // Nothing followed on anime-sama: the site is not asked
    latest([other])
    const asked = () => fs.readFileSync(ARGS_LOG, 'utf8').split('\n').filter((l) => l.includes('"--latest"')).length
    const before = asked()
    expect(await checkLatest()).toBe(0)
    expect(asked()).toBe(before)
    fs.writeFileSync(path.join(DIR, 'count.txt'), '3')
    await request(app).put('/api/downloads/follows').set(admin).send({ id, title: 'One Piece', lang: 'VF', enabled: true })
    // Other titles only: nothing checked
    const n = checks()
    expect(await checkLatest()).toBe(0)
    expect(checks()).toBe(n)
    // Chapter 4 comes out: its card shows, the title is checked at once and the chapter queued
    fs.writeFileSync(path.join(DIR, 'count.txt'), '4')
    latest([{ kind: 'manga', slug: 'one-piece', id, path: '/catalogue/one-piece/scan/vf/', info: 'Chapitre 4' }, other])
    expect(await checkLatest()).toBe(1)
    const { rows } = await query<{ selection: { chapters: number[] } }>(
      'SELECT selection FROM downloads WHERE source_id = $1 ORDER BY created_at DESC LIMIT 1', [id])
    expect(rows[0].selection.chapters).toEqual([4])
    // Ten minutes later, the same card: not checked again
    expect(await checkLatest()).toBe(0)
    expect(checks()).toBe(n + 1)
    // Chapter 5: a new card
    fs.writeFileSync(path.join(DIR, 'count.txt'), '5')
    latest([{ kind: 'manga', slug: 'one-piece', id, path: '/catalogue/one-piece/scan/vf/', info: 'Chapitre 5' }])
    expect(await checkLatest()).toBe(1)
    await request(app).put('/api/downloads/follows').set(admin).send({ id, enabled: false })
    latest([])
  })

  it('comics-tracker: a followed scantrad series with a new issue online is checked at once', async () => {
    forgetLatest()
    const id = 'comics:manga:absolute_batman_2026~s'
    const latest = (cards: object[]) => fs.writeFileSync(path.join(DIR, 'latest.json'), JSON.stringify(cards))
    const asked = () => fs.readFileSync(ARGS_LOG, 'utf8').split('\n').filter((l) => l.startsWith('["comicstracker"') && l.includes('"--latest"')).length
    fs.writeFileSync(path.join(DIR, 'count.txt'), '3')
    latest([])
    const res = await request(app).put('/api/downloads/follows').set(admin).send({ id, title: 'Absolute Batman (Scantrad)', lang: 'VF', enabled: true })
    expect(res.status).toBe(200)
    const before = asked()
    // Issue 4 is online: its card shows, the series is checked at once and the issue queued
    fs.writeFileSync(path.join(DIR, 'count.txt'), '4')
    latest([{ kind: 'manga', slug: 'absolute_batman_2026', id, path: '/scantrad', info: 'Numéro 4' }])
    expect(await checkLatest()).toBe(1)
    expect(asked()).toBe(before + 1)
    const { rows } = await query<{ source_script: string; selection: { chapters: number[] } }>(
      'SELECT source_script, selection FROM downloads WHERE source_id = $1 ORDER BY created_at DESC LIMIT 1', [id])
    expect(rows[0].source_script).toBe('comics')
    expect(rows[0].selection.chapters).toEqual([4])
    await request(app).put('/api/downloads/follows').set(admin).send({ id, enabled: false })
    latest([])
  })

  it('one follow for everyone: switched on by one account, the others see it on and choose « Me prévenir »', async () => {
    const id = 'anisama:manga:shared-follow'
    await query('DELETE FROM follows WHERE source_id = $1', [id])
    const u = await query<{ id: string }>(
      `INSERT INTO users (username, email, password, role) VALUES ('dl-bob', 'bob@test.io', 'x', 'user')
       ON CONFLICT (username) DO UPDATE SET role = 'user', can_media = TRUE, expires_at = NULL RETURNING id`)
    const bobId = u.rows[0].id
    const bob = { Authorization: `Bearer ${makeToken('user', 'access', bobId)}` }
    fs.writeFileSync(path.join(DIR, 'count.txt'), '3')
    const on = await request(app).put('/api/downloads/follows').set(admin).send({ id, title: 'Partagé', lang: 'VF', enabled: true })
    expect(on.body.data).toMatchObject({ enabled: true, mine: true, alert: true, by: 'dl-admin' })
    // Bob: already on (switched on by dl-admin), not told unless he asks
    let seen = (await request(app).get('/api/downloads/follows').set(bob).query({ id })).body.data
    expect(seen).toMatchObject({ enabled: true, mine: false, alert: false, by: 'dl-admin' })
    // Switching it « on » again changes nothing (not his, what is known stays)
    fs.writeFileSync(path.join(DIR, 'count.txt'), '4')
    seen = (await request(app).put('/api/downloads/follows').set(bob).send({ id, title: 'Partagé', lang: 'VF', enabled: true })).body.data
    expect(seen).toMatchObject({ mine: false, by: 'dl-admin', known: [1, 2, 3] })
    // The owner only: told whatever happens; Bob once he asks
    const follow = seen.id as string
    expect(await recipients({ created_by: adminId, options: { follow } })).toEqual([adminId])
    const alert = await request(app).put('/api/downloads/follows/alert').set(bob).send({ id, on: true })
    expect(alert.status).toBe(200)
    expect(alert.body.data).toMatchObject({ alert: true, mine: false })
    expect((await recipients({ created_by: adminId, options: { follow } })).sort()).toEqual([adminId, bobId].sort())
    // A manual download of the same title: only whoever asked
    expect(await recipients({ created_by: bobId, options: {} })).toEqual([bobId])
    // An account that lost the media is no longer told
    await query('UPDATE users SET can_media = FALSE, can_iptv = TRUE WHERE id = $1', [bobId])
    expect(await recipients({ created_by: adminId, options: { follow } })).toEqual([adminId])
    await query('UPDATE users SET can_media = TRUE WHERE id = $1', [bobId])
    // He changes his mind
    expect((await request(app).put('/api/downloads/follows/alert').set(bob).send({ id, on: false })).body.data.alert).toBe(false)
    expect(await recipients({ created_by: adminId, options: { follow } })).toEqual([adminId])
    // The queued job carries its follow (the notification finds who to tell)
    expect(await checkDueFollows(true)).toBeGreaterThanOrEqual(1)
    const job = (await query<{ options: { follow?: string } }>('SELECT options FROM downloads WHERE source_id = $1 ORDER BY created_at DESC LIMIT 1', [id])).rows[0]
    expect(job.options.follow).toBe(follow)
    // Nothing followed by that id: 404
    expect((await request(app).put('/api/downloads/follows/alert').set(bob).send({ id: 'anisama:manga:personne-2', on: true })).status).toBe(404)
    await request(app).put('/api/downloads/follows').set(admin).send({ id, enabled: false })
    await query('DELETE FROM users WHERE id = $1', [bobId])
  })

  it('finds the source of a library title: from its downloads, else by its name', async () => {
    fs.writeFileSync(path.join(DIR, 'count.txt'), '3')
    const lib = path.join(OUT, 'scans', 'One Piece')
    const m = await query<{ id: string }>(
      `INSERT INTO media_items (type, title, file_path) VALUES ('manga', 'One Piece', $1)
       ON CONFLICT (file_path) DO UPDATE SET title = EXCLUDED.title RETURNING id`, [lib])
    // The test job above wrote its files under OUT/scans, not inside this title's folder: found by name
    let res = await request(app).get(`/api/downloads/follows/media/${m.rows[0].id}`).set(admin)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual(expect.objectContaining({ sourceId: 'anisama:manga:one-piece', lang: 'VF' }))
    // A title the site does not have
    const other = await query<{ id: string }>(
      `INSERT INTO media_items (type, title, file_path) VALUES ('manga', 'Titre Inconnu', $1)
       ON CONFLICT (file_path) DO UPDATE SET title = EXCLUDED.title RETURNING id`, [path.join(OUT, 'scans', 'Titre Inconnu')])
    res = await request(app).get(`/api/downloads/follows/media/${other.rows[0].id}`).set(admin)
    expect(res.status).toBe(404)
    expect(res.body.error).toMatch(/introuvable/)
    // Films cannot be followed
    const film = await query<{ id: string }>(
      `INSERT INTO media_items (type, title, file_path) VALUES ('film', 'Un film', $1)
       ON CONFLICT (file_path) DO UPDATE SET title = EXCLUDED.title RETURNING id`, [path.join(OUT, 'film.mp4')])
    expect((await request(app).get(`/api/downloads/follows/media/${film.rows[0].id}`).set(admin)).status).toBe(422)
  })

  it('refuses films, videos and bad options', async () => {
    expect((await request(app).put('/api/downloads/follows').set(admin).send({ id: 'youtube:dQw4w9WgXcQ', title: 'x', enabled: true })).status).toBe(422)
    expect((await request(app).put('/api/downloads/follows').set(admin).send({ id: 'movix:movie:603', title: 'x', enabled: true })).status).toBe(422)
    expect((await request(app).put('/api/downloads/follows').set(admin).send({ id: 'anisama:anime:x', title: 'x', lang: 'VF', season: '../', enabled: true })).status).toBe(422)
    // « user » accounts follow titles too, with the same checks
    expect((await request(app).put('/api/downloads/follows').set(user).send({ id: 'anisama:manga:x', enabled: true })).status).toBe(422)
  })
})

describe('Signed image proxy', () => {
  let server: http.Server
  let base = ''
  beforeAll(async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><script>alert(1)</script><rect width="4" height="4"/></svg>'
    server = http.createServer((req, res) => {
      if (req.url === '/logo.svg') { res.writeHead(200, { 'Content-Type': 'image/SVG+xml' }); res.end(svg); return }
      if (req.url === '/page.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<script>alert(1)</script>'); return }
      res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  })
  afterAll(() => server.close())

  it('serves only URLs signed by the server', async () => {
    const url = `${base}/poster.png`
    const ok = await request(app).get(signedImage(url)!)
    expect(ok.status).toBe(200)
    expect(ok.headers['content-type']).toBe('image/png')
    const forged = await request(app).get(`/api/images/remote?u=${encodeURIComponent(`${base}/other.png`)}&s=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`)
    expect(forged.status).toBe(404)
  })

  it('never serves an SVG or a page from Nexus\'s origin, whatever the case of its type', async () => {
    const svg = await request(app).get(signedImage(`${base}/logo.svg`)!)
    expect(svg.status).toBe(200)
    expect(svg.headers['content-type']).toBe('image/png')
    expect(svg.headers['content-security-policy']).toMatch(/sandbox/)
    expect(svg.headers['x-content-type-options']).toBe('nosniff')
    expect((await request(app).get(signedImage(`${base}/page.html`)!)).status).toBe(404)
  })
})

describe('Download notification link', () => {
  it('opens the film, the series of an episode or the manga of a chapter in the library', async () => {
    const { urlOf } = await import('../../src/services/downloadNotifications')
    const film = path.join(OUT, 'films', 'Notif (2024)', 'notif.mkv')
    const show = path.join(OUT, 'series', 'Notif Show')
    const manga = path.join(OUT, 'scans', 'Notif Manga')
    const ins = async (type: string, title: string, p: string) => (await query<{ id: string }>(
      `INSERT INTO media_items (type, title, file_path) VALUES ($1, $2, $3)
       ON CONFLICT (file_path) DO UPDATE SET title = EXCLUDED.title RETURNING id`, [type, title, p])).rows[0].id
    const f = await ins('film', 'Notif', film)
    const s = await ins('serie', 'Notif Show', show)
    const m = await ins('manga', 'Notif Manga', manga)
    await query(`INSERT INTO episodes (media_item_id, season, episode_number, file_path) VALUES ($1, 1, 3, $2) ON CONFLICT DO NOTHING`,
      [s, path.join(show, 'Release', 'Notif.Show.S01E03.mkv')])
    const row = (kind: string, files: string[]) => ({ status: 'done', kind, progress: { files } }) as never
    expect(await urlOf(row('film', [film]))).toBe(`/media/${f}`)
    expect(await urlOf(row('serie', [path.join(show, 'Release', 'Notif.Show.S01E03.mkv')]))).toBe(`/media/${s}`)
    expect(await urlOf(row('serie', [path.join(show, 'Other', 'new.mkv')]))).toBe(`/media/${s}`)        // not scanned yet: its folder
    expect(await urlOf(row('manga', [path.join(manga, 'VF', 'Chapitre 1.pdf')]))).toBe(`/media/${m}`)
    expect(await urlOf(row('film', ['/nowhere/x.mkv']))).toBe('/downloads?tab=queue')
    expect(await urlOf({ status: 'failed', kind: 'film', progress: { files: [film] } } as never)).toBe('/downloads?tab=queue')
  })
})

describe('anime-sama catalogue', () => {
  it('reports its size and date, and rebuilds on demand', async () => {
    const res = await request(app).post('/api/downloads/catalogue/refresh').set(admin)
    expect(res.status).toBe(202)
    const info = await waitFor(async () => {
      const r = (await request(app).get('/api/downloads/catalogue').set(admin)).body.data
      return !r.refreshing && r.last ? r : null
    })
    expect(info).toEqual(expect.objectContaining({ count: 3, last: expect.objectContaining({ added: 1, error: null }) }))
    expect(info.updatedAt).toBe('2026-01-02T03:04:05.000Z')   // date of the rebuild, not of the file
    expect((await request(app).post('/api/downloads/catalogue/refresh').set(user)).status).toBe(403)
  })
})

describe('Exact title hint for the library (.nexus.json)', () => {
  it('writes the TMDB id of a movix download next to its files', async () => {
    const { writeHints } = await import('../../src/services/downloads')
    const dest = path.join(OUT, 'series-hint')
    const ep = path.join(dest, 'One_Piece', 'VF', 'Saison_1', 'E01_-_Luffy.mp4')
    fs.mkdirSync(path.dirname(ep), { recursive: true }); fs.writeFileSync(ep, 'x')
    const film = path.join(OUT, 'films-hint', 'VF', 'One_Piece_Film_Red_2022.mp4')
    fs.mkdirSync(path.dirname(film), { recursive: true }); fs.writeFileSync(film, 'x')
    const base = { status: 'done', options: {}, selection: {}, error: null } as const
    await writeHints({ ...base, source_id: 'movix:tv:37854', source_script: 'movix', kind: 'serie', title: 'One Piece',
      dest_path: dest, progress: { files: [ep, '/etc/passwd'] } } as never)
    await writeHints({ ...base, source_id: 'movix:movie:900667', source_script: 'movix', kind: 'film', title: 'Red',
      options: { lang: 'VOSTFR' }, dest_path: path.join(OUT, 'films-hint'), progress: { files: [film] } } as never)
    expect(JSON.parse(fs.readFileSync(path.join(dest, 'One_Piece', '.nexus.json'), 'utf8'))).toEqual(
      expect.objectContaining({ tmdb_id: 37854, media_type: 'tv' }))
    expect(JSON.parse(fs.readFileSync(path.join(OUT, 'films-hint', 'VF', '.One_Piece_Film_Red_2022.mp4.nexus.json'), 'utf8')))
      .toEqual(expect.objectContaining({ tmdb_id: 900667, media_type: 'movie', lang: 'VOSTFR' }))   // the language asked: a film
    expect(fs.existsSync('/etc/.nexus.json')).toBe(false)
  })
})

// Here and not in library-delete.test.ts: this file empties and counts the downloads table,
// so tests that write to it must not run alongside it in another Jest worker
describe('Deleting a title from the library removes its downloads and follow', () => {
  const ROOT = path.join(process.env.MEDIA_ROOT!, 'library-delete-downloads')
  const write = (f: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x') }
  const media = async (type: string, p: string) => (await query<{ id: string }>(
    `INSERT INTO media_items (type, title, file_path) VALUES ($1, 'Titre', $2) RETURNING id`, [type, p])).rows[0].id
  const download = async (sourceId: string, files: string[]) => (await query<{ id: string }>(
    `INSERT INTO downloads (kind, source_script, source_id, title, status, progress)
     VALUES ('serie', 'movix', $1, 'Titre', 'done', $2) RETURNING id`, [sourceId, JSON.stringify({ files })])).rows[0].id
  const there = async (id: string) => (await query('SELECT 1 FROM downloads WHERE id = $1', [id])).rows.length > 0
  afterAll(async () => {
    fs.rmSync(ROOT, { recursive: true, force: true })
    await query(`DELETE FROM media_items WHERE file_path LIKE $1 || '%'`, [ROOT])
    await query(`DELETE FROM follows WHERE source_id LIKE 'movix:tv:9900%'`)
  })

  it('« Supprimer » on the title: its downloads and its follow go, another title\'s stay', async () => {
    const dir = path.join(ROOT, 'Ma Série')
    const ep = path.join(dir, 'VF', 'Saison_1', 'E01.mp4')
    write(ep)
    const id = await media('serie', dir)
    const dl = await download('movix:tv:990001', [ep])
    const other = await download('movix:tv:990002', [path.join(ROOT, 'Autre', 'E01.mp4')])
    await query(`INSERT INTO follows (source_id, source_script, kind, title) VALUES ('movix:tv:990001', 'movix', 'serie', 'Ma Série')`)

    const res = await request(app).delete(`/api/media/${id}`).set(admin)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ files: [dir], downloads: 1, follows: 1 })
    expect(fs.existsSync(dir)).toBe(false)
    expect(await there(dl)).toBe(false)
    expect(await there(other)).toBe(true)
    expect((await query(`SELECT 1 FROM follows WHERE source_id = 'movix:tv:990001'`)).rows).toHaveLength(0)
    await query('DELETE FROM downloads WHERE id = $1', [other])
  })

  it('deleting the folder in the file manager does the same', async () => {
    const dir = path.join(ROOT, 'Mon Anime')
    write(path.join(dir, 'ep01.mp4'))
    const id = await media('anime', dir)
    const dl = await download('movix:tv:990003', [path.join(dir, 'ep01.mp4')])
    expect((await request(app).post('/api/files/delete').set(admin).send({ paths: [dir] })).status).toBe(200)
    expect((await query('SELECT 1 FROM media_items WHERE id = $1', [id])).rows).toHaveLength(0)
    expect(await there(dl)).toBe(false)
  })
})

describe('A job of several episodes / chapters', () => {
  it('each finished one shows up in the library without waiting for the rest; also when stopped halfway', async () => {
    process.env.DOWNLOADS_RESCAN_DELAY_MS = '300'
    const scans: number[] = []
    // Scans are instant here: on CI, earlier tests' real scans look titles up online and can
    // still be running, and a scan waits for the one in progress
    const spy = jest.spyOn(MediaScanner, 'scanManga').mockImplementation(async () => { scans.push(Date.now()); return 0 })
    const others = (['scanFilms', 'scanSeries', 'scanAnimes', 'scanYoutube'] as const)
      .map((m) => jest.spyOn(MediaScanner, m).mockResolvedValue(0))
    await startDownloadWorker()          // stopped by the restart test above (after the mocks: jobs queued meanwhile rescan too)
    await waitFor(async () => !MediaScanner.isRunning(), 90_000)
    const dump = async (err: Error) => {
      // What the queue was doing (seen only when it fails, e.g. on CI)
      const { rows } = await query(`SELECT source_id, status, progress->>'items_done' AS done, error, created_at, started_at FROM downloads ORDER BY created_at`)
      const live = [..._test.running.values()].map((r) => ({ progress: r.progress, pid: r.handle.child?.pid, exit: r.handle.child?.exitCode }))
      console.log('queue', JSON.stringify({ scanning: MediaScanner.isRunning(), running: [..._test.running.keys()], live, args: fs.readFileSync(ARGS_LOG, 'utf8').trim().split('\n').slice(-3), rows: rows.slice(-2) }, null, 1))
      throw err
    }
    try {
      // The fake script finishes chapter 1, then stays busy (60 s) until it is cancelled
      const res = await request(app).post('/api/downloads').set(admin)
        .send({ id: 'anisama:manga:progressive-stop', title: 'Progressif', lang: 'vf', chapters: [1, 2] })
      expect(res.status).toBe(201)
      const id = res.body.data.id
      await waitFor(async () => {
        const { rows } = await query<{ progress: { items_done?: number } }>('SELECT progress FROM downloads WHERE id = $1', [id])
        return (rows[0]?.progress?.items_done ?? 0) >= 1
      }, 25_000).catch(dump)
      // Chapter 1 is done, the job still runs: the library is rescanned without waiting for the end
      await waitFor(async () => scans.length > 0, 25_000).catch(dump)
      expect(await statusOf(id)).toBe('running')

      // Cancelled halfway: one more rescan, so chapter 1 stays readable
      process.env.DOWNLOADS_RESCAN_DELAY_MS = '600000'   // only the rescan made on cancel can count now
      const before = scans.length
      expect((await request(app).post(`/api/downloads/${id}/cancel`).set(admin)).status).toBe(200)
      await waitFor(async () => (await statusOf(id)) === 'cancelled', 25_000)
      await waitFor(async () => scans.length > before, 25_000)
    } finally {
      spy.mockRestore()
      for (const o of others) o.mockRestore()
      delete process.env.DOWNLOADS_RESCAN_DELAY_MS
    }
  }, 240_000)
})

import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

/**
 * scripts/deploy.sh and auto-deploy.sh, run for real on a made-up server: a Git repository and its
 * copy « on the server », with fake npm / pm2 / curl… first in the PATH. A version is a commit whose
 * `version` file says how it behaves (« ok », « no-build », « no-page », « no-install », « no-migration », « crash »).
 */
const SCRIPTS = path.resolve(__dirname, '../../../scripts')
let dir: string, origin: string, server: string

const FAKES: Record<string, string> = {
  npm: `v=$(cat version)
case "$*" in
  ci*) rm -rf node_modules; mkdir -p node_modules/lib; echo "$v" > node_modules/lib/version; [ "$v" != no-install ] ;;
  *build*backend*) echo "$v" > backend/dist/index.js
    [ "$v" != no-build ] || exit 2
    printf '{\\n  "commit": "%s"\\n}' "$(git rev-parse --short=12 HEAD)" > backend/dist/build-info.json ;;
  *build*frontend*) rm -rf frontend/dist; mkdir -p frontend/dist; echo "$v" > frontend/dist/index.html ;;
  *build*app-tv/web*) rm -rf app-tv/web/dist; mkdir -p app-tv/web/dist; echo "$v" > app-tv/web/dist/index.html; [ "$v" != no-page ] ;;
esac`,
  pm2: `echo "pm2 $*" >> "$FAKE/calls"
case "$1" in
  delete) rm -f "$FAKE/running" ;;
  start) [ "$(cat backend/dist/index.js)" = crash ] || cp backend/dist/build-info.json "$FAKE/running" ;;
esac`,
  curl: `case "$*" in *api/health*) [ -e "$FAKE/running" ] && tr -d ' \\n' < "$FAKE/running" ;; *) exit 22 ;; esac`,
  sudo: 'exit 1',
  ...Object.fromEntries(['getent', 'fuser', 'python3', 'sleep', 'ffmpeg', 'ffprobe', 'pdftoppm', 'aria2c', 'Xvfb', 'logger', 'ss'].map((c) => [c, 'exit 0'])),
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString().trim()
const read = (f: string) => fs.readFileSync(path.join(server, f), 'utf8').trim()

/** A new version on GitHub; `extra` also changes deploy.sh, which then runs its new self */
function publish(version: string, extra = false) {
  fs.writeFileSync(path.join(origin, 'version'), `${version}\n`)
  fs.appendFileSync(path.join(origin, 'history'), `${version}\n`)
  if (extra) fs.appendFileSync(path.join(origin, 'scripts/deploy.sh'), '\n# changed\n')
  git(origin, 'add', '-A')
  git(origin, 'commit', '-qm', version)
  return git(origin, 'rev-parse', 'HEAD')
}

function run(script: string, ...args: string[]) {
  const env = {
    PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, HOME: dir, FAKE: dir, NEXUS_DIR: server,
    HEALTH_TRIES: '2', HEALTH_SETTLE: '0', REQUIRE_CI: '0', GIT_CONFIG_GLOBAL: '/dev/null',
  }
  const r = spawnSync('bash', [path.join(server, 'scripts', script), ...args], { cwd: server, env, encoding: 'utf8' })
  return { code: r.status, out: r.stdout + r.stderr }
}
const starts = () => fs.readFileSync(path.join(dir, 'calls'), 'utf8').split('\n').filter((l) => l.startsWith('pm2 start')).length
const running = () => fs.existsSync(path.join(dir, 'running')) && JSON.parse(fs.readFileSync(path.join(dir, 'running'), 'utf8')).commit

/** The whole version `sha` (whose behaviour is `v`) is in place, and it is the one running */
function expectInPlace(sha: string, v = 'ok') {
  expect(git(server, 'rev-parse', 'HEAD')).toBe(sha)
  expect(git(server, 'status', '--short')).toBe('')
  expect(['backend/dist/index.js', 'frontend/dist/index.html', 'app-tv/web/dist/index.html', 'node_modules/lib/version'].map(read)).toEqual([v, v, v, v])
  expect(running()).toBe(sha.slice(0, 12))
  expect(fs.existsSync(path.join(server, '.previous'))).toBe(false)
}

let first: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-deploy-'))
  origin = path.join(dir, 'origin'); server = path.join(dir, 'server')
  fs.mkdirSync(path.join(dir, 'bin'))
  for (const [name, body] of Object.entries(FAKES)) fs.writeFileSync(path.join(dir, 'bin', name), `#!/bin/bash\n${body}\n`, { mode: 0o755 })
  fs.mkdirSync(path.join(origin, 'scripts'), { recursive: true })
  for (const f of ['deploy.sh', 'auto-deploy.sh', 'github-auth.sh', 'logrotate.conf']) fs.copyFileSync(path.join(SCRIPTS, f), path.join(origin, 'scripts', f))
  fs.writeFileSync(path.join(origin, 'scripts/migrate-db.sh'), '[ "$(cat version)" != no-migration ]\n')
  fs.writeFileSync(path.join(origin, 'package-lock.json'), '{}\n')
  fs.writeFileSync(path.join(origin, '.gitignore'), 'node_modules/\ndist/\nlogs/\n.previous/\nscripts/create-admin.sh\nscripts/delete-account.sh\n')
  git(dir, 'init', '-q', '-b', 'main', 'origin')
  first = publish('ok')
  git(dir, 'clone', '-q', origin, server)
  for (const f of ['create-admin.sh', 'delete-account.sh']) fs.writeFileSync(path.join(server, 'scripts', f), '')
  fs.mkdirSync(path.join(server, 'backend/dist'), { recursive: true })
  const r = run('deploy.sh')
  if (r.code !== 0) throw new Error(r.out)
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('deploy.sh', () => {
  it('installs a new version, and leaves nothing aside', () => {
    const next = publish('ok')
    expect(run('deploy.sh')).toMatchObject({ code: 0 })
    expectInPlace(next)
  })

  it.each(['no-install', 'no-build', 'no-page', 'no-migration'])('%s: everything is as before, Nexus not even restarted', (v) => {
    publish(v)
    const before = starts()
    const r = run('deploy.sh')
    expect(r.code).toBe(1)
    expect(r.out).toContain('reste sur la version en place')
    expectInPlace(first)
    expect(starts()).toBe(before)
  })

  it.each([false, true])('a version that does not answer: the previous one runs again (deploy.sh changed too: %s)', (changed) => {
    publish('crash', changed)
    const r = run('deploy.sh')
    expect(r.code).toBe(3)
    expect(r.out).toContain('tourne de nouveau')
    expectInPlace(first)
  })

  it('after a « git pull » by hand too, and never dropping commits GitHub does not have', () => {
    publish('crash')
    git(server, 'pull', '-q')
    expect(run('deploy.sh').code).toBe(3)
    expectInPlace(first)

    git(server, 'pull', '-q')
    fs.writeFileSync(path.join(server, 'mine'), 'x')
    git(server, 'add', 'mine'); git(server, 'commit', '-qm', 'mine')
    const mine = git(server, 'rev-parse', 'HEAD')
    expect(run('deploy.sh').code).toBe(3)
    expect(git(server, 'rev-parse', 'HEAD')).toBe(mine)
    expect(running()).toBe(first.slice(0, 12))
  })

  it('an update cut short: the version that worked is still the one gone back to', () => {
    const cut = publish('crash')
    git(server, 'pull', '-q')
    fs.mkdirSync(path.join(server, '.previous/backend'), { recursive: true })
    fs.mkdirSync(path.join(server, '.previous/frontend'))
    fs.mkdirSync(path.join(server, '.previous/app-tv/web'), { recursive: true })
    for (const d of ['node_modules', 'backend/dist', 'frontend/dist', 'app-tv/web/dist']) fs.renameSync(path.join(server, d), path.join(server, '.previous', d))
    fs.writeFileSync(path.join(server, '.previous/complete'), '')
    fs.mkdirSync(path.join(server, 'backend/dist'))
    fs.writeFileSync(path.join(server, 'backend/dist/build-info.json'), `{"commit": "${cut.slice(0, 12)}"}`)
    expect(run('deploy.sh').code).toBe(3)
    expectInPlace(first)
  })
})

const notices = () => (fs.existsSync(path.join(server, 'logs/.deploy-notices')) ? read('logs/.deploy-notices').split('\n').map((l) => l.split('\t')) : [])

describe('files changed on the server', () => {
  const put = (f: string, text: string) => fs.writeFileSync(path.join(server, f), text)

  it('never hold an update back: copied, replaced by GitHub’s, told', () => {
    fs.writeFileSync(path.join(origin, 'brought'), 'GitHub\n')
    fs.writeFileSync(path.join(origin, 'my file.py'), 'GitHub\n')
    const next = publish('ok')
    put('history', 'mine\n')                                   // changed
    put('my file.py', 'mine too\n')                            // made here, the update brings it
    put('added', 'staged\n'); git(server, 'add', 'added')      // staged
    fs.rmSync(path.join(server, 'scripts/logrotate.conf'))     // deleted
    put('notes.txt', 'not Git’s business\n')
    expect(run('auto-deploy.sh', 'run').out).toContain('deployed')
    expect(read('notes.txt')).toBe('not Git’s business')
    fs.rmSync(path.join(server, 'notes.txt'))
    expectInPlace(next)
    expect([read('history'), read('my file.py'), read('brought')]).toEqual(['ok\nok', 'GitHub', 'GitHub'])
    const [[what, kept, files], ...more] = notices()
    expect([what, more]).toEqual(['kept', []])
    expect(files.split(',').sort()).toEqual(['added', 'history', 'my file.py', 'scripts/logrotate.conf'])
    expect([read(`${kept}/history`), read(`${kept}/my file.py`), read(`${kept}/added`)]).toEqual(['mine', 'mine too', 'staged'])
  })

  it('no Internet: the file stays as it is', () => {
    publish('ok')
    put('history', 'mine\n')
    fs.renameSync(origin, `${origin}-gone`)
    expect(run('deploy.sh').code).toBe(1)
    expect(read('history')).toBe('mine')
    expect(notices()).toEqual([])
  })

  it('a version that does not start: the previous one runs, the copy is there', () => {
    publish('crash')
    put('history', 'mine\n')
    run('auto-deploy.sh', 'run')
    expectInPlace(first)
    expect(notices().map((n) => n[0])).toEqual(['kept', 'crash'])
    expect(read(`${notices()[0][1]}/history`)).toBe('mine')
  })
})

describe('auto-deploy.sh', () => {
  it('a version that does not start is tried once, the next one is deployed', () => {
    publish('crash')
    const before = starts()
    expect(run('auto-deploy.sh', 'run').out).toContain('back to the previous version')
    expect(starts()).toBe(before + 2)
    run('auto-deploy.sh', 'run')
    expect(starts()).toBe(before + 2)
    expectInPlace(first)

    const fixed = publish('ok')
    run('auto-deploy.sh', 'run')
    expectInPlace(fixed)
  })

  it('a step that failed (no Internet…) is tried again, three times', () => {
    publish('no-install')
    const out = [1, 2, 3, 4].map(() => run('auto-deploy.sh', 'run').out)
    expect(out.slice(0, 3).every((o, i) => o.includes(`attempt ${i + 1}/3`))).toBe(true)
    expect(out[3]).toContain('failed 3 times')
    expect(notices().map((n) => n[0])).toEqual(['failed'])     // told once
    expectInPlace(first)
  })
})

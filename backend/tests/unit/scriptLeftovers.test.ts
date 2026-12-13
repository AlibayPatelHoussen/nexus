/**
 * A download script whose child outlives it (ffmpeg waiting on a silent host, deaf to SIGTERM):
 * the job must still end, and the child must be stopped. On the owner's server an ffmpeg stayed
 * 4 h after its script, holding the script's output: the download stayed « en cours ».
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { runScript } from '../../src/services/downloadScripts'

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-leftover-'))

const FAKE = `
import json, os, signal, subprocess, sys, time
# Like nexus_cli before this fix: a stop ends the script cleanly (exit code 143, not « killed by SIGTERM »)
signal.signal(signal.SIGTERM, lambda *a: os._exit(143))
mode = sys.argv[sys.argv.index('--download') + 1]
pidfile = os.path.join(${JSON.stringify(DIR)}, mode + '.pid')
# Like ffmpeg waiting on a silent host: deaf to SIGTERM, and it keeps the script's stderr
p = subprocess.Popen(['sh', '-c', 'trap "" TERM; echo $$ > ' + pidfile + '; exec sleep 120'], stderr=sys.stderr)
while not (os.path.exists(pidfile) and open(pidfile).read().strip()):
    time.sleep(0.05)
print(json.dumps({'type': 'item_start', 'name': 'Film', 'index': 1, 'total': 1}), flush=True)
if mode == 'ends':
    sys.exit(0)          # the script ends, its child stays
p.wait()
`

function alive(pid: number) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z'
  } catch {
    return false
  }
}

/** A process killed lets go of its pipes (the job ends) a moment before it is gone from /proc */
async function gone(pid: number, ms = 3000) {
  const end = Date.now() + ms
  while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 50))
  return !alive(pid)
}

const pidOf = (mode: string) => Number(fs.readFileSync(path.join(DIR, `${mode}.pid`), 'utf8'))

async function within<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), ms) })
  try {
    return await Promise.race([p, late])
  } finally {
    clearTimeout(timer)
  }
}

const describeLinux = fs.existsSync('/proc') ? describe : describe.skip

describeLinux('download scripts: what they leave behind', () => {
  const leftovers: number[] = []
  beforeAll(() => {
    process.env.DOWNLOADERS_DIR = DIR
    fs.writeFileSync(path.join(DIR, 'films.py'), FAKE)
  })
  afterAll(() => {
    delete process.env.DOWNLOADERS_DIR
    for (const pid of leftovers) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
    fs.rmSync(DIR, { recursive: true, force: true })
  })

  it('a script that ends ends its job, even when its child still holds the output; the child is stopped', async () => {
    const events: string[] = []
    const h = runScript('films', ['--download', 'ends'], (e) => events.push(e.type))
    const res = await within(h.done, 12000)
    leftovers.push(pidOf('ends'))
    expect(res).not.toBe('timeout')
    expect(res !== 'timeout' && res.code).toBe(0)
    expect(events).toEqual(['item_start'])
    expect(await gone(pidOf('ends'))).toBe(true)
  }, 20000)

  it('a pause / cancel stops a child deaf to SIGTERM, and the job ends', async () => {
    const events: string[] = []
    const h = runScript('films', ['--download', 'paused'], (e) => events.push(e.type))
    while (!events.length) await new Promise((r) => setTimeout(r, 50))
    leftovers.push(pidOf('paused'))
    h.kill()
    const res = await within(h.done, 12000)
    expect(res).not.toBe('timeout')
    expect(await gone(pidOf('paused'))).toBe(true)
  }, 20000)
})

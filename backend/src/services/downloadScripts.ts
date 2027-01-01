import { spawn, type ChildProcess } from 'child_process'
import path from 'path'
import readline from 'readline'
import { ValidationError } from '../utils/errors'
import { logger } from '../utils/logger'
import { iptvProxyEnv } from './iptvVpn'

/**
 * Runs the download scripts of downloaders/ in their --json mode.
 *
 * Security: arguments always go to spawn() as an array (never through a
 * shell), and every value is validated first (ids, languages, seasons,
 * episode / chapter lists). The scripts get a minimal environment: only the
 * variables they need, never Nexus' secrets.
 */

export type Source = 'anisama' | 'comics' | 'films' | 'movix' | 'oxtorrent' | 'scanmanga' | 'torrent911' | 'youtube'
export type Kind = 'anime' | 'manga' | 'film' | 'serie' | 'youtube'
export const SOURCES: Source[] = ['anisama', 'scanmanga', 'comics', 'movix', 'films', 'oxtorrent', 'torrent911', 'youtube']

/** Torrent sites (oxtorrent.py and its engine's other site, torrent911.py): one torrent = one job, versions, « Remplacer » */
export const TORRENT_SOURCES: readonly Source[] = ['oxtorrent', 'torrent911']
export const isTorrent = (source: string): boolean => (TORRENT_SOURCES as readonly string[]).includes(source)

export const scriptsDir = () => process.env.DOWNLOADERS_DIR || path.resolve(__dirname, '../../../downloaders')
const python = () => process.env.PYTHON_BIN || 'python3'

/** The download sources, and the IPTV module (catalogue, stream checks, guide) */
export type ScriptName = Source | 'iptv'
const SCRIPT_FILE: Record<ScriptName, string> = {
  anisama: 'anisama.py', comics: 'comicstracker.py', films: 'films.py', movix: 'movix.py', oxtorrent: 'oxtorrent.py', scanmanga: 'scanmanga.py', torrent911: 'torrent911.py',
  youtube: 'youtube.py',
  iptv: 'iptv_cli.py',
}

/** Id formats produced by the scripts, and the kinds they can have. */
const ID_RULES: { source: Source; re: RegExp; kind: (m: RegExpMatchArray) => Kind }[] = [
  // manga:slug~scan_one_shot = other scans of the same page (one-shot, spin-off…)
  { source: 'anisama', re: /^anisama:(anime|manga):[a-z0-9][a-z0-9-]{0,150}(~scan[a-z0-9_-]{1,80})?$/, kind: (m) => m[1] as Kind },
  // comics-tracker.net: a series' albums (~t, or ~v: « Vol. N »), its numbered issues (~n), a scantrad series (~s), or one album alone
  { source: 'comics', re: /^comics:manga:[a-z0-9][a-z0-9_.-]{0,150}(~[tvns])?$/, kind: () => 'manga' },
  // www.scan-manga.com's page /11446/Warning-Beware-of-the-Dog.html: scanmanga:manga:11446~Warning-Beware-of-the-Dog
  { source: 'scanmanga', re: /^scanmanga:manga:\d{1,8}(-\d{1,8})?~[A-Za-z0-9][A-Za-z0-9_.-]{0,200}$/, kind: () => 'manga' },
  { source: 'movix', re: /^movix:(tv|movie):\d{1,10}$/, kind: (m) => (m[1] === 'tv' ? 'serie' : 'film') },
  { source: 'films', re: /^films:[A-Za-z0-9_-]{4,2000}$/, kind: () => 'film' },
  { source: 'youtube', re: /^youtube:[A-Za-z0-9_-]{11}$/, kind: () => 'youtube' },
  // oxtorrent:<kind>:<id of the site's detail page> — one torrent = one job (no episode choice);
  // oxtorrent.co's pages need their name too: oxtorrent:film:130579-avatar-fire-and-ash-2025-multi-2160p
  { source: 'oxtorrent', re: /^oxtorrent:(film|serie|anime):\d{1,10}(-[A-Za-z0-9_%-]{1,400})?$/, kind: (m) => m[1] as Kind },
  // Torrent911: same pages as oxtorrent.co, torrent911:film:84438-dune-truefrench-webrip-1080p-2021
  { source: 'torrent911', re: /^torrent911:(film|serie|anime):\d{1,10}-[A-Za-z0-9_%-]{1,400}$/, kind: (m) => m[1] as Kind },
]

export function parseSourceId(id: unknown): { source: Source; kind: Kind } {
  if (typeof id === 'string') {
    for (const rule of ID_RULES) {
      const m = id.match(rule.re)
      if (m) return { source: rule.source, kind: rule.kind(m) }
    }
  }
  throw new ValidationError('Identifiant de média invalide')
}

/** Where each kind is saved (configurable, same variables as the library). */
export function destFor(kind: Kind): string {
  switch (kind) {
    case 'anime': return process.env.ANIMES_PATH || '/media/animes'
    case 'manga': return process.env.MANGA_PATH || '/media/scans'
    case 'film': return process.env.FILMS_PATH || '/media/films'
    case 'serie': return process.env.SERIES_PATH || '/media/series'
    case 'youtube': return process.env.YOUTUBE_PATH || '/media/youtube'
  }
}

export const LANG_RE = /^[A-Z0-9]{2,8}$/

/** anime-sama scan editions: « VFNB » = VF, black & white; « VFCO » = VF, colour */
const EDITIONS: Record<string, string> = { NB: 'noir et blanc', CO: 'couleur' }

/** « VFNB » → « VF noir et blanc »; other codes as they are. */
export function langLabel(code: string): string {
  const m = /^([A-Z0-9]{2,6}?)(NB|CO)$/.exec(code)
  return m ? `${m[1]} ${EDITIONS[m[2]]}` : code
}
export const SEASON_RE = /^((saison\d{1,3}|kai\d{0,2}|film\d{0,2}|oav\d{0,2})(hs)?|saison\d{1,3}-\d{1,3}|speciaux|specials?|\d{1,3})$/

/** A list of episode / chapter numbers -> compact text for the script ("1-3,7"). */
export function selectionArg(list: unknown): string | null {
  if (list == null) return null
  if (!Array.isArray(list) || list.length === 0 || list.length > 5000) throw new ValidationError('Sélection invalide')
  const nums = [...new Set(list.map((v) => Number(v)))]
  if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 100000 || Math.round(n * 10) !== n * 10)) {
    throw new ValidationError('Sélection invalide')
  }
  nums.sort((a, b) => a - b)
  const parts: string[] = []
  for (let i = 0; i < nums.length; i++) {
    let j = i
    while (Number.isInteger(nums[j]) && nums[j + 1] === nums[j] + 1) j++
    parts.push(j > i ? `${nums[i]}-${nums[j]}` : String(nums[i]))
    i = j
  }
  return parts.join(',')
}

/** Variables the scripts may see (no DB password, no JWT secret…). The IPTV's go through its VPN. */
function scriptEnv(source?: ScriptName): NodeJS.ProcessEnv {
  const keep = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'USER', 'TMDB_API_KEY', 'PLAYWRIGHT_BROWSERS_PATH', 'OXTORRENT_URL', 'TORRENT911_URL', 'COMICSTRACKER_URL', 'SCANMANGA_CHROME', 'SCANMANGA_WAIT',
    'IPTV_API_BASE', 'IPTV_PLAYLIST_URL', 'IPTV_LISTS_URL', 'IPTV_FREETV_URL', 'IPTV_YTDLP', 'IPTV_DATA_DIR', 'IPTV_ALLOW_PRIVATE',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy']
  const env: NodeJS.ProcessEnv = { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' }
  for (const k of keep) if (process.env[k]) env[k] = process.env[k]
  if (source === 'iptv') Object.assign(env, iptvProxyEnv())
  return env
}

export interface ScriptEvent { type: string; [key: string]: unknown }

export interface RunHandle {
  child: ChildProcess
  /** Resolves when the script exits */
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null; log: string[] }>
  /** Stops the script and everything it started (ffmpeg, browser) */
  kill: () => void
}

// Scripts run detached (own process group), so they outlive the backend unless stopped:
// after a restart / deployment the old download went on while the queue started it again,
// both working on the same files. Stop them when the backend exits (the scripts also stop
// by themselves when the backend is gone: nexus_cli watches its parent).
const live = new Set<ChildProcess>()
process.on('exit', () => {
  for (const child of live) {
    try { if (child.pid) process.kill(-child.pid, 'SIGTERM') } catch { /* gone */ }
  }
})

/** How long what a script started may keep its output once the script has ended */
const LEFTOVER_GRACE_MS = 2000

// Called each time a script ends (the films site's state, for instance)
const endListeners = new Map<ScriptName, Array<() => void>>()
export function onScriptEnd(source: ScriptName, fn: () => void) {
  endListeners.set(source, [...(endListeners.get(source) ?? []), fn])
}

// Called when a script says its site wants a person (« check » on its error: scan-manga's Cloudflare box)
const checkListeners: Array<() => void> = []
export function onCheckNeeded(fn: () => void) { checkListeners.push(fn) }

/** Starts a script with --json and calls onEvent for each JSON line. `input`: it reads its stdin (scanmanga --verify). */
export function runScript(source: ScriptName, args: string[], onEvent: (e: ScriptEvent) => void, timeoutMs = 0, { input = false } = {}): RunHandle {
  const file = path.join(scriptsDir(), SCRIPT_FILE[source])
  const child = spawn(python(), [file, '--json', ...args], {
    cwd: scriptsDir(),
    env: scriptEnv(source),
    stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    detached: true,   // own process group: kill() also stops ffmpeg / chromium
  })
  live.add(child)
  child.stdin?.on('error', () => { /* it ended while being written to */ })
  const log: string[] = []
  const keepLog = (line: string) => { log.push(line); if (log.length > 200) log.shift() }

  readline.createInterface({ input: child.stdout! }).on('line', (line) => {
    if (!line.trim()) return
    try {
      const ev = JSON.parse(line) as ScriptEvent
      if (!ev || typeof ev.type !== 'string') return
      onEvent(ev)
      if (ev.type === 'error' && ev.check === true && !input) for (const fn of checkListeners) fn()
    } catch {
      keepLog(line)
    }
  })
  // eslint-disable-next-line no-control-regex
  readline.createInterface({ input: child.stderr! }).on('line', (line) => keepLog(line.replace(/\x1b\[[0-9;]*m/g, '')))

  let killed = false
  let closed = false
  const group = (sig: NodeJS.Signals) => {
    try { if (child.pid) process.kill(-child.pid, sig) } catch { try { child.kill(sig) } catch { /* gone */ } }
  }
  const kill = () => {
    if (killed || closed) return
    killed = true
    group('SIGTERM')
    // Then whatever is left: the script, or what it started (ffmpeg waiting on a silent host ends
    // on SIGTERM only at its next packet)
    setTimeout(() => { if (!closed) group('SIGKILL') }, 5000).unref()
  }
  // The script ended, but something it started still holds its output: « close » never came, the
  // job stayed « en cours » for hours and kept its place in the queue. Stop the rest of its group,
  // then stop waiting for that output.
  child.on('exit', () => {
    setTimeout(() => {
      if (closed) return
      keepLog('processes left after the script: stopped')
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ }
      setTimeout(() => { if (!closed) { child.stdout?.destroy(); child.stderr?.destroy() } }, 3000).unref()
    }, LEFTOVER_GRACE_MS).unref()
  })
  const timer = timeoutMs > 0 ? setTimeout(() => { keepLog(`timeout after ${timeoutMs} ms`); kill() }, timeoutMs) : null

  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; log: string[] }>((resolve) => {
    child.on('error', (err) => {
      live.delete(child)
      keepLog(`spawn error: ${err.message}`)
      logger.error(`Download script ${source} could not start: ${err.message}`)
    })
    child.on('close', (code, signal) => {
      closed = true
      live.delete(child)
      if (timer) clearTimeout(timer)
      resolve({ code, signal, log })
      for (const fn of endListeners.get(source) ?? []) {
        try { fn() } catch (err) { logger.warn(`After ${source}: ${(err as Error).message}`) }
      }
    })
  })
  return { child, done, kill }
}

/** Runs a short script call (search / details) and collects its events. */
export async function collect(source: ScriptName, args: string[], timeoutMs: number, onEvent?: (e: ScriptEvent) => void) {
  const events: ScriptEvent[] = []
  const h = runScript(source, args, (e) => { events.push(e); onEvent?.(e) }, timeoutMs)
  const res = await h.done
  return { events, ...res }
}

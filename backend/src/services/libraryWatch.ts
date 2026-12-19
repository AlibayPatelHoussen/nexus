import { watch, type FSWatcher } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import { logger } from '../utils/logger'
import { quickScan, type LibraryType } from './libraryScan'
import { MediaScanner } from './scanner'

/**
 * Keeps the libraries up to date by themselves: files copied, moved or deleted by hand in a media
 * folder (Fichiers, SFTP, a disk…) show in Nexus without « Analyser » nor opening the page.
 *
 * Each library's folder is watched to a few levels (Films/Titre/, Scans/Titre/Chapitre/, Animes/Titre/VF/Saison 1/),
 * one inotify watch per folder, new folders watched as they appear. Once the folder has been quiet for a
 * while (a copy still going on keeps writing, so keeps postponing; at most MAX_WAIT_MS after the first
 * change), the library gets the same quick scan as a page opened: titles whose files are gone are
 * forgotten, new ones looked up. Hidden files (.nexus.json…) and files being downloaded (.part…) are
 * not changes. A library folder that is empty or gone (a disk not mounted) is never scanned from here:
 * its titles would all be forgotten.
 */

const ROOTS: Record<LibraryType, () => string> = {
  films: () => process.env.FILMS_PATH || '/media/films',
  series: () => process.env.SERIES_PATH || '/media/series',
  animes: () => process.env.ANIMES_PATH || '/media/animes',
  manga: () => process.env.MANGA_PATH || '/media/scans',
  youtube: () => process.env.YOUTUBE_PATH || '/media/youtube',
}

/** Folder levels watched below a library's folder (Animes/Titre/VF/Saison 1/ = 3). */
const DEPTH = 3
const QUIET_MS = () => Number(process.env.LIBRARY_WATCH_QUIET_MS) || 60_000
const MAX_WAIT_MS = () => Number(process.env.LIBRARY_WATCH_MAX_MS) || 10 * 60_000
/** A library folder missing at start (disk not mounted yet) is looked for again this often. */
const RETRY_MS = 10 * 60_000

const PARTIAL = /\.(part|tmp|temp|aria2|ytdl|crdownload|download|!qb|partial)$|\.part-frag\d+$|^~\$/i

/** Whether a name changed in a library folder can change the library. */
export function isChange(name: string): boolean {
  return !!name && !name.startsWith('.') && !PARTIAL.test(name)
}

class LibraryTree {
  private watchers = new Map<string, FSWatcher>()
  private full = false

  constructor(readonly type: LibraryType, readonly root: string, private changed: () => void) {}

  get size() { return this.watchers.size }

  async add(dir: string, depth: number): Promise<void> {
    if (this.watchers.has(dir) || this.full) return
    let w: FSWatcher
    try {
      w = watch(dir, { persistent: false }, (_event, name) => this.event(dir, depth, name?.toString()))
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOSPC' || code === 'EMFILE') {
        this.full = true
        logger.warn(`Library watch (${this.type}): the system's limit of watched folders is reached at ${this.watchers.size} ` +
          '(raise fs.inotify.max_user_watches); the rest is seen when its page opens')
      }
      return
    }
    w.on('error', () => this.drop(dir))
    this.watchers.set(dir, w)
    if (depth >= DEPTH) return
    for (const sub of await subfolders(dir)) await this.add(sub, depth + 1)
  }

  private event(dir: string, depth: number, name: string | undefined) {
    // Without a name (the folder itself changed), something did happen in it
    if (name !== undefined && !isChange(name)) return
    this.changed()
    if (!name || depth >= DEPTH) return
    // A folder appeared (watch it and what it holds) or went away (forget its watches)
    const full = path.join(dir, name)
    fs.stat(full)
      .then((s) => (s.isDirectory() ? this.add(full, depth + 1) : undefined))
      .catch(() => this.drop(full))
  }

  /** Stops watching `dir` and every folder under it. */
  drop(dir: string) {
    for (const [d, w] of this.watchers) {
      if (d === dir || d.startsWith(dir + path.sep)) { w.close(); this.watchers.delete(d) }
    }
  }

  close() {
    for (const w of this.watchers.values()) w.close()
    this.watchers.clear()
  }
}

async function subfolders(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  const out: string[] = []
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const full = path.join(dir, e.name)
    if (e.isDirectory() || (e.isSymbolicLink() && (await fs.stat(full).catch(() => null))?.isDirectory())) out.push(full)
  }
  return out
}

const trees = new Map<LibraryType, LibraryTree>()
const pending = new Map<LibraryType, { timer: NodeJS.Timeout; first: number }>()
let retryTimer: NodeJS.Timeout | null = null

function changed(type: LibraryType) {
  const now = Date.now()
  const p = pending.get(type)
  if (p) clearTimeout(p.timer)
  const first = p?.first ?? now
  const wait = Math.max(0, Math.min(QUIET_MS(), first + MAX_WAIT_MS() - now))
  pending.set(type, { first, timer: setTimeout(() => void scanNow(type), wait).unref() })
}

async function scanNow(type: LibraryType) {
  pending.delete(type)
  // Another scan (a download's, « Analyser »…) is running: once it is over
  if (MediaScanner.isRunning()) { changed(type); return }
  const root = ROOTS[type]()
  const entries = await fs.readdir(root).catch(() => null)
  if (!entries?.some((n) => !n.startsWith('.'))) {
    logger.warn(`Library watch (${type}): ${root} is empty or unreachable, not scanned`)
    return
  }
  try {
    const n = await quickScan(type)
    logger.info(`Library watch (${type}): folder changed, ${n} title(s) scanned`)
  } catch (err) {
    // A scan started in between: try again after it
    if (MediaScanner.isRunning()) changed(type)
    else logger.warn(`Library watch (${type}): ${(err as Error).message}`)
  }
}

async function watchLibraries(types: LibraryType[]) {
  let missing = false
  for (const type of types) {
    if (trees.has(type)) continue
    const root = path.resolve(ROOTS[type]())
    // Two libraries in one folder would scan each other's files
    if ([...trees.values()].some((t) => t.root === root)) continue
    if (!(await fs.stat(root).catch(() => null))?.isDirectory()) { missing = true; continue }
    const tree = new LibraryTree(type, root, () => changed(type))
    trees.set(type, tree)
    await tree.add(root, 0)
    logger.info(`Library watch (${type}): ${tree.size} folder(s) watched under ${root}`)
  }
  if (missing && !retryTimer) {
    retryTimer = setTimeout(() => { retryTimer = null; void watchLibraries(types) }, RETRY_MS).unref()
  }
}

/**
 * Starts watching the libraries' folders (not in tests, unless `types` names the ones to watch;
 * LIBRARY_WATCH=off switches it off).
 */
export function startLibraryWatch(types?: LibraryType[]): Promise<void> {
  if (!types && (process.env.LIBRARY_WATCH === 'off' || process.env.NODE_ENV === 'test')) return Promise.resolve()
  return watchLibraries(types ?? (Object.keys(ROOTS) as LibraryType[]))
    .catch((err: Error) => { logger.warn(`Library watch: ${err.message}`) })
}

export function stopLibraryWatch() {
  for (const t of trees.values()) t.close()
  trees.clear()
  for (const p of pending.values()) clearTimeout(p.timer)
  pending.clear()
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
}

export const _test = { watched: (type: LibraryType) => trees.get(type)?.size ?? 0 }

import fs from 'fs/promises'
import path from 'path'
import { query } from '../config/database'
import { isGone } from '../utils/fsErrors'
import { rootOf, TITLE_KINDS, type TitleKind } from '../utils/libraryFolders'

/*
 * Titles whose file is not on the disk any more, and whether to believe it. A media disk that is
 * not mounted, a cable that came loose or a folder Nexus may no longer read look like a library
 * deleted by hand, and a title forgotten leaves everyone's library (what each one has seen of it is
 * kept aside, seenMemory.ts, but not its versions, its match or its place). So nothing is forgotten on a doubt:
 * - a title only counts as gone when the system says its file does not exist (never on another error);
 * - no scan forgets anything in a library whose folder is missing or empty (what a disk not mounted
 *   leaves), nor when a large part of it goes at once: a download made while the disk is absent
 *   lands in that empty folder, which is then not empty any more;
 * - « Nettoyer » (Réglages) forgets them once an admin, told how many and why Nexus doubts, says so.
 */

/** « A large part at once »: two titles or more, and half of them… */
const MANY_MIN = 2
/** …or this many whatever the size of the library (one disk of several) */
const MANY = 50
const many = (gone: number, of: number) => gone >= MANY || (gone >= MANY_MIN && gone * 2 >= of)

/** The folder is there and holds something (hidden files aside). */
export async function holdsFiles(dir: string): Promise<boolean> {
  const names = await fs.readdir(dir).catch(() => [] as string[])
  return names.some((n) => !n.startsWith('.'))
}

interface Title { id: string; file_path: string }
export interface MissingTitles {
  /** Titles of this library (each version of a film counts) */
  total: number
  /** Their file was deleted: a scan forgets them */
  gone: Title[]
  /** Missing too, but more likely with their disk: kept until an admin says so */
  doubtful: Title[]
  /** The library's folder is missing, empty or unreadable */
  unreachable: boolean
  /** The disk of the library's folder looks absent: a scan may add to it, never take anything away */
  absent: boolean
}

export async function missingTitles(kind: TitleKind): Promise<MissingTitles> {
  const { rows } = await query<Title>(
    'SELECT id, file_path FROM media_items WHERE type = ANY($1::text[])', [kind === 'manga' ? ['manga', 'webtoon'] : [kind]])
  const root = path.resolve(rootOf(kind)) + path.sep
  // Titles outside of it (the library's folder was changed) are judged apart
  const inside = { all: 0, gone: [] as Title[] }
  const elsewhere = { all: 0, gone: [] as Title[] }
  for (const row of rows) {
    const part = row.file_path.startsWith(root) ? inside : elsewhere
    part.all++
    await fs.access(row.file_path).catch((err: unknown) => { if (isGone(err)) part.gone.push(row) })
  }
  const unreachable = !(await holdsFiles(root))
  const absent = unreachable || many(inside.gone.length, inside.all)
  const moved = many(elsewhere.gone.length, elsewhere.all)
  return {
    total: rows.length, unreachable, absent,
    gone: [...(absent ? [] : inside.gone), ...(moved ? [] : elsewhere.gone)],
    doubtful: [...(absent ? inside.gone : []), ...(moved ? elsewhere.gone : [])],
  }
}

/** What « Nettoyer » would forget: the admin is told before saying yes. */
export interface MissingSummary {
  missing: number
  total: number
  /** Some of the titles missing look like those of a disk that is not there */
  absent: boolean
}
export async function missingSummary(): Promise<MissingSummary> {
  const all = await Promise.all(TITLE_KINDS.map(missingTitles))
  return {
    missing: all.reduce((n, m) => n + m.gone.length + m.doubtful.length, 0),
    total: all.reduce((n, m) => n + m.total, 0),
    absent: all.some((m) => m.doubtful.length > 0),
  }
}

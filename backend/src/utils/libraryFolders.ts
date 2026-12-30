import fs from 'fs/promises'
import path from 'path'
import { isGone } from './fsErrors'

/** Kinds of titles (media_items.type), each with its library's folder. */
export type TitleKind = 'film' | 'serie' | 'anime' | 'manga' | 'youtube'

const ROOTS: Record<TitleKind, () => string> = {
  film: () => process.env.FILMS_PATH || '/media/films',
  serie: () => process.env.SERIES_PATH || '/media/series',
  anime: () => process.env.ANIMES_PATH || '/media/animes',
  manga: () => process.env.MANGA_PATH || '/media/scans',
  youtube: () => process.env.YOUTUBE_PATH || '/media/youtube',
}
export const TITLE_KINDS = Object.keys(ROOTS) as TitleKind[]
export const rootOf = (kind: TitleKind): string => ROOTS[kind]()

/** A folder that is a language, not a title (« films/VF/ », « Série/VOSTFR/ »); VOSTA: English subtitles (movix) */
export const LANG_FOLDER = /^(vf|vff|vfq|vostfr|vosta|vost|vo|multi|fr|en|truefrench)$/i

/** Where a path really leads (links followed), also when its last parts are not there (any more). */
async function realPath(file: string): Promise<string> {
  let there = path.resolve(file)
  let rest = ''
  for (;;) {
    try { return path.join(await fs.realpath(there), rest) }
    catch (err) {
      if (!isGone(err) || path.dirname(there) === there) throw err
      rest = path.join(path.basename(there), rest)
      there = path.dirname(there)
    }
  }
}

/**
 * A file of the library: in one of its folders, links followed. The accounts other than admins read
 * nothing else on the server, not even what is beside these folders in /media (scripts, other
 * documents…). A film that is not there any more is still one: the answer is then « not found ».
 */
export async function isLibraryFile(file: string): Promise<boolean> {
  const real = await realPath(file).catch(() => null)
  if (!real) return false
  for (const kind of TITLE_KINDS) {
    const root = await realPath(rootOf(kind)).catch(() => null)
    if (root && real.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) return true
  }
  return false
}

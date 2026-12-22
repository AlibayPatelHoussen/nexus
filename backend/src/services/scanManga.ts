import fs from 'fs/promises'
import path from 'path'
import { parseSourceId } from './downloadScripts'

/**
 * Mangas from scan-manga.com (downloaders/scanmanga.py): the script writes, next to a title's chapters,
 * which title of the site they are (.nexus.json « scan_manga »: id, the names the site gives the work,
 * its cover and its French synopsis). The library still looks the work up on MangaDex, by these names
 * too; the site's synopsis is used when MangaDex has no French one, its cover when MangaDex does not
 * know the work. « Télécharger » and the automatic downloads find the title on the site by its id.
 */
export interface ScanMangaHint {
  id: string
  title: string
  names: string[]
  poster: string | null
  description: string | null
}

export async function scanMangaHint(folder: string): Promise<ScanMangaHint | null> {
  try {
    const s = JSON.parse(await fs.readFile(path.join(folder, '.nexus.json'), 'utf8'))?.scan_manga
    if (typeof s?.id !== 'string' || parseSourceId(s.id).source !== 'scanmanga') return null
    const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
    const names = (Array.isArray(s.names) ? s.names : []).map((n: unknown) => text(n, 300)).filter((n: string | null): n is string => !!n).slice(0, 8)
    return {
      id: s.id,
      title: text(s.title, 300) ?? names[0] ?? path.basename(folder),
      names,
      poster: typeof s.poster === 'string' && /^https:\/\/\S+$/.test(s.poster) ? s.poster.slice(0, 2000) : null,
      description: text(s.description, 5000),
    }
  } catch { return null }
}

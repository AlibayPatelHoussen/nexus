import fs from 'fs/promises'
import path from 'path'
import { parseSourceId } from './downloadScripts'

/**
 * Comics from comics-tracker.net (downloaders/comicstracker.py): the script writes, next to a title's
 * albums, where it comes from (.nexus.json « comics »: id, title, cover, year, description, the French
 * albums' ISBNs). The library
 * shows that folder as this comic (« Comics » pill, its cover; never looked up on MangaDex); « Télécharger »
 * and the automatic downloads find it on the site by its id.
 */
export interface ComicsHint {
  id: string
  title: string
  poster: string | null
  year: number | null
  description: string | null
  /** The original series its albums collect, most collected first (« Absolute Batman », 2024): how the GCD finds a title without ISBN */
  vo: { name: string; year: number | null }[]
  /** Its French albums' ISBNs, first ones first: how Google Books gives its synopsis */
  isbn: string[]
}

export async function comicsHint(folder: string): Promise<ComicsHint | null> {
  try {
    const c = JSON.parse(await fs.readFile(path.join(folder, '.nexus.json'), 'utf8'))?.comics
    if (typeof c?.id !== 'string' || typeof c.title !== 'string' || !c.title.trim()) return null
    if (parseSourceId(c.id).source !== 'comics') return null
    const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
    const year = Number(c.year)
    return {
      id: c.id,
      title: c.title.trim().slice(0, 300),
      poster: typeof c.poster === 'string' && /^https:\/\/\S+$/.test(c.poster) ? c.poster.slice(0, 2000) : null,
      year: Number.isInteger(year) && year > 1800 && year < 2200 ? year : null,
      description: text(c.description, 5000),
      vo: ((Array.isArray(c.vo) ? c.vo : []) as { name?: unknown; year?: unknown }[])
        .filter((v): v is { name: string; year?: unknown } => typeof v?.name === 'string' && !!v.name.trim())
        .slice(0, 3)
        .map((v) => ({ name: v.name.trim().slice(0, 200), year: Number.isInteger(Number(v.year)) && Number(v.year) > 1800 ? Number(v.year) : null })),
      isbn: (Array.isArray(c.isbn) ? c.isbn : []).map((i: unknown) => String(i)).filter((i: string) => /^(?:\d{9}[\dX]|\d{13})$/.test(i)).slice(0, 3),
    }
  } catch { return null }
}

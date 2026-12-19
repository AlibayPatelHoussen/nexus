import axios, { type AxiosError } from 'axios'

/**
 * Google Books, asked by ISBN: the synopsis (the back cover's text) of a comic's French album, from
 * comics-tracker's editions. No key needed (about a thousand requests a day per address); GOOGLE_BOOKS_API_KEY
 * raises that. One request a second; a refusal (quota) stops the run, the next one goes on.
 */

const API = () => (process.env.GOOGLE_BOOKS_API_URL || 'https://www.googleapis.com/books/v1').replace(/\/+$/, '')
const GAP_MS = () => Number(process.env.GOOGLE_BOOKS_MIN_INTERVAL_MS ?? 1000)

export class BooksStop extends Error {}

export interface Book { description: string | null; categories: string[]; language: string | null }

interface Volume {
  volumeInfo?: {
    description?: string; categories?: string[]; language?: string
    industryIdentifiers?: { type?: string; identifier?: string }[]
  }
}

let nextAt = 0
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The book of this ISBN (the one whose identifiers name it), null when Google Books has none */
export async function bookByIsbn(isbn: string): Promise<Book | null> {
  const wait = nextAt - Date.now()
  nextAt = Math.max(Date.now(), nextAt) + GAP_MS()
  if (wait > 0) await sleep(wait)
  const key = process.env.GOOGLE_BOOKS_API_KEY?.trim()
  let items: Volume[]
  try {
    const { data } = await axios.get<{ items?: Volume[] }>(`${API()}/volumes`, {
      params: { q: `isbn:${isbn}`, ...(key ? { key } : {}) }, timeout: 20_000,
      headers: { 'User-Agent': 'Nexus (self-hosted media center)', Accept: 'application/json' },
    })
    items = data.items ?? []
  } catch (err) {
    const status = (err as AxiosError).response?.status
    if (status === 429 || status === 403) throw new BooksStop('quota de Google Books atteint')
    throw err
  }
  const v = items.find((i) => (i.volumeInfo?.industryIdentifiers ?? []).some((id) => id.identifier?.replace(/-/g, '') === isbn))?.volumeInfo
  if (!v) return null
  return {
    description: v.description?.trim() || null,
    categories: (v.categories ?? []).filter((c): c is string => typeof c === 'string'),
    language: v.language ?? null,
  }
}

/** Tests: no wait left from an earlier one */
export function resetBooksPace() { nextAt = 0 }

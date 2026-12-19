import axios, { type AxiosError } from 'axios'

/**
 * The Grand Comics Database (comics.org, API v2): a comic's genres and, when it has one, the synopsis of its
 * stories. Found by its first French album (the GCD has the French editions: Urban Comics, Panini…), by its
 * barcode / ISBN, else — a scantrad title, no ISBN — by the original series' first issue. No account needed: 30 requests an hour, one
 * every two minutes, in the background; GCD_API_TOKEN (a token of one's GCD account, « Token » scheme) allows
 * 2,000 a day. A 429 waits what it says, once; then the next run goes on.
 */

const API = () => (process.env.GCD_API_URL || 'https://www.comics.org/api/v2').replace(/\/+$/, '')
const TOKEN = () => process.env.GCD_API_TOKEN?.trim() || ''
const GAP_MS = () => Number(process.env.GCD_MIN_INTERVAL_MS ?? (TOKEN() ? 45_000 : 125_000))

export class GcdStop extends Error {}

let nextAt = 0
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function get<T>(path: string, params?: Record<string, string | number>, retried = false): Promise<T | null> {
  const wait = nextAt - Date.now()
  nextAt = Math.max(Date.now(), nextAt) + GAP_MS()
  if (wait > 0) await sleep(wait)
  try {
    const { data } = await axios.get<T>(`${API()}${path}`, {
      params, timeout: 30_000,
      headers: {
        Accept: 'application/json', 'User-Agent': 'Nexus (self-hosted media center)',
        ...(TOKEN() ? { Authorization: `Token ${TOKEN()}` } : {}),
      },
    })
    return data
  } catch (err) {
    const res = (err as AxiosError).response
    if (res?.status === 404) return null
    if (res?.status === 429) {
      const after = Number(res.headers['retry-after'])
      if (!retried && Number.isFinite(after) && after <= 900) {
        nextAt = Date.now() + after * 1000
        return get<T>(path, params, true)
      }
      throw new GcdStop('limite de requêtes atteinte')
    }
    if (res?.status === 401 || res?.status === 403) throw new GcdStop(TOKEN() ? 'clé GCD_API_TOKEN refusée' : 'accès refusé')
    throw err
  }
}

// ─── ISBNs ───────────────────────────────────────────────────────────────────
// The GCD keeps an album's ISBN as printed on it, hyphens however the publisher put them (« 979-10-26823-38-4 »,
// « 979-1-0268-2408-4 » for two albums of one series), and its barcode as digits (the EAN-13, the ISBN-13 itself):
// an album is asked by its barcode first, then by its ISBN hyphenated as it should be, then as the ISBN-10 older
// albums carry (« 2-84055-063-6 »).

/** Registrant lengths of the French-language groups (978-2, 979-10), on the registrant's first 7 digits: [from, to, length] */
const RANGES: Record<string, [number, number, number][]> = {
  '9782': [[0, 1999999, 2], [2000000, 3499999, 3], [3500000, 3999999, 5], [4000000, 6999999, 3], [7000000, 8399999, 4],
    [8400000, 8999999, 5], [9000000, 9499999, 6], [9500000, 9999999, 7]],
  '97910': [[0, 1999999, 2], [2000000, 6999999, 3], [7000000, 8999999, 4], [9000000, 9759999, 5], [9760000, 9999999, 6]],
}

/** « 9782365774972 » → « 978-2-36577-497-2 »; null outside the French groups */
export function hyphenate(isbn13: string): string | null {
  if (!/^\d{13}$/.test(isbn13)) return null
  const group = isbn13.startsWith('97910') ? '97910' : isbn13.startsWith('9782') ? '9782' : null
  if (!group) return null
  const rest = isbn13.slice(group.length, 12)
  const lead = Number(rest.slice(0, 7).padEnd(7, '0'))
  const len = RANGES[group].find(([from, to]) => lead >= from && lead <= to)?.[2]
  if (!len || len >= rest.length) return null
  return [isbn13.slice(0, 3), group.slice(3), rest.slice(0, len), rest.slice(len), isbn13[12]].join('-')
}

/** « 9782840550631 » → « 2840550636 » (978 only) */
export function isbn10(isbn13: string): string | null {
  if (!/^978\d{10}$/.test(isbn13)) return null
  const body = isbn13.slice(3, 12)
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (10 - i), 0)
  const check = (11 - (sum % 11)) % 11
  return body + (check === 10 ? 'X' : String(check))
}

/** « 2840550636 » → « 9782840550631 » */
export function isbn13(isbn: string): string | null {
  if (/^\d{13}$/.test(isbn)) return isbn
  if (!/^\d{9}[\dX]$/.test(isbn)) return null
  const body = `978${isbn.slice(0, 9)}`
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0)
  return body + String((10 - (sum % 10)) % 10)
}

/** The GCD queries that may find this album, most likely first */
export function isbnLookups(isbn: string): Record<string, string>[] {
  const i13 = isbn13(isbn)
  if (!i13) return []
  const out: Record<string, string>[] = [{ barcode: i13 }]
  const h = hyphenate(i13)
  const ten = isbn10(i13)
  if (h) out.push({ isbn: h })
  if (h && ten) out.push({ isbn: `${h.split('-').slice(1, 4).join('-')}-${ten[9]}` })
  return out
}

// ─── Lookups ─────────────────────────────────────────────────────────────────

interface Story { type?: { name?: string } | null; genre?: string | null; synopsis?: string | null }
interface Issue { id: number; variant_of?: number | null; stories?: Story[] }
interface Series { id: number; name: string; year_began?: number | null; issue_count?: number | null }

export interface GcdInfo { synopsis: string | null; genres: string[] }

/** An issue's genres (every story's, « superhero; science fiction ») and its first comic story's synopsis */
export function infoOf(issue: Issue): GcdInfo {
  const stories = issue.stories ?? []
  const genres = [...new Set(stories.flatMap((s) => (s.genre ?? '').split(/[;,]/)).map((g) => g.trim().toLowerCase()).filter(Boolean))]
  const synopsis = stories.filter((s) => /comic story/i.test(s.type?.name ?? '')).map((s) => s.synopsis?.trim()).find((s) => !!s) ?? null
  return { synopsis, genres }
}

const firstIssue = (issues: Issue[]) => [...issues].sort((a, b) => Number(a.variant_of != null) - Number(b.variant_of != null))[0]

/** The album of this ISBN in the GCD (its French edition): null when the GCD has none */
export async function gcdByIsbn(isbn: string): Promise<GcdInfo | null> {
  for (const by of isbnLookups(isbn)) {
    const hit = firstIssue((await get<{ results?: Issue[] }>('/issues/', { ...by, page_size: 5 }))?.results ?? [])
    if (hit) {
      const issue = await get<Issue>(`/issues/${hit.id}/`)
      return issue ? infoOf(issue) : null
    }
  }
  return null
}

const norm = (t: string) => t.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/^the\s+/, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()

/** The series of this name (US, English): the same name only; the year, then the most issues, decide */
export function pickSeries(hits: Series[], name: string, year: number | null): Series | null {
  const want = norm(name)
  const same = hits.filter((h) => norm(h.name) === want)
  if (!same.length) return null
  return [...same].sort((a, b) =>
    Number(year != null && b.year_began === year) - Number(year != null && a.year_began === year)
    || (b.issue_count ?? 0) - (a.issue_count ?? 0))[0]
}

/** An original series' first issue (« Absolute Flash », 2025): a scantrad title has no ISBN */
export async function gcdBySeries(name: string, year: number | null): Promise<GcdInfo | null> {
  const params: Record<string, string | number> = { name, country: 'us', language: 'en', page_size: 50 }
  const hit = pickSeries((await get<{ results?: Series[] }>('/series/', year ? { ...params, year_began: year } : params))?.results ?? [], name, year)
  if (!hit) return null
  const first = firstIssue((await get<{ results?: Issue[] }>('/issues/', { series: hit.id, number: '1', variant_of: 'false', page_size: 5 }))?.results ?? [])
  if (!first) return null
  const issue = await get<Issue>(`/issues/${first.id}/`)
  return issue ? infoOf(issue) : null
}

/** Tests: no wait left from an earlier one */
export function resetGcdPace() { nextAt = 0 }

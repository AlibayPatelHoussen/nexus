/** French names of the iptv-org codes: countries and languages through the system (Intl),
 * categories from iptv-org's own list (their ids). */

const regions = typeof Intl !== 'undefined' && 'DisplayNames' in Intl ? new Intl.DisplayNames(['fr'], { type: 'region' }) : null
const languages = typeof Intl !== 'undefined' && 'DisplayNames' in Intl ? new Intl.DisplayNames(['fr'], { type: 'language' }) : null

/** iptv-org writes UK where ISO 3166 says GB */
const ISO: Record<string, string> = { UK: 'GB' }
const iso = (code: string) => { const c = code.toUpperCase(); return ISO[c] ?? c }

export function countryName(code: string | null | undefined, fallback?: string | null): string {
  if (!code) return ''
  try {
    const n = regions?.of(iso(code))
    // Intl gives the code back when it does not know it
    return n && n !== iso(code) ? n : fallback || code
  } catch { return fallback || code }
}

export function languageName(code: string, fallback?: string): string {
  try {
    const n = languages?.of(code)
    // Intl gives the code back when it does not know it
    if (n && n !== code) return n.charAt(0).toUpperCase() + n.slice(1)
  } catch { /* unknown code */ }
  return fallback ?? code
}

/** Flag emoji of an ISO 3166 code (regional indicators) */
export function flag(code: string | null | undefined): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return ''
  return String.fromCodePoint(...[...iso(code)].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65))
}

/** iptv-org categories (https://iptv-org.github.io/api/categories.json) */
const CATEGORIES: Record<string, string> = {
  auto: 'Auto', animation: 'Animation', business: 'Économie', classic: 'Classiques', comedy: 'Comédie',
  cooking: 'Cuisine', culture: 'Culture', documentary: 'Documentaires', education: 'Éducation',
  entertainment: 'Divertissement', family: 'Famille', general: 'Généraliste', interactive: 'Interactif',
  kids: 'Enfants', legislative: 'Parlement', lifestyle: 'Art de vivre', movies: 'Films', music: 'Musique',
  news: 'Actualités', outdoor: 'Plein air', public: 'Service public', relax: 'Détente', religious: 'Religion',
  series: 'Séries', science: 'Sciences', shop: 'Téléachat', sports: 'Sport', travel: 'Voyage', weather: 'Météo',
}
export const categoryName = (id: string, fallback?: string) => CATEGORIES[id] ?? fallback ?? id

/** The categories put first on the home page (when the catalogue has them) */
export const MAIN_CATEGORIES = ['sports', 'news', 'entertainment', 'music', 'documentary', 'movies', 'kids', 'general']

/** What iptv-org says of a stream, in French */
const LABELS: Record<string, string> = { 'Geo-blocked': 'réservé à son pays', 'Not 24/7': 'pas 24 h/24' }
export const labelName = (label: string) => LABELS[label] ?? label

/** What is left of a run, from how long what is done took (« 4 min », « 1 h 20 »); nothing before a few are done */
export function timeLeft(startedAt: string, done: number, total: number, now = Date.now()): string | null {
  const spent = now - new Date(startedAt).getTime()
  if (done < 10 || spent < 5000 || done >= total) return null
  const min = Math.ceil((spent / done) * (total - done) / 60_000)
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${String(min % 60).padStart(2, '0')}` : ''}`
}

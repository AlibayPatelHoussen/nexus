/*
 * The words a television shows (app-tv/), made here: both apps (Roku, Android TV) then say the same
 * thing as the web without knowing how to count minutes or name a country in French.
 */

/** « 1 h 52 », « 46 min », « 45 s » (null: not known) */
export function lengthText(seconds: number | null | undefined): string | null {
  if (!seconds || !(seconds > 0)) return null
  if (seconds < 60) return `${Math.round(seconds)} s`
  const m = Math.round(seconds / 60)
  if (m < 60) return `${m} min`
  return m % 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m / 60} h`
}

/** « 24 min restantes », « 1 h 06 restante » (null: nothing known, or nothing left) */
export function leftText(position: number, duration: number | null | undefined): string | null {
  const left = (duration ?? 0) - position
  if (!(left > 0)) return null
  const m = Math.max(1, Math.round(left / 60))
  return `${lengthText(m * 60)} ${m === 1 || (m >= 60 && m < 120) ? 'restante' : 'restantes'}`
}

/** « 8,1 » (null: no rating) */
export function ratingText(rating: number | null | undefined): string | null {
  return rating && rating > 0 ? rating.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : null
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('fr-FR')} ${n > 1 ? many : one}`

const KINDS: Record<string, string> = { film: 'Film', serie: 'Série', anime: 'Anime', youtube: 'YouTube' }

export interface FactsOf {
  type: string
  year?: number | null
  genres?: string[] | null
  duration?: number | null
  seasons?: number | null
  channel?: string | null
}
/** « Film · 2023 · Thriller · 1 h 52 », « Série · 2025 · Drame · 2 saisons », « Chaîne · 12 min » */
export function factsText(t: FactsOf): string {
  if (t.type === 'youtube') return [t.channel || KINDS.youtube, lengthText(t.duration)].filter(Boolean).join(' · ')
  const show = t.type === 'serie' || t.type === 'anime'
  return [KINDS[t.type], t.year, t.genres?.[0], show ? (t.seasons ? plural(t.seasons, 'saison') : null) : lengthText(t.duration)]
    .filter(Boolean).join(' · ')
}

/** The synopsis, cut after a word (three lines on a television) */
export function shortText(text: string | null | undefined, max = 260): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 30)).replace(/[\s,;:.–—-]+$/, '')}…`
}

/** « S1, É4 », « Spécial 2 » */
export const episodeCode = (season: number | null, number: number) => (season === 0 ? `Spécial ${number}` : `S${season ?? 1}, É${number}`)
export const seasonName = (season: number) => (season === 0 ? 'Spéciaux' : `Saison ${season}`)

// ─── Channels ─────────────────────────────────────────────────────────────────
/** iptv-org's categories (the same names as the web: frontend/src/pages/iptv/labels.ts) */
const CATEGORIES: Record<string, string> = {
  auto: 'Auto', animation: 'Animation', business: 'Économie', classic: 'Classiques', comedy: 'Comédie',
  cooking: 'Cuisine', culture: 'Culture', documentary: 'Documentaires', education: 'Éducation',
  entertainment: 'Divertissement', family: 'Famille', general: 'Généraliste', interactive: 'Interactif',
  kids: 'Enfants', legislative: 'Parlement', lifestyle: 'Art de vivre', movies: 'Films', music: 'Musique',
  news: 'Actualités', outdoor: 'Plein air', public: 'Service public', relax: 'Détente', religious: 'Religion',
  series: 'Séries', science: 'Sciences', shop: 'Téléachat', sports: 'Sport', travel: 'Voyage', weather: 'Météo',
}
export const categoryName = (id: string, fallback?: string) => CATEGORIES[id] ?? fallback ?? id

const regions = new Intl.DisplayNames(['fr'], { type: 'region' })
/** « FR » → « France » (iptv-org writes UK where ISO 3166 says GB) */
export function countryName(code: string, fallback?: string | null): string {
  const iso = code.toUpperCase() === 'UK' ? 'GB' : code.toUpperCase()
  try {
    const name = regions.of(iso)
    return name && name !== iso ? name : fallback || code
  } catch { return fallback || code }
}

/** « FR · Documentaires » */
export const channelLine = (c: { country: string | null; categories: string[] }) =>
  [c.country, c.categories[0] ? categoryName(c.categories[0]) : null].filter(Boolean).join(' · ')

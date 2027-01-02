import { langLabel, type DetailSeason, type LibraryChapter, type LibraryEpisode } from '@/services/downloadsService'

/**
 * The episodes / chapters a library title already has (any site, or put there by hand), for
 * the download sheets opened from its page: an episode there counts as downloaded in its
 * languages, a chapter in its versions — none known (nothing in its folders / name) counts
 * for every one.
 */

export type LibraryIndex = Map<string, string[]>

const key = (season: number, episode: number) => `${season}x${episode}`

export function libraryIndex(episodes: LibraryEpisode[] | undefined): LibraryIndex | null {
  if (!episodes?.length) return null
  return new Map(episodes.map((e) => [key(e.season, e.episode), e.langs]))
}

/** In the library (in this language when one is given). */
export function inLibrary(index: LibraryIndex | null, season: number | null, episode: number, lang?: string): boolean {
  if (!index || season == null) return false
  const langs = index.get(key(season, episode))
  if (!langs) return false
  return !lang || !langs.length || langs.includes(lang)
}

/** The library's languages of an episode (« VF », « VF, VOSTFR »), '' when unknown, null when not there. */
export function libraryLangs(index: LibraryIndex | null, season: number | null, episode: number): string | null {
  if (!index || season == null) return null
  const langs = index.get(key(season, episode))
  return langs ? langs.join(', ') : null
}

/** The library's season number of a site's season: movix gives numbers, anime-sama « saison2 » (films, OAV…: none). */
export function seasonNumberOf(id: string | number): number | null {
  if (typeof id === 'number') return Number.isInteger(id) ? id : null
  const m = /^(?:saison)?(\d+)$/i.exec(id)
  return m ? Number(m[1]) : null
}

/** An episode / a chapter to choose. off = shown but cannot be chosen (movix: not out yet, or not in this language);
 *  date = TMDB air date */
export interface Item { n: number; label?: string; done: boolean; off?: string; date?: string | null }

export const today = () => new Date().toISOString().slice(0, 10)
export const formatDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })

/** A season's episodes in a language; done = found by the site's script in its own folders, or in the library (any site). */
export function episodeItems(season: DetailSeason | undefined, lang: string, index: LibraryIndex | null): Item[] {
  const number = season ? seasonNumberOf(season.id) : null
  return (season?.episodes ?? []).map((e) => ({
    n: e.n, label: e.label,
    done: (Array.isArray(e.downloaded) ? e.downloaded.includes(lang) : !!e.downloaded) || inLibrary(index, number, e.n, lang),
    ...(e.available === false
      ? { off: `pas encore disponible${e.air_date && e.air_date > today() ? ` (sortie le ${formatDay(e.air_date)})` : ''}`, date: e.air_date }
      : e.langs && !e.langs.includes(lang) ? { off: `pas disponible en ${lang} (seulement ${e.langs.join(', ')})` } : {}),
  }))
}

/** « Toutes les saisons »: the episodes each one has in a language, those not there yet, what it has above 1080p. */
export interface SeasonPlan { id: string; label: string; all: number[]; missing: number[]; more: string | null }

export function seasonPlans(seasons: DetailSeason[] | undefined, lang: string, index: LibraryIndex | null): SeasonPlan[] {
  return (seasons ?? []).map((s) => {
    const items = episodeItems(s, lang, index).filter((i) => !i.off)
    return { id: String(s.id), label: s.label, all: items.map((i) => i.n), missing: items.filter((i) => !i.done).map((i) => i.n), more: s.more?.[lang] ?? null }
  }).filter((s) => s.all.length > 0)
}

/**
 * The season to open on: the one holding the episode after the furthest one in the library
 * (its own season while the site has later episodes, else the next season the site has).
 * null without a library, or when everything there is already in it.
 */
export function nextSeason(episodes: LibraryEpisode[] | undefined, seasons: { number: number; episodes: number[] }[]): number | null {
  if (!episodes?.length) return null
  const last = episodes.reduce((a, b) => (b.season > a.season || (b.season === a.season && b.episode > a.episode) ? b : a))
  const sorted = [...seasons].sort((a, b) => a.number - b.number)
  return sorted.find((s) => (s.number === last.season && s.episodes.some((n) => n > last.episode)) || s.number > last.season)?.number ?? null
}

/** The chapters of the library's manga: number → the versions (folders) it is in. */
export type ChapterIndex = Map<number, string[]>

export function chapterIndex(chapters: LibraryChapter[] | undefined): ChapterIndex | null {
  return chapters?.length ? new Map(chapters.map((c) => [c.n, c.versions])) : null
}

/** « VFNB » and the folder « VF Noir et blanc » → [« VF », « noir et blanc »]; « VF » → [« VF », « »]. */
function versionOf(text: string): [string, string] {
  const [lang, ...edition] = text.replace(/·/g, ' ').trim().split(/\s+/)
  return [lang.toUpperCase(), edition.join(' ').toLowerCase()]
}

/**
 * In the library in the version asked (`lang`, one of the site's `langs`), whatever site it came from.
 * A site with several editions of the work (anime-sama: colour, black & white) needs the same one; a site
 * with a single « VF » does not say which it is: any edition in that language counts.
 */
export function chapterInLibrary(index: ChapterIndex | null, n: number, lang: string, langs: string[]): boolean {
  const versions = index?.get(n)
  if (!versions) return false
  if (!versions.length) return true
  const [language, edition] = versionOf(langLabel(lang))
  const editions = langs.some((l) => { const [other, e] = versionOf(langLabel(l)); return other === language && !!e })
  return versions.some((v) => {
    const [have, which] = versionOf(v)
    return have === language && (!editions || which === edition)
  })
}

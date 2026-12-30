/*
 * What the name of a file or a folder says of the title it holds.
 *
 * « Dune.2021.MULTi.1080p.BluRay.x264-GRP » is « Dune », 2021. But a name can often be read in
 * several ways: « Wonder Woman 1984 » is a film's whole name or « Wonder Woman » in 1984; « Dromoy -
 * Inception » is a site then a title, « Dune - Deuxième partie » one title; « The French Dispatch » is
 * not « The » in French. Every reading is given, the likeliest first, and the one the catalogue knows
 * by that very name wins (`searchTMDB` in services/scanner.ts).
 */

export interface TitleGuess { title: string; year?: number }

/** What separates two words of a name (« Titre.2020_VF [1080p] ») */
const S = String.raw`[\s._()\[\]-]`
const VIDEO_EXT = /\.(?:mp4|mkv|avi|mov|webm|m4v|flv)$/i

/** Never a word of a title: from there on, the name describes the file (language, source, picture, sound) */
const TECH = [
  'true-?french', 'sub-?french', String.raw`multi\d?`, 'vf[fiq2]?', 'vost(?:fr|f|en|a)?', 'voa',
  'blu-?ray', 'b[dr]-?rip', 'web-?rip', String.raw`web[ .-]?dl`, 'hd-?light', '4k(?:-?light)?', 'hd-?tv(?:-?rip)?', 'hd-?(?:rip|cam|ts)',
  'dvd(?:-?(?:rip|scr|r|5|9))?', '(?:bd-?)?remux', 'repack', 'rerip',
  String.raw`\d{3,4}[pi]`, String.raw`\d{3,4}x\d{3,4}`, String.raw`[hx][ .]?26[45]`, 'hevc', 'avc', 'av1', 'xvid', 'divx', '(?:8|10)-?bits?',
  String.raw`hdr(?:10)?\+?`, 'sdr', String.raw`(?:e?-?ac-?3|aac|dts|true-?hd|atmos|flac)(?:\d[\d.]*)?`, String.raw`ddp?\d[\d.]*`,
  String.raw`cd\d`, String.raw`s\d{1,2}[ ._-]*e\d{1,3}(?:-?e?\d{1,3})*`,
].join('|')
/** The same when they end a name in capitals (« Dune FRENCH »); ordinary words elsewhere (« The French Dispatch ») */
const TAGS = 'french|extended|uncut|unrated|proper|internal|limited|custom|imax|remastered|web|uhd|fhd|hd|sd|cam|ts|md|vo|fr|eng?|int[ée]grale'
const TECH_CUT = new RegExp(`(?<=${S})(?:${TECH})(?=${S}|$).*$`, 'iu')
const TAGS_CUT = new RegExp(`(?<=${S})(?:${TAGS})(?=${S}|$).*$`, 'iu')
const TAGS_END = new RegExp(`(?:${S}+(?:${TAGS.toUpperCase()}))+${S}*$`, 'u')

/** A series' folder: the season and what follows (« Show S02E12-22 FINAL », « Show - Saison 2 », « Show Integrale ») */
const SEASON_CUT = new RegExp(
  `(?<=${S})(?:s\\d{1,2}(?:[\\s._-]*e\\d{1,3}(?:[-–]e?\\d{1,3})?)?|(?:saisons?|seasons?|staffel)[\\s._-]*\\d+|int[ée]grale|compl[eè]te?|the[\\s._-]+complete[\\s._-]+series)(?=${S}|$).*$`, 'iu')

/** « (2014) », « [2014] », « (2008-2013) » */
const SAID_YEAR = /[([]\s*((?:18|19|20)\d{2})(?:\s*[-–]\s*(?:\d{4})?)?\s*[)\]]/g
const YEAR = /(?<![\p{L}\p{N}])((?:18|19|20)\d{2})(?![\p{L}\p{N}])/gu
/** Right after a year that is the film's: nothing, what describes the file, or who released it (« -GROUP ») */
const FILE_AFTER = new RegExp(`^(?:${S}*(?:$|(?:${TECH}|${TAGS})(?=${S}|$))|-\\w+$)`, 'iu')

const hasText = (t: string) => /[\p{L}\p{Nd}]/u.test(t)
const plausible = (year: number) => year >= 1890 && year <= new Date().getFullYear() + 1

/** « [OxTorrent.com] Titre » → « Titre », but « [REC] » is a film */
const withoutBrackets = (t: string) => {
  const rest = t.replace(/\[[^\]]*\]/g, ' ')
  return hasText(rest) ? rest : t.replace(/[[\]]/g, '')
}

const ACRONYM = /^(?:\p{L}\.)+\p{L}?$/u
/** Written as a title: the dots and underscores between words become spaces, not those of « S.W.A.T. » or « Mr. Robot » */
function written(text: string): string {
  const words = text.split(/[\s_]+/).map((w) => (ACRONYM.test(w) || /^\d+(?:\.\d+)+$/.test(w) ? w
    : w.replace(/(?<![\p{L}\p{N}])((?:\p{Lu}\.){2,}\p{Lu})(?![\p{L}\p{N}])|\.+(?=[^.])/gu, (_m, acronym?: string) => acronym ?? ' ')))
  const title = words.join(' ').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–—.,)]+/, '').replace(/[\s\-–—,([]+$/, '')
  return ACRONYM.test(title.split(' ').pop()!) ? title : title.replace(/\.+$/, '')
}

/** Where a name may stop being the title: at its year, or not at all when the number belongs to it. */
function readings(name: string): TitleGuess[] {
  // A year in brackets is there on purpose
  const said = [...name.matchAll(SAID_YEAR)].filter((m) => plausible(Number(m[1]))).pop()
  if (said) {
    const before = withoutBrackets(name.slice(0, said.index))
    return [{ title: hasText(before) ? before : withoutBrackets(name.slice(said.index + said[0].length)), year: Number(said[1]) }]
  }
  const text = withoutBrackets(name)
  const sure: TitleGuess[] = []
  const maybe: TitleGuess[] = []
  // (a name never starts with its year: « 1917 », « 2001, l'odyssée de l'espace »)
  for (const m of text.matchAll(YEAR)) {
    const title = text.slice(0, m.index)
    if (!plausible(Number(m[1])) || !hasText(title)) continue
    (FILE_AFTER.test(text.slice(m.index + m[0].length)) ? sure : maybe).unshift({ title, year: Number(m[1]) })
  }
  return [...sure, { title: text }, ...maybe]
}

/**
 * The titles a name may stand for, the likeliest first (never empty). `show`: the folder of a series,
 * an anime or a manga (its season is cut); `film`: a film's file or folder.
 */
export function titleGuesses(name: string, kind: 'film' | 'show' = 'show'): TitleGuess[] {
  const base = name.replace(VIDEO_EXT, '').normalize('NFC').trim()
  const out: TitleGuess[] = []
  const add = (text: string, year?: number) => {
    const title = written(text)
    if (hasText(title) && !out.some((g) => g.title === title && g.year === year)) out.push(year ? { title, year } : { title })
  }
  const show = kind === 'show'
  const all = readings(show ? base.replace(SEASON_CUT, '').replace(/[\s._-]+final$/i, '') : base)
    .map((r) => ({ text: r.title.replace(TECH_CUT, '').replace(TAGS_END, ''), year: r.year }))
  for (const { text, year } of all) {
    add(text, year)
    // (a series' folder may give the year of a season)
    if (show && year) add(text)
  }
  // Other ways to read the likeliest: « Site - Titre » and « 01. Titre » (« 2010 - Titre »), « Titre french… »,
  // « Titre (version longue) », a series' episode among the films
  const { text, year } = all[0]
  const first = /^(?:(\S+)\s+[-–]\s+|\d{1,3}[.)]\s+)(.+)$/u.exec(written(text))
  if (first) add(first[2], year ?? (/^\d{4}$/.test(first[1] ?? '') && plausible(Number(first[1])) ? Number(first[1]) : undefined))
  add(text.replace(TAGS_CUT, ''), year)
  add(text.replace(/\([^)]*\)/g, ' '), year)
  if (!show) add(text.replace(SEASON_CUT, ''), year)
  return out.length ? out : [{ title: written(base) || base || name }]
}

/** Lower case, no accents nor punctuation: « Spider-Man : No Way Home » → « spider man no way home » */
export const normTitle = (t: string) => t.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/['’`]/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The same title, « & », « et » and « and » alike, spaces aside (« S.W.A.T. » / « SWAT », « WALL·E » / « Wall-E ») */
const titleKey = (t: string) => normTitle(t).split(' ').filter((w) => w !== 'and' && w !== 'et').join('')
export function sameTitle(a: string | null | undefined, b: string | null | undefined): boolean {
  const key = titleKey(a ?? '')
  return !!key && key === titleKey(b ?? '')
}

import type { MediaItem } from '@/types'

const ORIGIN_PILL: Record<string, string> = { manga: 'Manga', manhwa: 'Manhwa', manhua: 'Manhua', comics: 'Comics' }

/**
 * The pills of a manga title: « Manga » (Japan), « Manhwa » (Korea), « Manhua » (China) or « Comics »
 * (from comics-tracker), and « Webtoon » when it reads as a long vertical strip. Told by MangaDex /
 * AniList (comics: their folder) when the library is scanned, never guessed here: an unknown origin
 * gets no pill.
 */
export function mangaPills(item: Pick<MediaItem, 'type' | 'origin' | 'webtoon'>): string[] {
  if (item.type !== 'manga') return []
  return [
    (item.origin && ORIGIN_PILL[item.origin]) || null,
    item.webtoon ? 'Webtoon' : null,
  ].filter((p): p is string => !!p)
}

/** What a comic's chapters are (« Tome 3 », « Numéro 22 »: all the same), else « chapitre » */
export function chapterNoun(names: (string | null | undefined)[]): 'tome' | 'numéro' | 'chapitre' {
  const word = (t?: string | null) => (/^tome\b/i.test(t ?? '') ? 'tome' : /^num[ée]ro\b/i.test(t ?? '') ? 'numéro' : 'chapitre')
  const words = new Set(names.map(word))
  return words.size === 1 ? [...words][0] : 'chapitre'
}

/** « 11 tomes », « 19 numéros » (comics: their chapters are named so), else « 12 chapitres » */
export function chaptersCount(chapters: { title?: string | null }[], n = chapters.length): string {
  const w = chapterNoun(chapters.map((c) => c.title))
  return `${n} ${w}${n > 1 ? 's' : ''}`
}

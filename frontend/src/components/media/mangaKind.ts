import type { MediaItem } from '@/types'

/**
 * The pills of a manga title: « Manga » (Japan), « Manhwa » (Korea) or « Manhua » (China), and
 * « Webtoon » when it reads as a long vertical strip. Told by MangaDex / AniList when the library
 * is scanned, never guessed here: an unknown origin gets no pill.
 */
export function mangaPills(item: Pick<MediaItem, 'type' | 'origin' | 'webtoon'>): string[] {
  if (item.type !== 'manga') return []
  return [
    item.origin === 'manga' ? 'Manga' : item.origin === 'manhwa' ? 'Manhwa' : item.origin === 'manhua' ? 'Manhua' : null,
    item.webtoon ? 'Webtoon' : null,
  ].filter((p): p is string => !!p)
}

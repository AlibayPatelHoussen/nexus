import type { MediaItem } from '@/types'

/*
 * Titles whose posters all carry the title (TMDB has no textless poster for them). On iPhone,
 * « À la une » shows the poster in place of the key art: its own title is already there, so the
 * logo is not drawn over it a second time (its place is kept, the poster's title sits there).
 * Keyed by type and TMDB id.
 */
const POSTER_WITH_TITLE = new Set<string>([
  'film:432618', // Coexister (2017)
])

export function posterHasTitle(item: Pick<MediaItem, 'type' | 'tmdbId'>): boolean {
  return item.tmdbId != null && POSTER_WITH_TITLE.has(`${item.type}:${item.tmdbId}`)
}

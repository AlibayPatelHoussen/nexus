import { create } from 'zustand'
import type { MediaItem } from '@/types'

type Film = Pick<MediaItem, 'id' | 'title' | 'type'>

interface ReplaceState {
  film: Film | null
  /** The version of it that was shown (media_items.id) */
  file?: string
  open: boolean
  replace: (film: Film, file?: string) => void
  close: () => void
}

/** « Remplacer » a film: from its page or from a card's menu, over the page shown (ReplaceSheet, in the shell). */
export const useReplaceStore = create<ReplaceState>((set) => ({
  film: null,
  open: false,
  replace: (film, file) => set({ film, file, open: true }),
  close: () => set({ open: false }),
}))

/** A film TMDB knows (movix has it by that), for an admin or the account that downloaded it (`replaceable`, told by its page only). */
export const canReplace = (item: Pick<MediaItem, 'type' | 'tmdbId' | 'replaceable'>, isAdmin: boolean) =>
  item.type === 'film' && !!item.tmdbId && (isAdmin || !!item.replaceable)

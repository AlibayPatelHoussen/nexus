import { createPortal } from 'react-dom'
import Sheet from '@/components/ui/Sheet'
import type { LibraryChapter, LibraryEpisode, LibraryFile } from '@/services/downloadsService'

/**
 * A download sheet opened from a library title (« Télécharger » on its page): its episodes /
 * chapters already there (any site) show as downloaded, the job is saved next to it (`mediaId`), and
 * the sheet around is the page's (`footer`: where the buttons go), which stays open while
 * another site is chosen. A film (« Remplacer »): its files, and the one it was asked for.
 */
export interface FromLibrary {
  mediaId: string; episodes: LibraryEpisode[]; chapters: LibraryChapter[]; files: LibraryFile[]; file?: string; footer: HTMLElement | null
}

/** The sheet itself, or inside the library's one (its buttons in that sheet's footer). */
export default function SheetFrame({ library, footer, children, ...sheet }: Omit<React.ComponentProps<typeof Sheet>, 'footer'> & { library?: FromLibrary; footer: React.ReactNode }) {
  if (!library) return <Sheet {...sheet} footer={footer}>{children}</Sheet>
  return <>{children}{library.footer && createPortal(footer, library.footer)}</>
}

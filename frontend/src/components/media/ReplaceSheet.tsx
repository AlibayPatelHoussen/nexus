import { Suspense, lazy } from 'react'
import { useReplaceStore } from './replaceStore'

const LibraryDownloadSheet = lazy(() => import('@/pages/downloads/LibraryDownloadSheet'))

/** The sheet « Remplacer » opens, whatever page is shown: several films in a row are replaced without leaving the library. */
export default function ReplaceSheet() {
  const { film, file, open, close } = useReplaceStore()
  return film && <Suspense fallback={null}><LibraryDownloadSheet media={film} file={file} open={open} onClose={close} /></Suspense>
}

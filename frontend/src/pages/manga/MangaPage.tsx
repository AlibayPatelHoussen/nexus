import { BookOpen } from 'lucide-react'
import MediaBrowser from '@/components/media/MediaBrowser'

export default function MangaPage() {
  return (
    <MediaBrowser
      title="Scans"
      books
      emptyIcon={<BookOpen strokeWidth={1.25} />}
      tabs={[{ key: 'manga', label: 'Scans', type: 'manga', scanType: 'manga', noun: 'un titre' }]}
    />
  )
}

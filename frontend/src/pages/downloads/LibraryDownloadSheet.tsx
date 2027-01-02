import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, SearchX } from 'lucide-react'
import { isAxiosError } from 'axios'
import { SOURCE_INFO, downloadsService, type DownloadSource } from '@/services/downloadsService'
import type { MediaItem } from '@/types'
import { useShell } from '@/components/shell/shellContext'
import Sheet from '@/components/ui/Sheet'
import Button from '@/components/ui/Button'
import SegmentedControl from '@/components/ui/SegmentedControl'
import EmptyState from '@/components/ui/EmptyState'
import Skeleton from '@/components/ui/Skeleton'
import DetailSheet from './DetailSheet'
import type { FromLibrary } from './SheetFrame'

/**
 * « Télécharger » on a series, an anime or a manga of the library: the same title on a
 * download site — first the one its files came from, the others in « Site » (movix,
 * OxTorrent, Torrent911, anime-sama; a manga: anime-sama, scan-manga, comics-tracker).
 * The site's own sheet goes inside this one, which stays open from one site to the other;
 * the episodes / chapters the library already has, from any site, show there as downloaded.
 * « Remplacer » on a film: the very film on movix, for the file shown (`file`, one of its versions).
 */
export default function LibraryDownloadSheet({ media, file, open, onClose }: {
  media: Pick<MediaItem, 'id' | 'title' | 'type'>; file?: string; open: boolean; onClose: () => void
}) {
  const { device } = useShell()
  const film = media.type === 'film'
  const phone = device === 'phone'
  // null: the site the server picks (where the files came from)
  const [site, setSite] = useState<DownloadSource | null>(null)
  const [sources, setSources] = useState<DownloadSource[]>([])
  const [footer, setFooter] = useState<HTMLElement | null>(null)
  useEffect(() => { if (!open) setSite(null) }, [open])

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['dl-target', media.id, site ?? 'auto'],
    queryFn: () => downloadsService.libraryTarget(media.id, site),
    enabled: open,
    retry: false,
    // Each opening asks again (what the library has changes as downloads finish; the server keeps
    // what it found on the site for a while, so this is quick)
    staleTime: 0,
  })
  useEffect(() => { if (data?.sources.length) setSources(data.sources) }, [data])
  const current = site ?? data?.source ?? null
  const siteName = current ? SOURCE_INFO[current].site : 'le site'

  const library: FromLibrary | undefined = useMemo(
    () => (data ? { mediaId: media.id, episodes: data.library, chapters: data.chapters, files: data.files, file, footer } : undefined), [data, media.id, file, footer])
  const result = data?.source === current ? data?.result ?? null : null
  const searching = isLoading || (isFetching && !result)

  return (
    <Sheet open={open} onClose={onClose} size="lg" title={phone ? undefined : media.title}
      phoneHeader={{ left: <Button variant="plain" onClick={onClose}>Annuler</Button> }}
      footer={(
        <>
          {/* The site's sheet puts its buttons here; until it is there, the same buttons, waiting */}
          {!result && (
            <>
              {!phone && <Button onClick={onClose}>Annuler</Button>}
              <Button variant="primary" size={phone ? 'large' : 'regular'} disabled>{film ? 'Remplacer' : 'Télécharger'}</Button>
            </>
          )}
          <span ref={setFooter} className="contents" />
        </>
      )}>
      <div className="flex flex-col gap-5">
        {sources.length > 1 && current && (
          <SegmentedControl label="Site" value={current} onChange={(s) => setSite(s)} full={phone} dense={phone} className={phone ? undefined : 'self-start'}
            options={sources.map((s) => ({ value: s, label: SOURCE_INFO[s].site }))} />
        )}
        {searching && (
          <div className="flex flex-col gap-5" aria-label={`Recherche sur ${siteName}`} aria-busy="true">
            <div className="flex gap-4">
              <Skeleton className="shrink-0 w-[96px] max-sm:w-[76px] aspect-[2/3] rounded-control" />
              <div className="flex-1 flex flex-col gap-2 pt-1">
                <Skeleton className="h-5 w-48 max-w-full" />
                <Skeleton className="h-4 w-24" />
                <p className="text-caption text-label2">Recherche de « {media.title} » sur {siteName}…</p>
              </div>
            </div>
            {film ? <Skeleton className="h-24 rounded-group" /> : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(52px,1fr))] gap-1.5">
                {Array.from({ length: 18 }).map((_, i) => <Skeleton key={i} className="h-9 rounded-control" />)}
              </div>
            )}
          </div>
        )}
        {!searching && isError && (
          <EmptyState className="py-8" tone="error" icon={<AlertTriangle strokeWidth={1.25} />} title="Recherche impossible"
            message={(isAxiosError(error) && error.response?.data?.error) || 'Nexus n’a pas pu chercher ce titre.'}
            action={<Button size="small" onClick={() => refetch()}>Réessayer</Button>} />
        )}
        {!searching && data && !result && (
          <EmptyState className="py-8" icon={<SearchX strokeWidth={1.25} />} title={`Pas trouvé sur ${siteName}`}
            message={`${(data.error ?? '').replace(/[.\s]+$/, '')}.${sources.length > 1 ? ' Essaie un autre site.' : ''}`}
            action={<Button size="small" onClick={() => refetch()}>Chercher à nouveau</Button>} />
        )}
        {!searching && result && <DetailSheet result={result} onClose={onClose} library={library} />}
      </div>
    </Sheet>
  )
}

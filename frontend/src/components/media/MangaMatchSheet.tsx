import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Check } from 'lucide-react'
import Sheet from '@/components/ui/Sheet'
import Button from '@/components/ui/Button'
import SearchField from '@/components/ui/SearchField'
import EmptyState from '@/components/ui/EmptyState'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { Group } from '@/components/ui/GroupedList'
import Artwork from '@/components/media/Artwork'
import { useShell } from '@/components/shell/shellContext'
import { mediaService, type MangaCandidate } from '@/services/mediaService'
import { serverError, showError } from '@/utils/errorToast'
import { cn, statusLabel } from '@/utils'

interface Props {
  open:    boolean
  onClose: () => void
  mediaId: string
}

/** One work: cover, title, what tells them apart (year, chapters, status, « Version dérivée ») */
function details(c: MangaCandidate): string {
  return [
    c.altTitle,
    c.year ? String(c.year) : null,
    c.lastChapter ? `${c.lastChapter} chapitres` : null,
    c.status ? statusLabel(c.status) : null,
    c.derived ? 'Version dérivée (couleur, one-shot…)' : null,
  ].filter(Boolean).join(' · ')
}

/**
 * « Pas le bon titre ? » (mangas, admins): the works MangaDex knows under this name (searched by the
 * server); the one chosen gives its title, cover and synopsis, and later scans keep it.
 */
export default function MangaMatchSheet({ open, onClose, mediaId }: Props) {
  const qc = useQueryClient()
  const phone = useShell().device === 'phone'
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [saving, setSaving] = useState<string | null>(null)
  // Searched a moment after the last key
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 400); return () => clearTimeout(t) }, [text])
  useEffect(() => { if (open) { setText(''); setQ('') } }, [open])
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['manga-matches', mediaId, q],
    queryFn: () => mediaService.mangaMatches(mediaId, q || undefined),
    enabled: open,
    retry: false,
    staleTime: 60_000,
  })

  async function choose(c: MangaCandidate) {
    setSaving(c.mangadexId)
    try {
      const r = await mediaService.setMangaMatch(mediaId, c.mangadexId)
      toast.success(`Titre corrigé : ${r.title}`)
      void qc.invalidateQueries({ queryKey: ['media'] })
      void qc.invalidateQueries({ queryKey: ['manga-matches', mediaId] })
      onClose()
    } catch (err) { showError('Titre non corrigé', serverError(err)) }
    finally { setSaving(null) }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Pas le bon titre ?" size="lg" dismissible={!saving}
      phoneHeader={{ left: <Button variant="plain" onClick={onClose}>Fermer</Button> }}
      footer={phone ? undefined : <Button onClick={onClose}>Fermer</Button>}>
      <div className="flex flex-col gap-4">
        <p className="text-subhead text-label2">
          {`Choisis l’œuvre qui correspond à ce dossier${data?.folder ? ` («\u00a0${data.folder}\u00a0»)` : ''}\u00a0: son titre, sa couverture et son résumé la remplacent, et les analyses suivantes la gardent. Chapitres et progression ne bougent pas.`}
        </p>
        <SearchField value={text} onChange={setText} label="Chercher sur MangaDex" placeholder={data?.folder ? `Chercher (${data.folder})` : 'Chercher sur MangaDex'} />
        {isLoading ? <SkeletonRows rows={4} /> : isError ? (
          <EmptyState tone="error" title="Recherche impossible" message={serverError(error)} />
        ) : !data?.results.length ? (
          <EmptyState title="Aucune œuvre trouvée" message="Essaie un autre nom (le titre anglais ou japonais, par exemple)." />
        ) : (
          <Group>
            {data.results.map((c) => (
              <div key={c.mangadexId} role="listitem" className="nx-row relative">
                <button type="button" disabled={!!saving || c.current} onClick={() => void choose(c)}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-left pressable hoverable disabled:opacity-100"
                  aria-label={`${c.title}${c.current ? ', titre actuel' : ''}`}>
                  <Artwork src={c.cover} alt="" type="manga" ratio="2 / 3" className="w-[44px] flex-shrink-0 rounded-[6px]" />
                  <span className="flex-1 min-w-0">
                    <span className={cn('block text-label leading-snug line-clamp-2', c.current && 'font-semibold')}>{c.title}</span>
                    <span className="block text-subhead text-label2 mt-0.5 line-clamp-2">{details(c)}</span>
                  </span>
                  {c.current
                    ? <span className="flex items-center gap-1 text-subhead text-label2 flex-shrink-0"><Check size={16} strokeWidth={2.25} aria-hidden="true" />Actuel</span>
                    : saving === c.mangadexId ? <span className="text-subhead text-label2 flex-shrink-0">…</span> : null}
                </button>
              </div>
            ))}
          </Group>
        )}
      </div>
    </Sheet>
  )
}

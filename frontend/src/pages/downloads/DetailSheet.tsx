import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Check } from 'lucide-react'
import toast from 'react-hot-toast'
import { isAxiosError } from 'axios'
import {
  SOURCE_INFO, canFollow, downloadsService, followCadence, isTorrent, langLabel, originalImage,
  type DetailChapter, type DetailEpisode, type SearchResult, type TorrentGroup,
} from '@/services/downloadsService'
import { useShell } from '@/components/shell/shellContext'
import Sheet from '@/components/ui/Sheet'
import Button from '@/components/ui/Button'
import Toggle from '@/components/ui/Toggle'
import SegmentedControl from '@/components/ui/SegmentedControl'
import EmptyState from '@/components/ui/EmptyState'
import Skeleton from '@/components/ui/Skeleton'
import { useConfirm } from '@/components/ui/useConfirm'
import Artwork from '@/components/media/Artwork'
import KindBadge from '@/components/downloads/KindBadge'
import { chapterNoun } from '@/components/media/mangaKind'
import { cn } from '@/utils'
import { formatDuration } from './SearchView'
import TorrentSheet from './TorrentSheet'
import SheetFrame, { type FromLibrary } from './SheetFrame'
import { chapterInLibrary, chapterIndex, inLibrary, libraryIndex, nextSeason, seasonNumberOf } from './library'

/** off = shown but cannot be chosen (movix: not out yet, or not in this language); date = TMDB air date */
interface Item { n: number; label?: string; done: boolean; off?: string; date?: string | null }

/** Episodes / chapters as number chips (One Piece has 1100+ chapters), with a range and select all. */
function ItemPicker({ items, selected, onChange, noun }: { items: Item[]; selected: Set<number>; onChange: (s: Set<number>) => void; noun: string }) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const all = items.map((i) => i.n)
  const out = items.filter((i) => !i.off).map((i) => i.n)
  const missing = items.filter((i) => !i.done && !i.off).map((i) => i.n)
  const toggle = (n: number) => { const s = new Set(selected); if (s.has(n)) s.delete(n); else s.add(n); onChange(s) }
  const applyRange = () => {
    const a = Number(from || all[0]), b = Number(to || all[all.length - 1])
    if (!Number.isFinite(a) || !Number.isFinite(b)) return
    onChange(new Set(out.filter((n) => n >= Math.min(a, b) && n <= Math.max(a, b))))
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="small" onClick={() => onChange(new Set(missing))}>Tout sélectionner</Button>
        <Button size="small" variant="plain" onClick={() => onChange(new Set())} disabled={!selected.size}>Aucun</Button>
        <span className="flex items-center gap-1.5 text-subhead text-label2 ml-auto">
          De
          <input inputMode="decimal" value={from} onChange={(e) => setFrom(e.target.value.replace(/[^\d.]/g, ''))} placeholder={String(all[0] ?? '')}
            aria-label={`Premier ${noun}`} className="w-16 h-7 px-2 rounded-small bg-fill text-label text-center tabular outline-hidden" />
          à
          <input inputMode="decimal" value={to} onChange={(e) => setTo(e.target.value.replace(/[^\d.]/g, ''))} placeholder={String(all[all.length - 1] ?? '')}
            aria-label={`Dernier ${noun}`} className="w-16 h-7 px-2 rounded-small bg-fill text-label text-center tabular outline-hidden" />
          <Button size="small" onClick={applyRange}>Choisir</Button>
        </span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(52px,1fr))] gap-1.5 max-h-[42vh] overflow-y-auto p-0.5" role="group" aria-label={`${noun}s`}>
        {items.map((it) => {
          const on = selected.has(it.n)
          const soon = !!it.off
          return (
            <button key={it.n} type="button" onClick={() => toggle(it.n)} aria-pressed={on} disabled={soon}
              title={`${it.label ?? `${noun} ${it.n}`}${it.done ? ' — déjà téléchargé' : ''}${it.off ? ` — ${it.off}` : ''}`}
              className={cn('relative h-9 rounded-control text-subhead tabular font-medium',
                on ? 'bg-accent-fill text-white' : soon ? 'bg-fill text-label3 opacity-50 border border-dashed border-separator cursor-not-allowed' : it.done ? 'bg-fill text-label3' : 'bg-fill text-label')}>
              {it.n}
              {it.done && <Check size={10} strokeWidth={3} className={cn('absolute top-1 right-1', on ? 'text-white' : 'text-ok-text')} aria-hidden="true" />}
            </button>
          )
        })}
      </div>
      <p className="text-caption text-label2">
        {selected.size} {noun}{selected.size > 1 ? 's' : ''} sélectionné{selected.size > 1 ? 's' : ''}
        {items.some((i) => i.done) && <> · <Check size={10} strokeWidth={3} className="inline text-ok-text" aria-hidden="true" /> déjà téléchargé</>}
        {items.some((i) => i.off) && <> · en pointillés : pas disponible{nextOut(items)}</>}
      </p>
    </div>
  )
}

const today = () => new Date().toISOString().slice(0, 10)
const formatDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })

/** « (prochain le 12 janvier 2027) » when the next episode has a date. */
function nextOut(items: Item[]) {
  const next = items.filter((i) => i.off && i.date && i.date > today()).map((i) => i.date!).sort()[0]
  return next ? ` (prochain le ${formatDay(next)})` : ''
}

export interface DetailSheetProps { result: SearchResult | null; onClose: () => void; library?: FromLibrary }

/** Torrent cards (OxTorrent, Torrent911: versions inside) have their own sheet; every other site keeps this one, unchanged. */
export default function DetailSheet({ result, onClose, library }: DetailSheetProps) {
  if (isTorrent(result?.source)) return <TorrentSheet result={result as TorrentGroup} onClose={onClose} library={library} />
  return <StandardSheet result={result} onClose={onClose} library={library} />
}

function StandardSheet({ result, onClose, library }: DetailSheetProps) {
  const { device } = useShell()
  const phone = device === 'phone'
  const qc = useQueryClient()
  const confirm = useConfirm()
  const r = result
  const needsDetails = !!r && r.kind !== 'youtube' && r.source !== 'films'
  const { data: details, isLoading, isError, refetch } = useQuery({
    queryKey: ['dl-details', r?.id],
    queryFn: () => downloadsService.details(r!.id),
    enabled: needsDetails,
    staleTime: 60_000,
    retry: false,
  })

  const [season, setSeason] = useState<string>('')
  const [lang, setLang] = useState<string>('')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  // Automatic downloads of what comes next (every account)
  const followable = !!r && canFollow(r)
  const { data: follow, refetch: refetchFollow } = useQuery({
    queryKey: ['dl-follow', r?.id], queryFn: () => downloadsService.follow(r!.id), enabled: followable, retry: false,
  })
  const [following, setFollowing] = useState(false)

  async function toggleFollow(on: boolean) {
    if (!r) return
    setFollowing(true)
    try {
      await downloadsService.setFollow({
        id: r.id, enabled: on, title: details?.title || r.title, poster_url: originalImage(r.poster_url), lang,
        ...(r.kind !== 'manga' ? { season } : {}),
      })
      await refetchFollow()
      toast.success(on ? 'Les nouveautés seront téléchargées automatiquement' : 'Téléchargement automatique désactivé')
    } catch (err) {
      toast.error(isAxiosError(err) ? err.response?.data?.error ?? 'Impossible de changer ce réglage.' : 'Impossible de changer ce réglage.')
    } finally {
      setFollowing(false)
    }
  }

  // Switched on by another account: it downloads for everyone, this one only chooses to be told
  async function toggleAlert(on: boolean) {
    if (!r) return
    setFollowing(true)
    try {
      await downloadsService.setFollowAlert(r.id, on)
      await refetchFollow()
      toast.success(on ? 'Tu seras prévenu à chaque téléchargement' : 'Plus de notification pour ce titre')
    } catch (err) {
      toast.error(isAxiosError(err) ? err.response?.data?.error ?? 'Impossible de changer ce réglage.' : 'Impossible de changer ce réglage.')
    } finally {
      setFollowing(false)
    }
  }

  // Seasons (anime: one entry per season + language) / languages
  const seasonIds = useMemo(() => [...new Map((details?.seasons ?? []).map((s) => [String(s.id), s.label.split(' — ')[0]])).entries()], [details])
  const langsForSeason = useMemo(() => {
    if (r?.kind === 'anime') return (details?.seasons ?? []).filter((s) => String(s.id) === season).map((s) => s.lang!).filter(Boolean)
    if (r?.kind === 'manga') return (details?.langs ?? []).map((l) => (typeof l === 'string' ? l : l.lang))
    // movix: the languages the sources really have (season, film), else both
    if (r?.kind === 'serie') return (details?.seasons ?? []).find((s) => String(s.id) === season)?.langs ?? ['VF', 'VOSTFR']
    const film = (details?.langs ?? []).filter((l): l is { lang: string; available?: boolean } => typeof l !== 'string' && l.available !== false).map((l) => l.lang)
    return film.length ? film : ['VF', 'VOSTFR']
  }, [details, season, r?.kind])

  // « Couleur » / « Noir et blanc · VF » (anime-sama editions), else the code
  const langName = useCallback((l: string) => {
    const entry = (details?.langs ?? []).find((x) => typeof x !== 'string' && x.lang === l)
    return (typeof entry === 'object' && entry?.label) || langLabel(l)
  }, [details])

  // From the library: what it already has, and the season that comes next there
  const index = useMemo(() => libraryIndex(library?.episodes), [library])
  const chapters = useMemo(() => chapterIndex(library?.chapters), [library])
  const startSeason = useMemo(() => {
    if (!library?.episodes.length || !details?.seasons) return null
    const numbered = new Map<number, { id: string; episodes: Set<number> }>()
    for (const s of details.seasons) {
      const n = seasonNumberOf(s.id)
      if (n == null) continue
      const entry = numbered.get(n) ?? { id: String(s.id), episodes: new Set<number>() }
      for (const e of s.episodes ?? []) if (e.available !== false) entry.episodes.add(e.n)
      numbered.set(n, entry)
    }
    const next = nextSeason(library.episodes, [...numbered].map(([number, s]) => ({ number, episodes: [...s.episodes] })))
    return next != null ? numbered.get(next)!.id : [...numbered.values()].at(-1)?.id ?? null
  }, [library, details])

  useEffect(() => { setSeason(''); setLang(''); setSelected(new Set()) }, [r?.id])
  useEffect(() => { if (!season && seasonIds.length) setSeason(startSeason ?? seasonIds[0][0]) }, [seasonIds, season, startSeason])
  useEffect(() => {
    if (!langsForSeason.includes(lang)) setLang(langsForSeason.includes('VOSTFR') && r?.kind === 'anime' ? 'VOSTFR' : langsForSeason[0] ?? '')
  }, [langsForSeason, lang, r?.kind])

  const items: Item[] = useMemo(() => {
    if (!details) return []
    if (r?.kind === 'manga') {
      const l = (details.langs ?? []).find((x) => typeof x !== 'string' && x.lang === lang) as { chapters?: DetailChapter[] } | undefined
      return (l?.chapters ?? []).map((c) => ({
        n: c.n, label: [c.label ?? `Chapitre ${c.n}`, c.pages ? `${c.pages} pages` : null].filter(Boolean).join(' · '),
        // Found by the site's script in the manga's folder, or in the library (any site)
        done: c.downloaded || chapterInLibrary(chapters, c.n, lang, langsForSeason),
      }))
    }
    const s = (details.seasons ?? []).find((x) => String(x.id) === season && (r?.kind !== 'anime' || x.lang === lang))
    const number = seasonNumberOf(season)
    return (s?.episodes ?? []).map((e: DetailEpisode) => ({
      n: e.n, label: e.label,
      // Found by the site's script in its own folders, or in the library (any site): same season, number and language
      done: (Array.isArray(e.downloaded) ? e.downloaded.includes(lang) : !!e.downloaded) || inLibrary(index, number, e.n, lang),
      ...(e.available === false
        ? { off: `pas encore disponible${e.air_date && e.air_date > today() ? ` (sortie le ${formatDay(e.air_date)})` : ''}`, date: e.air_date }
        : e.langs && !e.langs.includes(lang) ? { off: `pas disponible en ${lang} (seulement ${e.langs.join(', ')})` } : {}),
    }))
  }, [details, season, lang, r?.kind, index, chapters, langsForSeason])
  useEffect(() => { setSelected(new Set()) }, [season, lang])

  const filmDone = r?.kind === 'film' && (details?.langs ?? []).some((l) => typeof l !== 'string' && l.lang === lang && l.downloaded)

  async function queue(force = false) {
    if (!r) return
    const multi = r.kind === 'anime' || r.kind === 'serie' || r.kind === 'manga'
    if (multi && !selected.size) { toast('Choisis au moins un élément.'); return }
    setBusy(true)
    try {
      await downloadsService.create({
        id: r.id, title: details?.title || r.title, poster_url: originalImage(r.poster_url ?? r.thumbnail_url),
        ...(r.kind !== 'youtube' && r.source !== 'films' && lang ? { lang } : {}),
        ...(r.kind === 'anime' || r.kind === 'serie' ? { season, episodes: [...selected] } : {}),
        ...(r.kind === 'manga' ? { chapters: [...selected] } : {}),
        ...(library ? { media: library.mediaId } : {}),
        force,
      })
      void qc.invalidateQueries({ queryKey: ['downloads'] })
      toast.success(`${r.title} ajouté à la file`)
      onClose()
    } catch (err) {
      if (isAxiosError(err) && err.response?.status === 409 && err.response.data?.details?.duplicate) {
        setBusy(false)
        const ok = await confirm({
          title: 'Déjà téléchargé',
          message: `${err.response.data.error}. Télécharger quand même ? Les fichiers déjà présents seront gardés.`,
          confirmLabel: 'Télécharger',
        })
        if (ok) await queue(true)
        return
      }
      toast.error(isAxiosError(err) ? err.response?.data?.error ?? 'Impossible d’ajouter ce téléchargement.' : 'Impossible d’ajouter ce téléchargement.')
    } finally {
      setBusy(false)
    }
  }

  if (!r) return library ? null : <Sheet open={false} onClose={onClose} />

  const multi = r.kind === 'anime' || r.kind === 'serie' || r.kind === 'manga'
  const count = selected.size
  // A comic's albums are « tomes » / « numéros »
  const noun = r.kind === 'manga' ? (r.source === 'comics' ? chapterNoun(items.map((i) => i.label)) : 'chapitre') : 'épisode'
  const action = multi ? `Télécharger${count ? ` ${count} ${noun}${count > 1 ? 's' : ''}` : ''}` : 'Télécharger'
  const canQueue = !busy && (!needsDetails || !!details) && (!multi || count > 0)
  const video = r.kind === 'youtube'

  const footer = (
    <>
      {!phone && <Button onClick={onClose}>Annuler</Button>}
      <Button variant="primary" size={phone ? 'large' : 'regular'} loading={busy} disabled={!canQueue} onClick={() => queue()}>{action}</Button>
    </>
  )

  return (
    <SheetFrame library={library} open={!!r} onClose={onClose} size="lg" title={phone ? undefined : r.title} footer={footer}
      phoneHeader={{ left: <Button variant="plain" onClick={onClose}>Annuler</Button> }}>
      <div className="flex flex-col gap-5">
        <div className="flex gap-4">
          <Artwork src={video ? r.thumbnail_url ?? r.poster_url : details?.poster_url ?? r.poster_url} alt="" ratio={video ? '16 / 9' : '2 / 3'}
            type={r.kind} title={r.title} cover={video || r.kind === 'manga'} loading="eager"
            className={cn('shrink-0 rounded-control', video ? 'w-[200px] max-sm:w-[140px]' : 'w-[96px] max-sm:w-[76px]')} />
          <div className="min-w-0 flex flex-col gap-1.5">
            {phone && <h2 className="text-headline text-label">{r.title}</h2>}
            <div className="flex flex-wrap items-center gap-2 text-subhead text-label2">
              <KindBadge kind={r.kind} source={r.source} />
              {r.year && <span className="tabular">{r.year}</span>}
              {video && r.channel && <span>{r.channel}</span>}
              {video && r.duration ? <span className="tabular">{formatDuration(r.duration)}</span> : null}
            </div>
            <p className="text-caption text-label2">
              Source : <span className="text-label">{SOURCE_INFO[r.source]?.site}</span> · script <span className="font-mono">{SOURCE_INFO[r.source]?.script}</span>
            </p>
            {(details?.description || r.description) && (
              <p className="text-subhead text-label2 line-clamp-4">{details?.description || r.description}</p>
            )}
          </div>
        </div>

        {needsDetails && isLoading && (
          <div className="flex flex-col gap-3" aria-label="Chargement de la liste">
            <Skeleton className="h-7 w-64" />
            <div className="grid grid-cols-[repeat(auto-fill,minmax(52px,1fr))] gap-1.5">{Array.from({ length: 24 }).map((_, i) => <Skeleton key={i} className="h-9 rounded-control" />)}</div>
          </div>
        )}
        {needsDetails && isError && (
          <EmptyState className="py-6" tone="error" icon={<AlertTriangle strokeWidth={1.25} />} title="Liste indisponible"
            message="Le site n’a pas répondu." action={<Button size="small" onClick={() => refetch()}>Réessayer</Button>} />
        )}

        {details && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-3">
              {(r.kind === 'anime' || r.kind === 'serie') && seasonIds.length > 0 && (
                <label className="relative inline-flex items-center">
                  <span className="sr-only">Saison</span>
                  <select value={season} onChange={(e) => setSeason(e.target.value)}
                    className="h-8 pl-3.5 pr-8 rounded-pill bg-fill text-label text-body appearance-none outline-hidden">
                    {seasonIds.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                  </select>
                  <span className="pointer-events-none absolute right-2.5 text-label2 text-caption" aria-hidden="true">▾</span>
                </label>
              )}
              {langsForSeason.length > 1 && (
                <SegmentedControl label={r.kind === 'manga' ? 'Version' : 'Langue'} value={lang} onChange={setLang} options={langsForSeason.map((l) => ({ value: l, label: langName(l) }))} />
              )}
              {langsForSeason.length === 1 && <span className="text-subhead text-label2">{langName(langsForSeason[0])}</span>}
            </div>
            {lang === 'VOSTA' && (
              <p className="text-subhead text-label2">Son original avec des sous-titres anglais : proposé quand il n’y en a pas en français.</p>
            )}
            {multi && (items.length
              ? <ItemPicker items={items} selected={selected} onChange={setSelected} noun={noun} />
              : <p className="text-subhead text-label2">Rien de disponible pour ce choix.</p>)}
            {filmDone && <p className="flex items-center gap-1.5 text-subhead text-ok-text"><Check size={14} strokeWidth={2.5} />Déjà téléchargé en {lang}</p>}
            {followable && (
              <div className="flex items-start justify-between gap-4 rounded-[10px] bg-fill2 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-body text-label">Télécharger automatiquement les nouveaux {noun}s</p>
                  <p className="text-caption text-label2 mt-0.5">
                    {follow?.enabled
                      ? `${!follow.mine && follow.by ? `Activé par ${follow.by} pour tout le monde · ` : ''}${[follow.options.season ? seasonIds.find(([id]) => id === String(follow.options.season))?.[1] ?? follow.options.season : null, follow.options.lang && langName(follow.options.lang)].filter(Boolean).join(' · ')} · ${followCadence(r.id)}${follow.last_error ? ` · dernier essai : ${follow.last_error}` : ''}`
                      : 'Désactivé : rien ne se télécharge sans toi.'}
                  </p>
                </div>
                <Toggle checked={!!follow?.enabled} disabled={following || !lang || (r.kind !== 'manga' && !season)}
                  onChange={(v) => { void toggleFollow(v) }} label="Télécharger automatiquement les nouveautés" />
              </div>
            )}
            {followable && follow?.enabled && !follow.mine && (
              <div className="flex items-start justify-between gap-4 rounded-[10px] bg-fill2 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-body text-label">Me prévenir</p>
                  <p className="text-caption text-label2 mt-0.5">Une notification quand les nouveaux {noun}s sont téléchargés</p>
                </div>
                <Toggle checked={!!follow.alert} disabled={following} onChange={(v) => { void toggleAlert(v) }} label="Me prévenir des téléchargements de ce titre" />
              </div>
            )}
          </div>
        )}
      </div>
    </SheetFrame>
  )
}

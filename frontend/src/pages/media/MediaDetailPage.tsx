import FollowGroup from '@/components/downloads/FollowGroup'
import { useSection } from '@/components/shell/sectionStore'
import { scanTypeOf, useAutoScan } from '@/hooks/useAutoScan'
import { useLibraryScan } from '@/hooks/useLibraryScan'
import LibraryDownloadSheet from '@/pages/downloads/LibraryDownloadSheet'
import { downloadKind } from '@/hooks/useDownloadTarget'
import { useEffect, useState } from 'react'
import { useFavorites } from '@/hooks/useFavorites'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Check, ChevronsUpDown, Download, Play, Plus, RefreshCw, RotateCw, Star, Trash2, Tv } from 'lucide-react'
import MediaRow from '@/components/media/MediaRow'
import DetailHero from '@/components/media/DetailHero'
import { chaptersCount, mangaPills } from '@/components/media/mangaKind'
import Artwork from '@/components/media/Artwork'
import Skeleton from '@/components/ui/Skeleton'
import ChaptersSection from '@/components/media/ChaptersSection'
import MangaMatchSheet from '@/components/media/MangaMatchSheet'
import { readingState } from '@/components/media/readingState'
import { regularEpisodes, watchState } from '@/components/media/watchState'
import { chapterVersions } from '@/components/media/chapterVersions'
import { readingService } from '@/services/readingService'
import { mediaService } from '@/services/mediaService'
import { formatDuration, formatBytes, statusLabel } from '@/utils'
import EpisodesSection from '@/components/media/EpisodesSection'
import type { Episode, Chapter, MediaItem, MediaVersion } from '@/types'
import PullDownMenu from '@/components/ui/PullDownMenu'
import { useContextMenu } from '@/components/ui/useContextMenu'
import { pickEpisodeVersion, pickVersion, readSeriesLang, readVersionPref, saveSeriesLang, saveVersionPref, versionDetails, versionLang } from '@/components/media/filmVersions'
import { readAudioPref } from '@/pages/player/subtitleChoice'
import toast from 'react-hot-toast'
import Page from '@/components/shell/Page'
import { useShell } from '@/components/shell/shellContext'
import Button from '@/components/ui/Button'
import EmptyState from '@/components/ui/EmptyState'
import { Group, ListRow } from '@/components/ui/GroupedList'
import { useAuthStore } from '@/stores/authStore'
import { rating, useDeleteFromLibrary, useDeleteParts } from '@/components/media/mediaActions'
import { canReplace, useReplaceStore } from '@/components/media/replaceStore'
import { cn } from '@/utils'
import { motion } from 'framer-motion'
import { spring } from '@/design/motion'
import { DeviceMarkIcon, deviceMarkLabel, useDeviceVideo } from '@/components/media/deviceVideo'
import { keyOf, markOf, offlineVideoSupported, useOfflineVideoState } from '@/services/offlineVideo'

/** Where the back button leads (the library of this kind of title) */
function libraryOf(type?: MediaItem['type']): { to: string; label: string } {
  switch (type) {
    case 'serie': return { to: '/cinema?type=series', label: 'Séries' }
    case 'anime': return { to: '/animes', label: 'Animes' }
    case 'manga': case 'webtoon': return { to: '/manga', label: 'Scans' }
    default: return { to: '/cinema', label: 'Films' }
  }
}

/** « Chapitre 12 » (or the chapter's own title) */
const chapterName = (c: Chapter) => c.title || `Chapitre ${Number.isInteger(c.chapterNumber) ? c.chapterNumber : c.chapterNumber.toLocaleString('fr-FR')}`

export default function MediaDetailPage() {
  const { id }     = useParams<{ id: string }>()
  const navigate   = useNavigate()
  const qc         = useQueryClient()
  const favorites = useFavorites()
  const isFav = id ? favorites.isFav(id) : null
  const { device } = useShell()
  const phone = device === 'phone'
  const isAdmin = useAuthStore((st) => st.user?.role === 'admin')
  const [activeSeason, setActiveSeason] = useState<number | null>(null)
  // « Télécharger »: the episodes / chapters of this title on a download site (by default the one its files came from)
  const [dlOpen, setDlOpen] = useState(false)
  // « Pas le bon titre ? » (mangas, admins)
  const [matchOpen, setMatchOpen] = useState(false)
  // A film with several files: the « Version » chosen here (kept per film on this device)
  const [chosenVersion, setChosenVersion] = useState<string | null>(null)
  // A series in VF and in VOSTFR: the language its episodes play in (kept per series on this device)
  const [chosenLang, setChosenLang] = useState<string | null>(null)
  const versionMenu = useContextMenu()
  const removeFromLibrary = useDeleteFromLibrary()
  const deleteParts = useDeleteParts()
  const replace = useReplaceStore((s) => s.replace)
  const deviceVideo = useDeviceVideo()
  const deviceState = useOfflineVideoState()

  const { data: media, isLoading, isError, refetch, isPlaceholderData } = useQuery({
    queryKey: ['media', id],
    queryFn:  () => mediaService.getById(id!),
    enabled:  !!id,
    // The card that was clicked already knows title and artwork: show them at once
    // (the poster grows into the header), the rest arrives with the request
    placeholderData: () => {
      for (const [, data] of qc.getQueriesData<{ items?: MediaItem[] }>({ queryKey: ['media'] })) {
        const hit = data?.items?.find?.((m) => m.id === id)
        if (hit) return { ...hit, episodes: undefined, chapters: undefined } as MediaItem
      }
      return undefined
    },
  })

  const isShowType = (t?: string) => t === 'serie' || t === 'anime'

  const { data: episodesProgress = [] } = useQuery({
    queryKey: ['episodes-progress', id],
    queryFn:  () => mediaService.getEpisodesProgress(id!),
    enabled:  !!id,
  })
  // Mangas: what this account read (chapters read, page reached) — offline, nothing (reading still works)
  const readingTitle = media?.type === 'manga' || media?.type === 'webtoon'
  const { data: readRows = [] } = useQuery({
    queryKey: ['reading', id],
    queryFn:  () => readingService.of(id!),
    enabled:  !!id && readingTitle,
    retry:    false,
  })

  // Opened from one of a film's versions (a notification, an old link): the film's own page
  useEffect(() => {
    if (media && !isPlaceholderData && id && media.id !== id) navigate(`/media/${media.id}`, { replace: true })
  }, [media, isPlaceholderData, id, navigate])

  // Tab bar / sidebar: this title's library stays selected (Manga for a manga…)
  useSection(media ? libraryOf(media.type).to.split('?')[0] : null)
  // New episodes / chapters (a download running…) show up without « Analyser »
  useAutoScan(scanTypeOf(media?.type))
  // « Télécharger » and the automatic downloads: every account
  const dlKind = downloadKind(media?.type)
  const openDownload = dlKind ? () => setDlOpen(true) : undefined

  const { data: progress } = useQuery({
    queryKey: ['progress', id],
    queryFn:  () => mediaService.getProgress(id!),
    enabled:  !!id,
  })

  // "More like this": same type, sharing the main genre
  const { data: similarData } = useQuery({
    queryKey: ['media', 'similar', id, media?.type, media?.genres?.[0]],
    queryFn:  () => mediaService.getAll({ type: media!.type, genre: media!.genres[0], limit: 25, sortBy: 'rating', sortDir: 'desc' }),
    enabled:  !!media?.genres?.length,
  })
  const similar = (similarData?.items ?? []).filter((m) => m.id !== id).slice(0, 20)

  const { scanning, scan: scanLibrary } = useLibraryScan(() => void qc.invalidateQueries({ queryKey: ['media', id] }))
  const scan = () => void scanLibrary(scanTypeOf(media?.type) ?? 'manga')

  if (isLoading) {
    return (
      <Page title="" back={libraryOf()} largeTitle={false}>
        <div className="flex flex-col gap-4" aria-label="Chargement">
          <Skeleton className="w-full aspect-video max-h-[60vh] rounded-card" />
          <Skeleton className="h-8 w-1/2" />
          <Skeleton className="h-4 w-1/3" />
        </div>
      </Page>
    )
  }

  if (!media) {
    return (
      <Page title={isError ? 'Erreur' : 'Introuvable'} back={libraryOf()}>
        <EmptyState
          tone={isError ? 'error' : 'neutral'}
          icon={<AlertTriangle strokeWidth={1.25} />}
          title={isError ? 'Impossible de charger ce titre' : 'Titre introuvable'}
          message={isError ? 'Le serveur n’a pas répondu correctement. Réessaie dans un instant.' : 'Il a peut-être été retiré de la bibliothèque.'}
          action={
            <div className="flex gap-2 justify-center">
              <Button onClick={() => navigate(-1)}>Retour</Button>
              {isError && <Button variant="primary" onClick={() => refetch()}>Réessayer</Button>}
            </div>
          }
        />
      </Page>
    )
  }

  const episodes: Episode[] = media.episodes || []
  const chapters: Chapter[] = media.chapters  || []
  const seasons  = [...new Set(episodes.map((e) => e.season ?? 1))].sort((a, b) => a - b)
  const isReading = ['manga', 'webtoon'].includes(media.type)
  const isShow    = isShowType(media.type)

  // Streaming-style "next up": resume the episode in progress, or the one after the furthest
  // watched; everything watched: from the first episode again
  const progressByEpisode = new Map(episodesProgress.map((p) => [p.episodeId, p]))
  const watch = watchState(episodes, episodesProgress)
  const nextEpisode = watch.next?.episode ?? regularEpisodes(episodes)[0]
  const nextResumes  = !!watch.next?.resume
  const currentSeason = activeSeason ?? nextEpisode?.season ?? seasons[0] ?? 1
  async function markEpisodes(ids: string[], watched: boolean) {
    const rows = await mediaService.markEpisodes(id!, ids, watched)
    qc.setQueryData(['episodes-progress', id], rows)
    void qc.invalidateQueries({ queryKey: ['media', 'continue'] })
  }

  const resumeEpisode = nextEpisode

  const progressPct = progress && progress.duration
    ? Math.round((progress.progress / progress.duration) * 100)
    : 0

  // Mangas: « Continuer » — the chapter being read (at its page), else the one after the last read
  const reading = readingState(chapters, readRows, chapterVersions(chapters)[0] ?? null)
  const continueTo = reading.next ?? (chapters.length ? { chapter: [...chapters].sort((a, b) => a.chapterNumber - b.chapterNumber)[0], page: 0 } : null)
  // « 12 chapitres lus · Chapitre 13 en cours, page 7 » (nothing read yet: only the chapter in progress)
  const readingLine = !reading.started ? null : reading.finished ? 'Tous les chapitres sont lus'
    : [reading.readCount ? `${reading.readCount} chapitre${reading.readCount > 1 ? 's' : ''} lu${reading.readCount > 1 ? 's' : ''}` : null,
      reading.next?.page ? `${chapterName(reading.next.chapter)} en cours, page ${reading.next.page + 1}` : null,
    ].filter(Boolean).join(' · ') || null
  async function markChapters(ids: string[], read: boolean) {
    const rows = await readingService.mark(id!, ids, read)
    qc.setQueryData(['reading', id], rows)
  }

  // Films with several files: the version the play button starts
  const versions: MediaVersion[] = media.versions ?? []
  const currentVersion = versions.length > 1 ? pickVersion(versions, chosenVersion ?? readVersionPref(media.id), readAudioPref()) : undefined
  function chooseVersion(versionId: string) {
    setChosenVersion(versionId)
    saveVersionPref(media!.id, versionId)
  }
  const versionLine = (v: MediaVersion) => versionDetails(v, formatDuration, formatBytes)
  // Series: the language chosen, else the one the next episode would play in
  const seriesLangs = isShow ? media.versionLanguages ?? [] : []
  const known = (l: string | null | undefined) => (l && seriesLangs.some((x) => x.label === l) ? l : undefined)
  const sampleVersions = nextEpisode?.versions ?? episodes.find((e) => e.versions)?.versions ?? []
  const sampled = pickEpisodeVersion(sampleVersions, null, readAudioPref())
  const seriesLang = seriesLangs.length > 1
    ? known(chosenLang) ?? known(readSeriesLang(media.id)) ?? known(sampled && versionLang(sampled)) ?? seriesLangs[0].label
    : undefined
  function chooseLang(lang: string) {
    setChosenLang(lang)
    saveSeriesLang(media!.id, lang)
  }

  // « Garder sur cet appareil »: a film (the version the play button starts), an episode (the one the player picks)
  const filmPath = currentVersion?.filePath ?? media.filePath
  const deviceButton = !isShow && !isReading && filmPath && offlineVideoSupported()
    ? (size: string) => {
      const mark = markOf(deviceState, keyOf(media.id))
      const label = deviceMarkLabel(mark)
      return (
        <motion.button type="button" onClick={() => void deviceVideo(mark, media, filmPath)}
          whileTap={{ scale: 0.9 }} transition={spring.press}
          className={cn(size, 'shrink-0 grid place-items-center rounded-full glass-clear')}
          aria-label={label} title={label}>
          <DeviceMarkIcon mark={mark} size={phone ? 22 : 19} />
        </motion.button>
      )
    }
    : undefined
  const episodeDevice = isShow && offlineVideoSupported() ? {
    mark: (ep: Episode) => markOf(deviceState, keyOf(media.id, ep.id)),
    act:  (ep: Episode) => {
      const v = ep.versions?.length ? pickEpisodeVersion(ep.versions, readSeriesLang(media.id), readAudioPref()) : undefined
      void deviceVideo(markOf(deviceState, keyOf(media.id, ep.id)), media, v?.filePath ?? ep.filePath, ep)
    },
  } : undefined
  async function deleteVersion(v: MediaVersion) {
    if (!(await removeFromLibrary(media!, { id: v.id, label: v.label }))) return
    // The film's own file gone: its next version is the film now
    if (v.id === media!.id) {
      const next = versions.find((x) => x.id !== v.id)
      if (next) navigate(`/media/${next.id}`, { replace: true })
    }
  }
  const replaceable = canReplace(media, isAdmin)
  const versionItems = (v: MediaVersion) => [
    { label: 'Lire cette version', icon: <Play />, onSelect: () => { chooseVersion(v.id); navigate(`/player/${media!.id}?v=${v.id}`) } },
    ...(replaceable ? [{ label: 'Remplacer cette version…', icon: <RefreshCw />, onSelect: () => replace(media!, v.id) }] : []),
    ...(isAdmin ? [
      { separator: true } as const,
      { label: 'Supprimer cette version…', icon: <Trash2 />, destructive: true, onSelect: () => { void deleteVersion(v) } },
    ] : []),
  ]

  function play(episodeId?: string, chapterId?: string, version?: string, page?: number) {
    if (isReading) {
      const target = chapterId ? { id: chapterId, version, page } : continueTo
        ? { id: continueTo.chapter.id, version: continueTo.chapter.language ?? undefined, page: continueTo.page }
        : null
      if (!target) { toast.error(isAdmin ? 'Aucun chapitre : lance une analyse.' : 'Aucun chapitre pour le moment.'); return }
      navigate(`/reader/${id}?ch=${encodeURIComponent(target.id)}${target.version ? `&lang=${encodeURIComponent(target.version)}` : ''}${target.page ? `&page=${target.page}` : ''}`)
    } else if (isShow) {
      // A series is never played as a whole: always open a specific episode
      const epId = episodeId || resumeEpisode?.id || episodes[0]?.id
      if (!epId) { toast.error(isAdmin ? 'Aucun épisode : lance une analyse.' : 'Aucun épisode pour le moment.'); return }
      navigate(`/player/${id}?ep=${epId}${version ? `&v=${version}` : ''}`)
    } else {
      navigate(`/player/${media!.id}${currentVersion ? `?v=${currentVersion.id}` : ''}`)
    }
  }

  const typeLabel: Record<string, string> = {
    film: 'Film', serie: 'Série', anime: 'Anime', manga: 'Manga', webtoon: 'Webtoon',
  }

  const seasonsCount = seasons.length
  // A scan is named by its origin (« Manga », « Manhwa », « Manhua ») and « Webtoon » comes with it
  const pills = mangaPills(media)
  const metaBits = [
    ...(pills.length ? pills : [typeLabel[media.type]]),
    media.year ? String(media.year) : null,
    isShow && seasonsCount ? `${seasonsCount} saison${seasonsCount > 1 ? 's' : ''}` : null,
    isShow && episodes.length ? `${episodes.length} épisode${episodes.length > 1 ? 's' : ''}` : null,
    !isShow && media.duration ? formatDuration(media.duration) : null,
    isReading && chapters.length ? chaptersCount(chapters) : null,
  ].filter(Boolean) as string[]
  const r = rating(media.rating)

  const playLabel = isShow
    ? episodes.length === 0
      ? 'Aucun épisode'
      : !watch.started && nextEpisode?.id === regularEpisodes(episodes)[0]?.id
        ? 'Lire le premier épisode'
        : `${watch.finished ? 'Revoir' : nextResumes ? 'Reprendre' : 'Lire'} · S${nextEpisode?.season ?? 1} É${nextEpisode?.episodeNumber}`
    : isReading
      ? chapters.length === 0 ? 'Aucun chapitre'
        : !reading.started || !continueTo ? 'Commencer'
        : reading.finished ? `Relire · ${chapterName(continueTo.chapter)}`
        : `Continuer · ${chapterName(continueTo.chapter)}`
      : progress && progressPct > 0 && progressPct < 95
        ? `Reprendre · ${progressPct} %`
        : 'Lecture'
  const canPlay = !((isShow && episodes.length === 0) || (isReading && chapters.length === 0))

  const scanButton = isAdmin && (isReading || isShow) && (
    phone ? (
      <button type="button" className="w-11 h-11 grid place-items-center rounded-full text-label active:opacity-50 disabled:opacity-40" onClick={scan} disabled={scanning} aria-label="Analyser à nouveau" title="Analyser à nouveau">
        <RotateCw size={22} strokeWidth={1.75} className={scanning ? 'animate-spin' : ''} />
      </button>
    ) : (
      <Button icon={<RotateCw size={14} strokeWidth={1.75} className={scanning ? 'animate-spin' : ''} />} disabled={scanning} onClick={scan}>
        Analyser à nouveau
      </Button>
    )
  )

  return (
    <Page
      title={media.title}
      subtitle={metaBits.join(' · ')}
      back={libraryOf(media.type)}
      actions={scanButton}
      largeTitle={false}
      hero={isReading ? undefined : (
        <DetailHero
          media={media}
          facts={metaBits}
          rating={r}
          playLabel={playLabel}
          canPlay={canPlay}
          onPlay={() => play()}
          isFav={isFav}
          onFav={() => favorites.toggle(media)}
          favBusy={favorites.busy}
          onDownload={openDownload}
          onReplace={replaceable ? () => replace(media, currentVersion?.id) : undefined}
          deviceButton={deviceButton}
          upNext={nextEpisode && isShow && watch.started && !watch.finished ? `S${nextEpisode.season ?? 1}, É${nextEpisode.episodeNumber}${nextEpisode.title ? ` · ${nextEpisode.title}` : ''}` : null}
          versionMenu={seriesLang ? (
            <PullDownMenu
              label="Version"
              value={seriesLang}
              options={seriesLangs.map((l) => ({ value: l.label, label: l.label, detail: `${l.episodes} épisode${l.episodes > 1 ? 's' : ''}` }))}
              onChange={chooseLang}
              className={cn('glass-clear text-white font-semibold', phone ? 'h-9 px-4 text-[15px]' : 'h-11 pl-4 pr-3.5 text-[15px]')}
            >
              <span className="truncate max-w-[60vw] md:max-w-[220px]">{seriesLang}</span>
              <ChevronsUpDown size={15} strokeWidth={2.25} className="shrink-0 opacity-80" aria-hidden="true" />
            </PullDownMenu>
          ) : currentVersion && (
            <PullDownMenu
              label="Version"
              value={currentVersion.id}
              options={versions.map((v) => ({ value: v.id, label: v.label, detail: versionLine(v) }))}
              onChange={chooseVersion}
              className={cn('glass-clear text-white font-semibold', phone ? 'h-9 px-4 text-[15px]' : 'h-11 pl-4 pr-3.5 text-[15px]')}
            >
              <span className="truncate max-w-[60vw] md:max-w-[220px]">{currentVersion.label}</span>
              <ChevronsUpDown size={15} strokeWidth={2.25} className="shrink-0 opacity-80" aria-hidden="true" />
            </PullDownMenu>
          )}
        />
      )}
    >
      {/* ── Manga / webtoon (Apple Books until step 5): the cover filling the book, details beside it ── */}
      {isReading && (
      <section className={cn('flex gap-6 lg:gap-8 mb-8', phone ? 'flex-col items-center text-center' : 'items-start')}>
        <Artwork
          src={media.posterPath || media.backdropPath}
          alt={media.title}
          ratio={media.posterPath || !media.backdropPath ? '2 / 3' : '16 / 9'}
          cover={!!media.posterPath}
          type={media.type}
          title={media.title}
          subtitle={media.year}
          loading="eager"
          className={cn('shrink-0 rounded-small shadow-[0_14px_34px_-10px_rgba(0,0,0,0.45)]', media.posterPath || !media.backdropPath
            ? 'w-[52vw] max-w-[220px] md:w-[200px] lg:w-[240px] md:max-w-none'
            : 'w-full max-w-[420px] md:w-[360px]')}
        />
        <div className={cn('min-w-0 flex-1 flex flex-col gap-2', phone && 'items-center w-full')}>
          <p className="text-subhead text-label2">{metaBits.join(' · ')}</p>
          <h2 className="text-[28px] md:text-[34px] font-bold tracking-[-0.022em] leading-tight text-label wrap-break-word text-balance">{media.title}</h2>
          {media.originalTitle && media.originalTitle !== media.title && <p className="text-subhead text-label2">{media.originalTitle}</p>}
          {r && (
            <p className="flex items-center gap-1 text-subhead text-label2 tabular">
              <Star size={13} strokeWidth={1.75} aria-hidden="true" /> {r} / 10
              {media.voteCount ? <span>· {media.voteCount.toLocaleString('fr-FR')} votes</span> : null}
            </p>
          )}
          <div className={cn('flex gap-2 mt-3', phone ? 'flex-col w-full' : 'flex-wrap')}>
            <Button variant="primary" size={phone ? 'large' : 'regular'} icon={<Play size={14} strokeWidth={0} fill="currentColor" />} onClick={() => play()} disabled={!canPlay}>
              {playLabel}
            </Button>
            <Button size={phone ? 'large' : 'regular'} icon={isFav ? <Check size={14} strokeWidth={2} /> : <Plus size={14} strokeWidth={2} />}
              onClick={() => favorites.toggle(media)} disabled={favorites.busy} aria-pressed={isFav === true}>
              Ma liste
            </Button>
            {openDownload && (
              <Button size={phone ? 'large' : 'regular'} icon={<Download size={14} strokeWidth={2} />} onClick={openDownload}>
                Télécharger
              </Button>
            )}
          </div>
          {isReading && readingLine && <p className="text-subhead text-label2 mt-4 tabular">{readingLine}</p>}
          {nextEpisode && isShow && (
            <p className="text-subhead text-label mt-4 font-medium">
              S{nextEpisode.season ?? 1}, É{nextEpisode.episodeNumber}{nextEpisode.title ? ` · ${nextEpisode.title}` : ''}
            </p>
          )}
          <p className={cn('text-callout text-label2 max-w-[68ch]', !(nextEpisode && isShow) && !(isReading && readingLine) && 'mt-4')} style={phone ? { textAlign: 'left', alignSelf: 'stretch' } : undefined}>
            {media.overview || 'Aucun synopsis disponible.'}
          </p>
        </div>
      </section>
      )}


      {/* Episodes (series / anime) */}
      {isShow && episodes.length > 0 && (
        <EpisodesSection
          episodes={episodes}
          seasons={seasons}
          activeSeason={currentSeason}
          onSeasonChange={setActiveSeason}
          progress={progressByEpisode}
          nextEpisodeId={watch.finished ? undefined : nextEpisode?.id}
          onPlay={(epId, versionId) => play(epId, undefined, versionId)}
          onMark={markEpisodes}
          onDelete={isAdmin ? (ids, name) => deleteParts(id!, 'episodes', ids, name) : undefined}
          onDevice={episodeDevice}
        />
      )}
      {isShow && episodes.length === 0 && !isPlaceholderData && (
        <section className="bg-surface rounded-card mb-10">
          <EmptyState
            icon={<Tv strokeWidth={1.25} />}
            title="Aucun épisode trouvé"
            message={isAdmin
              ? <>Range les vidéos dans le dossier de la série (par exemple <span className="font-mono">Saison 1/S01E01.mkv</span>), puis lance une analyse.</>
              : 'Les épisodes apparaîtront ici dès qu’ils seront dans la bibliothèque.'}
            action={isAdmin && <Button variant="primary" icon={<RotateCw size={14} strokeWidth={1.75} />} loading={scanning} onClick={scan}>Analyser les épisodes</Button>}
          />
        </section>
      )}

      {/* Chapters (manga / webtoon) */}
      {isReading && !isPlaceholderData && (
        <ChaptersSection media={media} chapters={chapters} reading={reading} onMark={markChapters}
          onRead={(chapterId, version, page) => play(undefined, chapterId, version, page)} onScan={isAdmin ? scan : undefined} scanning={scanning}
          onDelete={isAdmin ? (ids, name) => deleteParts(id!, 'chapters', ids, name) : undefined} />
      )}

      {/* Automatic downloads of what comes next (off unless switched on) */}
      {(media.type === 'anime' || media.type === 'serie' || media.type === 'manga' || media.type === 'webtoon') && (
        <div className="max-w-[640px] mb-10">
          <FollowGroup mediaId={media.id} kind={media.type === 'webtoon' ? 'manga' : media.type} />
        </div>
      )}

      {/* Information */}
      {(media.genres?.length > 0 || media.year || media.duration || media.status || media.language || media.fileSize || (isReading && isAdmin) || currentVersion) ? (
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] mb-10">
        <Group header="Informations">
          {media.originalTitle && media.originalTitle !== media.title && <ListRow title="Titre original" detail={media.originalTitle} />}
          {media.genres?.length > 0 && <ListRow title="Genres" detail={media.genres.join(', ')} />}
          {media.year && <ListRow title="Année" detail={String(media.year)} />}
          {media.duration ? <ListRow title="Durée" detail={formatDuration(media.duration)} /> : null}
          {media.status && <ListRow title="Statut" detail={statusLabel(media.status)} />}
          {media.language && <ListRow title="Langue" detail={media.language.toUpperCase()} />}
          {!currentVersion && media.fileSize && media.fileSize > 0 ? <ListRow title="Taille" detail={formatBytes(media.fileSize)} /> : null}
          {/* The automatic MangaDex match can be wrong: the right work, chosen by hand */}
          {isReading && isAdmin && media.origin !== 'comics' && (
            <ListRow title="Pas le bon titre ?" subtitle="Choisir la bonne œuvre (titre, couverture, résumé)" onClick={() => setMatchOpen(true)} />
          )}
        </Group>
        {/* A film with several files (the VF from one site, the VOSTFR from another…): one title, its versions here */}
        {currentVersion && (
          <Group header="Versions" footer={isAdmin || replaceable ? `Pour ${[replaceable && 'remplacer', isAdmin && 'supprimer'].filter(Boolean).join(' ou ')} une version, touche-la longuement (clic droit sur ordinateur).` : undefined}>
            {versions.map((v) => (
              <ListRow
                key={v.id}
                title={v.label}
                subtitle={versionLine(v)}
                onClick={() => chooseVersion(v.id)}
                press={versionMenu.bind(versionItems(v), v.label)}
                aria-label={`${v.label}${v.id === currentVersion.id ? ', version choisie' : ''}`}
                accessory={v.id === currentVersion.id ? <Check size={18} strokeWidth={2.5} className="shrink-0 text-accent" aria-hidden="true" /> : undefined}
              />
            ))}
          </Group>
        )}
      </div>
      ) : null}

      {/* More like this */}
      {similar.length > 0 && <MediaRow title="Titres similaires" items={similar} />}
      {dlKind && <LibraryDownloadSheet media={media} open={dlOpen} onClose={() => setDlOpen(false)} />}
      {versionMenu.element}
      {isReading && isAdmin && media.origin !== 'comics' && <MangaMatchSheet open={matchOpen} onClose={() => setMatchOpen(false)} mediaId={media.id} />}
    </Page>
  )
}

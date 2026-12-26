import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import PageFlip, { type PageFlipHandle } from '@/components/media/PageFlip'
import { useParams, useSearchParams, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  ChevronLeft, ChevronRight, Maximize2, Minimize2, ZoomIn, ZoomOut, List as ListIcon,
} from 'lucide-react'
import Spinner from '@/components/ui/Spinner'
import Sheet from '@/components/ui/Sheet'
import SegmentedControl from '@/components/ui/SegmentedControl'
import EmptyState from '@/components/ui/EmptyState'
import Button from '@/components/ui/Button'
import { Group, ListRow } from '@/components/ui/GroupedList'
import { mediaService } from '@/services/mediaService'
import { api } from '@/services/api'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { forgetStreamToken, getStreamToken, replaceStreamToken, withStreamToken } from '@/services/streamToken'
import type { Chapter } from '@/types'
import { usePdfDocument } from '@/hooks/usePdfDocument'
import { DOUBLE_TAP_MS, tapTracker } from '@/utils/doubleTap'
import { readingService } from '@/services/readingService'
import { useQueryClient } from '@tanstack/react-query'
import { usePanZoom, useWidthZoom } from '@/components/media/readerZoom'
import { useCoarsePointer } from '@/hooks/useDevice'
import ReaderPage from '@/components/media/ReaderPage'
import { chapterVersions, versionName } from '@/components/media/chapterVersions'
import { PAGE_WIDTH, loadImagePage, prefetchPages } from '@/services/readerCache'
import { OFFLINE_PDF, isKept, noteRead, offlineManifest } from '@/services/offlineManga'

type ReadMode = 'vertical' | 'page' | 'page-rtl'

interface PageData {
  url:  string
  name: string
}

interface ChapterPagesResponse {
  success: boolean
  type:    'pdf' | 'images'
  pdfUrl?: string
  data:    PageData[]
}

/** A chapter kept for offline reading: its page list from the device (no server needed) */
async function keptChapterPages(chapterId: string): Promise<{ pages: PageData[]; pdfUrl: string | null } | null> {
  const saved = await offlineManifest(chapterId)
  if (!saved) return null
  if (saved.type === 'pdf') return { pages: [], pdfUrl: OFFLINE_PDF }
  // The pages are all in the device's cache: no address needed
  return { pages: saved.pages.map((p) => ({ name: p.name, url: '' })), pdfUrl: null }
}

async function getChapterPages(chapterId: string): Promise<{ pages: PageData[]; pdfUrl: string | null }> {
  if (isKept(chapterId)) {
    const kept = await keptChapterPages(chapterId)
    if (kept) return kept
  }
  let data: ChapterPagesResponse
  try {
    data = (await api.get<ChapterPagesResponse>(`/media/chapters/${encodeURIComponent(chapterId)}/pages`)).data
  } catch (err) {
    // No connection: the pages already read stay on the device
    const kept = (err as { response?: unknown }).response ? null : await keptChapterPages(chapterId)
    if (kept) return kept
    throw err
  }
  const token    = await getStreamToken()

  if (data.type === 'pdf' && data.pdfUrl) {
    return { pages: [], pdfUrl: withStreamToken(data.pdfUrl, token) }
  }

  return {
    // Pages prepared by the server (light WebP at the screen's width)
    pages: data.data.map((p) => ({ ...p, url: withStreamToken(`${p.url}${p.url.includes('?') ? '&' : '?'}w=${PAGE_WIDTH}`, token) })),
    pdfUrl: null,
  }
}

export default function MangaReaderPage() {
  const { id }            = useParams<{ id: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate          = useNavigate()
  const chapterId         = searchParams.get('ch') || undefined
  const langParam         = searchParams.get('lang') || undefined

  // The reading mode chosen last is kept on this device (a manga read right to left stays so)
  const [mode,       setModeRaw]    = useState<ReadMode>(() => {
    try {
      const m = localStorage.getItem('nexus-reader-mode')
      return m === 'page' || m === 'page-rtl' ? m : 'vertical'
    } catch { return 'vertical' }
  })
  const setMode = (m: ReadMode) => {
    setModeRaw(m)
    try { localStorage.setItem('nexus-reader-mode', m) } catch { /* private mode */ }
  }
  const [zoom,       setZoom]       = useState(100)
  const [currentPage, setCurrentPage] = useState(0)
  const [fullscreen,  setFullscreen]  = useState(false)
  const [showUI,      setShowUI]      = useState(true)
  const uiTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [showChapters, setShowChapters] = useState(false)
  const isDesktop   = useMediaQuery('(min-width: 1024px)')
  const lastPointer = useRef<string>('mouse')
  const flip = useRef<PageFlipHandle>(null)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const containerRef = useRef<HTMLDivElement>(null)
  // Touch screens: the reader's own zoom (two fingers, double tap), see components/media/readerZoom
  const coarse = useCoarsePointer()
  const taps = useRef(tapTracker())
  const tapTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const lastDoubleTap = useRef(0)
  const hscrollRef = useRef<HTMLDivElement>(null)
  const columnRef = useRef<HTMLDivElement>(null)
  const pageAreaRef = useRef<HTMLDivElement>(null)
  const pageContentRef = useRef<HTMLDivElement>(null)

  const { data: media } = useQuery({
    queryKey: ['media', id],
    queryFn:  () => mediaService.getById(id!),
    enabled:  !!id,
  })

  const { data: chapterData, isLoading } = useQuery({
    queryKey: ['chapter-pages', chapterId],
    queryFn:  () => getChapterPages(chapterId!),
    enabled:  !!chapterId,
  })
  const pdfUrl = chapterData?.pdfUrl ?? null
  // PDF chapters: PDF.js renders the pages; placeholders keep page count / navigation identical
  const pdf = usePdfDocument(pdfUrl, chapterId)
  const pdfPlaceholders = Array.from({ length: pdf.numPages }, (_, i) => ({ url: '', name: `page-${i + 1}` }))
  const pages = pdfUrl ? pdfPlaceholders : (chapterData?.pages ?? [])

  const scrollY = useCallback((dy: number) => {
    (fullscreen ? containerRef.current : window)?.scrollBy({ top: dy, behavior: 'instant' as ScrollBehavior })
  }, [fullscreen])
  const widthZoom = useWidthZoom({
    active: coarse && mode === 'vertical' && pages.length > 0, root: containerRef, scroller: hscrollRef,
    column: columnRef, zoom, setZoom, scrollY, pad: 56,
  })
  const panZoom = usePanZoom({
    active: coarse && mode !== 'vertical' && pages.length > 0, area: pageAreaRef, content: pageContentRef,
    resetKey: `${chapterId}-${currentPage}-${mode}`,
  })

  const chapters: Chapter[] = useMemo(() => media?.chapters || [], [media?.chapters])
  const langs = chapterVersions(chapters)
  // The version of the chapter being read (« VF », « VF Noir et blanc »), so next / previous stay in it
  const activeLang = langParam ?? chapters.find((c) => c.id === chapterId)?.language ?? langs[0] ?? null
  const filteredChapters = activeLang
    ? chapters.filter((c) => c.language === activeLang)
    : chapters
  const currentChapterIndex = filteredChapters.findIndex((c) => c.id === chapterId)
  const prevChapter = filteredChapters[currentChapterIndex - 1]
  const nextChapter = filteredChapters[currentChapterIndex + 1]

  function changeLang(l: string) {
    const first = chapters.find((c) => c.language === l)
    if (first) setSearchParams({ ch: first.id, lang: l })
  }

  // Show/hide UI on mouse move
  function handleMouseMove() {
    if (lastPointer.current !== 'mouse') return
    setShowUI(true)
    if (uiTimer.current) clearTimeout(uiTimer.current)
    uiTimer.current = setTimeout(() => setShowUI(false), 3000)
  }

  // Home-screen app: no shade behind the status bar while reading (index.css, `data-reader`)
  useEffect(() => {
    document.documentElement.dataset.reader = ''
    return () => { delete document.documentElement.dataset.reader }
  }, [])

  // Keyboard navigation (page mode)
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (mode === 'vertical') return
      // Right to left (manga): ← is the next page, like turning a paper manga
      const rtl = mode === 'page-rtl'
      const next = e.key === 'ArrowDown' || e.key === (rtl ? 'ArrowLeft' : 'ArrowRight')
      const prev = e.key === 'ArrowUp' || e.key === (rtl ? 'ArrowRight' : 'ArrowLeft')
      if (next) flip.current?.turn(1)
      if (prev) flip.current?.turn(-1)
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [mode, pages.length])

  // Offline: the kept chapters now start at this one (the ones before leave the device)
  useEffect(() => {
    if (id && chapterId) noteRead(id, chapterId, chapters.find((c) => c.id === chapterId)?.language ?? null)
  }, [id, chapterId, chapters])

  // ── Reading progress (per account): the page reached, the last page makes the chapter read ──
  const qc = useQueryClient()
  // Where « Continuer » left off (title page), for the chapter it opened
  const startPage = Math.max(0, Number(searchParams.get('page')) || 0)
  // Vertical reading: the page in the middle of the screen (the last one once the chapter's end shows)
  const [vPage, setVPage] = useState(0)
  useEffect(() => { setVPage(0) }, [chapterId])
  useEffect(() => {
    if (mode !== 'vertical' || !pages.length) return
    const target: HTMLElement | Window = fullscreen && containerRef.current ? containerRef.current : window
    let raf = 0
    const onScroll = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const kids = [...(columnRef.current?.children ?? [])] as HTMLElement[]
        if (!kids.length) return
        const h = window.innerHeight
        if (kids[kids.length - 1].getBoundingClientRect().bottom <= h + 2) { setVPage(kids.length - 1); return }
        setVPage(Math.max(0, kids.findIndex((k) => k.getBoundingClientRect().bottom > h / 2)))
      })
    }
    target.addEventListener('scroll', onScroll, { passive: true })
    return () => { target.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf) }
  }, [mode, pages.length, fullscreen, chapterId])
  // Opened at the page where it was left (else at the top)
  const placed = useRef<string | null>(null)
  useEffect(() => {
    if (!chapterId || !pages.length || placed.current === chapterId) return
    placed.current = chapterId
    const p = Math.min(startPage, pages.length - 1)
    if (mode !== 'vertical') { setCurrentPage(p); return }
    setVPage(p)
    const column = columnRef.current
    const keep = () => (column?.children[p] as HTMLElement | undefined)?.scrollIntoView({ block: 'start' })
    if (p === 0 || !column) {
      const raf = requestAnimationFrame(() => (fullscreen && containerRef.current ? containerRef.current : window).scrollTo({ top: 0 }))
      return () => cancelAnimationFrame(raf)
    }
    // The pages above arrive after and grow (a webtoon strip: thousands of pixels); Safari does not keep
    // the view where it was: the page stays at the top until the reader moves (or 15 s)
    const raf = requestAnimationFrame(keep)
    const ro = new ResizeObserver(keep)
    ro.observe(column)
    const events = ['touchstart', 'wheel', 'keydown', 'pointerdown'] as const
    const stop = () => {
      ro.disconnect(); clearTimeout(timer); cancelAnimationFrame(raf)
      events.forEach((ev) => window.removeEventListener(ev, stop, true))
    }
    events.forEach((ev) => window.addEventListener(ev, stop, { capture: true, passive: true }))
    const timer = setTimeout(stop, 15_000)
    return stop
  }, [chapterId, pages.length, mode, startPage, fullscreen])
  const readPage = mode === 'vertical' ? vPage : currentPage
  const pendingSave = useRef<{ ch: string; page: number; total: number } | null>(null)
  const lastSaved = useRef('')
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const flushSave = useCallback(() => {
    clearTimeout(saveTimer.current)
    const p = pendingSave.current
    pendingSave.current = null
    if (!p || lastSaved.current === `${p.ch}:${p.page}`) return
    lastSaved.current = `${p.ch}:${p.page}`
    // (no connection: not kept, the reading goes on)
    readingService.save(p.ch, p.page, p.total)
      .then(() => { if (id) void qc.invalidateQueries({ queryKey: ['reading', id] }) })
      .catch(() => { lastSaved.current = '' })
  }, [id, qc])
  useEffect(() => {
    if (!chapterId || !pages.length || placed.current !== chapterId) return
    pendingSave.current = { ch: chapterId, page: Math.min(readPage, pages.length - 1), total: pages.length }
    clearTimeout(saveTimer.current)
    // The end of the chapter: read at once; else a moment later (pages turned quickly: one save)
    if (readPage >= pages.length - 1) flushSave()
    else saveTimer.current = setTimeout(flushSave, 1500)
  }, [chapterId, readPage, pages.length, flushSave])
  // Leaving the chapter or the reader: the page reached is kept
  useEffect(() => () => flushSave(), [chapterId, flushSave])

  // Touch: a tap toggles the reader UI — a moment later, in case it is a double tap (zoom)
  function toggleSoon() {
    clearTimeout(tapTimer.current)
    // (the click of the double tap's second tap comes right after it)
    if (performance.now() - lastDoubleTap.current < 200) return
    tapTimer.current = setTimeout(() => {
      if (uiTimer.current) clearTimeout(uiTimer.current)
      setShowUI((v) => !v)
    }, DOUBLE_TAP_MS)
  }
  useEffect(() => () => clearTimeout(tapTimer.current), [])
  function handleTap(e: React.MouseEvent) {
    if (lastPointer.current === 'mouse') return
    if ((e.target as HTMLElement).closest('button, a, input')) return
    toggleSoon()
  }
  // Double tap: zoomed in → back to the page's size; else zoomed in where tapped
  function handleDoubleTap(p: { x: number; y: number }) {
    clearTimeout(tapTimer.current)
    lastDoubleTap.current = performance.now()
    if (mode === 'vertical') widthZoom.doubleTap(p)
    else panZoom.doubleTap(p)
  }

  function changeChapter(chap: Chapter) {
    setShowChapters(false)
    const params: Record<string, string> = { ch: chap.id }
    if (activeLang) params.lang = activeLang
    setSearchParams(params)
    setCurrentPage(0)
    containerRef.current?.scrollTo(0, 0)
    window.scrollTo(0, 0)
  }

  // Proportions of the pages already shown (the page turn draws them at their real size)
  const [ratios, setRatios] = useState<Record<string, number>>({})
  const ratioOf = (i: number) => ratios[`${chapterId}-${i + 1}`] ?? (pdfUrl ? pdf.ratio(i + 1) : undefined) ?? 0.68
  /** Page image: device cache first; PDF pages drawn by PDF.js, image pages downloaded once */
  const loadPage = (n: number, url: string) => () =>
    pdfUrl ? pdf.render(n) : loadImagePage(chapterId ?? '', n, url).catch(async (e: { status?: number }) => {
      // The reader stayed open longer than the reading token lasts (6 h): a new one, and the page again
      if (e.status !== 401) throw e
      forgetStreamToken()
      const fresh = replaceStreamToken(url, await getStreamToken())
      void qc.invalidateQueries({ queryKey: ['chapter-pages', chapterId] })
      return loadImagePage(chapterId ?? '', n, fresh)
    }).then((b) => {
      // Like manga sites: the next pages are already coming while this one is read
      void prefetchPages(chapterId ?? '', pages.slice(n, n + 4).map((p, i) => ({ n: n + 1 + i, url: p.url })))
      return URL.createObjectURL(b)
    })

  const barBtn = 'w-9 h-9 grid place-items-center rounded-full text-white/85 hover:text-white hover:bg-white/10 active:bg-white/20'
  const chapterLabel = (c: Chapter) => c.title || `Chapitre ${c.chapterNumber}`
  const current = filteredChapters[currentChapterIndex]
  const pill = 'px-3.5 min-h-[32px] rounded-full text-[13px] font-medium'

  const chapterList = (
    <>
      {(
        <Group header="Mode de lecture" className="mb-6">
          {([['vertical', 'Défilement vertical'], ['page', 'Page par page'], ['page-rtl', 'Page par page, de droite à gauche']] as const).map(([m, label]) => (
            <ListRow key={m} title={label} onClick={() => setMode(m)} accessory={mode === m ? <span className="text-accent font-semibold" aria-label="Sélectionné">✓</span> : undefined} />
          ))}
        </Group>
      )}
      {langs.length > 1 && (
        <SegmentedControl full label="Version" value={activeLang} onChange={changeLang}
          options={langs.map((l) => ({ value: l, label: versionName(l, langs) }))} className="mb-4" />
      )}
      <Group>
        {filteredChapters.map((chap) => (
          <ListRow
            key={chap.id}
            onClick={() => { changeChapter(chap); setShowChapters(false) }}
            selected={chap.id === chapterId}
            title={chapterLabel(chap)}
            detail={chap.id === chapterId ? 'En cours' : chap.pageCount ? `${chap.pageCount} p.` : undefined}
          />
        ))}
      </Group>
    </>
  )

  return (
    <div
      ref={containerRef}
      className={`${fullscreen ? 'fixed inset-0 z-50 overflow-y-auto' : 'min-h-dvh'} flex flex-col select-none bg-black`}
      onMouseMove={handleMouseMove}
      onPointerDown={(e) => { lastPointer.current = e.pointerType }}
      onPointerDownCapture={(e) => taps.current.down(e)}
      onPointerUpCapture={(e) => {
        if (taps.current.up(e) && !(e.target as HTMLElement).closest('button, a, input')) handleDoubleTap({ x: e.clientX, y: e.clientY })
      }}
      onPointerCancelCapture={() => taps.current.cancel()}
      onDoubleClick={(e) => {
        if (lastPointer.current === 'mouse' && zoom !== 100 && !(e.target as HTMLElement).closest('button, a, input')) setZoom(100)
      }}
      onClick={handleTap}
    >
      {/* Top bar: appears on move / tap, fades while reading */}
      <div
        // Apple Books: the reading chrome floats in clear glass and fades away while reading
        className="fixed z-30 left-2.5 right-2.5 flex items-center gap-2 px-2 min-h-[48px] rounded-menu glass-media transition-[opacity,transform] duration-300"
        style={{ top: 'calc(env(safe-area-inset-top, 0px) + 8px)', opacity: showUI ? 1 : 0, transform: showUI ? 'none' : 'translateY(-6px)', pointerEvents: showUI ? 'auto' : 'none' }}
        onClick={(e) => e.stopPropagation()}
      >
        <button type="button" className="flex items-center min-h-[44px] pr-2 text-[17px] md:text-body text-white/90 hover:text-white min-w-0" onClick={() => navigate(`/media/${id}`)} aria-label="Retour">
          <ChevronLeft size={24} strokeWidth={2} className="shrink-0" aria-hidden="true" />
          <span className="truncate max-w-[30vw] md:max-w-[240px]">{media?.title ?? 'Retour'}</span>
        </button>
        <span className="flex-1 min-w-0 text-center text-subhead text-white/70 truncate max-md:text-right max-md:pr-1">{current ? chapterLabel(current) : ''}</span>
        <div className="flex items-center gap-1 shrink-0 **:[[role=radiogroup]]:bg-white/10 [--seg-on:rgba(255,255,255,.28)] **:[[role=radio]]:text-white">
          {isDesktop && (
            <SegmentedControl
              label="Mode de lecture"
              value={mode}
              onChange={(m) => setMode(m as ReadMode)}
              options={[
                { value: 'vertical', label: 'Défilement', title: 'Défilement vertical' },
                { value: 'page', label: 'Page', title: 'Page par page' },
                { value: 'page-rtl', label: '← Manga', title: 'Page par page, de droite à gauche' },
              ]}
              className="max-sm:**:[[role=radio]]:px-2"
            />
          )}
          {isDesktop && (
            <>
              <button type="button" className={barBtn} onClick={() => setZoom((z) => Math.max(50, z - 10))} aria-label="Zoom arrière"><ZoomOut size={16} strokeWidth={1.5} /></button>
              <button type="button" className="text-caption text-white/70 tabular w-12 whitespace-nowrap text-center hover:text-white" onClick={() => setZoom(100)} title="Taille réelle">{zoom} %</button>
              <button type="button" className={barBtn} onClick={() => setZoom((z) => Math.min(200, z + 10))} aria-label="Zoom avant"><ZoomIn size={16} strokeWidth={1.5} /></button>
            </>
          )}
          {!isDesktop && (
            <button type="button" className={barBtn} onClick={() => setShowChapters(true)} aria-label="Options de lecture et chapitres"><ListIcon size={18} strokeWidth={1.5} /></button>
          )}
          <button type="button" className={barBtn} onClick={() => setFullscreen((f) => !f)} aria-label={fullscreen ? 'Quitter le plein écran' : 'Plein écran'}>
            {fullscreen ? <Minimize2 size={16} strokeWidth={1.5} /> : <Maximize2 size={16} strokeWidth={1.5} />}
          </button>
        </div>
      </div>

      {/* Content */}
      {isLoading || (pdfUrl && !pdf.error && pdf.numPages === 0) ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 min-h-dvh text-white/80" role="status">
          <Spinner size={32} color="rgba(255,255,255,.85)" />
          {pdfUrl && <span className="text-[13px]">Ouverture du chapitre…</span>}
        </div>
      ) : pdfUrl && pdf.error ? (
        <div className="flex-1 grid place-items-center min-h-dvh text-white [--label:#f5f5f7] [--label-2:#98989d] [--label-3:#636366]">
          <EmptyState tone="error" title="Ce PDF ne peut pas être affiché" message={`${pdf.error}. Tu peux le télécharger pour le lire ailleurs.`}
            action={pdfUrl === OFFLINE_PDF ? undefined : <a className="inline-flex items-center px-4 min-h-[32px] rounded-full bg-white text-black text-[13px] font-medium" href={pdfUrl} target="_blank" rel="noopener noreferrer">Ouvrir le PDF</a>} />
        </div>
      ) : pages.length === 0 ? (
        <div className="flex-1 grid place-items-center min-h-dvh text-white [--label:#f5f5f7] [--label-2:#98989d] [--label-3:#636366]">
          <EmptyState title="Ce chapitre est vide" message="Aucune page n’a été trouvée. Lance une analyse depuis la page du manga." action={<Button onClick={() => navigate(`/media/${id}`)}>Retour à la fiche</Button>} />
        </div>
      ) : mode === 'vertical' ? (
        <div style={{ minHeight: '100dvh' }}>
          {/* Touch screens: the zoom is the column's width (both scrolls stay the browser's own) */}
          <div ref={hscrollRef} className="overflow-x-auto overflow-y-hidden scrollbar-none" style={coarse ? { touchAction: 'pan-x pan-y' } : undefined}>
            {/* No space between the pages: a webtoon is one long drawing cut in strips */}
            <div ref={columnRef} className="flex flex-col items-center pt-14 pb-8" style={{ minHeight: '100dvh', width: coarse ? `${zoom}%` : undefined }}>
              {pages.map((page, i) => (
                <ReaderPage
                  key={`${chapterId}-${i}`}
                  n={i + 1}
                  load={loadPage(i + 1, page.url)}
                  ratio={pdfUrl ? pdf.ratio(i + 1) : undefined}
                  revoke={!pdfUrl}
                  eager={i >= startPage && i < startPage + 2}
                  className="block"
                  style={coarse ? { width: '100%', maxWidth: `${9 * zoom}px` } : { width: isDesktop ? `${zoom}%` : '100%', maxWidth: '900px' }}
                />
              ))}
            </div>
          </div>
          <div className="flex flex-wrap justify-center gap-3 mt-2 mb-8 px-4" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }} onClick={(e) => e.stopPropagation()}>
            {prevChapter && <button type="button" className={`${pill} bg-white/15 text-white hover:bg-white/25`} onClick={() => changeChapter(prevChapter)}>Chapitre précédent</button>}
            {nextChapter && <button type="button" className={`${pill} bg-white text-black`} onClick={() => changeChapter(nextChapter)}>Chapitre suivant</button>}
          </div>
        </div>
      ) : (
        <div ref={pageAreaRef} className="flex-1 relative overflow-hidden" style={{ minHeight: '100dvh' }}>
          {/* Page by page: a paper page that folds under the finger (tap the edges, or drag it);
              touch screens: enlarged with two fingers / a double tap, moved with one */}
          <div ref={pageContentRef} className="absolute inset-0">
          <PageFlip
            key={chapterId}
            ref={flip}
            page={currentPage}
            count={pages.length}
            rtl={mode === 'page-rtl'}
            widthFraction={isDesktop ? zoom / 100 : 1}
            ratioOf={ratioOf}
            instant={reducedMotion}
            onChange={setCurrentPage}
            onCenterTap={() => { if (lastPointer.current !== 'mouse') toggleSoon() }}
            isLocked={panZoom.locked}
            render={(i) => (
              <div className="w-full h-full" onLoadCapture={(e) => {
                const img = e.target as HTMLImageElement
                const k = `${chapterId}-${i + 1}`
                if (img.naturalWidth && img.naturalHeight) setRatios((r) => (r[k] ? r : { ...r, [k]: img.naturalWidth / img.naturalHeight }))
              }}>
                <ReaderPage
                  n={i + 1}
                  load={loadPage(i + 1, pages[i].url)}
                  ratio={pdfUrl ? pdf.ratio(i + 1) : undefined}
                  revoke={!pdfUrl}
                  eager
                  className="object-contain"
                  style={{ width: '100%', height: '100%' }}
                />
              </div>
            )}
          />
          </div>
          {isDesktop && (() => {
            // Right to left (manga): the next page is on the left
            const rtl = mode === 'page-rtl'
            const prev = () => flip.current?.turn(-1)
            const next = () => flip.current?.turn(1)
            const side = (which: 'left' | 'right') => {
              const isNext = (which === 'left') === rtl
              return (
                <button type="button" className={`absolute z-10 ${which === 'left' ? 'left-3' : 'right-3'} top-1/2 -translate-y-1/2 w-10 h-10 grid place-items-center rounded-full glass-media disabled:opacity-0 transition-opacity`} style={{ opacity: showUI ? 1 : 0 }}
                  onClick={(e) => { e.stopPropagation(); if (isNext) next(); else prev() }}
                  disabled={isNext ? currentPage >= pages.length - 1 : currentPage === 0}
                  aria-label={isNext ? 'Page suivante' : 'Page précédente'}>
                  {which === 'left' ? <ChevronLeft size={20} strokeWidth={1.75} /> : <ChevronRight size={20} strokeWidth={1.75} />}
                </button>
              )
            }
            return <>{side('left')}{side('right')}</>
          })()}
        </div>
      )}

      {/* Bottom bar (page modes): position, page count, chapters */}
      {mode !== 'vertical' && pages.length > 0 && (
        <div
          className="fixed z-30 left-2.5 right-2.5 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-[min(640px,calc(100%-32px))] rounded-menu glass-media px-4 pt-2.5 pb-3 transition-[opacity,transform] duration-300"
          style={{ bottom: 'max(10px, env(safe-area-inset-bottom))', opacity: showUI ? 1 : 0, transform: showUI ? 'none' : 'translateY(6px)', pointerEvents: showUI ? 'auto' : 'none' }}
          onClick={(e) => e.stopPropagation()}
        >
          <input
            type="range"
            min={1}
            max={pages.length}
            value={currentPage + 1}
            onChange={(e) => setCurrentPage(Number(e.target.value) - 1)}
            className="w-full mb-2"
            style={{ accentColor: 'white', direction: mode === 'page-rtl' ? 'rtl' : 'ltr' }}
            aria-label="Page"
            aria-valuetext={`Page ${currentPage + 1} sur ${pages.length}`}
          />
          <div className="flex items-center justify-between gap-2">
            <div className="flex-1">{prevChapter && <button type="button" className={`${pill} bg-white/15 hover:bg-white/25`} onClick={() => changeChapter(prevChapter)}>Précédent</button>}</div>
            <span className="text-caption text-white/70 tabular">Page {currentPage + 1} sur {pages.length}</span>
            <div className="flex-1 flex justify-end">{nextChapter && <button type="button" className={`${pill} bg-white text-black`} onClick={() => changeChapter(nextChapter)}>Suivant</button>}</div>
          </div>
        </div>
      )}

      {/* Chapters: side panel on desktop (with the bars), bottom sheet on phones */}
      {isDesktop && filteredChapters.length > 0 && (
        <aside
          aria-label="Chapitres"
          className="fixed right-2.5 bottom-2.5 w-60 z-20 overflow-y-auto rounded-menu glass-media transition-transform duration-slow ease-sheet"
          style={{ top: 66, transform: showUI ? 'none' : 'translateX(calc(100% + 16px))' }}
          onClick={(e) => e.stopPropagation()}
        >
          <p className="px-4 pt-4 pb-2 text-caption font-semibold text-white/60">Chapitres · {filteredChapters.length}</p>
          {langs.length > 1 && (
            <div className="flex gap-1 px-3 pb-2">
              {langs.map((l) => (
                <button key={l} type="button" onClick={() => changeLang(l)} aria-pressed={activeLang === l}
                  className={`px-2 min-h-[24px] rounded-small text-caption font-medium ${activeLang === l ? 'bg-white/25 text-white' : 'text-white/60 hover:bg-white/10'}`}>{versionName(l, langs)}</button>
              ))}
            </div>
          )}
          <ul className="pb-4 px-2">
            {filteredChapters.map((chap) => (
              <li key={chap.id}>
                <button type="button" onClick={() => changeChapter(chap)} aria-current={chap.id === chapterId ? 'true' : undefined}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 h-8 rounded-small text-body text-left ${chap.id === chapterId ? 'bg-accent text-white' : 'text-white/80 hover:bg-white/10'}`}>
                  <span className="truncate">{chapterLabel(chap)}</span>
                  {chap.pageCount ? <span className="text-caption opacity-60 tabular">{chap.pageCount} p.</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </aside>
      )}
      {!isDesktop && (
        <Sheet open={showChapters} onClose={() => setShowChapters(false)} title="Lecture">
          {chapterList}
        </Sheet>
      )}
    </div>
  )
}

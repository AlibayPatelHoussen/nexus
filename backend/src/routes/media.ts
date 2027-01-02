import { Router, Response } from 'express'
import type { Request } from '../types/http'
import asyncHandler from 'express-async-handler'
import { authenticate, requireAdmin, requireMedia } from '../middleware/auth'
import { syncImdb } from '../services/imdb'
import { logger } from '../utils/logger'
import { MediaService } from '../services/media'
import { canReplaceFilm } from '../services/downloadFiles'
import { deleteChapters, deleteEpisodes, deleteMediaEverywhere } from '../services/libraryDelete'
import { MediaScanner, hasTmdbKey } from '../services/scanner'
import { isLibraryType, quickScan, scanLibrary } from '../services/libraryScan'
import { missingSummary } from '../services/missingTitles'
import { ConflictError } from '../utils/errors'
import { markChapters, readingOf, saveReading } from '../services/readProgress'
import { markEpisodes } from '../services/watchedEpisodes'
import { mangaCandidates, setMangaMatch } from '../services/mangaMatch'

const router = Router()
// The media library: accounts that have the media
router.use(authenticate, requireMedia)

router.get('/', asyncHandler(async (req: Request, res: Response) => {
  const { type, genre, year, search, page, limit, sortBy, sortDir } = req.query
  const result = await MediaService.getAll({
    type: type as string, genre: genre as string, search: search as string,
    year: year ? parseInt(year as string) : undefined,
    page: page ? parseInt(page as string) : 1,
    limit: limit ? parseInt(limit as string) : 24,
    sortBy: sortBy as 'title' | 'year' | 'rating' | 'created_at',
    sortDir: sortDir as 'asc' | 'desc',
  })
  res.json({ success: true, data: result })
}))

// « À la une »: a random draw among every title of this type, a new one each hour
router.get('/featured', asyncHandler(async (req: Request, res: Response) => {
  const type = String(req.query.type ?? '')
  if (!['film', 'serie', 'anime', 'manga', 'webtoon', 'youtube'].includes(type)) {
    res.status(400).json({ success: false, error: 'Unknown type' }); return
  }
  res.set('Cache-Control', 'no-store')
  res.json({ success: true, data: await MediaService.getFeatured(type, Number(req.query.count) || 8) })
}))

router.get('/recent',   asyncHandler(async (req: Request, res: Response) => {
  const items = await MediaService.getRecentlyAdded(req.query.type as string, parseInt(req.query.limit as string || '12'))
  res.json({ success: true, data: items })
}))

// Whether metadata (posters, synopsis) can be fetched — shown in the UI when missing
router.get('/metadata/status', (_req: Request, res: Response) => {
  res.json({ success: true, data: { tmdb: hasTmdbKey() } })
})

router.get('/continue', asyncHandler(async (req: Request, res: Response) => {
  const items = await MediaService.getContinueWatching(req.user!.userId)
  res.json({ success: true, data: items })
}))

router.delete('/:id/continue', asyncHandler(async (req: Request, res: Response) => {
  await MediaService.dismissContinue(req.user!.userId, req.params.id)
  res.json({ success: true })
}))

router.get('/favorites', asyncHandler(async (req: Request, res: Response) => {
  const items = await MediaService.getFavorites(req.user!.userId)
  res.json({ success: true, data: items })
}))

router.post('/:id/favorite', asyncHandler(async (req: Request, res: Response) => {
  const isFav = await MediaService.toggleFavorite(req.user!.userId, req.params.id)
  res.json({ success: true, data: { isFavorite: isFav } })
}))

router.get('/genres', asyncHandler(async (req: Request, res: Response) => {
  const genres = await MediaService.getGenres(req.query.type as string)
  res.json({ success: true, data: genres })
}))

router.post('/:id/progress', asyncHandler(async (req: Request, res: Response) => {
  const { progress, duration, episodeId } = req.body
  await MediaService.saveProgress(req.user!.userId, req.params.id, progress, duration, episodeId)
  res.json({ success: true })
}))

router.get('/:id/episodes/progress', asyncHandler(async (req: Request, res: Response) => {
  const items = await MediaService.getEpisodesProgress(req.user!.userId, req.params.id)
  res.json({ success: true, data: items })
}))
// Séries / animes: « Marquer comme vu / non vu » ({ episodeIds, watched })
router.post('/:id/episodes/watched', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await markEpisodes(req.user!.userId, req.params.id, req.body?.episodeIds, req.body?.watched) })
}))

// Mangas: what this account read (chapters, page reached), « Marquer comme lu », the reader's page
router.get('/:id/reading', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await readingOf(req.user!.userId, req.params.id) })
}))
router.post('/:id/reading', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await markChapters(req.user!.userId, req.params.id, req.body?.chapterIds, req.body?.read) })
}))
router.post('/chapters/:chapterId/reading', asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await saveReading(req.user!.userId, req.params.chapterId, req.body?.page, req.body?.total) })
}))

router.get('/:id/progress', asyncHandler(async (req: Request, res: Response) => {
  const prog = await MediaService.getProgress(req.user!.userId, req.params.id, req.query.episodeId as string)
  res.json({ success: true, data: prog })
}))

// Full scans and the clean-up: admins, one at a time (the libraries of the other accounts refresh by
// themselves when a page opens: /scan/:type/auto)
router.post('/scan', requireAdmin, asyncHandler((_req, res) => {
  const running = MediaScanner.isRunning()
  if (running) throw new ConflictError(`A scan is already running (${running})`)
  MediaScanner.exclusive('all', () => MediaScanner.scanAll())
    .catch((err: unknown) => logger.error('Scan error', { err }))
  res.status(202).json({ success: true, message: 'Scan started' })
}))

// IMDb ids + ratings now (otherwise daily)
router.post('/imdb/refresh', requireAdmin, asyncHandler(async (_req, res: Response) => {
  res.json({ success: true, data: await syncImdb() })
}))

// « Nettoyer »: what it would forget (GET), then does it (POST, with the number the admin was told: when
// more titles went missing since, a large loss is not taken for granted)
router.get('/prune', requireAdmin, asyncHandler(async (_req, res: Response) => {
  res.json({ success: true, data: await missingSummary() })
}))
router.post('/prune', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  const told = Number(req.body?.missing) || 0
  const data = await MediaScanner.exclusive('prune', async () => {
    const removed = await MediaScanner.pruneDeleted(undefined, (await missingSummary()).missing <= told)
    return { removed, kept: MediaScanner.report.kept }
  })
  res.json({ success: true, data })
}))

// Automatic scan when a library page opens: quick (no online lookup for known titles),
// skipped while another scan runs or when this library was scanned less than 10 s ago
const AUTO_SCAN_MIN_MS = () => Number(process.env.AUTO_SCAN_MIN_MS) || 10_000

router.post('/scan/:type/auto', asyncHandler(async (req: Request, res: Response) => {
  const type = req.params.type
  if (!isLibraryType(type)) { res.status(400).json({ success: false, error: 'Unknown type' }); return }
  if (MediaScanner.isRunning()) { res.json({ success: true, data: { skipped: 'running' } }); return }
  const last = Math.max(MediaScanner.lastDone.get(type) ?? 0, MediaScanner.lastDone.get('all') ?? 0)
  if (Date.now() - last < AUTO_SCAN_MIN_MS()) { res.json({ success: true, data: { skipped: 'recent' } }); return }
  try {
    res.json({ success: true, data: { scanned: await quickScan(type) } })
  } catch (err) {
    if (err instanceof ConflictError) { res.json({ success: true, data: { skipped: 'running' } }); return }
    throw err
  }
}))

router.post('/scan/:type', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  const type = req.params.type
  if (!isLibraryType(type)) { res.status(400).json({ success: false, error: 'Unknown type' }); return }
  res.json({ success: true, data: await scanLibrary(type) })
}))

// « Pas le bon titre ? » (mangas, admins): MangaDex's works for it, then the one chosen
router.get('/:id/manga-matches', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await mangaCandidates(req.params.id, req.query.q) })
}))
router.post('/:id/manga-match', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await setMangaMatch(req.params.id, req.body?.mangadexId) })
}))

// « Supprimer » on episodes (with their versions) / chapters of a title: their files and rows, the title stays
router.post('/:id/episodes/delete', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await deleteEpisodes(req.params.id, req.body?.ids) })
}))
router.post('/:id/chapters/delete', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await deleteChapters(req.params.id, req.body?.ids) })
}))

// Deletes the title everywhere: files on the disk, library, downloads, follow (services/libraryDelete.ts);
// a film with all its versions, or ?only=1 that version alone (« Supprimer cette version »)
router.delete('/:id', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  const only = req.query.only === '1' || req.query.only === 'true'
  res.json({ success: true, data: await deleteMediaEverywhere(req.params.id, only) })
}))

router.get('/:id', asyncHandler(async (req: Request, res: Response) => {
  const item = await MediaService.getById(req.params.id)
  if (!item) { res.status(404).json({ success: false, error: 'Not found' }); return }
  // « Remplacer » on its page
  const replaceable = item.type === 'film' && await canReplaceFilm(item, req.user!)
  res.json({ success: true, data: replaceable ? { ...item, replaceable } : item })
}))

export default router

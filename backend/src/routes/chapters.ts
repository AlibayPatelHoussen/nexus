import { Router, Response } from 'express'
import type { Request } from '../types/http'
import asyncHandler from 'express-async-handler'
import { authenticate, authenticateStream, requireMedia } from '../middleware/auth'
import { query } from '../config/database'
import fs from 'fs/promises'
import { chapterKind } from '../services/chapters'
import { hasPdfTools, pageCount, pageImage, pageWidth, warmNext } from '../services/pageImages'
import { isGone } from '../utils/fsErrors'
import { isLibraryFile } from '../utils/libraryFolders'
import { logger } from '../utils/logger'

const router = Router()

async function chapterPath(id: string): Promise<string | null> {
  const { rows } = await query('SELECT folder_path FROM chapters WHERE id = $1', [id])
  return (rows[0]?.folder_path as string | undefined) ?? null
}

// ─── One page, ready to read (WebP at the reader's width, converted once) ───
// Media elements cannot send headers: stream token in the query string.
router.get('/chapters/:id/page/:n', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const file = await chapterPath(req.params.id)
  if (!file) { res.status(404).json({ success: false, error: 'Chapter not found' }); return }
  if (req.user!.role !== 'admin' && !(await isLibraryFile(file))) {
    res.status(403).json({ success: false, error: 'Outside the media library' }); return
  }
  const n = Number(req.params.n)
  if (!Number.isInteger(n) || n < 1) { res.status(400).json({ success: false, error: 'Bad page number' }); return }
  if (chapterKind(file) === 'pdf' && !(await hasPdfTools())) {
    res.status(501).json({ success: false, error: 'poppler-utils manquant sur le serveur' }); return
  }
  const width = pageWidth(req.query.w)
  try {
    const out = await pageImage(req.params.id, file, n, width)
    res.setHeader('Content-Type', out.endsWith('.jpg') ? 'image/jpeg' : 'image/webp')
    // Same URL = same image (the file version is in the cache name): keep it
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
    res.sendFile(out, { dotfiles: 'allow' })
    pageCount(file).then((total) => warmNext(req.params.id, file, n, width, total)).catch(() => {})
  } catch (e) {
    const status = (e as { status?: number }).status ?? 500
    if (status === 500) logger.warn(`Manga page ${n} of chapter ${req.params.id} (${file}) unreadable: ${(e as Error).message}`)
    res.status(status).json({ success: false, error: status === 404 ? 'Page introuvable' : 'Page illisible' })
  }
}))

router.use(authenticate, requireMedia)

router.get('/chapters/:id/pages', asyncHandler(async (req: Request, res: Response) => {
  const { rows } = await query(
    'SELECT folder_path FROM chapters WHERE id = $1',
    [req.params.id],
  )

  if (!rows[0]) { res.status(404).json({ success: false, error: 'Chapter not found' }); return }

  const folderPath = rows[0].folder_path as string
  const kind = chapterKind(folderPath)

  try {
    // PDF without poppler on the server: the reader draws it (PDF.js)
    if (kind === 'pdf' && !(await hasPdfTools())) {
      await fs.access(folderPath)
      res.json({ success: true, type: 'pdf', pdfUrl: `/api/files/stream?path=${encodeURIComponent(folderPath)}`, data: [] })
      return
    }
    // Every kind (image folder, CBZ, PDF): light pages prepared by the server
    const total = await pageCount(folderPath)
    res.json({
      success: true,
      type: 'images',
      data: Array.from({ length: total }, (_, i) => ({ name: `page-${i + 1}`, url: `/api/media/chapters/${req.params.id}/page/${i + 1}` })),
    })
  } catch (err) {
    if (!isGone(err)) logger.warn(`Chapter ${req.params.id} (${folderPath}) unreadable: ${(err as Error).message}`)
    res.status(404).json({ success: false, error: 'Fichiers du chapitre introuvables : relance un scan du manga' })
  }
}))

export default router

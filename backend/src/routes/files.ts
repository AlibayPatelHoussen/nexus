import { Router, Response } from 'express'
import type { Request } from '../types/http'
import asyncHandler from 'express-async-handler'
import multer from 'multer'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { owner, sudoRun, withSudo } from '../utils/sudo'

import { authenticate, authenticateCastStream, authenticateStream, requireAdmin, requireMedia } from '../middleware/auth'
import { forgetPaths } from '../services/libraryDelete'
import { probeLimiter, sudoLimiter } from '../middleware/rateLimit'
import { elevatedDelete } from '../services/elevatedDelete'
import { FilesService, assertAllowed, sanitizePath, secretReason } from '../services/files'
import { DLNA_STREAM_HEADERS } from '../services/cast'
import { planZip, sendZip, zipName } from '../services/zipDownload'
import { contentDisposition } from '../utils/contentDisposition'
import { isLibraryFile } from '../utils/libraryFolders'
import { openToRead, send } from '../utils/sendFile'
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors'
import { query } from '../config/database'
import { archivePages, chapterKind } from '../services/chapters'
import { audioTracks, listSubtitles, subtitleVtt } from '../services/subtitles'
import { sheetFile, trickplay } from '../services/trickplay'
import {
  decide, getJob, hasFfmpeg, jobStatus, probe, rewritePlaylist, segmentFile, startJob, stopJob,
  vodPlaylist, waitForPlaylist, type ClientCaps,
} from '../services/transcode'

/** Upload into a folder Nexus cannot write to: received in `tmp`, moved with sudo */
interface SudoUploadRequest extends Request {
  uploadDir?:  Promise<string>
  sudoUpload?: { tmp: string; dest: string }
}

const router = Router()

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm',
  '.avi': 'video/x-msvideo', '.mov': 'video/quicktime', '.m4v': 'video/mp4',
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif',
}

/** Parse a single `bytes=start-end` range. Returns null when unsatisfiable. */
export function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return null

  let start: number
  let end: number
  if (m[1] === '') {
    // Suffix range: last N bytes
    const suffix = parseInt(m[2], 10)
    if (suffix === 0) return null
    start = Math.max(size - suffix, 0)
    end   = size - 1
  } else {
    start = parseInt(m[1], 10)
    end   = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1)
  }

  if (start > end || start >= size) return null
  return { start, end }
}

/**
 * Resolve a requested path for read-only media access.
 * Admins can read anything; other users only the library's files.
 */
async function resolveReadable(req: Request): Promise<string> {
  const raw = req.query.path
  if (typeof raw !== 'string' || !raw) throw new ValidationError('path is required')
  const filePath = sanitizePath(raw)

  if (req.user!.role !== 'admin' && !(await isLibraryFile(filePath))) {
    throw new ForbiddenError('Access outside the media library is not allowed')
  }
  // Secrets (.env, keys…) are never sent, even to an admin
  await assertAllowed(filePath, 'read')
  return filePath
}

/** The file is there and Nexus may read it (else 404 / 403, before anything is started on it). */
async function readable(filePath: string): Promise<void> {
  await (await openToRead(filePath)).handle.close()
}

// ─── STREAM (video, PDF, images) — used by players & manga reader ──────────
router.get('/stream', authenticateCastStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const filePath = await resolveReadable(req)
  const { handle, size } = await openToRead(filePath)
  const ext = path.extname(filePath).toLowerCase()
  const contentType = MIME[ext] || 'application/octet-stream'
  const isPdf = ext === '.pdf'
  // DLNA TVs (« Diffuser ») ask how they may read the stream
  if (req.headers['getcontentfeatures.dlna.org']) for (const [k, v] of Object.entries(DLNA_STREAM_HEADERS)) res.setHeader(k, v)

  // Range requests for every file, PDFs included: PDF.js and Safari's viewer
  // fetch big PDFs piece by piece (first pages first)
  const rangeHeader = req.headers.range
  if (rangeHeader) {
    const range = parseRange(rangeHeader, size)
    if (!range) {
      await handle.close()
      res.writeHead(416, { 'Content-Range': `bytes */${size}` })
      res.end()
      return
    }
    res.writeHead(206, {
      'Content-Range':  `bytes ${range.start}-${range.end}/${size}`,
      'Accept-Ranges':  'bytes',
      'Content-Length': range.end - range.start + 1,
      'Content-Type':   contentType,
      ...(isPdf ? { 'Content-Disposition': 'inline' } : {}),
    })
    await send(req, res, handle, range)
    return
  }

  const headers: Record<string, string | number> = {
    'Content-Length': size,
    'Content-Type':   contentType,
    'Accept-Ranges':  'bytes',
  }
  if (isPdf) headers['Content-Disposition'] = 'inline'
  res.writeHead(200, headers)
  await send(req, res, handle)
}))

// ─── PLAYBACK: direct when the browser can read the file, HLS conversion otherwise ──
const capsFrom = (req: Request): ClientCaps => ({ webm: req.query.webm === '1' })

/** How the player should read this video: direct stream, or converted (remux/transcode). */
router.get('/play-info', authenticateStream, requireMedia, probeLimiter, asyncHandler(async (req: Request, res: Response) => {
  const filePath = await resolveReadable(req)
  await readable(filePath)
  if (!(await hasFfmpeg())) {
    res.json({ success: true, data: { mode: 'direct', duration: null, video: null, audio: null, reason: 'ffmpeg not installed', ffmpeg: false, audioTracks: [] } })
    return
  }
  try {
    const info = await probe(filePath)
    const decision = decide(info, capsFrom(req))
    // Several sound tracks (French and original): the player offers « Langue »
    res.json({ success: true, data: { ...decision, ffmpeg: true, audioTracks: audioTracks(info) } })
  } catch (err) {
    // Unreadable by ffprobe: let the browser try the file as-is
    res.json({ success: true, data: { mode: 'direct', duration: null, video: null, audio: null, reason: `probe failed: ${(err as Error).message}`, ffmpeg: true, audioTracks: [] } })
  }
}))

// ─── SCRUB PICTURES: the picture at each time, above the player's bar (services/trickplay.ts) ──
router.get('/trickplay', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const filePath = await resolveReadable(req)
  await readable(filePath)
  res.json({ success: true, data: await trickplay(filePath) })
}))

router.get('/trickplay/sheet', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const filePath = await resolveReadable(req)
  await readable(filePath)
  const sheet = await sheetFile(filePath, Number(req.query.n))
  if (!sheet) throw new NotFoundError('Sheet')
  const { handle, size } = await openToRead(sheet)
  // Same file, same pictures (a replaced video gets other ones): the browser keeps them
  res.writeHead(200, {
    'Content-Length': size, 'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=604800',
  })
  await send(req, res, handle)
}))

// ─── SUBTITLES: files next to the video and text tracks inside it, as WebVTT ──
router.get('/subtitles', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const filePath = await resolveReadable(req)
  await readable(filePath)
  res.json({ success: true, data: await listSubtitles(filePath) })
}))

/** One subtitle (`track` from /subtitles), its cues `offset` s earlier (converted stream starting there) */
router.get('/subtitle', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const filePath = await resolveReadable(req)
  await readable(filePath)
  const track = typeof req.query.track === 'string' ? req.query.track : ''
  if (!/^(f:[^/\\\0]{1,255}|e:\d{1,3})$/.test(track)) throw new ValidationError('track is invalid')
  if (track.startsWith('f:')) await assertAllowed(path.join(path.dirname(filePath), track.slice(2)), 'read')
  const offset = Math.max(0, Number(req.query.offset) || 0)
  let vtt: string | null
  try {
    vtt = await subtitleVtt(filePath, track, offset)
  } catch (err) {
    throw new AppError(`Sous-titres illisibles : ${(err as Error).message.split('\n')[0].slice(0, 200)}`, 422)
  }
  if (vtt == null) throw new NotFoundError('Subtitle')
  res.setHeader('Content-Type', 'text/vtt; charset=utf-8')
  res.setHeader('Cache-Control', 'private, max-age=300')
  res.send(vtt)
}))

/** Start a conversion at `start` seconds (`audio`: the sound track kept); returns the HLS playlist URL. */
router.post('/transcode', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const filePath = await resolveReadable(req)
  await readable(filePath)
  if (!(await hasFfmpeg())) throw new AppError('ffmpeg is not installed on the server', 501)

  const info = await probe(filePath)
  const asked = req.query.audio === undefined ? 0 : Number(req.query.audio)
  if (!Number.isInteger(asked) || asked < 0 || asked > 63) throw new ValidationError('audio is invalid')
  const audio = asked < audioTracks(info).length ? asked : 0
  const decision = decide(info, capsFrom(req), audio)
  const mode = decision.mode === 'direct' ? 'remux' : decision.mode
  let start = Math.max(0, Number(req.query.start) || 0)
  if (decision.duration) start = Math.min(start, Math.max(0, decision.duration - 1))

  const job = await startJob(req.user!.userId, filePath, mode, start, decision.duration, !!decision.audioCopy, audio)
  res.status(201).json({
    success: true,
    data: {
      id:       job.id,
      mode,
      // Timeline start of the stream (0: the whole film is in the playlist; the player seeks to `at`)
      start:    job.start,
      at:       start,
      vod:      job.vod,
      audio,
      duration: decision.duration,
      playlist: `/api/files/transcode/${job.id}/index.m3u8`,
    },
  })
}))

function ownJob(req: Request) {
  const job = getJob(req.params.id)
  if (!job || job.userId !== req.user!.userId) throw new NotFoundError('Transcode')
  return job
}

/** Conversion progress: a remux is played once complete (the whole film is then seekable). */
router.get('/transcode/:id/status', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await jobStatus(ownJob(req)) })
}))

router.get('/transcode/:id/index.m3u8', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const job = ownJob(req)
  // Remux on demand: the playlist needs the file's keyframe index (the player waits for it)
  if (job.indexing) await job.indexing
  if (job.vod) {
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl')
    res.setHeader('Cache-Control', 'no-cache')
    res.send(vodPlaylist(job, String(req.query.token ?? '')))
    return
  }
  const text = await waitForPlaylist(job)
  if (!text) throw new AppError(job.failed ? `Conversion failed: ${job.failed}` : 'Conversion did not start in time', 502)
  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl')
  res.setHeader('Cache-Control', 'no-cache')
  res.send(rewritePlaylist(text, String(req.query.token ?? '')))
}))

router.get('/transcode/:id/:segment', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const m = /^seg(\d{5})\.ts$/.exec(req.params.segment)
  if (!m) throw new NotFoundError('Segment')
  const job = ownJob(req)
  const file = await segmentFile(job, Number(m[1]))
  if (!file) throw new NotFoundError('Segment')
  const { handle } = await openToRead(file)
  res.setHeader('Content-Type', 'video/mp2t')
  res.setHeader('Cache-Control', 'no-cache')
  await send(req, res, handle)
}))

/** Player closed / seeked elsewhere: stop ffmpeg right away. */
router.delete('/transcode/:id', authenticateStream, requireMedia, asyncHandler((req: Request, res: Response) => {
  const job = getJob(req.params.id)
  if (job && job.userId === req.user!.userId) stopJob(job.id, 'client closed the player')
  res.json({ success: true })
}))

// ─── One page of a CBZ / ZIP manga chapter (used by <img> in the reader) ────
router.get('/archive-page', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const { rows } = await query('SELECT folder_path FROM chapters WHERE id = $1', [String(req.query.chapter ?? '')])
  const file = rows[0]?.folder_path as string | undefined
  if (!file || chapterKind(file) !== 'archive') throw new NotFoundError('Chapter')
  if (req.user!.role !== 'admin' && !(await isLibraryFile(file))) throw new ForbiddenError('Outside the media library')

  const { zip, pages } = await archivePages(file)
  const name = pages[Number(req.query.page)]
  if (!name) throw new NotFoundError('Page')
  const data = zip.readFile(name)
  if (!data) throw new NotFoundError('Page')
  res.setHeader('Content-Type', MIME[path.extname(name).toLowerCase()] || 'application/octet-stream')
  res.setHeader('Cache-Control', 'private, max-age=86400')
  res.end(data)
}))

// ─── DOWNLOAD ───────────────────────────────────────────────────────────────
router.get('/download', authenticateStream, requireMedia, asyncHandler(async (req: Request, res: Response) => {
  const filePath = await resolveReadable(req)
  await readable(filePath)
  // The name whole in every browser, accents included (Express alone gives Chrome « _pisode.mkv »)
  res.setHeader('Content-Disposition', contentDisposition(path.basename(filePath)))
  res.sendFile(filePath, { dotfiles: 'allow' })
}))

// ─── DOWNLOAD several items / a folder as one .zip (the file manager: admins) ──
// ?dir=<folder> (the whole folder) or ?dir=<folder>&name=<item>&name=<item>… (a link)
router.get('/zip', authenticateStream, requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  const dir = req.query.dir
  if (typeof dir !== 'string' || !dir) throw new ValidationError('dir is required')
  const folder = sanitizePath(dir)
  const raw = req.query.name === undefined ? [] : ([] as unknown[]).concat(req.query.name)
  if (raw.length > 2000) throw new ValidationError('Too many items at once (max 2000)')
  const names = [...new Set(raw)]
  if (!names.every((n): n is string => typeof n === 'string' && !!n && n !== '.' && n !== '..' && !/[/\\]/.test(n))) {
    throw new ValidationError('Invalid item name')
  }
  const roots = names.length ? names.map((n) => path.join(folder, n)) : [folder]
  for (const r of roots) await assertAllowed(r, 'read')
  const plan = await planZip(roots)
  if (!plan.files.length && !plan.dirs.length) throw new NotFoundError('Files')
  sendZip(res, plan, zipName(roots))
}))

// ─── Everything below is the server file manager: admin only ───────────────
router.use(authenticate, requireAdmin)

// Multer — upload into the requested (existing or new) directory
const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const raw = req.query.path
    if (typeof raw !== 'string' || !raw) {
      cb(new ValidationError('path is required'), '')
      return
    }
    const dest = sanitizePath(raw)
    const r = req as SudoUploadRequest
    // Called once per file, possibly concurrently: decide the folder once per request
    // A folder that holds Nexus (« / », /home/user…) takes new files: each one is checked below
    r.uploadDir ??= assertAllowed(dest, 'create').then(() => withSudo(
      async () => {
        await fs.promises.mkdir(dest, { recursive: true })
        await fs.promises.access(dest, fs.constants.W_OK)
        return dest
      },
      // Folder Nexus cannot write to: receive into a temporary folder, then move with sudo
      async () => {
        const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'nexus-upload-'))
        r.sudoUpload = { tmp, dest }
        return tmp
      },
    ))
    r.uploadDir.then((d) => cb(null, d), (err) => cb(err, ''))
  },
  // Never trust the client filename for directories
  filename: (req, file, cb) => {
    // Busboy decodes multipart file names as latin1: "Épisode" arrived as "Ã\x89pisode"
    const name = path.basename(Buffer.from(file.originalname, 'latin1').toString('utf8'))
    if (!name || name === '.' || name === '..') { cb(new ValidationError('Invalid file name'), ''); return }
    // No secrets (.env…) or Git files dropped from the browser
    if (secretReason(name) || name === '.gitignore' || name === '.git') { cb(new ForbiddenError(`« ${name} » ne peut pas être envoyé depuis le navigateur`), ''); return }
    // The file it would become: never the Nexus installation (a file named like it in its parent folder…)
    const target = path.join(sanitizePath(String(req.query.path)), name)
    assertAllowed(target, 'write').then(() => cb(null, name), (err: Error) => cb(err, ''))
  },
})
// 5 GB per file, 500 files per upload, no other form fields
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 * 1024, files: 500, fields: 10, fieldSize: 64 * 1024 } })

// LIST
router.get('/', asyncHandler(async (req: Request, res: Response) => {
  const dirPath = (req.query.path as string) || '/'
  const entries = await FilesService.list(dirPath)
  res.json({ success: true, data: entries })
}))

// INFO
router.get('/info', asyncHandler(async (req: Request, res: Response) => {
  const filePath = req.query.path as string
  if (!filePath) throw new ValidationError('path is required')
  const info = await FilesService.getInfo(filePath)
  res.json({ success: true, data: info })
}))

// READ FILE CONTENT
router.get('/read', asyncHandler(async (req: Request, res: Response) => {
  const filePath = req.query.path as string
  if (!filePath) throw new ValidationError('path is required')
  const content = await FilesService.readFile(filePath)
  res.json({ success: true, data: content })
}))

// CREATE DIR
router.post('/mkdir', asyncHandler(async (req: Request, res: Response) => {
  const { path: dirPath } = req.body
  if (!dirPath) throw new ValidationError('path is required')
  await FilesService.createDir(dirPath)
  res.status(201).json({ success: true })
}))

// CREATE FILE
router.post('/touch', asyncHandler(async (req: Request, res: Response) => {
  const { path: filePath, content } = req.body
  if (!filePath) throw new ValidationError('path is required')
  await FilesService.createFile(filePath, content)
  res.status(201).json({ success: true })
}))

// WRITE FILE
router.put('/write', asyncHandler(async (req: Request, res: Response) => {
  const { path: filePath, content } = req.body
  if (!filePath) throw new ValidationError('path is required')
  await FilesService.writeFile(filePath, content)
  res.json({ success: true })
}))

// RENAME
router.patch('/rename', asyncHandler(async (req: Request, res: Response) => {
  const { path: oldPath, newName } = req.body
  if (!oldPath || !newName) throw new ValidationError('path and newName are required')
  await FilesService.rename(oldPath, newName)
  res.json({ success: true })
}))

// MOVE
router.patch('/move', asyncHandler(async (req: Request, res: Response) => {
  const { src, dest } = req.body
  if (!src || !dest) throw new ValidationError('src and dest are required')
  await FilesService.move(src, dest)
  res.json({ success: true })
}))

// DELETE (one)
router.delete('/', asyncHandler(async (req: Request, res: Response) => {
  const filePath = req.query.path as string
  if (!filePath) throw new ValidationError('path is required')
  await FilesService.delete(filePath)
  await forgetPaths([filePath])        // the library forgets what was in it at once (no rescan needed)
  res.json({ success: true })
}))

// DELETE (several): every result is reported, a failure does not stop the others
router.post('/delete', asyncHandler(async (req: Request, res: Response) => {
  const paths = req.body?.paths
  if (!Array.isArray(paths) || !paths.length || !paths.every((p) => typeof p === 'string' && p)) {
    throw new ValidationError('paths must be a non-empty array of paths')
  }
  if (paths.length > 1000) throw new ValidationError('Too many paths at once (max 1000)')
  const result = await FilesService.deleteMany([...new Set(paths as string[])])
  await forgetPaths(result.deleted)
  res.status(result.failed.length && !result.deleted.length ? 422 : 200).json({ success: result.failed.length === 0, data: result })
}))

// DELETE forced with the server's sudo password (library entries owned by root…)
router.post('/delete-elevated', sudoLimiter, asyncHandler(async (req: Request, res: Response) => {
  const paths = req.body?.paths
  const password = req.body?.password
  if (!Array.isArray(paths) || !paths.length || !paths.every((p) => typeof p === 'string' && p)) {
    throw new ValidationError('paths must be a non-empty array of paths')
  }
  if (paths.length > 1000) throw new ValidationError('Too many paths at once (max 1000)')
  if (typeof password !== 'string' || !password) throw new ValidationError('password is required')
  const result = await elevatedDelete([...new Set(paths as string[])], password)
  await forgetPaths(result.deleted)
  res.status(result.failed.length && !result.deleted.length ? 422 : 200).json({ success: result.failed.length === 0, data: result })
}))

// UPLOAD
router.post('/upload', upload.array('files'), asyncHandler(async (req: Request, res: Response) => {
  const job = (req as SudoUploadRequest).sudoUpload
  if (job) {
    try {
      const [uid, gid] = owner.split(':')
      await sudoRun(['install', '-d', '-o', uid, '-g', gid, '--', job.dest])
      for (const f of (req.files as Express.Multer.File[] | undefined) ?? []) {
        const target = path.join(job.dest, f.filename)
        await sudoRun(['mv', '-fT', '--', f.path, target])   // -T: never into a folder of that name
        await sudoRun(['chown', owner, '--', target])
      }
    } finally {
      await fs.promises.rm(job.tmp, { recursive: true, force: true })
    }
  }
  res.status(201).json({ success: true, message: 'Files uploaded' })
}))

export default router

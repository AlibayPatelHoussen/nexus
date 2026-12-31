import fs from 'fs/promises'
import path from 'path'
import { promisify } from 'util'
import zlib from 'zlib'
import { RandomAccessReader, fromRandomAccessReaderPromise as openZip, getFileNameLowLevel } from 'yauzl'
import { isGone } from '../utils/fsErrors'
import { sharedRun } from '../utils/slots'

export const IMAGE_EXTS   = ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif']
export const ARCHIVE_EXTS = ['.cbz', '.zip']
export type ChapterKind = 'images' | 'pdf' | 'archive'

const inflate = promisify(zlib.inflateRaw)

export interface FoundChapter {
  path: string
  name: string
  kind: ChapterKind
  pageCount: number | null
}

const isImage   = (f: string) => IMAGE_EXTS.includes(path.extname(f).toLowerCase())
const natural   = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

export function chapterKind(p: string): ChapterKind {
  const ext = path.extname(p).toLowerCase()
  if (ext === '.pdf') return 'pdf'
  if (ARCHIVE_EXTS.includes(ext)) return 'archive'
  return 'images'
}

/**
 * Find every chapter of a manga folder, whatever the layout:
 * - a folder containing images (at any depth, max 4 levels),
 * - a .pdf file, a .cbz / .zip archive (anywhere in the tree),
 * - images directly in the manga folder (one-shot) → a single chapter.
 * `unread` gets the folders that could not be read: what they hold is unknown, not gone.
 */
export async function findChapters(root: string, unread: string[] = []): Promise<FoundChapter[]> {
  const out: FoundChapter[] = []

  async function walk(dir: string, depth: number) {
    let entries: import('fs').Dirent[]
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch (err) { if (!isGone(err)) unread.push(dir); return }
    entries = entries.filter((e) => !e.name.startsWith('.'))

    const images = entries.filter((e) => e.isFile() && isImage(e.name))
    if (images.length) out.push({ path: dir, name: path.basename(dir), kind: 'images', pageCount: images.length })

    for (const e of entries.filter((e) => e.isFile())) {
      const kind = chapterKind(e.name)
      if (kind === 'pdf' || kind === 'archive') {
        out.push({ path: path.join(dir, e.name), name: path.basename(e.name, path.extname(e.name)), kind, pageCount: null })
      }
    }
    if (depth < 4) {
      for (const e of entries.filter((e) => e.isDirectory()).sort((a, b) => natural(a.name, b.name))) {
        await walk(path.join(dir, e.name), depth + 1)
      }
    }
  }

  await walk(root, 0)
  return out.sort((a, b) => natural(a.path, b.path))
}

/**
 * The version a chapter belongs to: the first folder under the manga when it
 * names one (« VF », « VOSTFR », « VF Noir et blanc »), as the downloads lay
 * them out (« One Piece/VF/Chapitre 1.pdf »); null for other layouts.
 */
export function chapterVersion(root: string, chapterPath: string): string | null {
  const rel = path.relative(root, chapterPath)
  if (!rel || rel.startsWith('..')) return null
  const first = rel.split(path.sep)[0]
  if (first === rel && chapterKind(rel) !== 'images') return null      // a file right in the manga folder
  return /^(VF|VOSTFR|VO|VA|VUS|VQ|FR|EN|RAW)(\s.*)?$/i.test(first) ? first.slice(0, 40) : null
}

// ── CBZ / ZIP pages ───────────────────────────────────
/** A page of an archive: where it is in the file, and how it is kept there (null: a password, or a way that is not read) */
interface ArchivePage { name: string; at: number; packed: number; size: number; kept: 'as it is' | 'deflated' | null }
const archives = new Map<string, { version: string; pages: ArchivePage[] }>()
const listings = new Map<string, Promise<ArchivePage[]>>()
/** Far above a real one (a scan weighs 0.2 to 30 MB; an album has 50 to 600 pages): a made-up file is refused, not read */
const MAX_PAGE_BYTES = 100 * 1024 * 1024
const MAX_ENTRIES = 20_000

const BLOCK = 256 * 1024
const END = Buffer.from('PK\x05\x06')

/** `length` bytes from `position`, fewer at the end of the file (a network disk may give them in several times). */
async function bytes(handle: fs.FileHandle, length: number, position: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length)
  let got = 0
  while (got < length) {
    const { bytesRead } = await handle.read(buffer, got, length - got, position + got)
    if (!bytesRead) break
    got += bytesRead
  }
  return buffer.subarray(0, got)
}

/**
 * The table of contents, at the end of the file, read by blocks: yauzl asks for it 46 bytes at a time, and each read of
 * the disk waits its turn behind the pictures being converted (22 s for 100 pages with five of them at once).
 */
class Blocks extends RandomAccessReader {
  private block: Buffer = Buffer.alloc(0)
  private from = 0
  constructor(private readonly handle: fs.FileHandle) { super() }

  /** Where the archive ends: some tools leave bytes after it, which yauzl takes for a damaged file. */
  async end(size: number): Promise<number> {
    const from = Math.max(0, size - BLOCK)
    const last = await this.at(from, size - from)
    const at = last.lastIndexOf(END)
    return at < 0 || at + 22 > last.length ? size : Math.min(size, from + at + 22 + last.readUInt16LE(at + 20))
  }
  read(to: Buffer, offset: number, length: number, position: number, done: (err: Error | null) => void) {
    this.at(position, length).then((part) => { part.copy(to, offset); done(null) }, done)
  }
  private async at(position: number, length: number): Promise<Buffer> {
    if (position < this.from || position + length > this.from + this.block.length) {
      this.block = await bytes(this.handle, Math.max(length, BLOCK), position)
      this.from = position
      if (this.block.length < length) throw new Error('the archive is cut')
    }
    return this.block.subarray(position - this.from, position - this.from + length)
  }
  _readStreamForRange(): never { throw new Error('the pages are read by archivePage()') }
}

/**
 * The pictures of an archive, in reading order. Only its table of contents is read: an album weighs 50 to 600 MB, and
 * three of them kept whole in memory were enough for pm2 to start Nexus again (max_memory_restart).
 */
async function pagesOf(file: string): Promise<ArchivePage[]> {
  const { mtimeMs, size } = await fs.stat(file)
  const version = `${mtimeMs}:${size}`
  const hit = archives.get(file)
  if (hit?.version === version) return hit.pages
  return sharedRun(listings, `${file}|${version}`, async () => {
    const handle = await fs.open(file)
    try {
      const blocks = new Blocks(handle)
      // (names and sizes taken as they are: nothing is ever written under them, and an odd one must not close the chapter)
      const zip = await openZip(blocks, await blocks.end(size), { autoClose: false, lazyEntries: true, decodeStrings: false, validateEntrySizes: false })
      if (zip.entryCount > MAX_ENTRIES) throw new Error(`${zip.entryCount} files in the archive`)
      const pages: ArchivePage[] = []
      for await (const e of zip.eachEntry()) {
        const name = getFileNameLowLevel(e.generalPurposeBitFlag, e.fileNameRaw, e.extraFields, false)
        if (name.endsWith('/') || !isImage(name) || name.split('/').some((p) => p.startsWith('.') || p === '__MACOSX')) continue
        const kept = !e.canDecodeFileData() ? null : e.compressionMethod === 0 ? 'as it is' : 'deflated'
        pages.push({ name, at: e.relativeOffsetOfLocalHeader, packed: e.compressedSize, size: e.uncompressedSize, kept })
      }
      pages.sort((a, b) => natural(a.name, b.name))
      archives.set(file, { version, pages })
      if (archives.size > 30) archives.delete(archives.keys().next().value as string)
      return pages
    } finally { await handle.close() }
  })
}

export const archivePageCount = async (file: string): Promise<number> => (await pagesOf(file)).length

/** Page n (1-based) of an archive, as it was put in it; null when there is none. */
export async function archivePage(file: string, n: number): Promise<Buffer | null> {
  const page = (await pagesOf(file))[n - 1]
  if (!page) return null
  if (!page.kept) throw new Error(`« ${page.name} »: protected by a password, or packed in a way that is not read`)
  if (Math.max(page.packed, page.size) > MAX_PAGE_BYTES) throw new Error(`« ${page.name} »: ${page.size} bytes`)
  const handle = await fs.open(file)
  try {
    const read = async (length: number, position: number) => {
      const part = await bytes(handle, length, position)
      if (part.length < length) throw new Error(`« ${page.name} »: the archive is cut`)
      return part
    }
    // The picture comes after its own header, which says how long its name and its extra field are
    const header = await read(30, page.at)
    if (header.readUInt32LE(0) !== 0x04034b50) throw new Error(`« ${page.name} »: not where the archive says`)
    const data = await read(page.packed, page.at + 30 + header.readUInt16LE(26) + header.readUInt16LE(28))
    return page.kept === 'deflated' ? await inflate(data, { maxOutputLength: page.size || 1 }) : data
  } finally { await handle.close() }
}

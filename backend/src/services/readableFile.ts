import path from 'path'
import type { Request } from '../types/http'
import { ForbiddenError, ValidationError } from '../utils/errors'
import { isLibraryFile } from '../utils/libraryFolders'
import { openToRead } from '../utils/sendFile'
import { assertAllowed, sanitizePath } from './files'

/**
 * The file a player asks for (`?path=`), checked for read-only access.
 * Admins can read anything; other users (and every television) only the library's files.
 */
export async function resolveReadable(req: Request): Promise<string> {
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
export async function readable(filePath: string): Promise<void> {
  await (await openToRead(filePath)).handle.close()
}

/** A subtitle track of this video (`?track=`: « f:<file beside it> », « e:<track inside> »), checked the same way. */
export async function subtitleTrack(req: Request, filePath: string): Promise<string> {
  const track = typeof req.query.track === 'string' ? req.query.track : ''
  if (!/^(f:[^/\\\0]{1,255}|e:\d{1,3})$/.test(track)) throw new ValidationError('track is invalid')
  if (track.startsWith('f:')) await assertAllowed(path.join(path.dirname(filePath), track.slice(2)), 'read')
  return track
}

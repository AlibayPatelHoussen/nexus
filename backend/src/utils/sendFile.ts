import fs from 'fs/promises'
import { pipeline } from 'stream/promises'
import type { Request, Response } from 'express'
import { NotFoundError, ValidationError } from './errors'
import { fsError, isGone } from './fsErrors'
import { logger } from './logger'

/*
 * Files sent to the players and the readers. Two rules `fs.createReadStream(file).pipe(res)` breaks:
 * - the file is opened BEFORE anything is answered: one that cannot be read (rights, a disk in
 *   error) is a 403 / 404 like any other, not an error event nobody listens to, which stops the
 *   whole server;
 * - the file is closed whatever happens: a player that leaves in the middle (a seek, the page
 *   closed) left it open, and the space of a film deleted since was never given back.
 */

export type OpenFile = fs.FileHandle

/** A file to read, with its size. Close it (`send` does). */
export async function openToRead(file: string): Promise<{ handle: OpenFile; size: number }> {
  // (stat first: opening a pipe or a device would wait for ever)
  const stat = await fs.stat(file).catch((err: unknown) => { throw isGone(err) ? new NotFoundError('File') : fsError(err, file) ?? err })
  if (!stat.isFile()) throw new ValidationError('Not a file')
  const handle = await fs.open(file, 'r').catch((err: unknown) => { throw isGone(err) ? new NotFoundError('File') : fsError(err, file) ?? err })
  return { handle, size: stat.size }
}

/** Sends the open file (or a part of it: both ends included), then closes it. */
export async function send(req: Request, res: Response, handle: OpenFile, range?: { start: number; end: number }): Promise<void> {
  try {
    if (req.method === 'HEAD') { res.end(); return }
    await pipeline(handle.createReadStream({ ...range, autoClose: false }), res)
  } catch (err) {
    // The player left (ERR_STREAM_…): nothing to say. A disk in error: the answer is cut, the player asks again
    if (!/^ERR_STREAM/.test((err as NodeJS.ErrnoException).code ?? '')) logger.warn(`File not sent to the end: ${(err as Error).message}`)
  } finally {
    await handle.close().catch(() => {})
  }
}

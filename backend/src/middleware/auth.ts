import { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'
import { UnauthorizedError, ForbiddenError } from '../utils/errors'
import { checkSession } from '../services/sessions'

export type TokenType = 'access' | 'refresh' | 'stream' | 'cast'

export interface JwtPayload {
  userId: string
  username: string
  role: 'admin' | 'user'
  /** Device session (refresh_tokens.id): « Déconnecter » this device ends it */
  sid?: string
  /** Account session version: a password change increases it, ending the other sessions */
  sv?: number
  /** What the account opens, read from the database on each request (admins: everything) */
  canMedia?: boolean
  canIptv?: boolean
  /** A television signed in by a code (services/tv/login.ts): `role` is then « user », even for an admin's account */
  tv?: boolean
}

interface SignedPayload extends JwtPayload {
  typ?: TokenType
  /** Cast tokens: the one file the TV may read */
  file?: string
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: JwtPayload
  }
}

/** Refresh tokens use their own secret when configured (falls back to JWT_SECRET). */
export function secretFor(typ: TokenType): string {
  if (typ === 'refresh') return process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET!
  return process.env.JWT_SECRET!
}

/**
 * Verify a JWT and make sure it is of the expected type, so a refresh or
 * stream token can never be used as an access token (and vice versa).
 * Returns null when the token is invalid, expired or of the wrong type.
 */
export function verifyToken(token: string, typ: TokenType, file?: string): JwtPayload | null {
  try {
    const payload = jwt.verify(token, secretFor(typ)) as SignedPayload
    if (payload.typ !== typ) return null
    // A TV's token opens its one file only
    if (typ === 'cast' && (typeof payload.file !== 'string' || payload.file !== file)) return null
    return {
      userId: payload.userId, username: payload.username, role: payload.role,
      ...(typeof payload.sid === 'string' ? { sid: payload.sid } : {}),
      ...(typeof payload.sv === 'number' ? { sv: payload.sv } : {}),
    }
  } catch {
    return null
  }
}

function bearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization
  return authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined
}

/**
 * A valid token whose session still holds (account not deleted nor expired, password not
 * changed since, device not disconnected): the request goes on with the account's current
 * name and role (a demoted admin loses its rights at once).
 */
export async function verifySession(token: string, typ: TokenType, file?: string): Promise<JwtPayload> {
  const payload = verifyToken(token, typ, file)
  if (!payload) throw new UnauthorizedError('Invalid or expired token')
  const user = await checkSession(payload)
  return { ...payload, username: user.username, role: user.role, canMedia: user.canMedia, canIptv: user.canIptv, ...(user.tv ? { tv: true } : {}) }
}

/**
 * All a television's session opens: the TV app's own pages (/api/tv), the videos and the channels it
 * plays. A television stands in a room where anyone uses it: it never holds the rest of the account
 * (its settings, its downloads, an admin's server), even with its token taken out of it.
 */
const TV_PATHS = [
  /^\/api\/tv(\/|$)/,
  /^\/api\/auth\/(me|stream-token)$/,
  /^\/api\/files\/(stream|subtitle|trickplay\/sheet)$/,
  /^\/api\/files\/transcode\/[0-9a-f]+(\/|$)/,
  /^\/api\/iptv\/play\//,
]
export const openToTv = (url: string) => { const p = url.split('?')[0]; return TV_PATHS.some((re) => re.test(p)) }

function useSession(req: Request, next: NextFunction, token: string, typ: TokenType, file?: string) {
  verifySession(token, typ, file).then((user) => {
    if (user.tv && !openToTv(req.originalUrl)) { next(new ForbiddenError('Pas depuis une télévision', 'TV_SESSION')); return }
    req.user = user
    next()
  }, next)
}

/** Standard API auth: access token in the Authorization header only. */
export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  const token = bearerToken(req)
  if (!token) throw new UnauthorizedError('No token provided')
  useSession(req, next, token, 'access')
}

/** The token of an address; said twice (players that add a playlist's own to each of its pieces), the first counts. */
export function queryToken(req: Request): string {
  const token: unknown = [req.query.token].flat()[0]
  return typeof token === 'string' ? token : ''
}

/**
 * Auth for media URLs used directly by <video>/<img>/<iframe>, which cannot
 * set headers. Accepts either an access token in the header, or a
 * short-lived, read-only *stream* token in the `token` query parameter.
 * An access token in the query string is never accepted.
 */
export function authenticateStream(req: Request, _res: Response, next: NextFunction): void {
  const header = bearerToken(req)
  if (header) { useSession(req, next, header, 'access'); return }
  const token = queryToken(req)
  if (!token) throw new UnauthorizedError('No token provided')
  useSession(req, next, token, 'stream')
}

/**
 * The file stream a TV reads (« Diffuser sur la TV »): a stream token, or a cast token made for this
 * very file (routes/cast.ts), which opens nothing else.
 */
export function authenticateCastStream(req: Request, res: Response, next: NextFunction): void {
  const token = req.query.token
  const file = req.query.path
  if (!bearerToken(req) && typeof token === 'string' && typeof file === 'string' && verifyToken(token, 'cast', file)) {
    useSession(req, next, token, 'cast', file)
    return
  }
  authenticateStream(req, res, next)
}

/** The media (films, series, animes, manga, downloads): accounts that have them. */
export function requireMedia(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) throw new UnauthorizedError()
  if (req.user.role !== 'admin' && req.user.canMedia === false) throw new ForbiddenError('Ce compte n’a pas accès aux médias', 'NO_MEDIA_ACCESS')
  next()
}

/** The IPTV: accounts that have it. */
export function requireIptv(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) throw new UnauthorizedError()
  if (req.user.role !== 'admin' && req.user.canIptv === false) throw new ForbiddenError('Ce compte n’a pas accès à l’IPTV', 'NO_IPTV_ACCESS')
  next()
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) throw new UnauthorizedError()
  if (req.user.role !== 'admin') throw new ForbiddenError('Admin access required')
  next()
}

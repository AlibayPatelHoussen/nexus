import crypto from 'crypto'
import { query } from '../../config/database'
import { AppError, NotFoundError } from '../../utils/errors'
import { isLocalIp, networkOf, tvLabel, type ClientInfo, type TvInfo, type TvPlatform } from '../../utils/device'
import { AuthService } from '../auth'
import { forgetSessions } from '../sessions'
import { qrPicture } from './qr'

/*
 * A television signs in without a password typed on its remote control (app-tv/), like the big
 * services do (the « device flow », RFC 8628):
 * 1. the television asks a code and shows it, with a QR code (`askCode`): it keeps a secret of its own
 *    (`deviceCode`), never shown;
 * 2. on a phone where Nexus is already open, its owner types the code or scans it, sees which
 *    television is asking and from where, and accepts (`answer`);
 * 3. the television, which asks every few seconds (`poll`), gets a session of its own, once.
 *
 * Kept in memory: a restart only makes a television ask for another code. A code lasts 10 minutes and
 * serves once; the wrong ones typed are counted per account (middleware/rateLimit.ts).
 */

/** No vowel (a code is never a word), nothing that looks like another character: no 0/O, 1/I/L, 8/B, 5/S, 2/Z */
export const CODE_ALPHABET = '23456789CDFGHJKMNPQRTVWX'
export const CODE_LENGTH = 6
export const CODE_SECONDS = 600
export const POLL_SECONDS = 3
/** Codes waiting at once: for one network, and in all (the oldest go first) */
const PER_NETWORK = 5
const AT_MOST = 1000
/** The session once given is given again to the same television for a minute (its answer lost on the way) */
const AGAIN_MS = 60_000

interface Pending {
  code:      string
  tv:        TvInfo
  client:    ClientInfo
  expiresAt: number
  state:     'waiting' | 'accepted' | 'refused'
  userId:    string | null
  session:   ReturnType<typeof AuthService.openTvSession> | null
}
/** Wrong, already used, or past its 10 minutes: the same answer (nothing is said of the codes waiting). */
class UnknownCodeError extends AppError {
  constructor() { super('Code inconnu ou expiré : regarde celui que la télévision affiche maintenant', 404, true, 'TV_CODE_UNKNOWN') }
}

/** By the hash of the television's secret: the secret itself is not kept */
const pending = new Map<string, Pending>()

const hash = (secret: string) => crypto.createHash('sha256').update(`nexus-tv:${secret}`).digest('hex')

function sweep(now = Date.now()) {
  for (const [key, p] of pending) if (p.expiresAt <= now) pending.delete(key)
}

/** A code as typed or scanned: « 47k-29p » → « 47K29P »; the look-alikes left out of the codes are read as meant. */
export function readCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 40) return null
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/B/g, '8').replace(/S/g, '5').replace(/Z/g, '2')
  return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null
}

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim()
  return s ? [...s].slice(0, max).join('').trim() : null
}

/** What a television says of itself (shown on the phone, then in the list of devices). */
export function readTv(raw: { platform?: unknown; name?: unknown; model?: unknown; app?: unknown } | undefined): TvInfo {
  const platform: TvPlatform = raw?.platform === 'roku' ? 'roku' : 'android'
  const model = text(raw?.model, 60)
  const name = text(raw?.name, 60)
  return {
    platform, model,
    // Many televisions are only called by their model
    name: name && name.toLowerCase() !== model?.toLowerCase() ? name : null,
    app: typeof raw?.app === 'string' && /^[\w.+-]{1,20}$/.test(raw.app) ? raw.app : null,
  }
}

/**
 * A code for this television, to show with the address the phone opens (`page`) as a QR code.
 * `address`: how the television itself reaches Nexus, used when the public one is not known.
 */
export async function askCode(tv: TvInfo, client: ClientInfo, address?: unknown) {
  const now = Date.now()
  sweep(now)
  const network = networkOf(client.ip)
  const mine = [...pending].filter(([, p]) => p.state === 'waiting' && networkOf(p.client.ip) === network)
  for (const [key] of mine.slice(0, Math.max(0, mine.length - PER_NETWORK + 1))) pending.delete(key)
  while (pending.size >= AT_MOST) pending.delete(pending.keys().next().value as string)

  const taken = new Set([...pending.values()].map((p) => p.code))
  let code: string
  do code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('')
  while (taken.has(code))
  const deviceCode = crypto.randomBytes(32).toString('base64url')
  pending.set(hash(deviceCode), { code, tv, client, expiresAt: now + CODE_SECONDS * 1000, state: 'waiting', userId: null, session: null })
  const page = phonePage(code, address)
  return { code, deviceCode, expiresIn: CODE_SECONDS, interval: POLL_SECONDS, page, qr: page && await qrPicture(page) }
}

/** The page the QR code opens on the phone: at Nexus' public address when it is known, else at the television's. */
function phonePage(code: string, address: unknown): string | null {
  const site = (process.env.FRONTEND_URL || '').split(',')[0].trim().replace(/\/+$/, '')
  if (/^https:\/\//i.test(site)) return `${site}/tv?code=${code}`
  if (typeof address !== 'string' || address.length > 200 || !/^https?:\/\//i.test(address)) return null
  try { return `${new URL(address).origin}/tv?code=${code}` } catch { return null }
}

export type PollAnswer =
  | { status: 'waiting' | 'refused' }
  /** `why`: said on the television when it happens at once (« missing »: the question came without its secret) */
  | { status: 'expired'; why: 'missing' | 'unknown' }
  | ({ status: 'ok' } & Awaited<ReturnType<typeof AuthService.openTvSession>>)

/** Where the television's code stands; its session once accepted. */
export async function poll(deviceCode: unknown): Promise<PollAnswer> {
  if (typeof deviceCode !== 'string' || !deviceCode) return { status: 'expired', why: 'missing' }
  const key = deviceCode.length <= 100 ? hash(deviceCode) : ''
  const p = pending.get(key)
  if (!p || p.expiresAt <= Date.now()) { if (p) pending.delete(key); return { status: 'expired', why: 'unknown' } }
  if (p.state === 'waiting') return { status: 'waiting' }
  if (p.state === 'refused' || !p.userId) { pending.delete(key); return { status: 'refused' } }
  if (!p.session) {
    p.expiresAt = Math.min(p.expiresAt, Date.now() + AGAIN_MS)
    p.session = AuthService.openTvSession(p.userId, p.tv, p.client)
    // The account was deleted or has expired since: the television starts again with another code
    p.session.catch(() => pending.delete(key))
  }
  return { status: 'ok', ...await p.session }
}

function waiting(raw: unknown): Pending {
  sweep()
  const code = readCode(raw)
  const p = code ? [...pending.values()].find((x) => x.code === code && x.state === 'waiting') : undefined
  if (!p) throw new UnknownCodeError()
  return p
}

/**
 * The television behind a code, for the person about to accept it. `near`: it is on their network,
 * or on the server's own; otherwise the phone warns that someone else may have sent them the code.
 */
export function pendingTv(raw: unknown, client: ClientInfo) {
  const p = waiting(raw)
  return {
    code: p.code,
    platform: p.tv.platform,
    name: tvLabel(p.tv),
    location: p.client.location,
    near: isLocalIp(p.client.ip) || (!!p.client.ip && networkOf(p.client.ip) === networkOf(client.ip)),
  }
}

/** « Connecter » or « Refuser », on the phone: this account's own media on that television. */
export function answer(raw: unknown, userId: string, accept: boolean) {
  const p = waiting(raw)
  p.state = accept ? 'accepted' : 'refused'
  p.userId = accept ? userId : null
  return { name: tvLabel(p.tv) }
}

// ─── The account's televisions (Réglages › Télévision) ────────────────────────
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function listTvs(userId: string) {
  const { rows } = await query<{
    id: string; platform: TvPlatform; name: string | null; model: string | null; app_version: string | null
    location: string | null; created_at: Date; last_used_at: Date
  }>(
    `SELECT r.id, t.platform, t.name, t.model, t.app_version, r.location, r.created_at, r.last_used_at
       FROM tv_devices t
       JOIN refresh_tokens r ON r.id = t.session_id
       JOIN users u ON u.id = r.user_id
      WHERE r.user_id = $1 AND r.expires_at > NOW() AND r.session_version = u.session_version
      ORDER BY r.last_used_at DESC`, [userId])
  return rows.map((r) => ({
    id: r.id, platform: r.platform, name: r.name ?? tvLabel(r), model: r.name ? r.model : null,
    appVersion: r.app_version, location: r.location, signedInAt: r.created_at, lastActiveAt: r.last_used_at,
  }))
}

/** « Déconnecter »: one of the account's own televisions, at its next request. */
export async function disconnectTv(userId: string, id: string) {
  if (!UUID.test(id)) throw new NotFoundError('TV')
  const { rowCount } = await query(
    'DELETE FROM refresh_tokens r USING tv_devices t WHERE t.session_id = r.id AND r.id = $1 AND r.user_id = $2', [id, userId])
  if (!rowCount) throw new NotFoundError('TV')
  forgetSessions(userId)
}

/** Tests */
export const forgetCodes = () => pending.clear()

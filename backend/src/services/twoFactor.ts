import bcrypt from 'bcryptjs'
import crypto from 'crypto'
import { query } from '../config/database'
import { AppError, ConflictError, NotFoundError, ValidationError, WrongPasswordError } from '../utils/errors'
import { logger } from '../utils/logger'
import { seal, unseal } from '../utils/seal'
import { matchTotp, newTotpKey, totpUri } from '../utils/totp'

/*
 * Double authentication, for the accounts that switch it on (Réglages): after the password, the
 * six-digit code of an authenticator app, or one of the recovery codes given when it was switched on.
 * - the app's key is kept encrypted (a copy of the database alone makes no code), the recovery codes hashed;
 * - a code serves once: read over a shoulder, it opens nothing any more;
 * - after 5 wrong codes in 15 minutes (20 in a day) none is taken for a while, wherever they come from.
 *   Recovery codes, which cannot be guessed, always are: nobody locks the owner of the account out.
 * Phone and recovery codes both lost: an admin switches it off for a « user » account (Réglages ›
 * Utilisateurs), scripts/two-factor-off.sh for any account.
 */

const KEY = 'two-factor key'

/** The code is not the one asked (the password, or the session, is fine) */
export class WrongCodeError extends AppError {
  constructor(used = false) {
    super(used ? 'Ce code a déjà servi : attends le suivant.' : 'Code incorrect.', 401, true, used ? 'CODE_USED' : 'WRONG_CODE')
  }
}

interface Row { username: string; password: string; totp_secret: string | null; totp_enabled_at: Date | null; recovery_codes: string[] }

async function account(userId: string, password?: string): Promise<Row> {
  const { rows } = await query<Row>(
    'SELECT username, password, totp_secret, totp_enabled_at, recovery_codes FROM users WHERE id = $1', [userId])
  if (!rows[0]) throw new NotFoundError('User')
  if (password !== undefined && !await bcrypt.compare(password, rows[0].password)) throw new WrongPasswordError()
  return rows[0]
}

// ─── Recovery codes: « abcd-efgh-jkmn-pqrs », no letter taken for another ────
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'
const RECOVERY = 8
const plain = (typed: string) => typed.toLowerCase().replace(/[\s-]/g, '')
const isRecoveryCode = (code: string) => code.length === 16
const hashOf = (code: string) => crypto.createHash('sha256').update(plain(code)).digest('hex')

function makeRecoveryCodes(): string[] {
  const four = () => Array.from({ length: 4 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('')
  return Array.from({ length: RECOVERY }, () => [four(), four(), four(), four()].join('-'))
}

// ─── Wrong codes, per account ────────────────────────────────────────────────
const LIMITS = [{ max: 5, ms: 15 * 60_000 }, { max: 20, ms: 24 * 3600_000 }]
const tries = new Map<string, number[]>()

/** One more try, counted before the code is even looked at: many sent together do not slip through. */
function countTry(userId: string) {
  const now = Date.now()
  const past = (tries.get(userId) ?? []).filter((at) => now - at < LIMITS[1].ms)
  if (LIMITS.some(({ max, ms }) => past.filter((at) => now - at < ms).length >= max)) {
    throw new AppError('Trop de codes faux : réessaie plus tard, ou utilise un code de secours.', 429, true, 'RATE_LIMITED')
  }
  tries.set(userId, [...past, now])
}

// ─── Used by the sign-in and the settings ────────────────────────────────────
/** Goes on when the code is good (and uses it up); throws when it is not. */
export async function takeCode(userId: string, typed: string): Promise<void> {
  const code = plain(typed)
  if (isRecoveryCode(code)) {
    const { rowCount } = await query(
      'UPDATE users SET recovery_codes = array_remove(recovery_codes, $2) WHERE id = $1 AND $2 = ANY(recovery_codes)', [userId, hashOf(code)])
    if (!rowCount) throw new WrongCodeError()
    return
  }
  countTry(userId)
  const { username, totp_secret } = await account(userId)
  const key = totp_secret && unseal(KEY, totp_secret)
  if (!key) logger.error(`Two-factor key of ${username} unreadable (JWT_SECRET changed?): recovery code, or bash scripts/two-factor-off.sh ${username}`)
  const step = key ? matchTotp(key, code) : null
  if (step === null) throw new WrongCodeError()
  const { rowCount } = await query('UPDATE users SET totp_last_step = $2 WHERE id = $1 AND COALESCE(totp_last_step, 0) < $2', [userId, step])
  if (!rowCount) throw new WrongCodeError(true)
  tries.delete(userId)
}

// ─── Réglages › Double authentification ──────────────────────────────────────
export async function twoFactorState(userId: string) {
  const row = await account(userId)
  return { enabled: !!row.totp_enabled_at, since: row.totp_enabled_at, recoveryCodes: row.recovery_codes.length }
}

/** First step: a key for the authenticator app. Nothing is asked at sign-in until `enable`. */
export async function setUp(userId: string, password: string) {
  const { username, totp_enabled_at } = await account(userId, password)
  if (totp_enabled_at) throw new ConflictError('La double authentification est déjà activée.')
  const key = newTotpKey()
  await query('UPDATE users SET totp_secret = $2 WHERE id = $1 AND totp_enabled_at IS NULL', [userId, seal(KEY, key)])
  return { key, uri: totpUri(key, username) }
}

/** Second step: a code shows that the app has the key. Gives the recovery codes, shown this once. */
export async function enable(userId: string, typed: string): Promise<string[]> {
  const { totp_secret, totp_enabled_at } = await account(userId)
  if (totp_enabled_at) throw new ConflictError('La double authentification est déjà activée.')
  const key = totp_secret && unseal(KEY, totp_secret)
  if (!key) throw new ValidationError('Recommence la mise en place.')
  const step = matchTotp(key, plain(typed))
  if (step === null) throw new WrongCodeError()
  const codes = makeRecoveryCodes()
  const { rowCount } = await query(
    `UPDATE users SET totp_enabled_at = NOW(), totp_last_step = $3, recovery_codes = $4
      WHERE id = $1 AND totp_secret = $2 AND totp_enabled_at IS NULL`, [userId, totp_secret, step, codes.map(hashOf)])
  if (!rowCount) throw new ConflictError('Un autre appareil vient de changer ce réglage : recommence.')
  return codes
}

/** Password and code: what it takes to change it once it is on. */
async function confirmed(userId: string, password: string, code: string) {
  const { totp_enabled_at } = await account(userId, password)
  if (!totp_enabled_at) throw new ConflictError('La double authentification n’est pas activée.')
  await takeCode(userId, code)
}

export async function renewRecoveryCodes(userId: string, password: string, code: string): Promise<string[]> {
  await confirmed(userId, password, code)
  const codes = makeRecoveryCodes()
  await query('UPDATE users SET recovery_codes = $2 WHERE id = $1', [userId, codes.map(hashOf)])
  return codes
}

export async function disable(userId: string, password: string, code: string): Promise<void> {
  await confirmed(userId, password, code)
  await switchOff(userId)
}

/** Off without a code (an admin, for a « user » account): the password alone opens the account again. */
export async function switchOff(userId: string): Promise<void> {
  await query(`UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL, recovery_codes = '{}' WHERE id = $1`, [userId])
  tries.delete(userId)
}

import fs from 'fs'
import path from 'path'
import * as webpush from 'web-push'
import { query } from '../config/database'
import { logger } from '../utils/logger'
import { UnauthorizedError, ValidationError } from '../utils/errors'

/**
 * Web Push (PWA notifications): the browser of each device gives a
 * subscription, the server signs its messages with its VAPID keys; Apple /
 * Google / Mozilla deliver them, encrypted end to end.
 *
 * Keys: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY from .env, else generated once
 * and kept in backend/data/vapid.json (not versioned).
 */
const KEY_FILE = process.env.VAPID_FILE || path.resolve(__dirname, '../../data/vapid.json')
let keys: { publicKey: string; privateKey: string } | null = null

/**
 * Who sends the notifications. Apple refuses "localhost" (403 BadJwtToken):
 * VAPID_SUBJECT, else the public address of Nexus (FRONTEND_URL) when it is https.
 */
export function vapidSubject(): string {
  const configured = (process.env.VAPID_SUBJECT || '').trim()
  if (/^(mailto:\S+@\S+\.\S+|https:\/\/\S+)$/.test(configured)) return configured
  const site = (process.env.FRONTEND_URL || '').split(',')[0].trim().replace(/\/+$/, '')
  if (/^https:\/\/[^/\s]+\.[^/\s]+/.test(site) && !/localhost|127\.0\.0\.1/.test(site)) return site
  return 'mailto:nexus@example.com'
}

function vapid() {
  if (keys) return keys
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    keys = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY }
  } else {
    try {
      keys = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'))
    } catch {
      keys = webpush.generateVAPIDKeys()
      fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true })
      fs.writeFileSync(KEY_FILE, JSON.stringify(keys), { mode: 0o600 })
      logger.info(`Web Push keys generated in ${KEY_FILE}`)
    }
  }
  webpush.setVapidDetails(vapidSubject(), keys!.publicKey, keys!.privateKey)
  return keys!
}

export const publicKey = () => vapid().publicKey

export interface PushSubscriptionInput { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }

/**
 * The browsers' push services (Apple, Google, Mozilla, Microsoft): the only addresses a subscription
 * may give, so the server never sends its requests anywhere else (PUSH_SERVICE_HOSTS adds others).
 */
const PUSH_HOSTS = [
  /^web\.push\.apple\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/,
]
export function isPushService(endpoint: string): boolean {
  try {
    const u = new URL(endpoint)
    const extra = (process.env.PUSH_SERVICE_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
    return u.protocol === 'https:' && (u.port === '' || u.port === '443') && !u.username && !u.password &&
      (PUSH_HOSTS.some((re) => re.test(u.hostname)) || extra.includes(u.hostname))
  } catch { return false }
}

/** Devices kept per account: the oldest goes when one more subscribes. */
const MAX_DEVICES = 20

/** sessionId: the device's session, so its notifications end with it (sign-out, « Déconnecter »). */
export async function subscribe(userId: string, sub: PushSubscriptionInput, userAgent?: string, sessionId?: string) {
  const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : ''
  const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh : ''
  const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth : ''
  if (!/^https:\/\/\S{10,2000}$/.test(endpoint) || !isPushService(endpoint) || !p256dh || !auth || p256dh.length > 200 || auth.length > 100) {
    throw new ValidationError('Abonnement invalide')
  }
  // Only for a device session that still exists: a subscription without one would outlive every sign-out
  const { rowCount } = await query(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, session_id)
     SELECT $1, $2, $3, $4, $5, r.id FROM refresh_tokens r
      WHERE r.id = $6::uuid AND r.user_id = $1 AND r.expires_at > NOW()
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
       session_id = EXCLUDED.session_id`,
    [userId, endpoint, p256dh, auth, (userAgent || '').slice(0, 300), sessionId && UUID.test(sessionId) ? sessionId : null],
  )
  if (!rowCount) throw new UnauthorizedError('Session expired')
  await query(
    `DELETE FROM push_subscriptions WHERE user_id = $1 AND id NOT IN (
       SELECT id FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2)`, [userId, MAX_DEVICES])
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function unsubscribe(userId: string, endpoint: unknown) {
  if (typeof endpoint !== 'string') return
  await query('DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [userId, endpoint])
}

export interface PushMessage { title: string; body: string; url?: string; tag?: string }

/** Sends to every device of these users; forgets devices that unsubscribed. */
export interface PushResult { devices: number; sent: number; errors: string[] }

/** `exceptSession`: not to the device that caused it (a file sent from it, for instance). */
export async function sendPush(userIds: string[], msg: PushMessage, opts: { exceptSession?: string } = {}): Promise<number> {
  return (await sendPushDetailed(userIds, msg, opts)).sent
}

/** Same, with what went wrong for each device (shown by « Envoyer un test »). */
export async function sendPushDetailed(userIds: string[], msg: PushMessage, opts: { exceptSession?: string } = {}): Promise<PushResult> {
  if (!userIds.length) return { devices: 0, sent: 0, errors: [] }
  vapid()
  // Only devices whose session still holds (not expired, not ended by a new password) of accounts
  // that have not expired
  const { rows } = await query<{ id: string; endpoint: string; p256dh: string; auth: string }>(
    `SELECT p.id, p.endpoint, p.p256dh, p.auth FROM push_subscriptions p
       JOIN refresh_tokens r ON r.id = p.session_id
       JOIN users u ON u.id = p.user_id
      WHERE p.user_id = ANY($1::uuid[]) AND r.expires_at > NOW() AND r.session_version = u.session_version
        AND (u.expires_at IS NULL OR u.expires_at > NOW())
        AND ($2::uuid IS NULL OR p.session_id IS DISTINCT FROM $2::uuid)`, [userIds, opts.exceptSession ?? null],
  )
  let sent = 0
  const errors: string[] = []
  await pool(rows, 8, async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(msg), { TTL: 24 * 3600 })
      sent++
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode
      if (status === 404 || status === 410) {
        // The device unsubscribed / the app was removed: forget it
        await query('DELETE FROM push_subscriptions WHERE id = $1', [s.id])
        logger.info(`Push: ${new URL(s.endpoint).host} subscription expired (${status}), removed`)
      } else {
        const body = String((err as { body?: unknown }).body ?? '').slice(0, 200)
        errors.push(`${new URL(s.endpoint).host} : ${status ?? ''} ${body || (err as Error).message}`.trim())
        logger.warn(`Push to ${new URL(s.endpoint).host} failed: ${status ?? ''} ${(err as Error).message} ${body}`)
      }
    }
  })
  logger.info(`Push ${msg.tag ?? msg.title}: sent to ${sent}/${rows.length} device(s)${errors.length ? `, ${errors.length} error(s)` : ''}`)
  return { devices: rows.length, sent, errors }
}

/** Runs `fn` on every item, `size` at a time. */
async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await fn(items[next++])
  }))
}

/** Device sessions past their end: removed (their subscriptions go with them). Daily. */
export async function purgeExpiredSessions() {
  await query('DELETE FROM refresh_tokens WHERE expires_at <= NOW()')
}

export async function deviceCount(userId: string) {
  const { rows } = await query<{ n: string }>('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = $1', [userId])
  return Number(rows[0]?.n || 0)
}

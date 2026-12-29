import crypto from 'crypto'
import path from 'path'
import { query } from '../../config/database'

/*
 * What a person chose on their televisions: the sound (French or original), the version of a film, the
 * language of a series, the subtitles of a folder. The web keeps the same choices on each device; a
 * television has little room of its own, and the one in the bedroom should open an episode like the
 * one in the living room: kept with the account.
 */

/** Per account; the oldest go first */
const AT_MOST = 500

export type Sound = 'fr' | 'vo'
/** Subtitles chosen: none, or the ones with this language / name */
export type SubtitleChoice = { off: true } | { lang: string | null; label: string }

export const KEYS = {
  sound:    'sound',
  /** The very sound track of a title (« Japonais »), when several are not French */
  track:    (titleId: string) => `track:${titleId}`,
  /** A film's file */
  version:  (titleId: string) => `version:${titleId}`,
  /** A series' language (« VF », « VOSTFR ») */
  language: (titleId: string) => `lang:${titleId}`,
  /** The subtitles of the videos of a folder (a film, a season), for the sound heard */
  subtitles: (file: string, sound: Sound) => `subs:${crypto.createHash('sha1').update(path.dirname(file)).digest('hex')}:${sound}`,
}

/** The choices made among these keys (those never made are missing). */
export async function readChoices(userId: string, keys: string[]): Promise<Record<string, unknown>> {
  const { rows } = await query<{ key: string; value: unknown }>(
    'SELECT key, value FROM tv_choices WHERE user_id = $1 AND key = ANY($2::text[])', [userId, keys])
  return Object.fromEntries(rows.map((r) => [r.key, r.value]))
}

export async function saveChoice(userId: string, key: string, value: unknown): Promise<void> {
  await query(
    `INSERT INTO tv_choices (user_id, key, value, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [userId, key, JSON.stringify(value)])
  await query(
    `DELETE FROM tv_choices WHERE user_id = $1 AND key IN (
       SELECT key FROM tv_choices WHERE user_id = $1 AND key <> $2 ORDER BY updated_at DESC OFFSET $3)`, [userId, KEYS.sound, AT_MOST])
}

export const asSound = (v: unknown): Sound | null => (v === 'fr' || v === 'vo' ? v : null)
export const asText = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
export function asSubtitleChoice(v: unknown): SubtitleChoice | null {
  if (!v || typeof v !== 'object') return null
  const c = v as { off?: unknown; lang?: unknown; label?: unknown }
  if (c.off === true) return { off: true }
  return typeof c.label === 'string' ? { lang: typeof c.lang === 'string' ? c.lang : null, label: c.label } : null
}

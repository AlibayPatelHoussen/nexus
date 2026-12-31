import { query } from '../../config/database'
import { asTvPlatform, type TvPlatform } from '../../utils/device'
import { logger } from '../../utils/logger'
import { androidBuild } from './android'
import { rokuBuild } from './app'
import { readCaps, type TvCaps } from './caps'
import { webBuild } from './web'

/*
 * A television's app says at each start what its device can play and which version it is: kept with its
 * session (tv_devices), so that no other request has to say it again.
 */

const known = new Map<string, TvCaps>()
/** Which version of its app Nexus has for a television */
const BUILDS: Record<TvPlatform, () => string | null> = { roku: rokuBuild, android: androidBuild, web: webBuild }
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/** `update`: Nexus has another version of the app than the one just opened. */
export async function startTv(sid: string | undefined, body: unknown): Promise<{ update: boolean }> {
  if (!sid) return { update: false }
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const caps = readCaps(b.caps)
  if (known.size > 500) known.delete(known.keys().next().value as string)
  known.set(sid, caps)
  const kept = { containers: [...caps.containers], video: [...caps.video], audio: [...caps.audio], height: caps.height, tsHevc: caps.tsHevc, tracks: caps.tracks }
  const { rows } = await query<{ platform: string }>(
    'UPDATE tv_devices SET app_version = COALESCE($2, app_version), caps = $3 WHERE session_id = $1 RETURNING platform', [sid, text(b.app, 20), JSON.stringify(kept)])
  // (an app that says no build was not made by a Nexus: being written, or on the simulator)
  const mine = text(b.build, 40)
  const given = rows[0] && BUILDS[asTvPlatform(rows[0].platform)]()
  return { update: !!mine && !!given && mine !== given }
}

/** What this television can play (never said: what any television can). */
export async function capsOf(sid: string | undefined): Promise<TvCaps> {
  const hit = sid ? known.get(sid) : undefined
  if (hit) return hit
  const { rows } = sid ? await query<{ caps: unknown }>('SELECT caps FROM tv_devices WHERE session_id = $1', [sid]) : { rows: [] }
  const caps = readCaps(rows[0]?.caps)
  if (sid && rows[0]?.caps) known.set(sid, caps)
  return caps
}

/** What a television says of a video that did not play there (`why`): nothing else would tell it. */
export async function noteTrouble(sid: string | undefined, what: string, why: unknown): Promise<void> {
  const said = text(why, 300)?.replace(/[^\p{L}\p{N}\p{P}\p{S}]+/gu, ' ')
  if (!said) return
  const { rows } = sid ? await query<{ model: string | null; app_version: string | null }>('SELECT model, app_version FROM tv_devices WHERE session_id = $1', [sid]) : { rows: [] }
  logger.warn(`Television ${rows[0]?.model ?? '?'} (app ${rows[0]?.app_version ?? '?'}): ${what} did not play: ${said}`)
}

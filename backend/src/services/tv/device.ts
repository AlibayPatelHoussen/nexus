import { query } from '../../config/database'
import { readCaps, type TvCaps } from './caps'

/*
 * A television's app says at each start what its device can play and which version it is: kept with its
 * session (tv_devices), so that no other request has to say it again.
 */

const known = new Map<string, TvCaps>()
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

export async function startTv(sid: string | undefined, body: unknown): Promise<void> {
  if (!sid) return
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const caps = readCaps(b.caps)
  if (known.size > 500) known.delete(known.keys().next().value as string)
  known.set(sid, caps)
  const kept = { containers: [...caps.containers], video: [...caps.video], audio: [...caps.audio], height: caps.height, tsHevc: caps.tsHevc }
  await query('UPDATE tv_devices SET app_version = COALESCE($2, app_version), caps = $3 WHERE session_id = $1', [sid, text(b.app, 20), JSON.stringify(kept)])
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

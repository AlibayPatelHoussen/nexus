import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { query } from '../config/database'
import { logger } from '../utils/logger'
import { ConflictError, ValidationError } from '../utils/errors'
import { collect, runScript, type RunHandle, type ScriptEvent } from './downloadScripts'

/*
 * Which streams of the IPTV work: each one asked for real by the Python module (downloaders/iptv/stream_checker.py:
 * its playlist, then the beginning of its pictures).
 * The answers are kept per stream (iptv_stream_checks, by the hash of its address): a channel that changes its
 * streams, its place or its country in the sources keeps what is known of them. A channel's own state comes from
 * there (`settle`): it works when one of its streams does, it is down when every one of them was tried in vain,
 * nothing is said of it until then.
 * Three ways to ask: one channel, all its streams (`checkStreams`, when somebody wants to know); many channels, each
 * one's streams in turn until one works (`checkByChannel`, in the background); a whole list, with its progress
 * (`startCheckRun`, admins).
 */

interface Stream { url: string; kind?: 'page' | 'hls'; user_agent?: string | null; referrer?: string | null }
export interface ToCheck { id: string; streams: Stream[]; best_stream?: number | null }
type Status = 'online' | 'offline' | 'unknown'
interface Answer { url: string; status: Status; reason: string | null }

/** How long an answer is kept for a stream nobody asks about any more */
const KEPT_DAYS = 14

const readAnswer = (e: Record<string, unknown>): Answer | null => (typeof e.url === 'string' && /^(online|offline|unknown)$/.test(String(e.status))
  ? { url: e.url, status: e.status as Status, reason: typeof e.reason === 'string' && e.reason ? e.reason.slice(0, 300) : null } : null)

type Run = (sql: string, params: unknown[]) => Promise<unknown>
const direct: Run = (sql, params) => query(sql, params)

/**
 * The state of channels from what is known of their streams. Those nothing is known about are left as they are;
 * one with a stream still to try, and none that works, is « unknown » and due for a check (checked_at NULL).
 * `ids` null: every channel whose state was forgotten (after an import).
 */
export async function settle(ids: string[] | null, run: Run = direct): Promise<void> {
  await run(
    `UPDATE iptv_channels c SET status = t.status, best_stream = t.best,
       status_reason = CASE WHEN t.status = 'online' OR t.untried THEN NULL ELSE t.reason END,
       checked_at = CASE WHEN t.status = 'unknown' AND t.untried THEN NULL ELSE t.checked_at END
     FROM (
       SELECT x.id, bool_or(k.status IS NULL) AS untried, MAX(k.checked_at) AS checked_at,
              (MIN(s.n) FILTER (WHERE k.status = 'online') - 1)::smallint AS best,
              -- Why it is down: what its first stream said (one that could not be judged comes last)
              (array_agg(k.reason ORDER BY (k.status <> 'offline'), s.n) FILTER (WHERE k.status IS NOT NULL))[1] AS reason,
              CASE WHEN bool_or(k.status = 'online') THEN 'online'
                   WHEN bool_or(k.status IS NULL) OR NOT bool_or(k.status = 'offline') THEN 'unknown' ELSE 'offline' END AS status
       FROM iptv_channels x
       CROSS JOIN LATERAL jsonb_array_elements(x.streams) WITH ORDINALITY AS s(v, n)
       LEFT JOIN iptv_stream_checks k ON k.stream_key = md5(s.v->>'url')
       WHERE CASE WHEN $1::text[] IS NULL THEN x.status = 'unknown' AND x.checked_at IS NULL ELSE x.id = ANY($1::text[]) END
       GROUP BY x.id HAVING COUNT(k.status) > 0
     ) t WHERE t.id = c.id`, [ids])
}

/** What a stream answered, kept; then the state of its channel. */
async function save(id: string, answers: Answer[]) {
  if (!answers.length) return
  await query(
    `INSERT INTO iptv_stream_checks (stream_key, status, reason, checked_at)
     SELECT DISTINCT ON (md5(x.url)) md5(x.url), x.status, x.reason, NOW()
     FROM jsonb_to_recordset($1::jsonb) AS x(url text, status text, reason text)
     ON CONFLICT (stream_key) DO UPDATE SET status = EXCLUDED.status, reason = EXCLUDED.reason, checked_at = NOW()`, [JSON.stringify(answers)])
  await settle([id])
}

/** A stream somebody is watching works: known without asking it anything (« Mes chaînes » are never asked by themselves). */
export const seenWorking = (id: string, url: string) => save(id, [{ url, status: 'online', reason: null }])

export async function forgetOldChecks(): Promise<void> {
  await query(`DELETE FROM iptv_stream_checks WHERE checked_at < NOW() - INTERVAL '${KEPT_DAYS} days'`)
}

export interface StreamState { status: Status; statusReason: string | null; checkedAt: string | null }
/** What is known of each stream, in their order. */
export async function statesOf(streams: Stream[]): Promise<StreamState[]> {
  const { rows } = await query<{ n: string; status: Status; reason: string | null; checked_at: Date }>(
    `SELECT u.n, k.status, k.reason, k.checked_at FROM unnest($1::text[]) WITH ORDINALITY AS u(url, n)
     JOIN iptv_stream_checks k ON k.stream_key = md5(u.url)`, [streams.map((s) => s.url)])
  const known = new Map(rows.map((r) => [Number(r.n) - 1, r]))
  return streams.map((_, i) => {
    const k = known.get(i)
    return { status: k?.status ?? 'unknown', statusReason: k?.reason ?? null, checkedAt: k?.checked_at.toISOString() ?? null }
  })
}

// ─── The Python module ───────────────────────────────────────────────────────
let files = 0
/** The list of streams, in a file only Nexus reads (an address may hold a subscription's name and password). */
async function withList<T>(channels: ToCheck[], fn: (file: string) => Promise<T>): Promise<T> {
  const file = path.join(os.tmpdir(), `nexus-iptv-check-${process.pid}-${Date.now()}-${++files}.json`)
  const items = channels.flatMap(({ id, streams, best_stream: best }) => {
    // The one that worked last time first: most channels are then settled with a single request
    const order = streams.map((_, i) => i).sort((a, b) => Number(b === best) - Number(a === best) || a - b)
    return order.map((i) => ({ id, url: streams[i].url, kind: streams[i].kind, user_agent: streams[i].user_agent, referrer: streams[i].referrer }))
  })
  await fs.writeFile(file, JSON.stringify(items), { mode: 0o600 })
  try { return await fn(file) } finally { await fs.unlink(file).catch(() => {}) }
}

/** Every stream of a channel, asked at once. */
export async function checkStreams(channel: ToCheck): Promise<void> {
  const { events } = await withList([channel], (file) => collect('iptv', ['check', '--in', file, '--workers', '4'], 2 * 60_000))
  await save(channel.id, events.filter((e) => e.type === 'check').map(readAnswer).filter((a): a is Answer => !!a))
}

/** Many channels, a few at a time, the streams of each in turn until one works; each is saved as soon as it is settled. */
async function checkByChannel(channels: ToCheck[], o: { workers: number; withinS: number; timeoutMs: number; onStart?: (h: RunHandle) => void; onChannel?: (status: Status) => void }): Promise<number> {
  let saving: Promise<unknown> = Promise.resolve()
  let done = 0
  const onEvent = (e: ScriptEvent) => {
    if (e.type !== 'channel' || typeof e.id !== 'string' || !Array.isArray(e.streams)) return
    const id = e.id
    const answers = (e.streams as Record<string, unknown>[]).map(readAnswer).filter((a): a is Answer => !!a)
    done++
    o.onChannel?.(answers.some((a) => a.status === 'online') ? 'online' : answers.some((a) => a.status === 'offline') ? 'offline' : 'unknown')
    saving = saving.then(() => save(id, answers)).catch((err: Error) => logger.warn(`IPTV check ${id}: ${err.message}`))
  }
  await withList(channels, async (file) => {
    const h = runScript('iptv', ['check', '--in', file, '--by-channel', '--workers', String(o.workers), '--within', String(o.withinS)], onEvent, o.timeoutMs)
    o.onStart?.(h)
    await h.done
  })
  await saving
  return done
}

/** A pass of the background: no channel begun after four minutes, so the next pass is never far. */
export const checkSome = (channels: ToCheck[]) => checkByChannel(channels, { workers: 6, withinS: 240, timeoutMs: 9 * 60_000 })

// ─── A whole list, asked by an admin ─────────────────────────────────────────
export interface CheckRun {
  running: boolean
  total: number; done: number; online: number; offline: number
  startedAt: string; endedAt: string | null
  /** An admin put an end to it */
  stopped: boolean
}
let last: CheckRun | null = null
let stopLast: (() => void) | null = null

export const checkRun = (): CheckRun | null => last

/** Checks these channels now, one run at a time; answers at once, `checkRun` tells how far it is. */
export function startCheckRun(channels: ToCheck[]): CheckRun {
  if (last?.running) throw new ConflictError('Un test est déjà en cours')
  // (« Mes chaînes » are left out of it: a provider counts each connection)
  if (!channels.length) throw new ValidationError('Aucune chaîne à tester dans cette liste')
  const run: CheckRun = { running: true, total: channels.length, done: 0, online: 0, offline: 0, startedAt: new Date().toISOString(), endedAt: null, stopped: false }
  last = run
  let handle: RunHandle | null = null
  stopLast = () => { run.stopped = true; handle?.kill() }
  void checkByChannel(channels, {
    workers: 8, withinS: 0, timeoutMs: 12 * 3600_000,
    onStart: (h) => { handle = h; if (run.stopped) h.kill() },
    onChannel: (status) => { run.done++; if (status !== 'unknown') run[status]++ },
  }).catch((err: Error) => logger.warn(`IPTV checks: ${err.message}`)).finally(() => {
    run.running = false
    run.endedAt = new Date().toISOString()
    logger.info(`IPTV: ${run.done} of ${run.total} channels checked${run.stopped ? ' (stopped)' : ''}, ${run.online} work, ${run.offline} do not`)
  })
  return run
}

export function stopCheckRun(): CheckRun | null {
  if (last?.running) stopLast?.()
  return last
}

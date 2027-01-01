import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import type { PoolClient } from 'pg'
import { query, db as pool } from '../config/database'
import { logger } from '../utils/logger'
import { AppError, NotFoundError, ValidationError } from '../utils/errors'
import { collect, scriptsDir, type ScriptEvent } from './downloadScripts'
import { signedImage } from './images'
import { sharedRun, slotLimiter } from '../utils/slots'
import { setVpnEnabled } from './iptvVpn'
import { refreshMine } from './iptvMyChannels'
import { checkRun, checkSome, checkStreams, forgetOldChecks, seenWorking, settle, startCheckRun, statesOf, type CheckRun, type ToCheck } from './iptvChecks'
import { searchSqlAt } from '../utils/search'
import { jsonLines } from '../utils/jsonLines'

/*
 * IPTV: the iptv-org catalogue (https://github.com/iptv-org/iptv) and the Free-TV playlist
 * (https://github.com/Free-TV/IPTV, hand-picked free channels) merged into it.
 * The Python module downloaders/iptv builds the catalogue, checks streams and reads the guide;
 * this service stores it in PostgreSQL and serves it (per-user favourites and history).
 * Nothing is made up: countries, categories, languages come from iptv-org's database; a
 * channel is « online » / « offline » only after a real check (services/iptvChecks.ts); the guide
 * only when an XMLTV file was set; « popular » only from what was really watched on this server.
 * What comes first (lists, checks): the countries chosen in the settings, then the channels of
 * the Free-TV playlist in its order, channels verified as working before the others.
 */

export const CHANNEL_ID = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,119}$/
export function assertChannelId(id: unknown): string {
  if (typeof id !== 'string' || !CHANNEL_ID.test(id)) throw new ValidationError('Chaîne inconnue')
  return id
}

export interface IptvStream {
  url: string
  title?: string
  feed?: string | null
  quality?: string | null
  referrer?: string | null
  user_agent?: string | null
  labels?: string[]
  /** 'page': the address of a web page with a live player (YouTube, Twitch, Dailymotion); its
   * stream is looked up with yt-dlp when it is played. Absent: a direct stream. */
  kind?: 'page' | 'hls'
  /** 'free-tv' (the Free-TV playlist), 'mine' (« Mes chaînes »); absent: iptv-org */
  source?: string
}
interface CatalogueChannel {
  id: string; name: string; alt_names?: string[]; country?: string | null; categories?: string[]; languages?: string[]
  logo?: string | null; website?: string | null; network?: string | null; streams: IptvStream[]
  /** Place in the Free-TV playlist */
  curated?: number | null
}
/** The first line of the module's file; each of the next ones is a channel */
interface CatalogueHead {
  generated_at: string; source: string; sources?: string[]
  countries: { code: string; name: string; flag?: string | null; count: number }[]
  categories: { id: string; name: string; count: number }[]
  languages: { code: string; name: string; count: number }[]
  /** Every logo the database knows: [name, other names, country, logo] (for « Mes chaînes ») */
  logos?: [string, string[], string | null, string][]
}

export interface IptvSettings {
  /** Download the catalogue again once a day */
  autoRefresh: boolean
  /** Hide the channels whose last check failed */
  hideOffline: boolean
  /** Address of an XMLTV guide (iptv-org publishes none ready to use) */
  epgUrl: string | null
  /** Countries shown and checked first (ISO codes, in this order) */
  priorityCountries: string[]
  /** Use the IPTV's VPN when one is installed (scripts/iptv-vpn.sh); off: the IPTV goes out directly */
  vpnEnabled: boolean
  /** Address of the IPTV's own subdomain (« https://iptv.example.com »): Nexus opened there shows the
   *  IPTV only, and « IPTV seulement » accounts are sent there. Null: none */
  publicUrl: string | null
}
const DEFAULT_SETTINGS: IptvSettings = {
  autoRefresh: true, hideOffline: false, epgUrl: null, priorityCountries: ['CA', 'FR', 'MG', 'US'], vpnEnabled: true, publicUrl: null,
}

/** 'ca, fr mg' or ['ca', 'FR'] -> ['CA', 'FR', 'MG'] (two-letter codes, no duplicate, at most 12) */
function countryCodes(input: unknown): string[] {
  const parts = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[\s,;]+/) : null
  if (!parts) throw new ValidationError('Pays prioritaires invalides')
  const out: string[] = []
  for (const p of parts) {
    const code = typeof p === 'string' ? p.trim().toUpperCase() : ''
    if (!code) continue
    if (!/^[A-Z]{2}$/.test(code)) throw new ValidationError(`Code pays invalide : « ${String(p).slice(0, 20)} » (deux lettres, ex. FR)`)
    if (!out.includes(code)) out.push(code)
  }
  if (out.length > 12) throw new ValidationError('Douze pays prioritaires au plus')
  return out
}

// ─── Meta (settings, facets, refresh state) ──────────────────────────────────
async function getMeta<T>(key: string, fallback: T): Promise<T> {
  const { rows } = await query<{ value: T }>('SELECT value FROM iptv_meta WHERE key = $1', [key])
  return rows[0]?.value ?? fallback
}
async function setMeta(key: string, value: unknown): Promise<void> {
  await query(`INSERT INTO iptv_meta (key, value, updated_at) VALUES ($1, $2, NOW())
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [key, JSON.stringify(value)])
}

export async function getSettings(): Promise<IptvSettings> {
  const s = { ...DEFAULT_SETTINGS, ...(await getMeta<Partial<IptvSettings>>('settings', {})) }
  if (!Array.isArray(s.priorityCountries)) s.priorityCountries = DEFAULT_SETTINGS.priorityCountries
  setVpnEnabled(s.vpnEnabled !== false)
  publicUrlCache = { at: Date.now(), url: s.publicUrl ?? null }
  return s
}

let publicUrlCache: { at: number; url: string | null } | null = null
/** The IPTV subdomain's address (kept 60 s: /api/health gives it to every page). */
export async function iptvPublicUrl(): Promise<string | null> {
  if (publicUrlCache && Date.now() - publicUrlCache.at < 60_000) return publicUrlCache.url
  return (await getSettings()).publicUrl
}
export async function saveSettings(input: Partial<IptvSettings>): Promise<IptvSettings> {
  const cur = await getSettings()
  const next: IptvSettings = { ...cur }
  if (typeof input.autoRefresh === 'boolean') next.autoRefresh = input.autoRefresh
  if (typeof input.hideOffline === 'boolean') next.hideOffline = input.hideOffline
  if (input.epgUrl !== undefined) {
    const url = typeof input.epgUrl === 'string' ? input.epgUrl.trim() : ''
    if (url && !/^https?:\/\/[^\s]{3,2000}$/i.test(url)) throw new ValidationError('Adresse du guide TV invalide (http ou https)')
    next.epgUrl = url || null
  }
  if (input.priorityCountries !== undefined) next.priorityCountries = countryCodes(input.priorityCountries)
  if (typeof input.vpnEnabled === 'boolean') next.vpnEnabled = input.vpnEnabled
  if (input.publicUrl !== undefined) {
    const raw = typeof input.publicUrl === 'string' ? input.publicUrl.trim() : ''
    let url: string | null = null
    if (raw) {
      try {
        const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
        if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) throw new Error('form')
        url = u.origin
      } catch { throw new ValidationError('Adresse de l’IPTV invalide (par exemple https://iptv.mon-domaine.com)') }
    }
    next.publicUrl = url
  }
  await setMeta('settings', next)
  setVpnEnabled(next.vpnEnabled)
  publicUrlCache = { at: Date.now(), url: next.publicUrl }
  if (next.epgUrl && next.epgUrl !== cur.epgUrl) void refreshEpg().catch((err) => logger.warn(`IPTV guide: ${err.message}`))
  if (!next.epgUrl) await query('DELETE FROM iptv_epg')
  return next
}

// ─── Catalogue import ─────────────────────────────────────────────────────────
const isPage = (s: IptvStream) => s.kind === 'page'
/** At most ten streams per channel: the direct ones in the catalogue's order, then web pages
 * (kept even on a channel with many streams: they are often the one that works everywhere). */
function keptStreams(streams: IptvStream[]): IptvStream[] {
  const pages = streams.filter(isPage).slice(0, 2)
  return [...streams.filter((s) => !isPage(s)).slice(0, 10 - pages.length), ...pages]
}

/**
 * A favourite, and what was watched, follow the stream that was played when the sources give it to another channel: a
 * channel cut into one version per country (« OnePiece.us » played from its French stream: « OnePiece.us@FR »), a
 * stream without channel that gets a name. A channel that only leaves keeps them: it may come back.
 * Before the import: where that stream is going. After it: they go there.
 */
async function findMoves(client: PoolClient) {
  await client.query(
    `CREATE TEMP TABLE iptv_moved ON COMMIT DROP AS SELECT was, goes FROM (
       SELECT DISTINCT ON (c.id) c.id AS was, p.id AS goes FROM iptv_channels c
       CROSS JOIN LATERAL jsonb_array_elements(c.streams) WITH ORDINALITY AS s(v, n)
       JOIN (SELECT i.id, x.v->>'url' AS url FROM iptv_import i CROSS JOIN LATERAL jsonb_array_elements(i.streams) AS x(v)) p ON p.url = s.v->>'url'
       WHERE c.mine_rank IS NULL
         AND (EXISTS (SELECT 1 FROM iptv_favorites f WHERE f.channel_id = c.id) OR EXISTS (SELECT 1 FROM iptv_history h WHERE h.channel_id = c.id))
         -- The stream the player started on; for a channel that is no more, any of its streams
         AND (s.n - 1 = COALESCE(c.best_stream, 0) OR NOT EXISTS (SELECT 1 FROM iptv_import i WHERE i.id = c.id))
       ORDER BY c.id, (s.n - 1 = COALESCE(c.best_stream, 0)) DESC, s.n, (p.id = c.id) DESC, p.id
     ) t WHERE was <> goes`)
}
async function followMoves(client: PoolClient) {
  const favs = await client.query(
    `WITH gone AS (DELETE FROM iptv_favorites f USING iptv_moved m WHERE f.channel_id = m.was RETURNING f.user_id, m.goes, f.position, f.created_at)
     SELECT user_id, goes, MIN(position) AS position, MIN(created_at) AS created_at FROM gone GROUP BY user_id, goes`)
  await client.query(
    `INSERT INTO iptv_favorites (user_id, channel_id, position, created_at)
     SELECT x.user_id, x.goes, x.position, x.created_at FROM jsonb_to_recordset($1::jsonb) AS x(user_id uuid, goes text, position int, created_at timestamptz)
     ON CONFLICT DO NOTHING`, [JSON.stringify(favs.rows)])
  const seen = await client.query(
    `WITH gone AS (DELETE FROM iptv_history h USING iptv_moved m WHERE h.channel_id = m.was RETURNING h.user_id, m.goes, h.watched_at, h.plays)
     SELECT user_id, goes, MAX(watched_at) AS watched_at, SUM(plays)::int AS plays FROM gone GROUP BY user_id, goes`)
  await client.query(
    `INSERT INTO iptv_history (user_id, channel_id, watched_at, plays)
     SELECT x.user_id, x.goes, x.watched_at, x.plays FROM jsonb_to_recordset($1::jsonb) AS x(user_id uuid, goes text, watched_at timestamptz, plays int)
     ON CONFLICT (user_id, channel_id) DO UPDATE SET watched_at = GREATEST(iptv_history.watched_at, EXCLUDED.watched_at), plays = iptv_history.plays + EXCLUDED.plays`,
    [JSON.stringify(seen.rows)])
}

/** Writes the catalogue built by the Python module into the database (one transaction), the channels as they are read. */
export async function importCatalogue(data: CatalogueHead & { channels: Iterable<CatalogueChannel> | AsyncIterable<CatalogueChannel> }): Promise<number> {
  let imported = 0
  let part: CatalogueChannel[] = []
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('CREATE TEMP TABLE iptv_import (LIKE iptv_channels INCLUDING DEFAULTS) ON COMMIT DROP')
    const save = async () => {
      await client.query(
        `INSERT INTO iptv_import (id, name, alt_names, country, categories, languages, logo, website, network, streams, labels, curated)
         SELECT x.id, x.name, ARRAY(SELECT jsonb_array_elements_text(x.alt_names)), x.country,
                ARRAY(SELECT jsonb_array_elements_text(x.categories)), ARRAY(SELECT jsonb_array_elements_text(x.languages)),
                x.logo, x.website, x.network, x.streams, ARRAY(SELECT jsonb_array_elements_text(x.labels)), x.curated
         FROM jsonb_to_recordset($1::jsonb) AS x(id text, name text, alt_names jsonb, country text, categories jsonb,
              languages jsonb, logo text, website text, network text, streams jsonb, labels jsonb, curated int)`,
        [JSON.stringify(part.map((c) => {
          const streams = keptStreams(c.streams)
          return {
            id: c.id, name: (c.name || c.id).slice(0, 300), alt_names: (c.alt_names ?? []).slice(0, 20),
            country: c.country || null, categories: c.categories ?? [], languages: c.languages ?? [],
            logo: c.logo || null, website: c.website || null, network: c.network || null,
            streams,
            // « Geo-blocked » only when every stream is; « Not 24/7 » when the first one is
            labels: [...new Set([
              ...(streams.every((s) => s.labels?.includes('Geo-blocked')) ? ['Geo-blocked'] : []),
              ...(streams[0].labels?.includes('Not 24/7') ? ['Not 24/7'] : []),
            ])],
            curated: Number.isInteger(c.curated) && (c.curated as number) > 0 ? c.curated : null,
          }
        }))],
      )
      imported += part.length
      part = []
    }
    for await (const c of data.channels) {
      if (typeof c.id !== 'string' || !CHANNEL_ID.test(c.id) || !c.streams?.length) continue
      if (part.push(c) === 1000) await save()
    }
    if (part.length) await save()
    await findMoves(client)
    // Other streams: what is known of them says how the channel is (`settle`, below), else it is checked again
    await client.query(
      `INSERT INTO iptv_channels (id, name, alt_names, country, categories, languages, logo, website, network, streams, labels, curated, updated_at)
       SELECT id, name, alt_names, country, categories, languages, logo, website, network, streams, labels, curated, NOW() FROM iptv_import
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, alt_names = EXCLUDED.alt_names, country = EXCLUDED.country,
         categories = EXCLUDED.categories, languages = EXCLUDED.languages, logo = EXCLUDED.logo, website = EXCLUDED.website,
         network = EXCLUDED.network, labels = EXCLUDED.labels, curated = EXCLUDED.curated, updated_at = NOW(),
         status = CASE WHEN iptv_channels.streams = EXCLUDED.streams THEN iptv_channels.status ELSE 'unknown' END,
         status_reason = CASE WHEN iptv_channels.streams = EXCLUDED.streams THEN iptv_channels.status_reason ELSE NULL END,
         checked_at = CASE WHEN iptv_channels.streams = EXCLUDED.streams THEN iptv_channels.checked_at ELSE NULL END,
         best_stream = CASE WHEN iptv_channels.streams = EXCLUDED.streams THEN iptv_channels.best_stream ELSE NULL END,
         streams = EXCLUDED.streams`,
    )
    // Channels no longer in the sources (withdrawn, blocked) leave the catalogue; « Mes chaînes » stay
    await client.query('DELETE FROM iptv_channels c WHERE c.mine_rank IS NULL AND NOT EXISTS (SELECT 1 FROM iptv_import i WHERE i.id = c.id)')
    await followMoves(client)
    await settle(null, (sql, params) => client.query(sql, params))
    await client.query(`INSERT INTO iptv_meta (key, value, updated_at) VALUES ('facets', $1, NOW())
                        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify({ countries: data.countries ?? [], categories: data.categories ?? [], languages: data.languages ?? [] })])
    if (Array.isArray(data.logos)) {
      await client.query(`INSERT INTO iptv_meta (key, value, updated_at) VALUES ('logos', $1, NOW())
                          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [JSON.stringify(data.logos)])
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
  return imported
}

// ─── Refresh (Python module) ──────────────────────────────────────────────────
export interface RefreshState {
  running: boolean
  at: string | null
  ok: boolean | null
  message: string | null
  stats: Record<string, number> | null
  notes: string[]
  source: string | null
  /** The sources the catalogue was built from: 'iptv-org', 'free-tv' */
  sources: string[]
}
/** How the module arranges what the sources give. Another number = the catalogue is made again as soon as Nexus starts,
 *  not at its next daily refresh (2: each channel in the countries its streams are for). */
const CATALOGUE_VERSION = 2
type SavedRefresh = Omit<RefreshState, 'running'> & { version?: number }
const NO_REFRESH: SavedRefresh = { at: null, ok: null, message: null, stats: null, notes: [], source: null, sources: [] }
let refreshing: Promise<RefreshState> | null = null

export async function refreshState(): Promise<RefreshState & { version?: number }> {
  const saved = await getMeta<SavedRefresh>('refresh', NO_REFRESH)
  return { ...NO_REFRESH, ...saved, running: !!refreshing }
}

async function importFile(file: string): Promise<number> {
  const lines = jsonLines<CatalogueHead | CatalogueChannel>(file)
  try {
    const { value: head } = await lines.next()
    if (!head) throw new Error('catalogue IPTV vide')
    return await importCatalogue({ ...(head as CatalogueHead), channels: lines as AsyncIterable<CatalogueChannel> })
  } finally { await lines.return() }
}

/** Downloads the catalogue again (one at a time; a second call waits for the first). */
export function refreshCatalogue(): Promise<RefreshState> {
  if (refreshing) return refreshing
  refreshing = (async () => {
    const out = path.join(os.tmpdir(), `nexus-iptv-${process.pid}-${Date.now()}.jsonl`)
    const started = Date.now()
    try {
      const { events, code, log } = await collect('iptv', ['refresh', '--out', out], 10 * 60_000)
      const done = events.find((e) => e.type === 'done') as (ScriptEvent & { stats: Record<string, number>; notes: string[]; source: string; sources?: string[] }) | undefined
      if (!done || code !== 0) {
        const err = events.find((e) => e.type === 'error') as { message?: string } | undefined
        throw new AppError(err?.message || log.slice(-3).join(' | ') || 'Actualisation du catalogue IPTV impossible', 502)
      }
      const imported = await importFile(out)
      // « Mes chaînes » without a logo of their own take the one the catalogue now has
      await refreshMine().catch((err: Error) => logger.warn(`IPTV « Mes chaînes »: ${err.message}`))
      await forgetOldChecks()
      const state: SavedRefresh = {
        at: new Date().toISOString(), ok: true, message: null, stats: { ...done.stats, imported }, notes: done.notes ?? [],
        source: done.source, sources: Array.isArray(done.sources) ? done.sources.map(String) : [], version: CATALOGUE_VERSION,
      }
      await setMeta('refresh', state)
      logger.info(`IPTV catalogue: ${imported} channels in ${Math.round((Date.now() - started) / 1000)} s (${state.sources.join(' + ') || done.source})`)
      return { ...state, running: false }
    } catch (err) {
      const prev = await getMeta<SavedRefresh>('refresh', NO_REFRESH)
      const state = { ...NO_REFRESH, ...prev, at: new Date().toISOString(), ok: false, message: (err as Error).message }
      await setMeta('refresh', state)
      logger.warn(`IPTV catalogue refresh failed: ${(err as Error).message}`)
      throw err
    } finally {
      await fs.unlink(out).catch(() => {})
      refreshing = null
    }
  })()
  return refreshing
}

// ─── Queries ──────────────────────────────────────────────────────────────────
interface ChannelRow {
  id: string; name: string; country: string | null; categories: string[]; languages: string[]; logo: string | null
  website: string | null; network: string | null; streams: IptvStream[]; labels: string[]; status: string
  status_reason: string | null; checked_at: Date | null; curated: number | null; best_stream: number | null; favorite?: boolean
  mine_rank?: number | null
}
export function mapChannel(r: ChannelRow) {
  const streams = r.streams ?? []
  return {
    id: r.id, name: r.name, country: r.country, categories: r.categories, languages: r.languages,
    logo: signedImage(r.logo), website: r.website, network: r.network, labels: r.labels,
    status: r.status as 'unknown' | 'online' | 'offline', statusReason: r.status_reason,
    checkedAt: r.checked_at ? r.checked_at.toISOString() : null,
    // Stream addresses stay on the server (played through it). The one exception is a « page »
    // stream: the public page of a live (YouTube…), given so it can be opened there when it
    // cannot be read here.
    streams: streams.map((s) => ({
      quality: s.quality ?? null, labels: s.labels ?? [], title: s.title ?? null,
      kind: isPage(s) ? 'page' as const : 'hls' as const, source: s.source || 'iptv-org', page: isPage(s) ? s.url : null,
    })),
    /** In the Free-TV selection */
    curated: r.curated != null,
    /** One of « Mes chaînes » (added in IPTV › Paramètres) */
    mine: r.mine_rank != null,
    /** The stream the last check found working (the player starts there) */
    bestStream: r.best_stream != null && r.best_stream < streams.length ? r.best_stream : null,
    favorite: !!r.favorite,
  }
}
export type IptvChannel = ReturnType<typeof mapChannel>
const COLS = 'c.id, c.name, c.country, c.categories, c.languages, c.logo, c.website, c.network, c.streams, c.labels, c.status, c.status_reason, c.checked_at, c.curated, c.best_stream, c.mine_rank'
/** Names are ordered without their accents, whatever the collation of the database: « Équidia »
 * sits with the E, not after Z (a database created with the C locale orders by bytes).
 * translate() works on characters only in a UTF-8 database; any other keeps its own order. */
const ACCENTS: [string, string][] = [
  ['ÀÁÂÃÄÅàáâãäå', 'a'], ['Çç', 'c'], ['ÈÉÊËèéêë', 'e'], ['ÌÍÎÏìíîï', 'i'], ['Ññ', 'n'], ['ÒÓÔÕÖòóôõö', 'o'], ['ÙÚÛÜùúûü', 'u'], ['ÝýŸÿ', 'y'],
]
const BY_NAME = `(CASE WHEN getdatabaseencoding() = 'UTF8'
  THEN translate(lower(c.name), '${ACCENTS.map(([from]) => from).join('')}', '${ACCENTS.map(([from, to]) => to.repeat(from.length)).join('')}')
  ELSE lower(c.name) END)`
/** Inside one country: what failed last; « Mes chaînes » first, in their order; then what was
 * verified as working, the Free-TV selection in its order (the usual channel numbers), the rest by name. */
const TOP_IN_COUNTRY = `(c.status = 'offline'), (c.mine_rank IS NULL), c.mine_rank, (c.status <> 'online'), (c.curated IS NULL), c.curated, ${BY_NAME}, c.id`

export const STATUSES = ['online', 'offline', 'unknown'] as const
export interface ChannelFilters {
  q?: string; country?: string; category?: string; language?: string
  /** What the last check said (« unknown »: never checked); 'all' (default): any, without the channels that are down when the settings hide them */
  status?: (typeof STATUSES)[number] | 'all'
  /** 'top' (default): priority countries, working channels and the Free-TV selection first */
  sort?: 'top' | 'name' | '-name'; page?: number; limit?: number
}

/** The channels the filters keep, whatever their state; then which states are asked for, and the order. */
function filterSql(f: ChannelFilters, settings: IptvSettings) {
  const where: string[] = ['TRUE']
  const params: unknown[] = []
  const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replace('$?', `$${params.length}`)) }
  if (f.q?.trim()) {
    // Accents, case and punctuation aside (« tele quebec » finds « Télé-Québec »)
    params.push(f.q.trim().slice(0, 100))
    const n = `$${params.length}`
    where.push(`(${searchSqlAt(['c.name', 'c.network'], n).where} OR EXISTS (SELECT 1 FROM unnest(c.alt_names) a WHERE ${searchSqlAt(['a'], n).where}))`)
  }
  if (f.country) add('c.country = $?', f.country.toUpperCase().slice(0, 2))
  if (f.category) add('$? = ANY(c.categories)', f.category.slice(0, 40))
  if (f.language) add('$? = ANY(c.languages)', f.language.slice(0, 10))
  const status = STATUSES.find((x) => x === f.status)
  return {
    where: where.join(' AND '), params,
    state: status ? `c.status = '${status}'` : settings.hideOffline ? `c.status <> 'offline'` : 'TRUE',
    /** `n`: where the priority countries are among the query's parameters */
    order: (n: string) => (f.sort === '-name' ? `${BY_NAME} DESC, c.id` : f.sort === 'name' ? `${BY_NAME}, c.id`
      : `(c.status = 'offline'), (CASE WHEN c.country = ANY(${n}) THEN 0 ELSE 1 END), (c.mine_rank IS NULL), c.mine_rank,
         (c.status <> 'online'), (c.curated IS NULL), array_position(${n}, c.country), c.curated, ${BY_NAME}, c.id`),
  }
}

export async function listChannels(userId: string, f: ChannelFilters) {
  const settings = await getSettings()
  const { where, params, state, order } = filterSql(f, settings)
  const limit = Math.min(Math.max(Number(f.limit) || 60, 1), 200)
  const page = Math.max(Number(f.page) || 1, 1)
  const [user, countries] = [`$${params.length + 1}::uuid`, `$${params.length + 2}::text[]`]
  const [{ rows }, count] = await Promise.all([
    query<ChannelRow>(
      `SELECT ${COLS}, (fav.channel_id IS NOT NULL) AS favorite FROM iptv_channels c
       LEFT JOIN iptv_favorites fav ON fav.channel_id = c.id AND fav.user_id = ${user}
       -- (the countries are a parameter of every order: PostgreSQL wants each one used)
       WHERE ${where} AND ${state} AND ${countries} IS NOT NULL
       ORDER BY ${order(countries)} LIMIT ${limit} OFFSET ${(page - 1) * limit}`, [...params, userId, settings.priorityCountries]),
    query<Record<'total' | 'known' | (typeof STATUSES)[number], string>>(
      `SELECT COUNT(*) FILTER (WHERE ${state}) AS total, COUNT(*) AS known,
              ${STATUSES.map((x) => `COUNT(*) FILTER (WHERE c.status = '${x}') AS ${x}`).join(', ')}
       FROM iptv_channels c WHERE ${where}`, params),
  ])
  const n = count.rows[0]
  return {
    items: rows.map(mapChannel), total: Number(n.total), page, limit,
    /** What these filters hold, whatever the state asked for: how many work, are down, were never checked */
    counts: {
      all: Number(n.known) - (settings.hideOffline ? Number(n.offline) : 0),
      online: Number(n.online), offline: Number(n.offline), unknown: Number(n.unknown),
    },
  }
}

/** Checks the channels of a list now (admins): those its filters keep, the ones hidden for being down too (they may
 *  work again), without « Mes chaînes » (a provider counts each connection: many at once could get the account blocked). */
export async function checkList(f: ChannelFilters): Promise<CheckRun> {
  const settings = { ...await getSettings(), hideOffline: false }
  const { where, params, state, order } = filterSql(f, settings)
  const countries = `$${params.length + 1}::text[]`
  const { rows } = await query<ToCheck>(
    `SELECT c.id, c.streams, c.best_stream FROM iptv_channels c
     WHERE ${where} AND ${state} AND ${countries} IS NOT NULL AND c.mine_rank IS NULL ORDER BY ${order(countries)}`, [...params, settings.priorityCountries])
  return startCheckRun(rows)
}

export async function getChannel(userId: string, id: string) {
  const { rows } = await query<ChannelRow>(
    `SELECT ${COLS}, (fav.channel_id IS NOT NULL) AS favorite FROM iptv_channels c
     LEFT JOIN iptv_favorites fav ON fav.channel_id = c.id AND fav.user_id = $1 WHERE c.id = $2`, [userId, id])
  if (!rows[0]) throw new NotFoundError('Chaîne')
  const [states, guide] = await Promise.all([statesOf(rows[0].streams ?? []), guideFor(id)])
  const channel = mapChannel(rows[0])
  return { ...channel, streams: channel.streams.map((s, i) => ({ ...s, ...states[i] })), guide }
}

/** The stream to play (server side only). */
export async function streamOf(id: string, index: number): Promise<IptvStream | null> {
  const { rows } = await query<{ streams: IptvStream[] }>('SELECT streams FROM iptv_channels WHERE id = $1', [id])
  return rows[0]?.streams?.[index] ?? null
}

interface Facets {
  countries: { code: string; name: string; flag?: string | null; count: number }[]
  categories: { id: string; name: string; count: number }[]
  languages: { code: string; name: string; count: number }[]
}
export async function facets(): Promise<Facets> {
  return { countries: [], categories: [], languages: [], ...(await getMeta<Partial<Facets>>('facets', {})) }
}

/** The first channels of each priority country, in the order of the settings. A country no
 * source has a channel for is still returned (count 0): the page says so instead of hiding it. */
async function priorityShelves(userId: string, settings: IptvSettings, f: Facets) {
  const codes = settings.priorityCountries
  if (!codes.length) return []
  const { rows } = await query<ChannelRow & { total: string; working: string }>(
    `SELECT * FROM (
       SELECT ${COLS}, (fav.channel_id IS NOT NULL) AS favorite, COUNT(*) OVER (PARTITION BY c.country) AS total,
              COUNT(*) FILTER (WHERE c.status = 'online') OVER (PARTITION BY c.country) AS working,
              ROW_NUMBER() OVER (PARTITION BY c.country ORDER BY ${TOP_IN_COUNTRY}) AS rn
       FROM iptv_channels c LEFT JOIN iptv_favorites fav ON fav.channel_id = c.id AND fav.user_id = $1
       WHERE c.country = ANY($2::text[]) ${settings.hideOffline ? `AND c.status <> 'offline'` : ''}
     ) t WHERE rn <= 14 ORDER BY rn`, [userId, codes])
  return codes.map((code) => {
    const mine = rows.filter((r) => r.country === code)
    const known = f.countries.find((c) => c.code === code)
    return {
      code, name: known?.name ?? null, flag: known?.flag ?? null, count: Number(mine[0]?.total ?? 0), online: Number(mine[0]?.working ?? 0),
      items: mine.map(mapChannel),
    }
  })
}

async function channelsByIds(userId: string, sql: string, params: unknown[]) {
  const { rows } = await query<ChannelRow & { position?: number }>(sql, params)
  return rows.map(mapChannel)
}

export async function summary(userId: string) {
  const settings = await getSettings()
  const [counts, fav, recent, popular, f, refresh] = await Promise.all([
    query<{ total: string; online: string; offline: string }>(
      `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status = 'online') AS online, COUNT(*) FILTER (WHERE status = 'offline') AS offline FROM iptv_channels`),
    favorites(userId),
    recentChannels(userId, 12),
    // Most watched on this server (real plays, last 30 days): no made-up popularity
    channelsByIds(userId,
      `SELECT ${COLS}, (fav.channel_id IS NOT NULL) AS favorite FROM iptv_channels c
       JOIN (SELECT channel_id, SUM(plays) AS plays FROM iptv_history WHERE watched_at > NOW() - INTERVAL '30 days'
             GROUP BY channel_id) h ON h.channel_id = c.id
       LEFT JOIN iptv_favorites fav ON fav.channel_id = c.id AND fav.user_id = $1
       ORDER BY h.plays DESC, ${BY_NAME} LIMIT 12`, [userId]),
    facets(),
    refreshState(),
  ])
  const c = counts.rows[0]
  // Priority countries first, the others by number of channels (the order of the catalogue)
  const place = (code: string) => { const i = settings.priorityCountries.indexOf(code); return i < 0 ? settings.priorityCountries.length : i }
  const countries = [...f.countries].sort((a, b) => place(a.code) - place(b.code))
  return {
    total: Number(c.total), online: Number(c.online), offline: Number(c.offline), checked: Number(c.online) + Number(c.offline),
    favorites: fav, recent, popular, refresh, priority: await priorityShelves(userId, settings, f),
    countries: countries.slice(0, 12), categories: f.categories, languages: f.languages.slice(0, 12),
  }
}

// ─── Favourites / history (per user) ─────────────────────────────────────────
export async function favorites(userId: string) {
  return channelsByIds(userId,
    `SELECT ${COLS}, TRUE AS favorite FROM iptv_favorites fav JOIN iptv_channels c ON c.id = fav.channel_id
     WHERE fav.user_id = $1 ORDER BY fav.position, fav.created_at`, [userId])
}
export async function addFavorite(userId: string, id: string) {
  const { rows } = await query('SELECT 1 FROM iptv_channels WHERE id = $1', [id])
  if (!rows[0]) throw new NotFoundError('Chaîne')
  await query(
    `INSERT INTO iptv_favorites (user_id, channel_id, position)
     VALUES ($1, $2, COALESCE((SELECT MAX(position) + 1 FROM iptv_favorites WHERE user_id = $1), 0))
     ON CONFLICT DO NOTHING`, [userId, id])
}
export async function removeFavorite(userId: string, id: string) {
  await query('DELETE FROM iptv_favorites WHERE user_id = $1 AND channel_id = $2', [userId, id])
}
/** New order of the favourites (ids not given keep their place after them). */
export async function reorderFavorites(userId: string, ids: unknown) {
  if (!Array.isArray(ids) || ids.length > 1000) throw new ValidationError('Ordre invalide')
  const list = ids.map(assertChannelId)
  await query(
    `UPDATE iptv_favorites f SET position = o.ord FROM unnest($2::text[]) WITH ORDINALITY AS o(id, ord)
     WHERE f.user_id = $1 AND f.channel_id = o.id`, [userId, list])
  await query(
    `UPDATE iptv_favorites SET position = $3 + position WHERE user_id = $1 AND NOT (channel_id = ANY($2::text[]))`,
    [userId, list, list.length + 1])
}

/** A channel is being watched. `stream`: the one that plays (its index), which therefore works; `again`: another one of the
 *  channel already being watched, not one more play. */
export async function recordWatch(userId: string, id: string, { stream, again }: { stream?: number; again?: boolean } = {}) {
  await query(
    `INSERT INTO iptv_history (user_id, channel_id) SELECT $1, id FROM iptv_channels WHERE id = $2
     ON CONFLICT (user_id, channel_id) DO UPDATE SET watched_at = NOW(), plays = iptv_history.plays + $3`, [userId, id, again ? 0 : 1])
  if (stream === undefined) return
  const { rows } = await query<{ url: string | null }>(`SELECT streams->$2::int->>'url' AS url FROM iptv_channels WHERE id = $1`, [id, stream])
  if (rows[0]?.url) await seenWorking(id, rows[0].url)
}
export async function recentChannels(userId: string, limit = 30) {
  return channelsByIds(userId,
    `SELECT ${COLS}, (fav.channel_id IS NOT NULL) AS favorite FROM iptv_history h JOIN iptv_channels c ON c.id = h.channel_id
     LEFT JOIN iptv_favorites fav ON fav.channel_id = c.id AND fav.user_id = $1
     WHERE h.user_id = $1 ORDER BY h.watched_at DESC LIMIT ${Math.min(limit, 100)}`, [userId])
}

// ─── Checks: whose turn it is (services/iptvChecks.ts asks the streams) ──────
/** Checks every stream of a channel now, unless that was just done. */
export async function checkChannel(userId: string, id: string) {
  const { rows } = await query<ToCheck>('SELECT id, streams FROM iptv_channels WHERE id = $1', [id])
  if (!rows[0]) throw new NotFoundError('Chaîne')
  const states = await statesOf(rows[0].streams)
  if (!states.every((x) => x.checkedAt && Date.now() - Date.parse(x.checkedAt) < 60_000)) {
    // One check per channel at a time (others asking wait for it), two channels at once at most
    await sharedRun(channelChecks, id, () => inCheckSlot(() => checkStreams(rows[0])))
  }
  return getChannel(userId, id)
}

const channelChecks = new Map<string, Promise<void>>()
const inCheckSlot = slotLimiter(2)

/**
 * Whose turn it is in the background: favourites and recently watched channels (every 6 hours), then
 * the priority countries ($1) and the Free-TV selection (every day), then the rest (every 3 days).
 * « Mes chaînes » are only checked when someone asks: a provider counts each connection, and many
 * checks at once could get the account blocked.
 */
const DUE = `FROM iptv_channels c
     LEFT JOIN (SELECT channel_id FROM iptv_favorites UNION SELECT channel_id FROM iptv_history
                WHERE watched_at > NOW() - INTERVAL '30 days') mine ON mine.channel_id = c.id
     WHERE c.mine_rank IS NULL AND (c.checked_at IS NULL OR c.checked_at < NOW() - (CASE
             WHEN mine.channel_id IS NOT NULL THEN INTERVAL '6 hours'
             WHEN c.curated IS NOT NULL OR c.country = ANY($1::text[]) THEN INTERVAL '1 day'
             ELSE INTERVAL '3 days' END))`

/** Background pass: the channels whose turn it is, in each group never checked first. Returns how many were checked. */
export async function checkDueChannels(limit = 60) {
  const { priorityCountries } = await getSettings()
  const { rows } = await query<ToCheck>(
    `SELECT c.id, c.streams, c.best_stream ${DUE}
     ORDER BY (CASE WHEN mine.channel_id IS NOT NULL THEN 0
                    WHEN c.curated IS NOT NULL AND c.country = ANY($1::text[]) THEN 1
                    WHEN c.country = ANY($1::text[]) THEN 2
                    WHEN c.curated IS NOT NULL THEN 3 ELSE 4 END),
              c.checked_at NULLS FIRST, c.curated NULLS LAST, c.id LIMIT $2`, [priorityCountries, limit])
  return rows.length ? checkSome(rows) : 0
}

/** How long the background waits before its next pass: hardly at all while channels of the priority countries were never
 *  checked (a new catalogue: everybody wants to know what works), a little while others wait for their turn, else ten minutes. */
export async function nextPassMs(): Promise<number> {
  const { priorityCountries } = await getSettings()
  const { rows } = await query<{ n: string; fresh: string; first: string }>(
    `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE c.checked_at IS NULL) AS fresh,
            COUNT(*) FILTER (WHERE c.checked_at IS NULL AND (mine.channel_id IS NOT NULL OR c.curated IS NOT NULL OR c.country = ANY($1::text[]))) AS first ${DUE}`,
    [priorityCountries])
  const { n, fresh, first } = rows[0]
  return Number(first) ? 30_000 : Number(fresh) ? 2 * 60_000 : Number(n) ? 5 * 60_000 : 10 * 60_000
}

// ─── Web pages: the live stream behind a YouTube / Twitch / Dailymotion page ────────────────
// yt-dlp (through the Python module) finds it when the channel is played. The address it gives
// lasts a few hours: it is kept in memory until then, never stored, never sent to the browser.
interface PageStream { url: string; user_agent: string | null; referrer: string | null }
const PAGE_KEPT = 200
const pageStreams = new Map<string, { until: number; found?: PageStream; error?: string }>()
const pageLookups = new Map<string, Promise<PageStream>>()
let lookups = 0
const lookupQueue: (() => void)[] = []

async function lookUpPage(pageUrl: string): Promise<PageStream> {
  // yt-dlp is heavy: three at a time, the others wait their turn
  if (lookups < 3) lookups++
  else await new Promise<void>((resolve) => lookupQueue.push(resolve))
  try {
    const { events, log } = await collect('iptv', ['resolve', '--url', pageUrl], 60_000)
    const hit = events.find((e) => e.type === 'resolved') as (ScriptEvent & { url?: unknown; user_agent?: unknown; referrer?: unknown; expires?: unknown }) | undefined
    if (!hit || typeof hit.url !== 'string' || !/^https?:\/\//i.test(hit.url)) {
      const err = events.find((e) => e.type === 'error') as { message?: string } | undefined
      if (!err?.message) logger.warn(`IPTV page ${pageUrl}: ${log.slice(-2).join(' | ') || 'no answer'}`)
      throw new AppError(`Direct indisponible (${err?.message || 'recherche impossible'})`, 502)
    }
    const now = Date.now()
    const expires = typeof hit.expires === 'number' ? hit.expires * 1000 - 5 * 60_000 : now + 20 * 60_000
    const found = {
      url: hit.url, user_agent: typeof hit.user_agent === 'string' ? hit.user_agent : null,
      referrer: typeof hit.referrer === 'string' ? hit.referrer : null,
    }
    pageStreams.set(pageUrl, { until: Math.max(now + 60_000, Math.min(expires, now + 3 * 3600_000)), found })
    return found
  } catch (err) {
    // A page that just failed is not looked up again at once (the player retries, several viewers)
    pageStreams.set(pageUrl, { until: Date.now() + 60_000, error: (err as Error).message })
    throw err instanceof AppError ? err : new AppError('Direct indisponible (recherche impossible)', 502)
  } finally {
    const next = lookupQueue.shift()
    if (next) next()
    else lookups--
    if (pageStreams.size > PAGE_KEPT) {
      const now = Date.now()
      for (const [k, v] of pageStreams) if (v.until < now || pageStreams.size > PAGE_KEPT) pageStreams.delete(k)
    }
  }
}

/** The stream already found for a page, while it lasts. */
function knownPage(pageUrl: string) {
  const hit = pageStreams.get(pageUrl)
  if (hit && hit.until < Date.now()) { pageStreams.delete(pageUrl); return undefined }
  return hit
}

/** Forgets what was found for a page (its stream stopped answering: look it up again next time). */
export function forgetPage(stream: IptvStream) {
  if (isPage(stream)) pageStreams.delete(stream.url)
}

/**
 * What the relay must fetch for a catalogue stream: itself, or for a web page the live stream
 * behind it. `lookUp` false (segments): only what is already known, the page is never looked up.
 */
export async function playable(stream: IptvStream, lookUp: boolean): Promise<IptvStream> {
  if (!isPage(stream)) return stream
  if (!/^https?:\/\//i.test(stream.url)) throw new AppError('Flux non pris en charge', 502)
  const hit = knownPage(stream.url)
  if (hit?.error && lookUp) throw new AppError(hit.error, 502)
  let found = hit?.found
  if (!found && lookUp) {
    let pending = pageLookups.get(stream.url)
    if (!pending) {
      pending = lookUpPage(stream.url).finally(() => pageLookups.delete(stream.url))
      pageLookups.set(stream.url, pending)
    }
    found = await pending
  }
  return found ? { ...stream, kind: 'hls', url: found.url, user_agent: found.user_agent, referrer: found.referrer } : { ...stream, kind: 'hls' }
}

// ─── Guide (XMLTV, only when configured) ─────────────────────────────────────
interface Programme { start: string; stop: string; title: string; description: string | null }
export async function refreshEpg(): Promise<number> {
  const { epgUrl } = await getSettings()
  if (!epgUrl) return 0
  const ids = (await query<{ id: string }>(`SELECT id FROM iptv_channels WHERE id NOT LIKE 'stream-%'`)).rows.map((r) => r.id)
  const idsFile = path.join(os.tmpdir(), `nexus-iptv-ids-${process.pid}.json`)
  const out = path.join(os.tmpdir(), `nexus-iptv-epg-${process.pid}.jsonl`)
  await fs.writeFile(idsFile, JSON.stringify(ids))
  try {
    const { events } = await collect('iptv', ['epg', '--url', epgUrl, '--ids', idsFile, '--out', out], 10 * 60_000)
    const done = events.find((e) => e.type === 'done')
    if (!done) {
      const err = events.find((e) => e.type === 'error') as { message?: string } | undefined
      throw new Error(err?.message || 'Guide TV illisible')
    }
    let channels = 0
    let programmes = 0
    let part: (Programme & { cid: string })[] = []
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('DELETE FROM iptv_epg')
      const save = async () => {
        await client.query(
          `INSERT INTO iptv_epg (channel_id, starts_at, ends_at, title, description)
           SELECT x.cid, x.start::timestamptz, x.stop::timestamptz, x.title, x.description
           FROM jsonb_to_recordset($1::jsonb) AS x(cid text, start text, stop text, title text, description text)
           ON CONFLICT DO NOTHING`, [JSON.stringify(part)])
        programmes += part.length
        part = []
      }
      for await (const c of jsonLines<{ id: string; programmes: Programme[] }>(out)) {
        channels++
        for (const p of c.programmes) if (part.push({ cid: c.id, ...p }) === 2000) await save()
      }
      if (part.length) await save()
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
    await setMeta('epg', { at: new Date().toISOString(), channels, programmes })
    return programmes
  } finally {
    await fs.unlink(idsFile).catch(() => {})
    await fs.unlink(out).catch(() => {})
  }
}

/** Now / next of a channel (empty when there is no guide for it). */
export async function guideFor(id: string) {
  const { rows } = await query<{ starts_at: Date; ends_at: Date; title: string; description: string | null }>(
    `SELECT starts_at, ends_at, title, description FROM iptv_epg WHERE channel_id = $1 AND ends_at > NOW()
     ORDER BY starts_at LIMIT 6`, [id])
  return rows.map((r) => ({ start: r.starts_at.toISOString(), end: r.ends_at.toISOString(), title: r.title, description: r.description }))
}

// ─── Background work ─────────────────────────────────────────────────────────
let timers: NodeJS.Timeout[] = []

/** Whether iptv-org or Free-TV published a new version since the last refresh (conditional
 * requests: nothing downloaded). iptv-org rebuilds its published files once a day. */
export async function sourcesChanged(): Promise<boolean> {
  try {
    const { events } = await collect('iptv', ['changed'], 90_000)
    return (events.find((e) => e.type === 'changed') as { changed?: unknown } | undefined)?.changed === true
  } catch { return false }
}

/** When the catalogue is downloaded again (asked every hour): within the hour after a source
 * publishes a new version, once a day at the latest; at once when it is empty, or `outdated`
 * (made by a version of Nexus that arranged the channels in another way). */
export async function refreshDue(o: { autoRefresh: boolean; ageMs: number; empty: boolean; outdated?: boolean; changed: () => Promise<boolean> }): Promise<boolean> {
  if (o.empty && o.ageMs > 3600_000) return true
  if (!o.autoRefresh) return false
  if (o.outdated && o.ageMs > 10 * 60_000) return true
  if (o.ageMs > 24 * 3600_000) return true
  return o.ageMs > 3600_000 && await o.changed()
}

export function startIptvWorker() {
  // The VPN switch and the subdomain known from the start
  void getSettings().catch(() => {})
  if (timers.length || process.env.NODE_ENV === 'test' || process.env.IPTV_DISABLED === '1') return
  const tick = async () => {
    const settings = await getSettings()
    const state = await refreshState()
    const age = state.at ? Date.now() - new Date(state.at).getTime() : Infinity
    // As soon as iptv-org / Free-TV publish a new version (asked every hour), daily at the latest;
    // at once on the first start (the catalogue is empty)
    const empty = Number((await query<{ n: string }>('SELECT COUNT(*) AS n FROM iptv_channels')).rows[0].n) === 0
    const outdated = state.version !== CATALOGUE_VERSION
    if (await refreshDue({ autoRefresh: settings.autoRefresh, ageMs: age, empty, outdated, changed: sourcesChanged })) await refreshCatalogue().catch(() => {})
    if (settings.epgUrl) {
      const epg = await getMeta<{ at?: string }>('epg', {})
      if (!epg.at || Date.now() - new Date(epg.at).getTime() > 6 * 3600_000) await refreshEpg().catch((err) => logger.warn(`IPTV guide: ${err.message}`))
    }
  }
  const check = async () => {
    let wait = 10 * 60_000
    try {
      // Not over a catalogue being replaced, nor beside the list an admin has checked
      if (refreshing || checkRun()?.running) wait = 60_000
      else if (await checkDueChannels(60)) wait = await nextPassMs()
    } catch (err) { logger.warn(`IPTV checks: ${(err as Error).message}`) }
    setTimeout(() => { void check() }, wait).unref()
  }
  timers = [
    setTimeout(() => { void tick().catch(() => {}) }, 60_000),
    setInterval(() => { void tick().catch(() => {}) }, 3600_000),
    setTimeout(() => { void check() }, 2 * 60_000),
  ]
  for (const t of timers) t.unref()
}

/** Where the catalogue cache of the Python module lives (shown in Réglages). */
export const iptvDataDir = () => process.env.IPTV_DATA_DIR || path.join(scriptsDir(), 'data', 'iptv')

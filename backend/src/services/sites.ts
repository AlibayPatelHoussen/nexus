import fs from 'fs/promises'
import path from 'path'
import { collect, onScriptEnd, scriptsDir, type ScriptName } from './downloadScripts'
import { query } from '../config/database'
import { sendPush, type PushMessage } from './push'
import { logger } from '../utils/logger'
import { ValidationError } from '../utils/errors'

/*
 * The sites the download scripts use move from one domain to another: the films site (films.py) and
 * movix (movix.py). Each script keeps the address that works in downloaders/data/<name>_site.json and
 * follows its site by itself when it moves (films: redirect, « nouvelle adresse » page, the other
 * addresses it showed; movix: redirect, movix's official page). Réglages shows it, and an admin can
 * paste the new link when the script could not find it (tried first).
 */

export type SiteName = 'films' | 'movix'
export const SITE_NAMES: SiteName[] = ['films', 'movix']

interface Spec {
  script:  ScriptName
  /** In the notifications: « Site de films en panne », « movix : nouvelle adresse » */
  label:   string
  /** Where an admin pastes the link */
  place:   string
  /** « ça remarche »: what works again */
  back:    string
  /** Only the site's domain counts (movix lives at its root) */
  origin?: boolean
}

const SPECS: Record<SiteName, Spec> = {
  films: { script: 'films', label: 'Site de films', place: 'Réglages › Bibliothèque › Site de films', back: 'les recherches de films reprennent' },
  movix: { script: 'movix', label: 'movix', place: 'Réglages › Bibliothèque › movix', back: 'les téléchargements movix reprennent', origin: true },
}

export interface SiteInfo {
  url:      string
  host:     string
  /** Answering the last time the script tried (null: not tried yet) */
  ok:       boolean | null
  /** Why it does not work: « site » (not found), « api » (movix answers, its API refuses) */
  why:      string | null
  /** How the address was found: default (in the script), redirect / mirror / official (by itself), manual (Réglages) */
  how:      string | null
  /** When the address changed last, when the script last reached it */
  found:    string | null
  checked:  string | null
  previous: string | null
}

const siteFile = (name: SiteName) => path.join(scriptsDir(), 'data', `${name}_site.json`)

async function readSaved(name: SiteName): Promise<Record<string, unknown>> {
  try {
    const data = JSON.parse(await fs.readFile(siteFile(name), 'utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  } catch { return {} }
}

/** The address written in the script (DEFAULT_SITE_URL) */
async function defaultUrl(name: SiteName): Promise<string | null> {
  try {
    const src = await fs.readFile(path.join(scriptsDir(), `${SPECS[name].script}.py`), 'utf8')
    return /^DEFAULT_SITE_URL\s*=\s*"([^"]+)"/m.exec(src)?.[1] ?? null
  } catch { return null }
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
const hostOf = (u: string) => { try { return new URL(u).hostname } catch { return u } }

export async function siteInfo(name: SiteName): Promise<SiteInfo | null> {
  const saved = await readSaved(name)
  const url = str(saved.url) ?? await defaultUrl(name)
  if (!url) return null
  const ok = typeof saved.ok === 'boolean' ? saved.ok : null
  return {
    url, host: hostOf(url), ok,
    why: ok === false ? str(saved.why) ?? 'site' : null,
    how: str(saved.url) ? str(saved.how) : 'default',
    found: str(saved.found), checked: str(saved.checked), previous: str(saved.previous),
  }
}

/** Réglages › Bibliothèque: the link pasted by an admin (the script tries it first, then follows the site if it moved again) */
export async function setSite(name: SiteName, raw: unknown): Promise<SiteInfo> {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 500) throw new ValidationError('Colle l’adresse du site')
  let text = raw.trim()
  if (!/^https?:\/\//i.test(text)) text = `https://${text}`
  let url: URL
  try { url = new URL(text) } catch { throw new ValidationError('Adresse invalide') }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.') || url.username || url.password) {
    throw new ValidationError('Adresse invalide')
  }
  const saved = await readSaved(name)
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  const next = {
    ...saved,
    url: SPECS[name].origin ? url.origin : url.toString(),
    how: 'manual',
    found: now,
    previous: str(saved.url) ?? await defaultUrl(name),
  }
  const file = siteFile(name)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, JSON.stringify(next, null, 2))
  await fs.rename(tmp, file)
  // Tried at once (the admins hear whether it works)
  void checkSite(name)
  return (await siteInfo(name))!
}

/* ── Notifications to the admins ──────────────────────────────────────────────
 * After each run of the script (a search, a download, the check every 6 hours), the site's state
 * is compared with what the admins were told last (app_settings '<name>_site'):
 *   - it stopped answering → « … en panne », then « nouvelle adresse » (found by itself) or
 *     « à toi de jouer » (to paste in Réglages); movix answering but its API refusing → « movix en panne »;
 *   - it answers again (a link pasted, the same address back) → « ça remarche ».
 */
const where = '/settings'

// One comparison at a time per site: two at once (a search ending during the 6-hour check) would read
// the same « told » and send the same notification twice
const queues = new Map<SiteName, Promise<unknown>>()
export function syncSite(name: SiteName): Promise<string[]> {
  const run = (queues.get(name) ?? Promise.resolve()).then(() => syncNow(name))
  queues.set(name, run.catch(() => undefined))
  return run
}

async function syncNow(name: SiteName): Promise<string[]> {
  const { label, place, back } = SPECS[name]
  const toldKey = `${name}_site`
  const tag = `${name}-site`
  const saved = await readSaved(name)
  const url = str(saved.url)
  if (typeof saved.ok !== 'boolean' || !url) return []        // not tried by the script yet
  const now = { url, ok: saved.ok }
  const { rows } = await query<{ value: { url?: string; ok?: boolean } }>('SELECT value FROM app_settings WHERE key = $1', [toldKey])
  const told = rows[0]?.value
  if (told && told.url === now.url && told.ok === now.ok) return []
  await query(
    `INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [toldKey, JSON.stringify(now)])

  const host = hostOf(now.url)
  const down = (h: string): PushMessage => ({
    title: `${label} en panne`, body: `${h} ne répond plus. Nexus cherche sa nouvelle adresse…`, url: where, tag: `${tag}-down`,
  })
  const msgs: PushMessage[] = []
  if (!now.ok) {
    if (told?.ok !== false) {
      if (saved.why === 'api') {
        const api = str(saved.api)
        msgs.push({
          title: `${label} en panne`,
          body: `${host} répond, mais son API${api ? ` (${hostOf(api)})` : ''} refuse Nexus : les téléchargements ${label} sont arrêtés. Une notification te dira quand ça remarche.`,
          url: where, tag: `${tag}-down`,
        })
      } else {
        msgs.push(down(hostOf(told?.url ?? now.url)), {
          title: `${label} : à toi de jouer`,
          body: `Nexus n’a pas trouvé sa nouvelle adresse. Colle le nouveau lien dans ${place}.`,
          url: where, tag,
        })
      }
    }
  } else if (told && told.url !== now.url && saved.how !== 'manual') {
    const lost = str(saved.lost)
    if (lost && told.ok !== false) msgs.push(down(hostOf(lost)))
    msgs.push({
      title: `${label} : nouvelle adresse`,
      body: `Nexus est passé tout seul de ${hostOf(told.url ?? lost ?? now.url)} à ${host}. Rien à faire.`,
      url: where, tag,
    })
  } else if (told?.ok === false) {
    msgs.push({ title: `${label} : ça remarche`, body: `${host} répond : ${back}.`, url: where, tag })
  }
  if (msgs.length) {
    const admins = (await query<{ id: string }>(`SELECT id FROM users WHERE role = 'admin'`)).rows.map((r) => r.id)
    for (const m of msgs) await sendPush(admins, m)
    logger.info(`${label}: ${msgs.map((m) => m.title).join(' / ')}`)
  }
  return msgs.map((m) => m.title)
}

// After each run of films.py / movix.py
for (const name of SITE_NAMES) {
  onScriptEnd(SPECS[name].script, () => { void syncSite(name).catch((err: Error) => logger.warn(`${SPECS[name].label}: ${err.message}`)) })
}

const checking = new Map<SiteName, Promise<void>>()
/** <script>.py --site: where the site is now (it follows it; the end of the run tells the admins) */
export function checkSite(name: SiteName): Promise<void> {
  let run = checking.get(name)
  if (!run) {
    run = collect(SPECS[name].script, ['--site'], 5 * 60_000).then(() => undefined, () => undefined)
      .finally(() => { checking.delete(name) })
    checking.set(name, run)
  }
  return run
}

/** Once the checks running and the notifications they led to are done (tests) */
export async function sitesIdle(): Promise<void> {
  await Promise.all([...checking.values()])
  await Promise.all([...queues.values()])
}

let timer: NodeJS.Timeout | null = null
/** Every 6 hours (first a few minutes after starting): a site down is known without searching */
export function startSiteCheckers() {
  if (timer) return
  const every = Number(process.env.SITE_CHECK_MS ?? process.env.FILMS_SITE_CHECK_MS) || 6 * 3600_000
  const all = () => { for (const name of SITE_NAMES) void checkSite(name) }
  timer = setInterval(all, every)
  timer.unref()
  setTimeout(all, 10 * 60_000).unref()
}

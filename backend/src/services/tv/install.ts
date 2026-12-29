import crypto from 'crypto'
import { query } from '../../config/database'
import type { Request } from '../../types/http'
import { AppError, ValidationError } from '../../utils/errors'
import { logger } from '../../utils/logger'
import { seal, unseal } from '../../utils/seal'
import { acceptedLocation, baseUrlFor, discover, getDevice, probeLocation, tag, type CastDevice } from '../cast'
import { addressesFor, rokuBuild, rokuZip } from './app'

/*
 * Nexus installs its app on a Roku of the server's network by itself, the way a browser would on the page the
 * television opens in « developer mode » (http://<roku>/, account « rokudev », the password chosen on the television):
 * nothing to download, no computer. Only a device that answered as a Roku (services/cast.ts) is ever spoken to. The
 * password is kept, sealed, so that the television can take the next versions with one button.
 */

const KEY = 'tv_roku'
const USER = 'rokudev'
const PAGE = '/plugin_install'

interface Kept { name: string; password: string; build: string }
async function kept(): Promise<Record<string, Kept>> {
  const { rows } = await query<{ value: Record<string, Kept> }>('SELECT value FROM app_settings WHERE key = $1', [KEY])
  return rows[0]?.value ?? {}
}
async function keep(id: string, one: Kept | null): Promise<void> {
  await query(
    `INSERT INTO app_settings (key, value) VALUES ($1, jsonb_strip_nulls(jsonb_build_object($2::text, $3::jsonb)))
     ON CONFLICT (key) DO UPDATE SET value = CASE WHEN $3::jsonb IS NULL THEN app_settings.value - $2::text
       ELSE app_settings.value || jsonb_build_object($2::text, $3::jsonb) END, updated_at = NOW()`,
    [KEY, id, one && JSON.stringify(one)])
}
const passwordOf = (all: Record<string, Kept>, id: string) => (all[id] ? unseal('tv', all[id].password, id) : null)

/** The Rokus of the server's network, for « Installer l'app ». `app`: what Nexus already put there (its password is kept). */
export async function rokus() {
  const [found, all] = await Promise.all([discover(), kept()])
  return Promise.all(found.filter((d) => d.kind === 'roku').map(async (d) => ({
    id: d.id, name: d.name, model: d.model, state: await stateOf(d),
    app: !passwordOf(all, d.id) ? null : all[d.id].build === rokuBuild() ? 'current' as const : 'old' as const,
  })))
}

/** `off`: its developer mode has to be switched on; `away`: no answer, it may be starting again (what follows that) */
async function stateOf(d: CastDevice): Promise<'ready' | 'off' | 'away'> {
  try {
    const res = await fetch(new URL('query/device-info', d.url), { signal: AbortSignal.timeout(2500), redirect: 'error' })
    return tag((await res.text()).slice(0, 100_000), 'developer-enabled') === 'false' ? 'off' : 'ready'
  } catch { return 'away' }
}

const failed = (message: string, code: string) => new AppError(message, 422, true, code)
const NO_ROKU = 'Pas de Roku à cette adresse. Elle est écrite sur la télévision : Paramètres › Réseau › À propos.'

/** A Roku named by its address (typed on the phone, or its own when it asks for an update): asked who it is first. */
async function rokuAt(host: unknown): Promise<CastDevice> {
  const at = typeof host === 'string' ? host.trim() : ''
  const location = `http://${at}:8060/`
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(at) || !acceptedLocation(location, at)) throw new ValidationError(NO_ROKU)
  const d = await probeLocation(location)
  if (d?.kind !== 'roku') throw failed(NO_ROKU, 'ROKU_UNKNOWN')
  return d
}

export async function installRoku(req: Request, body: { id?: unknown; host?: unknown; password?: unknown } | undefined) {
  const d = typeof body?.id === 'string' ? getDevice(body.id) : await rokuAt(body?.host)
  if (d.kind !== 'roku') throw new ValidationError(NO_ROKU)
  const typed = typeof body?.password === 'string' && body.password ? body.password.slice(0, 200) : null
  const password = typed ?? passwordOf(await kept(), d.id)
  if (!password) throw failed('Saisis le mot de passe choisi sur la télévision', 'ROKU_PASSWORD')
  await put(req, d, password)
  return { name: d.name }
}

/** « Mettre à jour », on the television itself: with the password of the first time. */
export async function updateRoku(req: Request, ip: unknown) {
  const d = await rokuAt(ip)
  const password = passwordOf(await kept(), d.id)
  if (!password) throw failed('Installe la nouvelle version depuis ton téléphone : Réglages › Télévision.', 'ROKU_PASSWORD')
  await put(req, d, password)
}

const busy = new Map<string, Promise<void>>()
async function put(req: Request, d: CastDevice, password: string): Promise<void> {
  if (busy.has(d.id)) return busy.get(d.id)
  const work = (async () => {
    const app = await rokuZip(addressesFor(req, [baseUrlFor(d.host)]))
    try {
      await send(d.host, password, app)
    } catch (err) {
      if (err instanceof AppError && err.code === 'ROKU_PASSWORD') await keep(d.id, null)
      throw err
    }
    await keep(d.id, { name: d.name, password: seal('tv', password, { bound: d.id }), build: rokuBuild() })
    logger.info(`TV app installed on ${d.name} (${d.model ?? 'Roku'})`)
  })().finally(() => busy.delete(d.id))
  busy.set(d.id, work)
  return work
}

// ─── The installer page of a Roku ────────────────────────────────────────────
const md5 = (s: string) => crypto.createHash('md5').update(s).digest('hex')

/** The answer to its « Digest » question (RFC 7616; MD5 is the only one a Roku speaks), so the password is never sent. */
export function digest(question: string, password: string, method: string, uri: string, cnonce = crypto.randomBytes(8).toString('hex')): string | null {
  const said = Object.fromEntries([...question.matchAll(/(\w+)=(?:"([^"]*)"|([^\s,"]+))/g)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3]]))
  if (!/^digest\s/i.test(question) || !said.nonce) return null
  const who = md5(`${USER}:${said.realm ?? ''}:${password}`)
  const what = md5(`${method}:${uri}`)
  const auth = (said.qop ?? '').split(',').some((q) => q.trim() === 'auth')
  const response = md5(auth ? `${who}:${said.nonce}:00000001:${cnonce}:auth:${what}` : `${who}:${said.nonce}:${what}`)
  return `Digest username="${USER}", realm="${said.realm ?? ''}", nonce="${said.nonce}", uri="${uri}", response="${response}"`
    + (auth ? `, qop=auth, nc=00000001, cnonce="${cnonce}"` : '') + (said.opaque ? `, opaque="${said.opaque}"` : '') + (said.algorithm ? `, algorithm=${said.algorithm}` : '')
}

const OFF = 'Cette Roku n’est pas encore prête : fais d’abord la suite de touches sur sa télécommande.'
const CHECK = 'La Roku veut d’abord vérifier ses propres mises à jour : Paramètres › Système › Mise à jour du système, puis réessaie.'

async function ask(host: string, init: RequestInit): Promise<{ status: number; question: string; text: string }> {
  try {
    // (ROKU_PAGE_PORT: tests)
    const res = await fetch(`http://${host}:${process.env.ROKU_PAGE_PORT || '80'}${PAGE}`, { ...init, redirect: 'error' })
    return { status: res.status, question: res.headers.get('www-authenticate') ?? '', text: (await res.text()).slice(0, 300_000) }
  } catch (err) {
    const code = ((err as Error).cause as { code?: string } | undefined)?.code
    if (code === 'ECONNREFUSED') throw failed(OFF, 'ROKU_OFF')
    // (it hangs up in the middle of the file when it has not checked its own updates for long)
    if (init.method === 'POST' && code !== 'EHOSTUNREACH' && code !== 'ENETUNREACH' && (err as Error).name !== 'TimeoutError') throw failed(CHECK, 'ROKU_CHECK')
    throw failed('La Roku ne répond pas : allume-la, et vérifie qu’elle est sur le même réseau que le serveur.', 'ROKU_UNREACHABLE')
  }
}

/** What its page says of the installation, whatever its age: `error` null once installed */
export function installAnswer(status: number, text: string): { error: string | null } {
  if (status === 577 || /failed\s*to\s*check\s*for\s*software\s*update/i.test(text)) return { error: CHECK }
  const said = [
    ...[...text.matchAll(/'Set message type',\s*'(\w+)'\)\.trigger\('[\w\s]+',\s*'(.*?)'\)/gi)].map((m) => ({ kind: m[1], text: m[2] })),
    ...[...text.matchAll(/\{[^{}]*"text_type"[^{}]*\}/g)].flatMap((m) => {
      try { const j = JSON.parse(m[0].replace(/\\'/g, "'")) as { type?: string; text?: string }; return [{ kind: j.type ?? '', text: j.text ?? '' }] } catch { return [] }
    }),
  ]
  const wrong = said.find((s) => /error/i.test(s.kind) || /failure|failed/i.test(s.text))
  if (wrong) return { error: wrong.text }
  const good = said.some((s) => /success/i.test(s.kind)) || /install\s+success|application received|identical to previous version/i.test(text)
  if (status === 200 && (good || !/install\s+failure/i.test(text))) return { error: null }
  return { error: /install\s+failure:?[^<'"]*/i.exec(text)?.[0].trim() ?? `erreur ${status}` }
}

async function send(host: string, password: string, app: Buffer): Promise<void> {
  // Its question first: the whole file is sent only once, with the answer
  const door = await ask(host, { method: 'GET', signal: AbortSignal.timeout(8000) })
  let refused = ''
  for (const how of ['Replace', 'Install']) {
    const boundary = `nexus${crypto.randomBytes(12).toString('hex')}`
    const field = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
    const body = Buffer.concat([
      Buffer.from(`${field('mysubmit', how)}${field('passwd', '')}--${boundary}\r\nContent-Disposition: form-data; name="archive"; filename="nexus.zip"\r\nContent-Type: application/zip\r\n\r\n`),
      app, Buffer.from(`\r\n--${boundary}--\r\n`),
    ])
    const post = (question: string) => {
      const answer = digest(question, password, 'POST', PAGE)
      return ask(host, {
        method: 'POST', body: new Uint8Array(body), signal: AbortSignal.timeout(90_000),
        headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, ...(answer && { Authorization: answer }) },
      })
    }
    let said = await post(door.question)
    // (a question that serves once)
    if (said.status === 401 && /stale="?true/i.test(said.question)) said = await post(said.question)
    if (said.status === 401) throw failed('Mot de passe refusé : c’est celui que tu as choisi sur la télévision en activant l’installation.', 'ROKU_PASSWORD')
    const { error } = installAnswer(said.status, said.text)
    if (!error) return
    if (error === CHECK) throw failed(CHECK, 'ROKU_CHECK')
    refused = error
  }
  throw failed(`La Roku a refusé l’app : ${refused.slice(0, 200)}`, 'ROKU_REFUSED')
}

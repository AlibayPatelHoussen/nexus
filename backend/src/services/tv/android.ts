import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import AdmZip from 'adm-zip'
import { query } from '../../config/database'
import { AppError } from '../../utils/errors'
import { logger } from '../../utils/logger'
import { seal, unseal } from '../../utils/seal'
import { newKey, signed, withFile, type AppKey } from './apk'

/*
 * The app for Google TV and Android TV (app-tv/android). GitHub builds it at each change and keeps it, without a signature,
 * in the release « tv-android » of the repository, under the name of its sources (.github/workflows/ci.yml). This server
 * takes the one of its own version, writes in it where this Nexus is, as for the Roku one, and signs it with a key made
 * here (apk.ts): a television takes the next versions because the same key signed them.
 */

const KEY = 'tv_android'
const MINUTE = 60_000
/** (the app weighs a few MB) */
const AT_MOST = 80 * 1024 * 1024

export const androidDir = () => process.env.TV_APP_DIR || path.resolve(__dirname, '../../../cache/tv-app')

interface Built { build: string; file: string }
let ready: Built | null = null
/** The version this Nexus gives; null while GitHub has not built it yet. */
export const androidBuild = (): string | null => ready?.build ?? null

interface Wanted { build: string; url: string }
function wanted(): Wanted | null {
  try {
    const { tvAndroid, repository } = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../build-info.json'), 'utf8')) as { tvAndroid?: string; repository?: string }
    return tvAndroid && repository ? { build: tvAndroid, url: `https://github.com/${repository}/releases/download/tv-android/nexus-tv-${tvAndroid}.apk` } : null
  } catch { return null } // (`npm run dev`: nothing was built)
}

const whole = (app: Buffer) => { try { return !!new AdmZip(app).getEntry('AndroidManifest.xml') } catch { return false } }

/** Takes the app of this version, once; false: not there yet. */
export async function fetchAndroid(want = wanted()): Promise<boolean> {
  // (one built here: tests)
  const own = process.env.TV_ANDROID_APK
  if (own) {
    ready = { file: own, build: crypto.createHash('sha256').update(await fs.promises.readFile(own)).digest('hex').slice(0, 12) }
    return true
  }
  if (!want) return false
  const file = path.join(androidDir(), `${want.build}.apk`)
  if (!fs.existsSync(file)) {
    const res = await fetch(want.url, { signal: AbortSignal.timeout(5 * MINUTE) })
    if (!res.ok || Number(res.headers.get('content-length')) > AT_MOST) { await res.body?.cancel(); return false }
    const app = Buffer.from(await res.arrayBuffer())
    if (!whole(app)) return false
    await fs.promises.rm(androidDir(), { recursive: true, force: true })
    await fs.promises.mkdir(androidDir(), { recursive: true })
    await fs.promises.writeFile(`${file}.tmp`, app)
    await fs.promises.rename(`${file}.tmp`, file)
    logger.info(`TV app for Android: version ${want.build} taken from GitHub (${(app.length / 1e6).toFixed(1)} MB)`)
  }
  ready = { build: want.build, file }
  return true
}

/** At the start, then again until it is there: GitHub may still be building it. */
export function startAndroidApp(wait = 2 * MINUTE): void {
  if (!process.env.TV_ANDROID_APK && !wanted()) return
  const next = () => setTimeout(() => startAndroidApp(Math.min(wait * 2, 6 * 60 * MINUTE)), wait).unref()
  fetchAndroid().then((there) => { if (!there) next() }, (err: Error) => { logger.warn(`TV app for Android: ${err.message}`); next() })
}

let making: Promise<AppKey> | null = null
/** The key that signs the app of this Nexus, made the first time. Lost (JWT_SECRET changed): the televisions install it again. */
const maker = () => making ??= (async () => {
  const { rows } = await query<{ value: AppKey }>('SELECT value FROM app_settings WHERE key = $1', [KEY])
  const key = rows[0] && unseal('tv', rows[0].value.key, KEY)
  if (key) return { key, cert: rows[0].value.cert }
  const made = await newKey()
  await query(
    `INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [KEY, JSON.stringify({ key: seal('tv', made.key, { bound: KEY }), cert: made.cert })])
  return made
})().catch((err) => { making = null; throw err })

export async function androidReady(): Promise<Built> {
  if (!ready) await fetchAndroid().catch((err: Error) => logger.warn(`TV app for Android: ${err.message}`))
  if (!ready) throw new AppError('L’app pour Android TV n’est pas encore prête sur ce serveur : réessaie dans quelques minutes.', 422, true, 'ANDROID_NOT_READY')
  return ready
}

/** The app as this Nexus gives it */
export async function androidApk(addresses: string[]): Promise<Buffer> {
  const { build, file } = await androidReady()
  const app = withFile(await fs.promises.readFile(file), 'assets/nexus.json', Buffer.from(JSON.stringify({ addresses, build })))
  return signed(app, await maker())
}

// ─── A short address, typed on the television ────────────────────────────────
/** How long it serves */
const LINK_MS = 60 * MINUTE
const links = new Map<string, number>()

/** Six digits, the easiest to type with a remote control: `<Nexus>/tv/482915` gives the app for an hour, without an account. */
export function newLink(): { code: string; expiresIn: number } {
  const now = Date.now()
  for (const [code, until] of links) if (until <= now) links.delete(code)
  while (links.size >= 200) links.delete(links.keys().next().value as string)
  let code: string
  do code = String(crypto.randomInt(100_000, 1_000_000)); while (links.has(code))
  links.set(code, now + LINK_MS)
  return { code, expiresIn: LINK_MS / 1000 }
}
export const linkOpens = (code: string) => (links.get(code) ?? 0) > Date.now()

/** Tests */
export const forgetAndroid = () => { ready = null; making = null; links.clear() }

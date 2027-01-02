import { query } from '../config/database'
import { logger } from '../utils/logger'
import { ConflictError, ValidationError } from '../utils/errors'
import { onCheckNeeded, runScript, type RunHandle } from './downloadScripts'
import { holdForCheck, onDownloadFinished, resumeAfterCheck, sayCheckPassed, tellAdmins, tellUser } from './downloads'
import { sendPush } from './push'

/*
 * scan-manga is behind a Cloudflare check that wants a person, and the browser it is about runs on the
 * server, without a screen. An admin passes it from Nexus: scanmanga.py --verify shows Chrome's window
 * (« check:screen », to the device's account only) and each tap is passed on to it as it is. Nexus never
 * ticks the box by itself.
 * Meanwhile scan-manga's downloads wait (paused, `progress.check`) and go on once it is passed:
 * the script first reads the chapter it was on in that same window (« passed », then « done »).
 */

const KEY = 'scanmanga_check'
/** `id`: the page's own, so a page closing late never stops the check opened after it */
let run: { handle: RunHandle; userId: string; id: string; passed?: boolean } | null = null

export interface CheckInfo { needed: boolean; running: boolean }

async function isNeeded(): Promise<boolean> {
  const { rows } = await query<{ value: { needed?: boolean } }>('SELECT value FROM app_settings WHERE key = $1', [KEY])
  return rows[0]?.value.needed === true
}

/** → whether it changed (two scripts may say it together: the admins are told once) */
async function setNeeded(needed: boolean): Promise<boolean> {
  const { rowCount } = await query(
    `INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW() WHERE app_settings.value <> EXCLUDED.value`,
    [KEY, JSON.stringify({ needed })])
  return (rowCount ?? 0) > 0
}

export async function checkInfo(): Promise<CheckInfo> {
  return { needed: await isNeeded(), running: !!run }
}

const tell = async () => tellAdmins('check:info', await checkInfo())

/** A script met the check: the downloads wait, the admins are told (once until it is passed). */
export async function checkNeeded() {
  const changed = await setNeeded(true)
  await holdForCheck()
  if (!changed) return
  await tell()
  const { rows } = await query<{ id: string }>(`SELECT id FROM users WHERE role = 'admin'`)
  await sendPush(rows.map((r) => r.id), {
    title: 'scan-manga : à toi de jouer', body: 'Cloudflare demande une vérification : touche ici pour cocher la case.',
    url: '/downloads?tab=queue&check=1', tag: 'scanmanga-check',
  })
}

async function checkPassed() {
  const changed = await setNeeded(false)
  await resumeAfterCheck()
  if (changed) await tell()
}

/** Opens Chrome on the check and shows it to this admin; one at a time, the last who asked has it. */
export async function startCheck(userId: string, id: unknown) {
  if (typeof id !== 'string' || !/^[\w-]{8,64}$/.test(id)) throw new ValidationError('Identifiant invalide')
  if (run?.passed) throw new ConflictError('Vérification déjà réussie : le chapitre se prépare')
  if (run) {
    const before = run
    before.handle.kill()
    await before.handle.done
  }
  if (run) throw new ConflictError('La vérification est déjà ouverte')
  let ok = false
  let passed = false
  let told: Promise<void> | undefined
  let error: string | null = null
  const handle = runScript('scanmanga', ['--verify'], (e) => {
    if (run?.handle !== handle) return
    if (e.type === 'screen') tellUser(userId, 'check:screen', { id, image: e.image, width: e.width, height: e.height })
    else if (e.type === 'passed') {
      run.passed = passed = true
      // Saved first: a page told that it passed may ask again at once
      told = setNeeded(false)
        .finally(() => tellUser(userId, 'check:end', { id, ok: true, error: null }))
        .then(tell).then(sayCheckPassed)
        .catch((err: Error) => { logger.warn(`scan-manga check: ${err.message}`) })
    } else if (e.type === 'done') ok = true
    else if (e.type === 'error') error = String(e.message || 'Erreur')
  }, 15 * 60_000, { input: true })
  run = { handle, userId, id }
  void handle.done.then(async ({ code, log }) => {
    run = null
    await told
    if (passed || (ok && code === 0)) await checkPassed()
    if (error) logger.warn(`scan-manga check: ${error} — ${log.slice(-3).join(' | ')}`)
    if (!passed) tellUser(userId, 'check:end', { id, ok: ok && code === 0, error })
  }).catch((err: Error) => logger.warn(`scan-manga check: ${err.message}`))
}

/** A tap on the window shown, from 0 to 1 across and down */
export function tapCheck(userId: string, x: unknown, y: unknown) {
  const inside = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1
  if (!inside(x) || !inside(y)) throw new ValidationError('Position invalide')
  if (!run || run.userId !== userId) throw new ConflictError('La vérification n’est plus ouverte')
  run.handle.child.stdin?.write(`${JSON.stringify({ x, y })}\n`)
}

export function stopCheck(userId: string, id: unknown) {
  if (run?.userId === userId && run.id === id && !run.passed) run.handle.kill()
}

onCheckNeeded(() => { void checkNeeded().catch((err: Error) => logger.warn(`scan-manga check: ${err.message}`)) })

// A chapter came through: the site lets Nexus in again, whoever passed the check (the terminal)
onDownloadFinished((row) => {
  if (row.source_script !== 'scanmanga' || row.status !== 'done' || !Number(row.progress.items_done || 0)) return
  void isNeeded().then((needed) => (needed ? checkPassed() : undefined)).catch((err: Error) => logger.warn(`scan-manga check: ${err.message}`))
})

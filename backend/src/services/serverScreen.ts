import fs from 'fs'
import path from 'path'
import { AppError } from '../utils/errors'

/**
 * Réglages › Serveur (admins): the screen plugged into the server, on or off.
 *
 * Nexus does not run as root and never runs setterm itself: like the deploy webhook, it only writes
 * logs/.screen-request (« on » / « off »); the root systemd unit nexus-server-screen.path
 * (scripts/server-screen.sh, installed once with sudo) wakes or blanks tty1 and writes
 * logs/.screen-state (« on|off|error <date> »), read here.
 */

/** Root of the installation (backend/dist/services or backend/src/services → ../../..) */
const ROOT = path.resolve(__dirname, '../../..')
const dir = () => process.env.SERVER_SCREEN_DIR || path.join(ROOT, 'logs')
const requestFile = () => path.join(dir(), '.screen-request')
const stateFile = () => path.join(dir(), '.screen-state')
const unitFile = () => process.env.SERVER_SCREEN_UNIT || '/etc/systemd/system/nexus-server-screen.path'
const WAIT_MS = () => Number(process.env.SERVER_SCREEN_WAIT_MS) || 8000

export const INSTALL_HINT = 'sudo bash scripts/server-screen.sh install'

export interface ServerScreen {
  /** The root unit is there (else: to install once, `INSTALL_HINT`) */
  installed: boolean
  /** On unless it was switched off (the screen is on after a boot without a choice) */
  on: boolean
  /** When it last changed (null: never from Nexus) */
  at: string | null
  error: string | null
}

function readState(): { state: string; at: string | null; mtime: number } | null {
  try {
    const file = stateFile()
    const [state, at] = fs.readFileSync(file, 'utf8').trim().split(/\s+/)
    return { state, at: at ?? null, mtime: fs.statSync(file).mtimeMs }
  } catch { return null }
}

function wanted(): 'on' | 'off' | null {
  try {
    const w = fs.readFileSync(requestFile(), 'utf8').trim().split(/\s+/)[0]
    return w === 'on' || w === 'off' ? w : null
  } catch { return null }
}

export function getScreen(): ServerScreen {
  const installed = fs.existsSync(unitFile())
  const s = readState()
  const on = s?.state === 'off' ? false : s?.state === 'on' ? true : wanted() !== 'off'
  return { installed, on, at: s?.at ?? null, error: s?.state === 'error' ? 'La dernière commande n’a pas marché sur le serveur.' : null }
}

/** Asks the root unit to switch the screen on / off, and waits (a few seconds) for it to say it did. */
export async function setScreen(on: unknown): Promise<ServerScreen> {
  if (typeof on !== 'boolean') throw new AppError('« on » doit valoir true ou false', 400)
  if (!fs.existsSync(unitFile())) {
    throw new AppError(`Réglage pas encore installé sur le serveur : lance une fois ${INSTALL_HINT}`, 503)
  }
  const want = on ? 'on' : 'off'
  const before = readState()?.mtime ?? 0
  try {
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(requestFile(), `${want} ${new Date().toISOString()}\n`)
  } catch (err) {
    throw new AppError(`Impossible d’écrire la demande (${(err as Error).message})`, 500)
  }
  const end = Date.now() + WAIT_MS()
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 200))
    const s = readState()
    if (s && s.mtime > before && (s.state === want || s.state === 'error')) {
      if (s.state === 'error') throw new AppError('L’écran n’a pas répondu sur le serveur (setterm a échoué).', 502)
      return getScreen()
    }
  }
  throw new AppError(`Le serveur n’a pas répondu : l’unité nexus-server-screen tourne-t-elle ? (${INSTALL_HINT})`, 504)
}

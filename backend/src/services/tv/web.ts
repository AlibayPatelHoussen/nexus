import fs from 'fs'
import path from 'path'
import type { Request } from '../../types/http'
import { cameInClear, clientIp } from '../../utils/device'
import { NEXUS_ROOT } from '../files'
import { homeAddresses, publicAddress } from './app'

/*
 * The app of the LG and Samsung televisions (app-tv/web): a page of Nexus, for their remote control. « Media Station X »,
 * a free app of their stores, opens it: the address of this Nexus is typed there once, `/msx/start.json` is read, then
 * at each start `/msx/nexus.json` says to open the page.
 */

export const WEB_PATH = '/tele/'
export const webDist = () => process.env.TV_WEB_DIR || path.join(NEXUS_ROOT, 'app-tv', 'web', 'dist')

/** The version of the page Nexus gives, written in it when it was built (null: it was not). */
export function webBuild(): string | null {
  try { return fs.readFileSync(path.join(webDist(), 'index.html'), 'utf8').match(/ data-build="([\w-]{1,40})"/)?.[1] ?? null } catch { return null }
}

/** A television's own browser: LG, Samsung, and the others that say so (never a phone or a watch under Tizen) */
export const isTvBrowser = (userAgent: string | undefined): boolean => /\b(Web0S|webOS\.TV|NetCast|SMART-TV|SmartTV|VIDAA|HbbTV)\b/i.test(userAgent ?? '')

/** This Nexus as the television reached it; by https over the internet, where http would be sent there anyway. */
const siteOf = (req: Request) => `${cameInClear(req) ? 'https' : req.protocol}://${req.get('host') ?? 'localhost'}`

/** What Media Station X reads when the address is typed: it keeps `parameter`, nothing else. */
export function msxStart(req: Request) {
  const site = siteOf(req)
  return {
    name: 'Nexus', version: '1.0.0', parameter: `content:${site}/msx/nexus.json`,
    launcher: { image: `${site}/icons/icon-512.png`, color: 'msx-black-soft' },
  }
}

/**
 * Televisions going back to Media Station X from Nexus (« Changer d'adresse »), by their address, until when. It reads
 * its screen again then, as at a start: without this, it would open Nexus once more. Serves once.
 */
const staying = new Map<string, number>()
const STAY_MS = 30_000
export function stayThere(req: Request): void {
  const now = Date.now()
  for (const [who, until] of staying) if (until <= now || staying.size > 500) staying.delete(who)
  staying.set(clientIp(req) ?? '', now + STAY_MS)
}

/** What it reads at each start (`restore`: never its last screen instead, a television switched off in Nexus opens it again). */
export function msxScreen(req: Request) {
  const site = siteOf(req)
  // (`msx`: the page then has a way back here, « Changer d'adresse »)
  const open = `link:${site}${WEB_PATH}?msx`
  const who = clientIp(req) ?? ''
  const stays = (staying.get(who) ?? 0) > Date.now()
  staying.delete(who)
  return {
    name: 'Nexus', version: '1.0.0', headline: 'Nexus', restore: false,
    ...(!stays && { action: `[settings:validate_links:0|${open}]` }),
    pages: [{
      items: [
        { type: 'button', layout: '0,0,6,1', label: 'Ouvrir Nexus', action: open },
        { type: 'button', layout: '6,0,6,1', label: 'Changer d’adresse', action: 'settings:start' },
        { type: 'space', layout: '0,1,12,2', text: 'Changer d’adresse : « Setup », puis « Continue ». L’adresse est dans Nexus sur ton téléphone : Réglages › Télévision › Installer l’app sur une télévision… › LG/Samsung TV.' },
      ],
    }],
  }
}

/** What is typed in Media Station X: on the internet (its padlock closed), or at home (open, and faster there). */
export const webAddresses = (req: Request) => {
  const bare = (address: string | null | undefined) => address?.replace(/^https?:\/\//, '') ?? null
  return { public: bare(publicAddress(req)), home: bare(homeAddresses()[0]) }
}

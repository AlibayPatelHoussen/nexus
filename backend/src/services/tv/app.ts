import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import yazl from 'yazl'
import type { Request } from '../../types/http'
import { isPrivateAddress } from '../../utils/netGuard'
import { NEXUS_ROOT } from '../files'

/*
 * The app Nexus gives to a television. The Roku one is its sources in a .zip (app-tv/roku), made here with
 * `nexus.json` inside: where this Nexus is, so that no address is typed on the television, and which version it is.
 */

const ROKU = path.join(NEXUS_ROOT, 'app-tv', 'roku')

/** What is installed: not the tools that check the app, nor its explanations */
function rokuFiles(dir = ''): string[] {
  return fs.readdirSync(path.join(ROKU, dir), { withFileTypes: true }).flatMap((e) => {
    const at = path.posix.join(dir, e.name)
    if (e.name.startsWith('.') || at === 'dev' || /\.md$/i.test(e.name)) return []
    return e.isDirectory() ? rokuFiles(at) : e.isFile() ? [at] : []
  }).sort()
}

let build: string | null = null
/** The version of the app this Nexus gives: drawn from its files, so that any change of them is an update. */
export function rokuBuild(): string {
  if (build) return build
  const h = crypto.createHash('sha256')
  for (const file of rokuFiles()) h.update(`${file}\0`).update(fs.readFileSync(path.join(ROKU, file))).update('\0')
  return build = h.digest('hex').slice(0, 12)
}

export function rokuZip(addresses: string[]): Promise<Buffer> {
  const zip = new yazl.ZipFile()
  for (const file of rokuFiles()) zip.addFile(path.join(ROKU, file), file)
  zip.addBuffer(Buffer.from(JSON.stringify({ addresses, build: rokuBuild() })), 'nexus.json')
  zip.end()
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = []
    zip.on('error', reject)
    zip.outputStream.on('data', (part: Buffer) => parts.push(part)).on('end', () => resolve(Buffer.concat(parts))).on('error', reject)
  })
}

// ─── Where a television finds Nexus ──────────────────────────────────────────
/** Networks made by programs (containers, VPN…): no television there */
const VIRTUAL = /^(lo|docker|br-|veth|virbr|vmnet|tun|tap|wg|tailscale|zt|cni|flannel|podman)/

/** This server on its own network: the way for videos at home, without a detour by the internet. */
export function homeAddresses(): string[] {
  if (process.env.CAST_BASE_URL) return [process.env.CAST_BASE_URL.replace(/\/+$/, '')]
  return Object.entries(os.networkInterfaces()).flatMap(([name, list]) => (VIRTUAL.test(name) ? [] : list ?? []))
    .filter((a) => a.family === 'IPv4' && !a.internal && isPrivateAddress(a.address) && !a.address.startsWith('169.254.'))
    .slice(0, 2).map((a) => `http://${a.address}:${process.env.PORT || '3001'}`)
}

/** Nexus' address on the internet: FRONTEND_URL, else the one this very request came by. */
export function publicAddress(req?: Request): string | null {
  const site = (process.env.FRONTEND_URL || '').split(',')[0].trim().replace(/\/+$/, '')
  if (/^https:\/\//i.test(site)) return site
  const host = req?.secure ? req.get('host') : null
  return host && /^[\w.-]+(:\d+)?$/.test(host) ? `https://${host}` : null
}

/** Every address of this Nexus, the closest first: a television takes the first one that answers. */
export const addressesFor = (req?: Request, home = homeAddresses()): string[] =>
  [...new Set([...home, publicAddress(req)].filter((a): a is string => !!a))]

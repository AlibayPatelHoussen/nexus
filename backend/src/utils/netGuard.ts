import dns from 'dns'
import net from 'net'
import http from 'http'
import https from 'https'
import { Agent } from 'undici'

/*
 * The one test of « is this address the server itself or its network ». Used wherever Nexus fetches
 * an address that someone else chose (image proxy, IPTV relay, cast devices, push services).
 *
 * - Every form counts: IPv4, IPv6, IPv4 inside IPv6 (::ffff:7f00:1, ::127.0.0.1, 64:ff9b::7f00:1).
 * - `guardedLookup` checks the addresses at the moment of the connection, and the connection goes to
 *   the address that was checked: a name that resolves to a public address for the check and to a
 *   private one for the fetch (DNS rebinding) cannot get through.
 */

const v4Blocks = new net.BlockList()
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) v4Blocks.addSubnet(ip, bits, 'ipv4')

const v6Blocks = new net.BlockList()
for (const [ip, bits] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['2001:db8::', 32], ['100::', 64],
] as const) v6Blocks.addSubnet(ip, bits, 'ipv6')

/** The 16 bytes of an IPv6 address (with a dotted IPv4 tail or not); null when it is not one. */
function v6Bytes(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]
  if (!net.isIPv6(s)) return null
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (tail) {
    const [a, b, c, d] = tail[1].split('.').map(Number)
    s = s.slice(0, -tail[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [left, right = ''] = s.split('::')
  const l = left ? left.split(':') : []
  const r = s.includes('::') ? (right ? right.split(':') : []) : []
  const groups = s.includes('::') ? [...l, ...Array(8 - l.length - r.length).fill('0'), ...r] : l
  if (groups.length !== 8) return null
  return groups.flatMap((g) => { const n = parseInt(g || '0', 16); return [n >> 8, n & 255] })
}

/** True for loopback, private, link-local, CGNAT, multicast, reserved… in any of their forms. */
export function isPrivateAddress(ip: string): boolean {
  const host = ip.replace(/^\[|\]$/g, '')
  if (net.isIPv4(host)) return v4Blocks.check(host, 'ipv4')
  const b = v6Bytes(host)
  if (!b) return true                                  // not an address: refused
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0)
  const embedded = b.slice(12).join('.')
  // ::ffff:a.b.c.d (mapped), ::a.b.c.d (compatible), 64:ff9b::a.b.c.d (NAT64)
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return v4Blocks.check(embedded, 'ipv4')
  if (zero(0, 12) && !zero(12, 16) && !(zero(12, 15) && b[15] === 1)) return v4Blocks.check(embedded, 'ipv4')
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zero(4, 12)) return v4Blocks.check(embedded, 'ipv4')
  const canonical = Array.from({ length: 8 }, (_, i) => ((b[2 * i] << 8) | b[2 * i + 1]).toString(16)).join(':')
  return v6Blocks.check(canonical, 'ipv6')
}

export class PrivateAddressError extends Error {
  constructor(host: string) { super(`adresse locale refusée (${host})`); this.name = 'PrivateAddressError' }
}

/** A URL whose host is written as an address: refused when private (a lookup is never made for those). */
export function assertPublicLiteral(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host) && isPrivateAddress(host)) throw new PrivateAddressError(host)
  if (/^localhost$|\.localhost$/i.test(host)) throw new PrivateAddressError(host)
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void

/** dns.lookup that refuses a name with any private address; the connection uses the address checked. */
export function guardedLookup(hostname: string, options: dns.LookupOptions | number | LookupCallback, callback?: LookupCallback) {
  const cb = (typeof options === 'function' ? options : callback) as LookupCallback
  const opts: dns.LookupOptions = typeof options === 'object' ? options : typeof options === 'number' ? { family: options } : {}
  dns.lookup(hostname, { ...opts, all: true }, (err, addrs) => {
    if (err) { cb(err, opts.all ? [] : ''); return }
    const list = addrs as dns.LookupAddress[]
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) { cb(new PrivateAddressError(hostname), opts.all ? [] : ''); return }
    if (opts.all) cb(null, list)
    else cb(null, list[0].address, list[0].family)
  })
}

/** Agents for axios / http.get that only connect to public addresses. */
export const publicHttpAgent = new http.Agent({ lookup: guardedLookup as never, keepAlive: true })
export const publicHttpsAgent = new https.Agent({ lookup: guardedLookup as never, keepAlive: true })

/** undici dispatcher (fetch) that only connects to public addresses. */
export const publicDispatcher = new Agent({ connect: { lookup: guardedLookup as never } })

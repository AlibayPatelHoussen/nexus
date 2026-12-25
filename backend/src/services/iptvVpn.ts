import { fetch as undiciFetch, ProxyAgent } from 'undici'
import { publicDispatcher } from '../utils/netGuard'
import { logger } from '../utils/logger'
import { countryName } from '../utils/device'

/**
 * The VPN of the IPTV only: when IPTV_PROXY is set (scripts/iptv-vpn.sh sets it), every IPTV
 * request leaves through it — the relay that fetches the streams, the checks, the guide, the
 * YouTube / Twitch / Dailymotion lookups (yt-dlp) — and nothing else of Nexus does (library,
 * downloads, TMDB, Cloudflare Tunnel, updates stay direct).
 *
 * IPTV_PROXY is the local HTTP proxy wireproxy opens (userspace WireGuard, no change to the
 * server's routes): « http://127.0.0.1:25345 ». When the VPN is down, IPTV requests fail
 * instead of going out directly (a stream never leaves outside the VPN once it is set).
 */

let cached: { at: number; proxy: string; status: VpnStatus } | null = null

/** Réglages › IPTV › VPN switch (iptv settings vpnEnabled, kept here by iptv.ts) */
let enabled = true
export function setVpnEnabled(on: boolean) {
  if (on !== enabled) logger.info(`IPTV VPN ${on ? 'switched on' : 'switched off: the IPTV goes out directly'}`)
  enabled = on
  cached = null
}
export const vpnEnabled = () => enabled

/** The installed VPN's proxy address (IPTV_PROXY), whether it is switched on or not. Only http://host:port. */
export function installedProxyUrl(): string | null {
  const raw = (process.env.IPTV_PROXY || '').trim()
  if (!raw) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'http:' || !u.port || u.pathname.replace(/\/$/, '') || u.search) throw new Error('form')
    return `http://${u.username ? `${u.username}:${u.password}@` : ''}${u.host}`
  } catch {
    logger.warn('IPTV_PROXY ignored: expected http://host:port')
    return null
  }
}

/** The proxy the IPTV goes through now: the installed VPN when it is switched on, else null (direct). */
export function iptvProxyUrl(): string | null {
  return enabled ? installedProxyUrl() : null
}

let agent: { url: string; dispatcher: ProxyAgent } | null = null
function dispatcher(url: string) {
  // proxyTunnel: every stream through a CONNECT tunnel, http:// ones too (undici ≥ 7 would send
  // those to the proxy as plain requests; wireproxy is a tunnel, and the stream stays opaque to it)
  if (agent?.url !== url) agent = { url, dispatcher: new ProxyAgent({ uri: url, proxyTunnel: true }) }
  return agent.dispatcher
}

/** fetch() for the IPTV: through the VPN when it is set, else direct. */
export function iptvFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const proxy = iptvProxyUrl()
  if (!proxy) {
    if (process.env.IPTV_ALLOW_PRIVATE === '1') return fetch(input, init)
    // Direct: the connection goes only to a public address, checked when it is made (DNS rebinding)
    return undiciFetch(input, { ...(init as object), dispatcher: publicDispatcher } as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>
  }
  return undiciFetch(input, { ...(init as object), dispatcher: dispatcher(proxy) } as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>
}

/**
 * Variables for the IPTV's Python module (urllib and yt-dlp take the proxy from them). The module
 * only talks to the Internet, so nothing is left out of the VPN (no NO_PROXY).
 */
export function iptvProxyEnv(): Record<string, string> {
  const proxy = iptvProxyUrl()
  if (!proxy) return {}
  return { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, NO_PROXY: '', no_proxy: '' }
}

export interface VpnStatus {
  /** A VPN is installed (IPTV_PROXY) */
  configured: boolean
  /** Switched on in Réglages (off: the IPTV goes out directly) */
  enabled?: boolean
  /** The VPN answers */
  ok?: boolean
  /** Where the IPTV comes out: its public IP and country */
  ip?: string
  country?: string
  countryCode?: string
  error?: string
  checkedAt?: string
}

const CHECK_URL = () => process.env.IPTV_VPN_CHECK_URL || 'https://www.cloudflare.com/cdn-cgi/trace'

/** Is the VPN up, and where does the IPTV come out? (Cloudflare's trace, through the VPN; kept 60 s) */
export async function vpnStatus(force = false): Promise<VpnStatus> {
  const installed = installedProxyUrl()
  if (!installed) return { configured: false }
  if (!enabled) return { configured: true, enabled: false }
  const proxy = installed
  if (!force && cached && cached.proxy === proxy && Date.now() - cached.at < 60_000) return cached.status
  let status: VpnStatus
  try {
    const res = await iptvFetch(CHECK_URL(), { signal: AbortSignal.timeout(8000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const trace = Object.fromEntries((await res.text()).split('\n').map((l) => l.split('=')).filter((p) => p.length === 2)) as Record<string, string>
    const code = (trace.loc || '').toUpperCase()
    status = { configured: true, enabled: true, ok: true, ip: trace.ip || undefined, countryCode: code || undefined, country: countryName(code) ?? undefined }
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } }
    status = { configured: true, enabled: true, ok: false, error: e.cause?.code || e.cause?.message || e.message }
  }
  status.checkedAt = new Date().toISOString()
  cached = { at: Date.now(), proxy, status }
  return status
}

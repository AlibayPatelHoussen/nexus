import crypto from 'crypto'
import dns from 'dns/promises'
import net from 'net'
import { Readable } from 'stream'
import type { Response } from 'express'
import type { Request } from '../types/http'
import { logger } from '../utils/logger'
import { keyFor, seal, unseal } from '../utils/seal'
import type { IptvStream } from './iptv'
import { iptvFetch } from './iptvVpn'
import { assertPublicLiteral, isPrivateAddress } from '../utils/netGuard'
import { checkSession } from './sessions'

/*
 * Relay of the IPTV streams for the browser player.
 *
 * Why: many IPTV servers send no CORS headers or serve plain http (refused on an https page),
 * and some need a Referer / User-Agent a browser cannot set. Nexus fetches the stream itself
 * and passes it on as it comes (nothing is stored).
 *
 * Safety (no open proxy):
 * - the entry point is a catalogue stream (channel id + stream index), never a URL from the client;
 * - every address inside a relayed playlist (variants, segments, keys, subtitles) is given to the
 *   player encrypted (/seg?a=…), bound to its channel and stream: only addresses the playlists
 *   themselves gave can be fetched, and none is shown. A paid subscription puts its name and
 *   password in them (« …/live/name/password/123.ts »): not for the browser, nor for the access log;
 * - local / private addresses are refused (except IPTV_ALLOW_PRIVATE=1, for tests);
 * - timeouts, a size limit on playlists, the upstream request is aborted when the player leaves.
 */

/** Some sources only start their stream when it is first asked for: they take a while to answer */
const HEADER_TIMEOUT = 20_000
const MAX_PLAYLIST = 2 * 1024 * 1024
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

// ─── Addresses given to the player ─────────────────────────────────────────
const bound = (id: string, s: number) => `${id}|${s}`

/** The address as the player gets it. The nonce is drawn from the address: the same segment keeps
 *  the same one each time a live playlist is read again. */
export function sealUrl(id: string, s: number, url: string): string {
  const nonce = crypto.createHmac('sha256', keyFor('iptv nonce')).update(`${bound(id, s)}|${url}`).digest()
  return seal('iptv address', url, { bound: bound(id, s), nonce })
}

/** The address back; null when it was not given by Nexus for this very stream. */
export function openUrl(id: string, s: number, sealed: unknown): string | null {
  return typeof sealed === 'string' && /^[\w-]{40,6000}$/.test(sealed) ? unseal('iptv address', sealed, bound(id, s)) : null
}

async function assertPublic(url: URL) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocole refusé')
  if (process.env.IPTV_ALLOW_PRIVATE === '1') return
  // Every form of a local address (IPv4 inside IPv6 too); the connection itself goes to the address
  // checked when it is made (iptvFetch: utils/netGuard.ts), so a name cannot change its answer between
  const host = url.hostname.replace(/^\[|\]$/g, '')
  assertPublicLiteral(url)
  if (net.isIP(host)) return
  const addrs = (await dns.lookup(host, { all: true })).map((a) => a.address)
  if (!addrs.length || addrs.some(isPrivateAddress)) throw new Error('adresse locale refusée')
}

/** One upstream GET (redirects followed, each hop checked). */
async function upstream(url: string, stream: IptvStream, req: Request, signal: AbortSignal): Promise<globalThis.Response> {
  let current = new URL(url)
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(current)
    const headers: Record<string, string> = { 'User-Agent': stream.user_agent || UA, Accept: '*/*' }
    if (stream.referrer) {
      headers.Referer = stream.referrer
      try { headers.Origin = new URL(stream.referrer).origin } catch { /* not a URL */ }
    }
    if (typeof req.headers.range === 'string') headers.Range = req.headers.range
    // Through the IPTV's VPN when there is one (iptvVpn.ts)
    const res = await iptvFetch(current, { headers, redirect: 'manual', signal })
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      await res.body?.cancel().catch(() => {})
      current = new URL(res.headers.get('location')!, current)
      continue
    }
    Object.defineProperty(res, 'finalUrl', { value: current.toString() })
    return res
  }
  throw new Error('trop de redirections')
}

const isPlaylistType = (type: string | null) => !!type && /mpegurl|m3u/i.test(type)

/** Rewrites every URI of an HLS playlist to the relay. No address of the source is left in it. */
export function rewritePlaylist(text: string, base: string, toRelay: (absolute: string) => string): string {
  const abs = (u: string) => { try { return new URL(u.trim(), base).toString() } catch { return null } }
  return text.split(/\r?\n/).map((line) => {
    const t = line.trim()
    if (!t) return line
    if (t.startsWith('#')) {
      // URI="…" in #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, #EXT-X-I-FRAME-STREAM-INF, #EXT-X-SESSION-KEY…;
      // an address anywhere else in a tag (the guide's, an advertiser's list) is of no use to the player
      return line.replace(/URI="([^"]+)"|https?:\/\/[^\s"',]+/gi, (m, u?: string) => {
        if (u === undefined) return ''
        if (u.startsWith('data:') || u.startsWith('skd:')) return m
        const a = abs(u)
        return a ? `URI="${toRelay(a)}"` : 'URI=""'
      })
    }
    const a = abs(t)
    return a ? toRelay(a) : ''
  }).join('\n')
}

const AUDIO_CODEC = /^(mp4a|ac-[34]|ec-3|opus|flac|vorbis|alac|mp3)/
const TEXT_CODEC = /^(stpp|wvtt)/

/**
 * Leaves the sound-only variants out of a playlist of qualities (for slow networks, often listed
 * first). A player that starts on one may never show the picture: hls.js cannot bring it in
 * afterwards, Safari on iPhone plays the sound over a black screen until the stream is loaded
 * again. A variant goes when it has no picture and another one may have:
 * - it announces sound codecs only (CODECS without a video codec, no RESOLUTION);
 * - it announces nothing while others announce a picture, all at a higher bitrate;
 * - nothing is announced anywhere, and its bitrate (under 200 kb/s, less than half of another
 *   variant's) only fits sound.
 * A playlist of sound-only variants (a radio) is kept as it is.
 */
export function dropSoundOnlyVariants(text: string): string {
  const lines = text.split(/\r?\n/)
  const attr = (line: string, name: string) => new RegExp(`(?:^|[:,])${name}=(?:"([^"]*)"|([^,]*))`, 'i').exec(line)
  const variants: { from: number; to: number; video: boolean; sound: boolean; bandwidth: number }[] = []
  for (let i = 0; i < lines.length; i++) {
    const tag = lines[i].trim()
    if (!/^#EXT-X-STREAM-INF:/i.test(tag)) continue
    // Its address: the next line that is not a comment
    let u = i + 1
    while (u < lines.length && (!lines[u].trim() || (lines[u].trim().startsWith('#') && !/^#EXT-X-STREAM-INF:/i.test(lines[u].trim())))) u++
    if (u >= lines.length || lines[u].trim().startsWith('#')) continue
    const found = attr(tag, 'CODECS')
    const codecs = found ? (found[1] ?? found[2] ?? '').split(',').map((c) => c.trim().toLowerCase()).filter(Boolean) : []
    const video = !!attr(tag, 'RESOLUTION') || codecs.some((c) => !AUDIO_CODEC.test(c) && !TEXT_CODEC.test(c))
    const bandwidth = attr(tag, 'BANDWIDTH')
    variants.push({ from: i, to: u, video, sound: !video && codecs.some((c) => AUDIO_CODEC.test(c)), bandwidth: Number(bandwidth?.[1] ?? bandwidth?.[2] ?? 0) || 0 })
  }
  if (variants.length < 2) return text
  const pictured = variants.filter((v) => v.video)
  const top = Math.max(...variants.map((v) => v.bandwidth))
  const drop = variants.filter((v) => !v.video && (
    v.sound ? variants.some((o) => !o.sound)
      : pictured.length ? pictured.every((o) => o.bandwidth > v.bandwidth)
        : v.bandwidth > 0 && v.bandwidth < 200_000 && top >= 2 * v.bandwidth))
  if (!drop.length || drop.length === variants.length) return text
  const gone = new Set<number>()
  for (const v of drop) for (let i = v.from; i <= v.to; i++) gone.add(i)
  return lines.filter((_, i) => !gone.has(i)).join('\n')
}

/**
 * Sends the stream at `url` to the player: playlists rewritten, anything else passed on as it
 * comes (segments, keys; Range kept for players that ask for parts).
 * `entry`: the address of the channel itself (not a segment of it), which must be a video stream —
 * a web page, an XML or JSON answer is refused with its reason instead of being handed to the player.
 * -> false when nothing could be sent (the answer already says why).
 */
export async function relay(req: Request, res: Response, opts: {
  id: string; s: number; url: string; stream: IptvStream; relayPath: (abs: string) => string; entry?: boolean
}): Promise<boolean> {
  const ctrl = new AbortController()
  const abort = () => ctrl.abort()
  req.on('close', abort)
  const timer = setTimeout(abort, HEADER_TIMEOUT)
  let up: globalThis.Response
  try {
    up = await upstream(opts.url, opts.stream, req, ctrl.signal)
  } catch (err) {
    clearTimeout(timer)
    const msg = (err as Error).name === 'AbortError' ? 'délai dépassé' : (err as Error).message
    if (!res.headersSent) res.status(502).json({ success: false, error: `Flux injoignable (${msg})` })
    return false
  }
  clearTimeout(timer)
  if (!up.ok && up.status !== 206) {
    await up.body?.cancel().catch(() => {})
    const why = up.status === 403 || up.status === 401 || up.status === 451 ? 'accès refusé, souvent géo-bloqué' : `HTTP ${up.status}`
    res.status(502).json({ success: false, error: `Flux indisponible (${why})`, upstream: up.status })
    return false
  }
  const finalUrl = (up as unknown as { finalUrl: string }).finalUrl || opts.url
  const type = up.headers.get('content-type')
  const path = new URL(finalUrl).pathname.toLowerCase()

  // A playlist: read it whole (small), rewrite, send. Some servers send them as text/plain or
  // octet-stream from a .php address: the first bytes tell (#EXTM3U).
  const body = up.body
  if (!body) { res.status(502).json({ success: false, error: 'Flux vide' }); return false }
  const reader = body.getReader()
  const first = await reader.read().catch(() => ({ done: true, value: undefined }))
  const head = first.value ? Buffer.from(first.value) : Buffer.alloc(0)
  const looksPlaylist = isPlaylistType(type) || path.endsWith('.m3u8') || path.endsWith('.m3u') ||
    head.subarray(0, 32).toString('utf8').replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U')

  if (looksPlaylist) {
    const chunks: Buffer[] = [head]
    let size = head.length
    let done = first.done
    while (!done) {
      const next = await reader.read()
      done = next.done
      if (next.value) {
        size += next.value.length
        if (size > MAX_PLAYLIST) { await reader.cancel().catch(() => {}); res.status(502).json({ success: false, error: 'Playlist trop grande' }); return false }
        chunks.push(Buffer.from(next.value))
      }
    }
    const text = Buffer.concat(chunks).toString('utf8')
    if (!text.trimStart().replace(/^\uFEFF/, '').startsWith('#EXTM3U')) {
      res.status(502).json({ success: false, error: 'Le flux ne renvoie pas une playlist HLS' })
      return false
    }
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl')
    res.setHeader('Cache-Control', 'no-store')
    res.send(rewritePlaylist(dropSoundOnlyVariants(text), finalUrl, opts.relayPath))
    return true
  }

  if (opts.entry) {
    const start = head.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart()
    if (/html|xml|json/i.test(type ?? '') || /^[<{[]/.test(start)) {
      await reader.cancel().catch(() => {})
      const dash = /dash\+xml/i.test(type ?? '') || path.endsWith('.mpd') || /<mpd[\s>]/i.test(start)
      res.status(502).json({ success: false, error: dash ? 'Flux au format DASH, non pris en charge par le lecteur' : 'Le flux renvoie une page web, pas une vidéo' })
      return false
    }
  }

  // Segments, keys, direct streams: passed on as they come — but never with the type the stream's
  // server chose: a text/html or SVG answer would run as a page of Nexus's own origin
  res.status(up.status)
  for (const h of ['content-length', 'content-range', 'accept-ranges']) {
    const v = up.headers.get(h)
    if (v) res.setHeader(h, v)
  }
  res.setHeader('Content-Type', safeType(type, path))
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
  res.setHeader('Cache-Control', 'no-store')
  if (head.length) res.write(head)
  if (first.done) { res.end(); return true }
  const rest = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) controller.close()
        else controller.enqueue(value)
      } catch (err) { controller.error(err) }
    },
    cancel() { void reader.cancel().catch(() => {}) },
  })
  const node = Readable.fromWeb(rest as import('stream/web').ReadableStream)
  node.on('error', (err) => {
    if (!ctrl.signal.aborted) logger.debug(`IPTV relay ${opts.id}: ${err.message}`)
    res.destroy()
  })
  node.pipe(res)
  watchSession(req, res)
  return true
}

/** The type a relayed body is sent with: a video / audio type as given, anything else fixed. */
export function safeType(type: string | null, path: string): string {
  const t = (type ?? '').split(';')[0].trim().toLowerCase()
  if (/^(video|audio)\/[\w.+-]+$/.test(t) || t === 'application/mp4') return t
  if (/\.(key|bin)$/.test(path)) return 'application/octet-stream'
  if (/\.(vtt|webvtt)$/.test(path) || t === 'text/vtt') return 'text/vtt; charset=utf-8'
  return /\.(m4s|mp4|m4v|m4a|cmfv|cmfa)$/.test(path) ? 'video/mp4' : t === 'application/octet-stream' ? t : 'video/mp2t'
}

const SESSION_CHECK_MS = () => Number(process.env.STREAM_SESSION_CHECK_MS) || 30_000

/**
 * A direct stream stays open for hours: its session is checked again every 30 s, so a device signed
 * out, an account expired or deleted, or one whose IPTV was taken away stops receiving it.
 */
function watchSession(req: Request, res: Response) {
  const user = req.user
  if (!user) return
  const timer = setInterval(() => {
    void checkSession(user).then((u) => { if (!u.canIptv) res.destroy() }, () => res.destroy())
  }, SESSION_CHECK_MS())
  timer.unref()
  res.on('close', () => clearInterval(timer))
}

import type { JwtPayload } from '../../middleware/auth'
import { AppError, ValidationError } from '../../utils/errors'
import { AuthService } from '../auth'
import { assertChannelId, facets, favorites, getChannel, listChannels, recentChannels, recordWatch, type IptvChannel } from '../iptv'
import { convertStream, knownContent } from '../iptvConvert'
import type { TvCaps } from './caps'
import { channelCard, type ChannelCard } from './pages'
import { shaped } from './pictures'
import { categoryName, channelLine, countryName } from './texts'

/*
 * A channel on a television: the stream to play, and what comes after one that does not. The streams are tried
 * in the web's order (the one the last check found working, then the others), each as it is, then converted by the
 * server when this television cannot read what it holds (services/iptvConvert.ts). Every answer comes with what is
 * not worth trying again (`tried`), which the app sends back when the stream given does not play:
 * « 0 » as it is, « 0c » converted (or nothing to convert), « 0a » alive, and it should have played.
 */

export interface LiveRequest { id: string; tried: string[]; from: string | null }
export function readLive(body: unknown): LiveRequest {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const tried = b.tried ?? []
  if (!Array.isArray(tried) || tried.length > 300 || !tried.every((t) => typeof t === 'string' && /^\d{1,2}[ca]?$/.test(t))) throw new ValidationError('tried is invalid')
  return { id: assertChannelId(b.id), tried, from: typeof b.from === 'string' ? b.from.slice(0, 120) : null }
}

/** This television reads what the stream holds. */
export function reads(c: { video: string | null; audio: string | null; plain: boolean }, caps: TvCaps): boolean {
  const video = c.video === 'mpeg2video' ? 'mpeg2' : c.video
  const word = c.plain ? video : `${video}10`
  const picture = !video || (caps.video.has(word ?? '') && (!['hevc', 'hevc10'].includes(word ?? '') || caps.tsHevc))
  return picture && (!c.audio || caps.audio.has(c.audio))
}

/** The channels under the player: the shelf or the list this one was opened from, else its country's. */
async function rowFor(userId: string, c: IptvChannel, from: string | null): Promise<{ title: string; items: ChannelCard[] }> {
  let title = c.country ? countryName(c.country) : 'Chaînes'
  let list: IptvChannel[]
  const asked = from?.match(/^(country|category)=([A-Za-z0-9_-]{1,40})$/)
  if (from === 'favoris') { title = 'Favoris'; list = await favorites(userId) }
  else if (from === 'recentes') { title = 'Récemment regardées'; list = await recentChannels(userId, 30) }
  else if (asked) {
    const known = asked[1] === 'category' ? (await facets()).categories.find((x) => x.id === asked[2]) : undefined
    title = asked[1] === 'country' ? countryName(asked[2]) : categoryName(asked[2], known?.name)
    list = (await listChannels(userId, { [asked[1]]: asked[2], limit: 60 })).items
  } else list = c.country ? (await listChannels(userId, { country: c.country, limit: 60 })).items : []
  if (!list.some((x) => x.id === c.id)) list = [c, ...list]
  return { title, items: list.map(channelCard) }
}

const DOWN = (busy: boolean) => (busy
  ? new AppError('Le serveur convertit déjà d’autres chaînes : réessaie dans un moment.', 503, true, 'CONVERT_BUSY')
  : new AppError('Cette chaîne ne répond pas.', 502, true, 'CHANNEL_DOWN'))

export async function live(user: JwtPayload, r: LiveRequest, caps: TvCaps) {
  const channel = await getChannel(user.userId, r.id)
  const all = channel.streams.map((_, i) => i)
  const order = channel.bestStream == null ? all : [channel.bestStream, ...all.filter((i) => i !== channel.bestStream)]
  const token = AuthService.generateStreamToken(user)
  const tried = new Set(r.tried)
  let busy = false
  const convert = async (s: number) => {
    const made = await convertStream(channel.id, s, token)
    if (made.reason === 'busy') busy = true
    else tried.add(`${s}c`)
    return made.convert
  }

  let found: { stream: number; converted: boolean } | null = null
  for (const s of order) {
    if (!tried.has(String(s))) {
      tried.add(String(s))
      const holds = knownContent(channel.id, s)
      if (!holds || reads(holds, caps)) { found = { stream: s, converted: false }; break }
    }
    if (tried.has(`${s}c`) || tried.has(`${s}a`)) continue
    const holds = await convertStream(channel.id, s, token, false)
    if (!holds.video) tried.add(`${s}c`)
    else if (reads(holds, caps)) tried.add(`${s}a`)
    else if (await convert(s)) { found = { stream: s, converted: true }; break }
  }
  // Nothing else left: one that should have played, made again by the server (a stream that is not a playlist…)
  for (const s of found ? [] : order) {
    if (tried.has(`${s}a`) && !tried.has(`${s}c`) && await convert(s)) { found = { stream: s, converted: true }; break }
  }
  if (!found) throw DOWN(busy)

  const first = !r.tried.length
  if (first) await recordWatch(user.userId, channel.id)
  const seconds = (at: string | number | Date) => Math.floor(new Date(at).getTime() / 1000)
  const now = seconds(Date.now())
  const guide = channel.guide.map((p) => ({ title: p.title, start: seconds(p.start), end: seconds(p.end) }))
  const on = guide.findIndex((p) => p.start <= now && p.end > now)
  return {
    id: channel.id, title: channel.name, logo: shaped(channel.logo, 'channel'), favorite: channel.favorite,
    sub: [channelLine(channel), channel.streams[found.stream]?.quality].filter(Boolean).join(' · '),
    tried: [...tried], converted: found.converted, format: 'hls',
    url: `/api/iptv/play/${encodeURIComponent(channel.id)}/${found.stream}/${found.converted ? 'converted/' : ''}index.m3u8?token=${encodeURIComponent(token)}`,
    /** Seconds since 1970 (a Roku loses the exact minute of greater numbers): the television writes the hours in its own time zone */
    now: guide[on] ?? null, next: guide[on + 1] ?? guide.find((p) => p.start > now) ?? null,
    row: first ? await rowFor(user.userId, channel, r.from) : null,
  }
}

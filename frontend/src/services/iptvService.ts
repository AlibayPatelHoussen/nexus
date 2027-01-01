import { api } from './api'

/** What the last real test said (its playlist, then its first pictures); 'unknown': never tested, or it could not be judged */
export type ChannelStatus = 'unknown' | 'online' | 'offline'
export interface IptvStream {
  quality: string | null; labels: string[]; title: string | null
  /** 'page': the live of a web page (YouTube, Twitch, Dailymotion), found by the server when it is played */
  kind: 'hls' | 'page'
  /** 'mine': one of « Mes chaînes » (IPTV › Paramètres) */
  source: 'iptv-org' | 'free-tv' | 'mine'
  /** The address of that web page (never the address of a stream) */
  page: string | null
  /** Each stream's own test (only in the answer of one channel) */
  status?: ChannelStatus
  statusReason?: string | null
  checkedAt?: string | null
}
export interface IptvChannel {
  id: string
  name: string
  country: string | null
  categories: string[]
  languages: string[]
  logo: string | null
  website: string | null
  network: string | null
  labels: string[]
  /** It works when one of its streams does, it is down when every one failed */
  status: ChannelStatus
  statusReason: string | null
  checkedAt: string | null
  streams: IptvStream[]
  /** In the hand-picked Free-TV list */
  curated: boolean
  /** One of « Mes chaînes » (added in IPTV › Paramètres) */
  mine: boolean
  /** The stream the last check found working (index in `streams`) */
  bestStream: number | null
  favorite: boolean
  guide?: { start: string; end: string; title: string; description: string | null }[]
}
export interface IptvFacets {
  countries: { code: string; name: string; flag?: string | null; count: number }[]
  categories: { id: string; name: string; count: number }[]
  languages: { code: string; name: string; count: number }[]
}
export interface IptvRefresh {
  running: boolean; at: string | null; ok: boolean | null; message: string | null
  stats: Record<string, number> | null; notes: string[]; source: string | null
  /** The lists the catalogue was built from: 'iptv-org', 'free-tv' */
  sources: string[]
}
export interface IptvSummary extends IptvFacets {
  total: number; online: number; offline: number; checked: number
  favorites: IptvChannel[]; recent: IptvChannel[]; popular: IptvChannel[]; refresh: IptvRefresh
  /** The owner's priority countries, in their order; `count: 0` when no source has a channel for it */
  priority: { code: string; name: string | null; flag: string | null; count: number; online: number; items: IptvChannel[] }[]
}
/** One of « Mes chaînes » (admins). Its stream address is never sent back: only its host. */
export interface MyChannel {
  id: string
  /** Its id in the catalogue (player, favourites) */
  channelId: string
  name: string; country: string | null; host: string | null; createdAt: string
}
export interface MyImport {
  added: number
  skipped: { duplicates: number; vod: number; separators: number; unnamed: number; adult: number; invalid: number; overLimit: number }
}
/** Why a stream is left with its sound only: a radio, no ffmpeg on the server, too many
 *  conversions running, a stream the server could not read, a conversion that failed */
export type PictureReason = 'audio' | 'ffmpeg' | 'busy' | 'unreadable' | 'failed'
export interface PictureAnswer {
  /** Codecs the stream holds (ffprobe names: h264, hevc, mpeg2video… / aac, ac3, eac3, mp2…) */
  video: string | null; audio: string | null
  /** Interlaced video (broadcast video passed on as it is); `plain`: the usual 8-bit 4:2:0 */
  interlaced: boolean; plain: boolean
  /** The server converts the picture: play `convertedUrl` */
  convert: boolean
  reason: PictureReason | null
}
export interface IptvSettings {
  autoRefresh: boolean; hideOffline: boolean; epgUrl: string | null; priorityCountries: string[]
  /** The VPN switch (IPTV › Paramètres › VPN), when one is installed */
  vpnEnabled: boolean
  /** The IPTV's own address (a Cloudflare subdomain to the same Nexus): there, the IPTV only */
  publicUrl: string | null
}
/** 'top': priority countries, verified channels and the Free-TV selection first */
export type ChannelSort = 'top' | 'name' | '-name'
export interface ChannelQuery {
  q?: string; country?: string; category?: string; language?: string
  status?: ChannelStatus | 'all'; sort?: ChannelSort; page?: number; limit?: number
}
/** What a list holds, whatever the state asked for (`all`: without those that are down when the settings hide them) */
export interface ChannelCounts { all: number; online: number; offline: number; unknown: number }
export interface ChannelPage { items: IptvChannel[]; total: number; page: number; limit: number; counts: ChannelCounts }
/** The channels of a list tested now (admins), one list at a time */
export interface CheckRun {
  running: boolean; total: number; done: number; online: number; offline: number
  startedAt: string; endedAt: string | null; stopped: boolean
}

const data = <T,>(p: Promise<{ data: { data: T } }>) => p.then((r) => r.data.data)
const enc = encodeURIComponent

/** The IPTV's VPN (scripts/iptv-vpn.sh) */
export interface IptvVpn {
  configured: boolean
  /** false: installed but switched off in the settings (the IPTV goes direct) */
  enabled?: boolean
  ok?: boolean
  ip?: string
  country?: string
  countryCode?: string
  error?: string
  checkedAt?: string
}

export const iptvService = {
  summary: () => data<IptvSummary>(api.get('/iptv/summary')),
  facets: () => data<IptvFacets>(api.get('/iptv/facets')),
  channels: (q: ChannelQuery) => data<ChannelPage>(api.get('/iptv/channels', { params: q })),
  channel: (id: string) => data<IptvChannel>(api.get(`/iptv/channels/${enc(id)}`)),
  /** Every stream of the channel tested now */
  check: (id: string) => data<IptvChannel>(api.post(`/iptv/channels/${enc(id)}/check`)),
  /** The last list tested (null: none since Nexus started); the channels of this list tested now; an end to it */
  checks: () => data<CheckRun | null>(api.get('/iptv/checks')),
  startChecks: (q: ChannelQuery) => data<CheckRun>(api.post('/iptv/checks', q)),
  stopChecks: () => data<CheckRun | null>(api.delete('/iptv/checks')),
  favorites: () => data<IptvChannel[]>(api.get('/iptv/favorites')),
  addFavorite: (id: string) => api.put(`/iptv/favorites/${enc(id)}`),
  removeFavorite: (id: string) => api.delete(`/iptv/favorites/${enc(id)}`),
  reorderFavorites: (ids: string[]) => data<IptvChannel[]>(api.put('/iptv/favorites/order', { ids })),
  history: () => data<IptvChannel[]>(api.get('/iptv/history')),
  /** `stream`: the one that plays, which therefore works; `again`: another stream of the channel already being watched */
  watched: (id: string, stream: number, again: boolean) => api.post(`/iptv/history/${enc(id)}`, { stream, again }),
  settings: () => data<{ settings: IptvSettings; refresh: IptvRefresh }>(api.get('/iptv/settings')),
  /** The IPTV's VPN (admins): off, or up / down and where the IPTV comes out */
  vpn: (refresh = false) => data<IptvVpn>(api.get('/iptv/vpn', { params: refresh ? { refresh: 1 } : {} })),
  saveSettings: (s: Partial<Omit<IptvSettings, 'priorityCountries'>> & { priorityCountries?: string[] | string }) => data<IptvSettings>(api.put('/iptv/settings', s)),
  refresh: () => data<IptvRefresh>(api.post('/iptv/refresh')),
  /** « Mes chaînes » (admins): added with their stream address, shown like the other channels */
  myChannels: () => data<MyChannel[]>(api.get('/iptv/my-channels')),
  addMyChannel: (c: { name: string; url: string; country?: string; logo?: string }) => data<MyChannel>(api.post('/iptv/my-channels', c)),
  /** Several at once from an M3U list (pasted, or the content of a file) */
  importMyChannels: (content: string) => data<MyImport>(api.post('/iptv/my-channels/import', { content }, { timeout: 60_000 })),
  removeMyChannel: (id: string) => api.delete(`/iptv/my-channels/${enc(id)}`),
  /** Playlist relayed by the server (stream token in the URL: media elements send no header) */
  playUrl: (id: string, stream: number, token: string) => `/api/iptv/play/${enc(id)}/${stream}/index.m3u8?token=${enc(token)}`,
  /** A stream that plays with sound only: what it holds; its picture converted by the server when
   *  it can be (answers once the converted stream is ready: up to a minute).
   *  `probe`: only what it holds (`video` / `audio`), nothing is converted */
  convert: (id: string, stream: number, probe = false) => data<PictureAnswer>(
    api.post(`/iptv/play/${enc(id)}/${stream}/convert`, undefined, { timeout: 90_000, params: probe ? { probe: 1 } : undefined })),
  convertedUrl: (id: string, stream: number, token: string) => `/api/iptv/play/${enc(id)}/${stream}/converted/index.m3u8?token=${enc(token)}`,
}

import { api } from './api'

export type DownloadKind = 'anime' | 'manga' | 'film' | 'serie' | 'youtube'
export type DownloadSource = 'anisama' | 'comics' | 'movix' | 'films' | 'oxtorrent' | 'scanmanga' | 'torrent911' | 'youtube'

/** Torrent sites: one card per film / series with its versions inside (TorrentSheet) */
export const isTorrent = (source: string | undefined): boolean => source === 'oxtorrent' || source === 'torrent911'
/** Titles whose new episodes / chapters can come by themselves (server: services/follows.ts) */
export const canFollow = (r: Pick<SearchResult, 'source' | 'kind'>): boolean =>
  (r.kind === 'anime' || r.kind === 'serie' || r.kind === 'manga') && r.source !== 'scanmanga'
export type DownloadStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled'

/** One search result card (fields sent by the scripts) */
export interface SearchResult {
  id:            string
  source:        DownloadSource
  kind:          DownloadKind
  title:         string
  poster_url?:   string | null
  thumbnail_url?: string | null
  year?:         number | null
  /** The show's / film's TMDB id when the site gives one (torrent cards) */
  tmdb_id?:      number | null
  description?:  string | null
  duration?:     number | null
  channel?:      string | null
  langs?:        string[]
  seasons?:      { id: string | number; label: string; langs?: string[]; episodes_count?: number }[]
  /** torrents (OxTorrent, Torrent911): one card per film (versions) or per series (torrentSeasons, sent as « seasons ») */
  versions?:     TorrentVersion[]
}

/** One release of a film / episode on a torrent site (OxTorrent, Torrent911) */
export interface TorrentVersion {
  id: string; release: string; resolution: string | null; source: string | null; codec: string | null
  language: string | null; language_family: 'MULTI' | 'VF' | 'VOSTFR' | null
  size: string; size_bytes: number | null; seeders: number; leechers: number
}
export interface TorrentEpisode { number: number; title: string | null; versions: TorrentVersion[] }
export interface TorrentPack { label: string; episodes: number[] | null; versions: TorrentVersion[] }
export interface TorrentSeason { number: number; episodes: TorrentEpisode[]; packs: TorrentPack[] }
/** A torrent series card: its « seasons » are torrent seasons */
export type TorrentGroup = Omit<SearchResult, 'seasons'> & { seasons?: TorrentSeason[] }

/** anime-sama scan editions: « VFNB » = VF, black & white; « VFCO » = VF, colour */
const EDITIONS: Record<string, string> = { NB: 'Noir et blanc', CO: 'Couleur' }

/** « VFNB » → « VF · Noir et blanc »; other language codes as they are. */
export function langLabel(code: string | null | undefined): string {
  if (!code) return ''
  const m = /^([A-Z0-9]{2,6}?)(NB|CO)$/.exec(code)
  return m ? `${m[1]} · ${EDITIONS[m[2]]}` : code
}

export interface DetailEpisode { n: number; label: string; downloaded: boolean | string[]; available?: boolean; air_date?: string | null; langs?: string[] | null }
/** label: comics-tracker names its albums (« Tome 1 · La Forêt sans retour », « Numéro 22 »); pages may be unknown */
export interface DetailChapter { n: number; pages: number | null; downloaded: boolean; label?: string }

/** anime: one entry per season + language; serie: one per season (langs on top).
 *  more: what movix has above 1080p, per language (« 4K », « 1440p ») */
export interface DetailSeason { id: string | number; lang?: string; langs?: string[]; label: string; episodes: DetailEpisode[]; more?: Record<string, string | null> }

export interface Details {
  id:           string
  kind:         DownloadKind
  title:        string
  poster_url?:  string | null
  description?: string | null
  seasons?:     DetailSeason[]
  /** manga: one entry per language / edition (label: « Couleur », « Noir et blanc · VF »); film: availability per language,
   *  what movix has above 1080p */
  langs?:       ({ lang: string; label?: string; chapters?: DetailChapter[]; downloaded?: boolean; available?: boolean; more?: string | null } | string)[]
  /** The episodes the library has of this series / anime, from any site, whatever their files are called */
  library?:     LibraryEpisode[]
}

export interface DownloadProgress {
  item?: string; index?: number; total?: number
  percent?: number | null; downloaded_mb?: number; total_mb?: number | null; speed?: string; eta?: string
  chapter?: number; chapters_total?: number; page?: number; pages_total?: number
  /** What the script waits for while nothing comes (torrents: « Recherche de sources… ») */
  note?: string
  items_done?: number; items_skipped?: number; files?: string[]; errors?: string[]
  /** movix: files to replace whose picture is the best it has; the pictures obtained (« 1080p »: 20) */
  items_kept?: number; qualities?: Record<string, number>
  result?: { ok?: number; failed?: number; skipped?: number }
}

export interface Download {
  id:            string
  kind:          DownloadKind
  source_script: DownloadSource
  source_id:     string
  title:         string
  poster_url:    string | null
  options:       { lang?: string; season?: string; part?: string; version?: { label: string }; quality?: string; replace?: boolean }
  selection:     { episodes?: number[]; chapters?: number[] }
  status:        DownloadStatus
  progress:      DownloadProgress
  dest_path:     string | null
  error:         string | null
  created_at:    string
  started_at:    string | null
  finished_at:   string | null
}

export interface NewDownload {
  id: string; title: string; poster_url?: string | null
  lang?: string; season?: string | number; episodes?: number[]; chapters?: number[]; force?: boolean
  /** oxtorrent: version chosen, « S01E03 », what it stands for (duplicates across versions) */
  version?: { resolution: string | null; language: string | null }; part?: string; item?: string
  /** What is there gives way: the other versions of a torrent, the same file with a better picture (movix) */
  replace?: boolean
  /** movix: more than 1080p, when it has it (« 4K », « 1440p ») */
  quality?: string
  /** From a library title's « Télécharger »: saved next to it (an anime found on movix goes with the anime, a chapter with its manga);
   *  a film's « Remplacer »: the file that gives way (LibraryFile) */
  media?: string
  /** The show's TMDB id (torrent cards): Nexus finds it in the library, its episodes go in its folder */
  tmdb_id?: number
}

/** An episode a library title already has: its languages (none known = every language). */
export interface LibraryEpisode { season: number; episode: number; langs: string[] }

/** A chapter a library manga already has: the versions (folders) it is in, « VF », « VF Noir et blanc » (none known = any). */
export interface LibraryChapter { n: number; versions: string[] }

/** A file of a library film: its languages (« VO »: the original sound without French subtitles; none known = every language) and
 *  the picture it really shows (a 1080p that weighs nothing: « 480p »), which a finer one can take the place of */
export interface LibraryFile { id: string; label: string; langs: string[]; shows: string | null; size: number | null; replaceable: boolean }

/** A library title on one download site (« Télécharger » on its page): the sites it can come from, the one used, what it is there. */
export interface LibraryTarget {
  sources: DownloadSource[]
  source: DownloadSource
  result: SearchResult | null
  error?: string
  library: LibraryEpisode[]
  chapters: LibraryChapter[]
  files: LibraryFile[]
}

/** The poster to send with a job or a follow */
export function originalImage(url: string | null | undefined): string | null {
  // Sent back as the server gave it: it only keeps posters it signed itself (acceptPoster)
  return url || null
}

/** Where a result comes from: the site and the script that downloads it */
export const SOURCE_INFO: Record<DownloadSource, { site: string; script: string }> = {
  anisama: { site: 'anime-sama', script: 'anisama.py' },
  comics:  { site: 'comics-tracker', script: 'comicstracker.py' },
  scanmanga: { site: 'scan-manga', script: 'scanmanga.py' },
  movix:   { site: 'movix', script: 'movix.py' },
  films:   { site: 'tiprov', script: 'films.py' },
  oxtorrent: { site: 'OxTorrent', script: 'oxtorrent.py' },
  torrent911: { site: 'Torrent911', script: 'torrent911.py' },
  youtube: { site: 'YouTube', script: 'youtube.py' },
}

export interface Follow {
  id: string; source_id: string; kind: DownloadKind; title: string
  options: { lang?: string; season?: string }; enabled: boolean
  last_checked_at: string | null; last_error: string | null
  /** Who switched it on (one follow per title, the same for everyone); `mine`: this account (always told);
   *  `alert`: this account gets the push when something is downloaded (« Me prévenir » for the others) */
  by?: string | null; mine?: boolean; alert?: boolean
}

/** How fast a followed title's new episodes / chapters are found: anime-sama's latest additions and
 *  comics-tracker's scantrad issues are read every 10 minutes, the other sites are asked every 6 hours
 *  (server: services/follows.ts) */
export const followCadence = (sourceId: string | undefined) =>
  sourceId?.startsWith('anisama:') || /^comics:manga:.+~s$/.test(sourceId ?? '') ? 'dès leur sortie (vérifié toutes les 10 min)' : 'vérifié toutes les 6 h'

export interface CatalogueInfo { count: number; updatedAt: string | null; refreshing: boolean; last: { at: string; added: number; error: string | null } | null }

/** The films site's address (films.py follows it when it moves; an admin can paste the new one) */
/** The sites the download scripts follow when they move (Réglages › Bibliothèque) */
/** How many downloads run at once (admins) */
export interface DownloadSettings { parallel: number; max: number }

export type SiteName = 'films' | 'movix'

export interface SiteInfo {
  url:      string
  host:     string
  /** Answering the last time the script tried (null: not tried yet) */
  ok:       boolean | null
  /** Why it does not work: « site » (not found), « api » (movix answers, its API refuses) */
  why:      'site' | 'api' | null
  how:      'default' | 'saved' | 'redirect' | 'mirror' | 'official' | 'manual' | null
  found:    string | null
  checked:  string | null
  previous: string | null
}

/** scan-manga's Cloudflare check: wanted, and being passed right now (admins) */
export interface CheckInfo { needed: boolean; running: boolean }

export const downloadsService = {
  check: async () => (await api.get<{ data: CheckInfo }>('/downloads/check')).data.data,
  /** `id`: this page's, given back with what the server sends */
  startCheck: async (id: string) => { await api.post('/downloads/check/start', { id }) },
  tapCheck: async (x: number, y: number) => { await api.post('/downloads/check/tap', { x, y }) },
  stopCheck: async (id: string) => { await api.post('/downloads/check/stop', { id }) },
  async site(name: SiteName): Promise<SiteInfo | null> {
    const { data } = await api.get<{ data: SiteInfo | null }>(`/downloads/${name}-site`)
    return data.data
  },
  async setSite(name: SiteName, url: string): Promise<SiteInfo> {
    const { data } = await api.put<{ data: SiteInfo }>(`/downloads/${name}-site`, { url })
    return data.data
  },
  settings: async () => (await api.get<{ data: DownloadSettings }>('/downloads/settings')).data.data,
  setSettings: async (parallel: number) => (await api.put<{ data: DownloadSettings }>('/downloads/settings', { parallel })).data.data,
  catalogue: async () => (await api.get<{ data: CatalogueInfo }>('/downloads/catalogue')).data.data,
  refreshCatalogue: async () => (await api.post<{ data: CatalogueInfo }>('/downloads/catalogue/refresh')).data.data,
  follow: async (id: string) => (await api.get<{ data: Follow | null }>('/downloads/follows', { params: { id } })).data.data,
  setFollow: async (body: { id: string; title?: string; poster_url?: string | null; lang?: string; season?: string | number; enabled: boolean }) =>
    (await api.put<{ data: Follow | null }>('/downloads/follows', body)).data.data,
  setFollowAlert: async (id: string, on: boolean) => (await api.put<{ data: Follow }>('/downloads/follows/alert', { id, on })).data.data,
  search: async (query: string) =>
    (await api.post<{ data: { searchId: string; sources: DownloadSource[] } }>('/downloads/search', { query })).data.data,
  details: async (id: string) => (await api.get<{ data: Details }>('/downloads/details', { params: { id } })).data.data,
  /** No source: the site the title's files came from */
  libraryTarget: async (mediaId: string, source?: DownloadSource | null) =>
    (await api.get<{ data: LibraryTarget }>(`/downloads/media/${mediaId}/target`, { params: source ? { source } : {} })).data.data,
  list: async () => (await api.get<{ data: Download[] }>('/downloads')).data.data,
  create: async (body: NewDownload) => (await api.post<{ data: Download }>('/downloads', body)).data.data,
  act: async (id: string, action: 'pause' | 'resume' | 'cancel' | 'retry') =>
    (await api.post<{ data: Download }>(`/downloads/${id}/${action}`)).data.data,
  remove: async (id: string) => { await api.delete(`/downloads/${id}`) },
  open: async (id: string) =>
    (await api.get<{ data: { mediaId: string; episodeId?: string; chapterId?: string; reader: 'player' | 'reader' } }>(`/downloads/${id}/open`)).data.data,
}

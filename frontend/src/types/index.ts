// ── Auth ─────────────────────────────────────────────
export interface User {
  id:       string
  username: string
  /** None: the account was made without one */
  email:    string | null
  role:     'admin' | 'user'
  theme:    'dark' | 'light'
  /** Account opened for a limited time: its end (ISO), null for no limit */
  expiresAt?: string | null
  /** What the account opens: « Médias + IPTV » (all), « Médias », « IPTV seulement » (missing: everything) */
  access?:   'all' | 'media' | 'iptv'
  canMedia?: boolean
  canIptv?:  boolean
}

export interface AuthState {
  user:         User | null
  accessToken:  string | null
  isAuth:       boolean
}

// ── System ───────────────────────────────────────────
export interface SystemStats {
  cpu: {
    usage: number
    cores: number
    model: string
    speed: number
  }
  memory: {
    total:       number
    used:        number
    free:        number
    usedPercent: number
  }
  disk: {
    total:       number
    used:        number
    free:        number
    usedPercent: number
  }
  mediaStorage: {
    films:  number
    series: number
    animes: number
    manga:  number
  }
  temperature: number | null
  uptime:      number
  network: {
    status:    'online' | 'offline'
    ip:        string
    interface: string
    rx:        number
    tx:        number
    /** When the server read the counters (ms) */
    at?:       number
  }
  os: {
    platform: string
    distro:   string
    release:  string
    hostname: string
    arch:     string
  }
}

// ── Files ────────────────────────────────────────────
export interface FileEntry {
  name:        string
  path:        string
  type:        'file' | 'directory'
  size:        number | null
  mimeType:    string | null
  extension:   string | null
  modified:    string
  created:     string
  permissions: string
}

// ── Services ─────────────────────────────────────────
/** Real systemd state; "waiting": started on demand (socket armed, e.g. Cockpit idle) */
export type ServiceStatus = 'active' | 'waiting' | 'activating' | 'deactivating' | 'inactive' | 'failed' | 'missing' | 'unknown'

export interface ServiceInfo {
  name:        string
  displayName: string
  description: string
  status:      ServiceStatus
  /** systemd units behind it */
  units:       string[]
  /** ISO date of the last state change */
  since?:      string
  /** Memory used, bytes */
  memory?:     number
  /** Starts with the server */
  enabled?:    boolean
  url?:        string
  icon:        string
  color:       string
}

// ── Media ────────────────────────────────────────────
export type MediaType = 'film' | 'serie' | 'anime' | 'manga' | 'webtoon' | 'youtube'

export interface MediaItem {
  id:            string
  type:          MediaType
  title:         string
  originalTitle: string | null
  filePath:      string
  tmdbId:        number | null
  anilistId:     number | null
  mangadexId:    string | null
  /** Manga: where it comes from (null: unknown) and whether it reads as a long vertical strip */
  origin?:       'manga' | 'manhwa' | 'manhua' | 'comics' | null
  webtoon?:      boolean
  overview:      string | null
  posterPath:    string | null
  backdropPath:  string | null
  genres:        string[]
  year:          number | null
  rating:        number | null
  voteCount:     number | null
  /** Apple TV-style artwork (TMDB /images): textless key art, title logo, full-res backdrop */
  keyArtPath?:       string | null
  logoPath?:         string | null
  heroBackdropPath?: string | null
  /** IMDb (official dataset, refreshed daily) */
  imdbId?:       string | null
  imdbRating?:   number | null
  imdbVotes?:    number | null
  status:        string | null
  language:      string | null
  fileSize:      number | null
  duration:      number | null
  /** YouTube videos: channel name */
  channel?:      string | null
  /** A film with several files (the VF from one site, the VOSTFR from another…): its versions, the title's first */
  versions?:     MediaVersion[]
  /** A series in VF and in VOSTFR: each language and how many episodes it has (« Version ») */
  versionLanguages?: { label: string; episodes: number }[]
  /** A film's own page: this account can have a better picture put in the place of its file (« Remplacer ») */
  replaceable?:  boolean
  createdAt:     string
  updatedAt:     string
}

/** One file of a film (services/filmVersions.ts on the server) */
export interface MediaVersion {
  id:        string
  filePath:  string
  fileSize:  number | null
  duration:  number | null
  /** « MULTi · 1080p », « VOSTFR · 4K » */
  label:     string
  languages: 'MULTi' | 'VF' | 'VOSTFR' | 'VOSTA' | 'VO' | null
  quality:   string | null
  height:    number | null
  /** What can be heard: both languages, French, the original only */
  audio:     'multi' | 'fr' | 'vo' | null
  /** The title itself (the others are its versions) */
  main:      boolean
}

export interface Episode {
  id:            string
  mediaItemId:   string
  season:        number | null
  episodeNumber: number
  title:         string | null
  overview:      string | null
  filePath:      string
  fileSize:      number | null
  duration:      number | null
  thumbnailPath: string | null
  airDate:       string | null
  /** The same episode in several files (VF / VOSTFR): the episode first */
  versions?:     MediaVersion[]
}

export interface Chapter {
  id:            string
  mediaItemId:   string
  chapterNumber: number
  title:         string | null
  folderPath:    string
  pageCount:     number | null
  language:      string | null
}

// ── Watch History ────────────────────────────────────
export interface WatchProgress {
  mediaItemId: string
  episodeId:   string | null
  progress:    number
  duration:    number | null
  completed:   boolean
  watchedAt:   string
}

// ── API Response ─────────────────────────────────────
export interface ApiResponse<T> {
  success: boolean
  data:    T
  error?:  string
}

// ── Theme ────────────────────────────────────────────
export type Theme = 'dark' | 'light'
/** What the user chose: Auto follows the system (kept in this browser only) */
export type Appearance = 'auto' | Theme

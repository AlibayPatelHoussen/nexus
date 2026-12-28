/**
 * What this device keeps for reading offline (manga), in localStorage: the titles switched
 * « Hors ligne », the chapters downloaded for them and the last chapter opened of each title.
 * The pages themselves are in Cache Storage (readerCache).
 */
export type OfflineCount = 5 | 10 | 25 | 'all'

export interface OfflineTitle {
  /** How many chapters are kept, from the one being read */
  count:   OfflineCount
  /** Version (folder) the chapters are taken from: « VF », « VF Noir et blanc »… */
  version: string | null
  title:   string
}

export interface OfflineChapter {
  mediaId: string
  bytes:   number
  pages:   number
  at:      number
}

export interface OfflineIndex {
  titles:   Record<string, OfflineTitle>
  /** Chapters chosen one by one (chapter id → title id): kept until removed, read or not */
  manual:   Record<string, string>
  chapters: Record<string, OfflineChapter>
  /** Last chapter opened of each title (the kept chapters start there) */
  lastRead: Record<string, string>
}

const KEY = 'nexus-offline-v1'
const empty = (): OfflineIndex => ({ titles: {}, manual: {}, chapters: {}, lastRead: {} })

export function readIndex(): OfflineIndex {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null') as Partial<OfflineIndex> | null
    return { ...empty(), ...(raw ?? {}) }
  } catch { return empty() }
}

export function writeIndex(change: (index: OfflineIndex) => void): OfflineIndex {
  const index = readIndex()
  change(index)
  try { localStorage.setItem(KEY, JSON.stringify(index)) } catch { /* private mode, full */ }
  return index
}

export function clearIndex() {
  try { localStorage.removeItem(KEY) } catch { /* private mode */ }
}

/** Titles with something kept: the switch on, or chapters chosen one by one */
export function keptMediaIds(index = readIndex()): string[] {
  return [...new Set([...Object.keys(index.titles), ...Object.values(index.manual)])]
}

/** Chapters kept for offline reading: never pushed out of the reader's cache */
export function pinnedChapterIds(): Set<string> {
  return new Set(Object.keys(readIndex().chapters))
}

// ─── Videos kept on this device (films, episodes: services/offlineVideo.ts) ───
export interface OfflineVideo {
  mediaId:  string
  /** The episode (null: the film) */
  episodeId: string | null
  /** The file kept (the player asks for it by its path: the service worker answers from the device) */
  path:     string
  title:    string
  /** « S1 · É3 — Titre » for an episode */
  label:    string | null
  bytes:    number
  /** Downloaded whole (false: chosen, still to come or stopped) */
  done:     boolean
  at:       number
}

const VIDEOS_KEY = 'nexus-offline-videos-v1'

export function readVideos(): Record<string, OfflineVideo> {
  try {
    const raw = JSON.parse(localStorage.getItem(VIDEOS_KEY) || 'null') as Record<string, OfflineVideo> | null
    return raw && typeof raw === 'object' ? raw : {}
  } catch { return {} }
}

export function writeVideos(change: (videos: Record<string, OfflineVideo>) => void): Record<string, OfflineVideo> {
  const videos = readVideos()
  change(videos)
  try { localStorage.setItem(VIDEOS_KEY, JSON.stringify(videos)) } catch { /* private mode, full */ }
  return videos
}

export function clearVideos() {
  try { localStorage.removeItem(VIDEOS_KEY) } catch { /* private mode */ }
}

/** Titles with a video kept (or chosen) on this device */
export function keptVideoMediaIds(videos = readVideos()): string[] {
  return [...new Set(Object.values(videos).map((v) => v.mediaId))]
}

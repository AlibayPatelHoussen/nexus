import { api } from './api'
import { isOfflineTitle, offlineMedia } from './offlineManga'
import { isOfflineVideoTitle } from './offlineVideo'
import type { MediaItem, Episode, Chapter } from '@/types'

export interface WatchHistoryItem extends Pick<MediaItem, 'id' | 'type' | 'title' | 'posterPath' | 'year'> {
  progress:     number
  duration:     number | null
  episodeId:    string | null
  updatedAt:    string
  season?:      number | null
  episodeNumber?: number
  episodeTitle?: string | null
}

export interface MediaFilters {
  type?:    string
  genre?:   string
  year?:    number
  search?:  string
  page?:    number
  limit?:   number
  sortBy?:  string
  sortDir?: 'asc' | 'desc'
}

export interface MediaListResult {
  items:      MediaItem[]
  total:      number
  page:       number
  limit:      number
  totalPages: number
}

export interface EpisodeProgress {
  episodeId: string
  progress:  number
  duration:  number | null
  completed: boolean
  updatedAt: string
}

/** A MangaDex work offered by « Pas le bon titre ? » */
export interface MangaCandidate {
  mangadexId: string; title: string; altTitle: string | null; year: number | null; status: string | null
  lastChapter: string | null; cover: string | null; derived: boolean; current: boolean
}
export interface MangaMatches { query: string; folder: string; manual: boolean; results: MangaCandidate[] }

/** A scan asked for (« Analyser »): what it found, and what it could not do */
export interface ScanResult {
  scanned: number
  /** Titles not found on the disk, kept because it looks absent */
  kept: number
  /** Libraries whose folder is missing or empty while they have titles */
  unreachable: string[]
  /** Folders and files that could not be read */
  failed: string[]
}

/** What « Nettoyer la bibliothèque » would forget (`absent`: it looks like a disk that is not there) */
export interface MissingTitles { missing: number; total: number; absent: boolean }

export const mediaService = {
  async getAll(filters: MediaFilters = {}): Promise<MediaListResult> {
    const { data } = await api.get<{ success: boolean; data: MediaListResult }>('/media', { params: filters })
    return data.data
  },

  async getById(id: string): Promise<MediaItem & { episodes?: Episode[]; chapters?: Chapter[] }> {
    // A manga / a film / episodes kept offline: shown as last seen when the server cannot be reached (a short wait at most)
    const kept = isOfflineTitle(id) || isOfflineVideoTitle(id)
    try {
      const { data } = await api.get<{ success: boolean; data: MediaItem & { episodes?: Episode[]; chapters?: Chapter[] } }>(`/media/${id}`, kept ? { timeout: 8000 } : undefined)
      return data.data
    } catch (err) {
      // (the same store for both: services/readerCache)
      const copy = kept && !(err as { response?: unknown }).response ? await offlineMedia(id) : null
      if (copy) return copy
      throw err
    }
  },

  async getRecent(type?: string, limit = 12): Promise<MediaItem[]> {
    const { data } = await api.get<{ success: boolean; data: MediaItem[] }>('/media/recent', {
      params: { type, limit },
    })
    return data.data
  },

  /** « À la une »: drawn at random by the server among every title of this type. */
  async getFeatured(type: string, count = 8): Promise<MediaItem[]> {
    const { data } = await api.get<{ success: boolean; data: MediaItem[] }>('/media/featured', { params: { type, count } })
    return data.data
  },

  async getContinueWatching(): Promise<WatchHistoryItem[]> {
    const { data } = await api.get<{ success: boolean; data: WatchHistoryItem[] }>('/media/continue')
    return data.data
  },

  /** « Retirer de Reprendre »: the progress is kept, watching again brings the title back */
  async removeFromContinue(id: string): Promise<void> {
    await api.delete(`/media/${id}/continue`)
  },

  async getFavorites(): Promise<MediaItem[]> {
    const { data } = await api.get<{ success: boolean; data: MediaItem[] }>('/media/favorites')
    return data.data
  },

  async toggleFavorite(id: string): Promise<boolean> {
    const { data } = await api.post<{ success: boolean; data: { isFavorite: boolean } }>(`/media/${id}/favorite`)
    return data.data.isFavorite
  },

  async getGenres(type?: string): Promise<string[]> {
    const { data } = await api.get<{ success: boolean; data: string[] }>('/media/genres', { params: { type } })
    return data.data
  },

  async saveProgress(id: string, progress: number, duration: number, episodeId?: string): Promise<void> {
    await api.post(`/media/${id}/progress`, { progress, duration, episodeId })
  },

  async getProgress(id: string, episodeId?: string): Promise<{ progress: number; duration: number; completed: boolean; episodeId?: string | null } | null> {
    const { data } = await api.get<{ success: boolean; data: { progress: number; duration: number; completed: boolean; episodeId?: string | null } | null }>(`/media/${id}/progress`, {
      params: { episodeId },
    })
    return data.data
  },

  async getEpisodesProgress(id: string): Promise<EpisodeProgress[]> {
    const { data } = await api.get<{ success: boolean; data: EpisodeProgress[] }>(`/media/${id}/episodes/progress`)
    return data.data
  },

  /** « Pas le bon titre ? » (mangas, admins): MangaDex's works for this manga (or the words typed) */
  async mangaMatches(id: string, q?: string): Promise<MangaMatches> {
    const { data } = await api.get<{ data: MangaMatches }>(`/media/${id}/manga-matches`, { params: q ? { q } : undefined })
    return data.data
  },

  /** The work chosen: title, cover, synopsis follow; later scans keep it */
  async setMangaMatch(id: string, mangadexId: string): Promise<{ title: string }> {
    const { data } = await api.post<{ data: { title: string } }>(`/media/${id}/manga-match`, { mangadexId })
    return data.data
  },

  /** « Marquer comme vu / non vu » (séries, animes): the episodes' progress afterwards */
  async markEpisodes(id: string, episodeIds: string[], watched: boolean): Promise<EpisodeProgress[]> {
    const { data } = await api.post<{ success: boolean; data: EpisodeProgress[] }>(`/media/${id}/episodes/watched`, { episodeIds, watched })
    return data.data
  },

  async getMetadataStatus(): Promise<{ tmdb: boolean }> {
    const { data } = await api.get<{ success: boolean; data: { tmdb: boolean } }>('/media/metadata/status')
    return data.data
  },

  /** One library: answers once it is scanned. */
  async scan(type: string): Promise<ScanResult> {
    const { data } = await api.post<{ success: boolean; data: ScanResult }>(`/media/scan/${type}`)
    return data.data
  },

  /** Every library: goes on in the background. */
  async scanAll(): Promise<void> {
    await api.post('/media/scan')
  },

  async getMissing(): Promise<MissingTitles> {
    const { data } = await api.get<{ success: boolean; data: MissingTitles }>('/media/prune')
    return data.data
  },

  /** `missing`: the number of titles the admin agreed to forget */
  async prune(missing: number): Promise<{ removed: number; kept: number }> {
    const { data } = await api.post<{ success: boolean; data: { removed: number; kept: number } }>('/media/prune', { missing })
    return data.data
  },
}

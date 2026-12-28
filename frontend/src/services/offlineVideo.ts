import { useSyncExternalStore } from 'react'
import { getStreamToken } from './streamToken'
import { filesService } from './filesService'
import { getPlayInfo } from './playbackService'
import { available, deleteKey, getJson, putJson } from './readerCache'
import { clearVideos, keptVideoMediaIds, readVideos, writeVideos, type OfflineVideo } from './offlineIndex'
import { tellServiceWorker } from './offlineManga'
import type { Episode, MediaItem } from '@/types'

/**
 * Films and episodes kept on this device (↓ on a film or an episode, chosen one by one, kept until
 * removed): the file itself, as the player reads it online, in Cache Storage « nexus-offline-videos ».
 * The service worker answers the player's requests for that file from the device (any part of it:
 * jumps work without a connection), online too. Only files the browser plays as they are: one the
 * server has to convert could not play without it.
 */

export const VIDEO_CACHE = 'nexus-offline-videos'
/** The key a file is kept under: its path (the player's stream address carries a token that changes) */
export const videoKey = (path: string) => `/__offline/video?path=${encodeURIComponent(path)}`
/** The title as last seen online (detail page and player without the server); same store as the mangas' */
const mediaKey = (id: string) => `media/${id}`

export type OfflineMediaItem = MediaItem & { episodes?: Episode[] }

export const offlineVideoSupported = (): boolean => available() && 'serviceWorker' in navigator

export interface State {
  videos:  Record<string, OfflineVideo>
  /** Being downloaded: bytes done / total */
  active:  { key: string; done: number; total: number } | null
  /** Waiting or stopped: key → error (null: queued) */
  waiting: Record<string, string | null>
}

let state: State = { videos: readVideos(), active: null, waiting: {} }
const listeners = new Set<() => void>()
const emit = (next: Partial<State>) => { state = { ...state, ...next }; listeners.forEach((l) => l()) }
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
const refresh = () => emit({ videos: readVideos() })
const without = <T,>(o: Record<string, T>, k: string) => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k))

/** The key of a film (its id) or of an episode (its id) */
export const keyOf = (mediaId: string, episodeId?: string | null) => episodeId ?? mediaId

export type VideoMark =
  | { kind: 'kept' } | { kind: 'loading'; percent: number } | { kind: 'waiting'; error: string | null } | null

export function markOf(s: State, key: string): VideoMark {
  const v = s.videos[key]
  if (!v) return null
  if (v.done) return { kind: 'kept' }
  if (s.active?.key === key) return { kind: 'loading', percent: s.active.total ? (s.active.done / s.active.total) * 100 : 0 }
  return { kind: 'waiting', error: s.waiting[key] ?? null }
}

/** Everything kept on this device and what is coming, kept up to date (markOf(state, key) for one) */
export function useOfflineVideoState(): State {
  return useSyncExternalStore(subscribe, () => state, () => state)
}
/** Every video kept (or chosen) on this device */
export function useOfflineVideos(): Record<string, OfflineVideo> {
  return useSyncExternalStore(subscribe, () => state.videos, () => state.videos)
}

export const isOfflineVideoTitle = (mediaId: string) => keptVideoMediaIds().includes(mediaId)
export const offlineVideoMedia = (id: string) => getJson<OfflineMediaItem>(mediaKey(id))
/** A file of this title is on the device, whole */
export const hasOfflineFile = (path: string) => Object.values(readVideos()).some((v) => v.path === path && v.done)

/** Titles with a video on this device (the libraries without a connection) */
export async function offlineVideoTitles(): Promise<OfflineMediaItem[]> {
  const done = new Set(Object.values(readVideos()).filter((v) => v.done).map((v) => v.mediaId))
  const all = await Promise.all([...done].map((id) => offlineVideoMedia(id)))
  return all.filter((m): m is OfflineMediaItem => !!m)
}

/** The device refuses to keep more */
class DeviceFullError extends Error {
  constructor() { super('Plus de place sur cet appareil') }
}

/**
 * Keeps a film / an episode on this device. Refused (with the reason) when the browser cannot
 * play the file as it is: kept, it could not play without the server converting it.
 */
export async function keepVideo(media: OfflineMediaItem, path: string, episode?: Episode | null): Promise<void> {
  if (!offlineVideoSupported()) throw new Error('Cet appareil ne peut pas garder de vidéos (navigateur privé ?)')
  const info = await getPlayInfo(path)
  if (info.mode !== 'direct') throw new Error('Ce fichier se lit converti par le serveur : il ne peut pas être gardé sur cet appareil.')
  const key = keyOf(media.id, episode?.id)
  const label = episode
    ? `S${episode.season ?? 1} · É${episode.episodeNumber}${episode.title ? ` — ${episode.title}` : ''}`
    : null
  writeVideos((v) => {
    v[key] = { mediaId: media.id, episodeId: episode?.id ?? null, path, title: media.title, label, bytes: 0, done: false, at: Date.now() }
  })
  refresh()
  // Kept even when the phone needs room (installed app; asked once)
  void navigator.storage?.persist?.().catch(() => false)
  await putJson(mediaKey(media.id), media)
  tellServiceWorker()
  void syncVideos(key)
}

/** Leaves the device (or stops coming) */
export async function releaseVideo(key: string): Promise<void> {
  const v = readVideos()[key]
  if (!v) return
  aborts.get(key)?.abort()
  writeVideos((all) => { delete all[key] })
  queue.delete(key)
  emit({ videos: readVideos(), waiting: without(state.waiting, key) })
  if (!Object.values(readVideos()).some((o) => o.path === v.path)) await deleteFile(v.path)
  if (!keptVideoMediaIds().includes(v.mediaId)) await deleteKey(mediaKey(v.mediaId))
  tellServiceWorker()
}

async function deleteFile(path: string) {
  try { await (await caches.open(VIDEO_CACHE)).delete(videoKey(path)) } catch { /* no cache */ }
}

/** Signed out: nothing of this account stays on the device */
export async function clearOfflineVideos(): Promise<void> {
  for (const a of aborts.values()) a.abort()
  for (const id of keptVideoMediaIds()) await deleteKey(mediaKey(id))
  clearVideos()
  queue.clear()
  try { await caches.delete(VIDEO_CACHE) } catch { /* no cache */ }
  emit({ videos: {}, active: null, waiting: {} })
  tellServiceWorker()
}

// ─── Downloads: one file at a time ─────────────────────────────────────────
const aborts = new Map<string, AbortController>()
const queue = new Set<string>()
let running: Promise<void> | null = null

/** Downloads what was chosen and is not on the device yet (one key, or all) */
export function syncVideos(key?: string): Promise<void> {
  if (!offlineVideoSupported()) return Promise.resolve()
  const keys = key ? [key] : Object.entries(readVideos()).filter(([, v]) => !v.done).map(([k]) => k)
  for (const k of keys) queue.add(k)
  emit({ waiting: { ...state.waiting, ...Object.fromEntries(keys.map((k) => [k, null])) } })
  running ??= (async () => {
    try {
      while (queue.size) {
        const k = queue.values().next().value as string
        queue.delete(k)
        await download(k)
      }
    } finally { running = null }
  })()
  return running
}

async function download(key: string) {
  const v = readVideos()[key]
  if (!v || v.done) { emit({ waiting: without(state.waiting, key) }); return }
  if (!navigator.onLine) { emit({ waiting: { ...state.waiting, [key]: 'En attente de connexion' } }); return }
  const ctrl = new AbortController()
  aborts.set(key, ctrl)
  try {
    const token = await getStreamToken()
    const res = await fetch(filesService.buildStreamUrl(v.path, token), { signal: ctrl.signal })
    if (!res.ok || !res.body) throw new Error(res.status === 404 ? 'Fichier introuvable sur le serveur' : `Erreur du serveur (${res.status})`)
    const total = Number(res.headers.get('Content-Length')) || 0
    let done = 0
    let last = 0
    emit({ active: { key, done: 0, total } })
    // Written as it comes (never the whole film in memory), the progress counted on the way
    const counted = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        done += chunk.byteLength
        if (done - last > 2 * 1024 * 1024 || done === total) { last = done; emit({ active: { key, done, total } }) }
        out.enqueue(chunk)
      },
    }))
    const headers = { 'Content-Type': res.headers.get('Content-Type') || 'video/mp4', 'Content-Length': String(total || '') }
    try {
      await (await caches.open(VIDEO_CACHE)).put(videoKey(v.path), new Response(counted, { headers }))
    } catch (err) {
      if (ctrl.signal.aborted) throw err
      throw (err as DOMException)?.name === 'QuotaExceededError' ? new DeviceFullError() : err
    }
    if (total && done < total) throw new Error('Téléchargement interrompu')
    // Removed meanwhile: its room given back
    if (!readVideos()[key]) { if (!Object.values(readVideos()).some((o) => o.path === v.path)) await deleteFile(v.path); return }
    writeVideos((all) => { if (all[key]) all[key] = { ...all[key], bytes: done, done: true } })
    emit({ videos: readVideos(), active: null, waiting: without(state.waiting, key) })
  } catch (err) {
    emit({ active: null })
    if (ctrl.signal.aborted) return
    // Half a film is of no use: its room is given back
    await deleteFile(v.path)
    const why = err instanceof DeviceFullError ? err.message
      : err instanceof TypeError ? 'En attente de connexion' : (err as Error).message || 'Erreur'
    emit({ waiting: { ...state.waiting, [key]: why } })
  } finally {
    if (aborts.get(key) === ctrl) aborts.delete(key)
  }
}

/** Files said to be on the device that are no longer there (the system took the room back): to download again */
async function checkKept() {
  const kept = Object.entries(readVideos()).filter(([, v]) => v.done)
  if (!kept.length) return
  let cache: Cache
  try { cache = await caches.open(VIDEO_CACHE) } catch { return }
  const gone: string[] = []
  for (const [key, v] of kept) if (!(await cache.match(videoKey(v.path)))) gone.push(key)
  if (!gone.length) return
  writeVideos((all) => { for (const k of gone) if (all[k]) all[k] = { ...all[k], done: false, bytes: 0 } })
  refresh()
}

/** On start and when the connection comes back: what was left to download */
let started = false
export function startOfflineVideos() {
  if (started || !offlineVideoSupported()) return
  started = true
  window.addEventListener('online', () => { void syncVideos() })
  if (Object.keys(readVideos()).length) void checkKept().then(() => syncVideos())
}

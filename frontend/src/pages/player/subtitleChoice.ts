import type { SubtitleTrack } from '@/services/playbackService'

/**
 * The subtitles chosen in a folder (a film, a season of a series) stay chosen for its other
 * videos: the next episode opens with the same language, or with none. Kept on this device.
 */
export type SubPref = { off: true } | { lang: string | null; label: string }

const KEY = 'nexus-subs:'

export function folderOf(filePath: string): string {
  const i = filePath.lastIndexOf('/')
  return i > 0 ? filePath.slice(0, i) : filePath
}

export function readPref(filePath: string): SubPref | null {
  try {
    const raw = localStorage.getItem(KEY + folderOf(filePath))
    return raw ? (JSON.parse(raw) as SubPref) : null
  } catch { return null }
}

export function savePref(filePath: string, track: SubtitleTrack | null): void {
  const pref: SubPref = track ? { lang: track.lang, label: track.label } : { off: true }
  try { localStorage.setItem(KEY + folderOf(filePath), JSON.stringify(pref)) } catch { /* private mode */ }
}

/** Track to show when the video opens: the folder's choice, else the one the file asks for, else none. */
export function pickTrack(tracks: SubtitleTrack[], pref: SubPref | null): string | null {
  if (pref && 'off' in pref) return null
  if (pref) {
    const same = tracks.find((t) => t.label === pref.label)
      ?? tracks.find((t) => t.lang === pref.lang && !t.forced)
      ?? tracks.find((t) => t.lang === pref.lang)
    if (same) return same.id
  }
  return (tracks.find((t) => t.default && !t.forced) ?? tracks.find((t) => t.default))?.id ?? null
}

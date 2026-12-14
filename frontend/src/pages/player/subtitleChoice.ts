import type { AudioTrack, SubtitleTrack } from '@/services/playbackService'

/**
 * The subtitles chosen in a folder (a film, a season of a series) stay chosen for its other
 * videos: the next episode opens with the same language, or with none. Kept on this device.
 * A film kept with its French and original sound remembers one choice per sound
 * (`variant`: « fr » / « vo »): none in French, French ones with the original sound.
 */
export type SubPref = { off: true } | { lang: string | null; label: string }
export type AudioVariant = 'fr' | 'vo'

const KEY = 'nexus-subs:'
const AUDIO_KEY = 'nexus-audio'

export function folderOf(filePath: string): string {
  const i = filePath.lastIndexOf('/')
  return i > 0 ? filePath.slice(0, i) : filePath
}

const keyOf = (filePath: string, variant?: AudioVariant) => KEY + folderOf(filePath) + (variant ? `|${variant}` : '')

export function readPref(filePath: string, variant?: AudioVariant): SubPref | null {
  try {
    const raw = localStorage.getItem(keyOf(filePath, variant))
    return raw ? (JSON.parse(raw) as SubPref) : null
  } catch { return null }
}

export function savePref(filePath: string, track: SubtitleTrack | null, variant?: AudioVariant): void {
  const pref: SubPref = track ? { lang: track.lang, label: track.label } : { off: true }
  try { localStorage.setItem(keyOf(filePath, variant), JSON.stringify(pref)) } catch { /* private mode */ }
}

/**
 * Track to show when the video opens: the folder's choice, else the one the file asks for, else none.
 * `audioLang`, for a video with several sound tracks, is the language heard: French = only the
 * forced subtitles (signs, lines in another language); another language = French subtitles.
 */
export function pickTrack(tracks: SubtitleTrack[], pref: SubPref | null, audioLang?: string | null): string | null {
  if (pref && 'off' in pref) return null
  if (pref) {
    const same = tracks.find((t) => t.label === pref.label)
      ?? tracks.find((t) => t.lang === pref.lang && !t.forced)
      ?? tracks.find((t) => t.lang === pref.lang)
    if (same) return same.id
  }
  if (audioLang === 'fr') return tracks.find((t) => t.forced && (t.lang === 'fr' || !t.lang))?.id ?? null
  if (audioLang) {
    return (tracks.find((t) => t.default && !t.forced) ?? tracks.find((t) => t.lang === 'fr' && !t.forced)
      ?? tracks.find((t) => t.default))?.id ?? null
  }
  return (tracks.find((t) => t.default && !t.forced) ?? tracks.find((t) => t.default))?.id ?? null
}

/**
 * The subtitles shown changed without the player's menu (`shown`: the tracks now showing). The viewer's
 * choice only in the browser's own player (`nativePlayer`: the iPhone's full screen, its subtitles menu);
 * anywhere else the browser turned a track on by itself (Chromium: the one in the device's language, as
 * the tracks arrive), over the player's. `undefined`: the player's track stays, the others go off.
 */
export function browserPick(shown: string[], mine: string | null, nativePlayer: boolean): string | null | undefined {
  if (!nativePlayer || (mine && shown.includes(mine))) return undefined
  const id = shown[0] ?? null
  return id === mine ? undefined : id
}

/** « fr » for a French sound track, « vo » for any other */
export const variantOf = (track: AudioTrack | undefined): AudioVariant => (track?.lang === 'fr' ? 'fr' : 'vo')

/** The sound last chosen (French or original), for every film: kept on this device */
export function readAudioPref(): AudioVariant | null {
  try {
    const v = localStorage.getItem(AUDIO_KEY)
    return v === 'fr' || v === 'vo' ? v : null
  } catch { return null }
}

export function saveAudioPref(v: AudioVariant): void {
  try { localStorage.setItem(AUDIO_KEY, v) } catch { /* private mode */ }
}

/** Sound track played when the video opens: the one last chosen (French or original), else the file's own. */
export function pickAudio(tracks: AudioTrack[], pref: AudioVariant | null): number {
  const own = tracks.find((t) => t.default)?.index ?? 0
  if (tracks.length < 2 || !pref) return own
  const match = pref === 'fr'
    ? tracks.find((t) => t.lang === 'fr')
    : tracks.find((t) => t.lang && t.lang !== 'fr') ?? tracks.find((t) => t.lang !== 'fr')
  return match?.index ?? own
}

/** « 5.1 », « Stéréo »… under a sound track's name */
export function channelsLabel(n: number | null): string | undefined {
  if (!n) return undefined
  if (n === 1) return 'Mono'
  if (n === 2) return 'Stéréo'
  if (n === 6) return '5.1'
  if (n === 8) return '7.1'
  return `${n} canaux`
}

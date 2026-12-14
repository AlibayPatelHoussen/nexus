import type { MediaVersion } from '@/types'
import type { AudioVariant } from '@/pages/player/subtitleChoice'

/*
 * « Version » of a film with several files: the one chosen on this device for this film, else
 * one with the sound this device listens to (« nexus-audio »: French or original, MULTi has
 * both), the best picture first.
 */

const KEY = (titleId: string) => `nexus-version:${titleId}`

export function readVersionPref(titleId: string): string | null {
  try { return localStorage.getItem(KEY(titleId)) } catch { return null }
}

export function saveVersionPref(titleId: string, versionId: string): void {
  try { localStorage.setItem(KEY(titleId), versionId) } catch { /* private mode: not kept */ }
}

/** The version to play: the one chosen before, else the right sound (French when nothing was said) in the best picture. */
export function pickVersion(versions: MediaVersion[], chosen: string | null, audio: AudioVariant | null): MediaVersion | undefined {
  if (!versions.length) return undefined
  const kept = chosen ? versions.find((v) => v.id === chosen) : undefined
  if (kept) return kept
  const wanted = audio ?? 'fr'
  const hears = (v: MediaVersion) => v.audio === 'multi' || v.audio === wanted
  const pool = versions.some(hears) ? versions.filter(hears) : versions
  // Best picture first; same picture: both languages, then the order of the list (the title first)
  return [...pool].sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || Number(b.audio === 'multi') - Number(a.audio === 'multi'))[0]
}

/** « 2 h 32 min · 4,2 Go » under a version's name */
export function versionDetails(v: MediaVersion, duration: (s: number) => string, bytes: (n: number) => string): string | undefined {
  return [v.duration ? duration(v.duration) : null, v.fileSize ? bytes(v.fileSize) : null].filter(Boolean).join(' · ') || undefined
}

/*
 * Series / animes: the VF and the VOSTFR of an episode are its versions. The language is chosen
 * per series (« nexus-version-lang:<id> »), so the next episode plays in the same one.
 */

const LANG_KEY = (seriesId: string) => `nexus-version-lang:${seriesId}`

/** What a version is called in the series' choice: its language (« VF »), else its label */
export const versionLang = (v: Pick<MediaVersion, 'languages' | 'label'>): string => v.languages ?? v.label

export function readSeriesLang(seriesId: string): string | null {
  try { return localStorage.getItem(LANG_KEY(seriesId)) } catch { return null }
}

export function saveSeriesLang(seriesId: string, lang: string): void {
  try { localStorage.setItem(LANG_KEY(seriesId), lang) } catch { /* private mode: not kept */ }
}

/** An episode's version: the series' language, else the sound this device listens to. */
export function pickEpisodeVersion(versions: MediaVersion[], lang: string | null, audio: AudioVariant | null): MediaVersion | undefined {
  if (!versions.length) return undefined
  return (lang ? versions.find((v) => versionLang(v) === lang) : undefined) ?? pickVersion(versions, null, audio)
}

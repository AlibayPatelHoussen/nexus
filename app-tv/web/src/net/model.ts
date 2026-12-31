/* What Nexus says (app-tv/API.md): texts ready to be written, pictures ready to be shown. */

export interface Card {
  id: string
  /** What a press opens */
  act: 'title' | 'play' | 'channel' | 'list'
  type?: string
  title: string
  sub?: string | null
  facts?: string | null
  rating?: string | null
  overview?: string | null
  /** The whole synopsis */
  full?: string | null
  poster?: string | null
  wide?: string | null
  back?: string | null
  logo?: string | null
  still?: string | null
  progress?: number | null
  episodeId?: string | null
  favorite?: boolean
  /** Of a channel */
  status?: 'online' | 'offline' | 'unknown'
  /** Of an episode */
  line?: string | null
  watched?: boolean
  /** « Tout voir » */
  more?: string | null
}

export interface Shelf { id: string; title: string; style: string; items: Card[]; flag?: string | null; more?: string | null }

/** With « Tout voir » at its end, when there is more */
export const withMore = (shelf: Shelf): Shelf =>
  shelf.more ? { ...shelf, more: null, items: shelf.items.concat({ id: 'more', act: 'list', title: 'Tout voir', more: shelf.more }) } : shelf

/** A line of a panel. `on`: absent when nothing is chosen there (« Pays ») */
export interface Option { id: string; label: string; note?: string | null; on?: boolean | null; flag?: string | null; more?: string | null }
export interface Section { title: string; items?: Option[]; /** Something to read, instead of lines */ text?: string | null }

export interface Filter { id: string; label: string; options: Option[] }
export interface PageOf { title: string; hero?: Card[]; shelves: Shelf[]; filters?: Filter[]; empty?: { title: string; message: string } | null }
export interface ListOf { title: string; sub?: string | null; style: string; items: Card[]; total: number; next?: number | null }
export interface Found { shelves: Shelf[]; empty?: string | null }

export interface Tab { id: string; label: string }
export interface Season { tabs: Tab[]; tab?: string | null; episodes: Card[] }
export interface TitleOf extends Season {
  card: Card
  favorite: boolean
  play?: { label: string; episodeId?: string | null } | null
  restart: boolean
  versions?: { label: string; title: string; options: Option[]; hint?: string | null } | null
  /** The episode to look at first */
  focus?: string | null
  shelves: Shelf[]
}

export const episodesShelf = (episodes: Card[]): Shelf => ({ id: 'episodes', title: '', style: 'episode', items: episodes })

// ── Signing in, the app itself ──────────────────────────

export interface NewCode { code: string; deviceCode: string; expiresIn: number; interval: number; page?: string | null; /** PNG, in base64 */ qr?: string | null }
export interface Poll { status: 'waiting' | 'ok' | 'refused' | 'expired'; accessToken?: string; refreshToken?: string }
export interface User { name: string; initial: string }
export interface MenuItem { id: string; label: string }
export interface Started { user: User; menu: MenuItem[]; home: string; /** In the search field while nothing is typed: what this account finds */ search: string; update: boolean }

/** What a television plays (the words of API.md) */
export interface Caps { containers: string[]; video: string[]; audio: string[]; height: number; tsHevc: boolean; tracks: boolean }

// ── The player ──────────────────────────────────────────

export interface PlayAsk {
  id: string
  episodeId?: string | null
  restart?: boolean
  position?: number
  choose?: string
  version?: string | null
  key?: string
  failed?: string[]
  why?: string
}

/** The sound to turn on in a file: the one of number `index` among its `count`, else the first in one of `langs` */
export interface Sound { index: number; langs: string[]; count: number }
export interface Previews { ready: boolean; interval: number; count: number; width: number; height: number; url: string }

export interface Playing {
  key: string
  /** Only the subtitles changed: the video goes on */
  same?: boolean
  mode: 'direct' | 'remux' | 'transcode'
  url?: string | null
  format: string
  position: number
  offset: number
  duration?: number | null
  conversion?: string | null
  status?: string | null
  over?: string | null
  title: string
  audio?: Sound | null
  version?: string | null
  panel: Section[]
  hint?: string | null
  cues?: string | null
  previews?: Previews | null
  previewsUrl: string
  next?: { episodeId: string; label: string } | null
  save: { id: string; episodeId?: string | null }
  art: { back?: string | null; logo?: string | null }
}

export interface Conversion { ready: boolean; done: boolean; failed?: string | null; percent?: number | null }

/** From, to (seconds of the film), what is said */
export type Cue = [from: number, to: number, text: string]

/** Seconds since 1970 */
export interface Programme { title: string; start: number; end: number }
export interface Live {
  id: string
  title: string
  logo?: string | null
  favorite: boolean
  sub?: string | null
  tried: string[]
  converted: boolean
  url: string
  now?: Programme | null
  next?: Programme | null
  row?: { title: string; items: Card[] } | null
}

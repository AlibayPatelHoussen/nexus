import { kept } from '../net/kept'
import type { Caps } from '../net/model'
import { television } from '../television'

/*
 * What this very television plays, in the words of app-tv/API.md: Nexus sends the files as they are when it can.
 *
 * An LG and a Samsung read far more in a page than what they say when asked (films in MKV, Dolby sound): that is known
 * by their year, with what the client of Jellyfin has learnt on them. A sound that some of them would leave out without
 * any error (DTS, TrueHD, FLAC) is not said here: Nexus makes it again, it costs it little.
 */

const video = document.createElement('video')
const can = (type: string) => !!video.canPlayType && video.canPlayType(type).replace('no', '') !== ''
const source = (type: string) => !!window.MediaSource && MediaSource.isTypeSupported(type)

/** The largest picture. Those that know the question also say no to a size that does not exist. */
function height(): number {
  const says = (w: number, h: number) => source(`video/mp4; codecs="hev1.1.6.L153.B0"; width=${w}; height=${h}`)
  if (!window.MediaSource) return 1080
  return says(99_999, 99_999) || says(3840, 2160) ? 2160 : 1080
}

export function capsOf(): Caps {
  const { lg, samsung, year } = television
  const own = lg || samsung
  const pictures: [word: string, plays: boolean][] = [
    ['hevc', own || can('video/mp4; codecs="hvc1.1.6.L120.90"')],
    ['hevc10', own || can('video/mp4; codecs="hvc1.2.4.L120.90"')],
    ['mpeg2', own], ['mpeg4', own],
    ['vp8', can('video/webm; codecs="vp8"')],
    ['vp9', can('video/webm; codecs="vp9"')],
    ['vp910', can('video/webm; codecs="vp09.02.51.10"')],
    ['av1', (own && year >= 2020) || can('video/mp4; codecs="av01.0.08M.08"')],
    ['av110', (own && year >= 2020) || can('video/mp4; codecs="av01.0.08M.10"')],
  ]
  const sounds: [word: string, plays: boolean][] = [
    ['ac3', own || can('audio/mp4; codecs="ac-3"')],
    ['eac3', own || can('audio/mp4; codecs="ec-3"')],
    ['mp2', own],
    // (in MP4 too: those of before only read it in a WebM)
    ['opus', lg ? year >= 2018 : samsung ? year >= 2021 : can('audio/webm; codecs="opus"')],
    ['vorbis', !own && can('audio/webm; codecs="vorbis"')],
    ['flac', !own && can('audio/flac')],
  ]
  const words = (list: [string, boolean][]) => list.filter(([, plays]) => plays).map(([word]) => word)
  return {
    containers: ['mp4'].concat(own ? ['mkv', 'ts', 'avi'] : [], can('video/webm') ? ['webm'] : []),
    video: ['h264'].concat(words(pictures)),
    audio: ['aac', 'aac6', 'mp3'].concat(words(sounds)),
    height: height(),
    tsHevc: own,
    // (the other years show the tracks of a file, and go on with the first one)
    tracks: !kept.oneSound && 'audioTracks' in video && (lg ? year >= 2018 : !samsung || (year >= 2020 && year <= 2023)),
  }
}

import { subtitleVtt } from '../subtitles'

/*
 * Subtitles for a television: a list of moments, each with the text to show, made from the WebVTT the web's
 * player reads. The apps draw the text themselves: the same look on every television, a track that takes a while to
 * come out of a big file does not hold the film back, and a converted stream needs no shifted file.
 */

/** From, to (seconds of the film), text (lines separated by « \n ») — sorted, never overlapping */
export type Cue = [number, number, string]

const TIMES = /^((?:\d+:)?\d{2}:\d{2}\.\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}\.\d{3})/
const seconds = (stamp: string) => stamp.split(':').reduce((t, part) => t * 60 + Number(part), 0)
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', apos: '\'', lrm: '', rlm: '' }

/** A cue's text without tags (`<i>`, `<c.yellow>`, `{\an8}`) nor entities */
function plain(text: string): string {
  return text
    .replace(/<[^>\n]*>/g, '')
    .replace(/\{\\[^}\n]*\}/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
      const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : e[0] === '#' ? Number(e.slice(1)) : NaN
      if (code > 0 && code <= 0x10ffff) return String.fromCodePoint(code)
      return ENTITIES[e.toLowerCase()] ?? all
    })
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
}

/** Lines shown together at most (signs of an anime drawn over a dialogue) */
const MOST_LINES = 4

/** Cues that overlap become moments of their own: at any time, there is one text to show. */
export function flatten(cues: Cue[]): Cue[] {
  const sorted = [...cues].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const times = [...new Set(sorted.flatMap((c) => [c[0], c[1]]))].sort((a, b) => a - b)
  const out: Cue[] = []
  let next = 0
  let active: Cue[] = []
  for (let i = 0; i + 1 < times.length; i++) {
    const from = times[i], to = times[i + 1]
    active = active.filter((c) => c[1] > from)
    while (next < sorted.length && sorted[next][0] <= from) { if (sorted[next][1] > from) active.push(sorted[next]); next++ }
    if (!active.length) continue
    const text = [...new Set(active.map((c) => c[2]))].join('\n').split('\n').slice(-MOST_LINES).join('\n')
    const last = out[out.length - 1]
    if (last && last[2] === text && last[1] >= from) last[1] = to
    else out.push([from, to, text])
  }
  return out
}

/** The cues of a WebVTT text. */
export function cuesOf(vtt: string): Cue[] {
  const out: Cue[] = []
  for (const block of vtt.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n')
    const at = lines.findIndex((l) => TIMES.test(l))
    if (at < 0) continue
    const [, a, b] = TIMES.exec(lines[at])!
    const text = plain(lines.slice(at + 1).join('\n'))
    const from = seconds(a), to = seconds(b)
    if (text && to > from) out.push([from, to, text])
  }
  return flatten(out)
}

/** A subtitle track of a video, ready to be shown (null: no such track). */
export async function trackCues(video: string, track: string): Promise<Cue[] | null> {
  const vtt = await subtitleVtt(video, track)
  return vtt == null ? null : cuesOf(vtt)
}

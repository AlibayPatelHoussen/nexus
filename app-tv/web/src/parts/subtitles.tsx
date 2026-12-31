import type { Cue } from '../net/model'
import './subtitles.css'

/** What is said at a moment of the film: the last text begun, if it is not over */
export function cueAt(cues: Cue[], seconds: number): Cue | null {
  let [low, high] = [0, cues.length]
  while (low < high) {
    const middle = (low + high) >> 1
    if (cues[middle][0] <= seconds) low = middle + 1
    else high = middle
  }
  const cue = cues[low - 1]
  return cue && seconds < cue[1] ? cue : null
}

export class Subtitles {
  private cues: Cue[] = []
  private now: Cue | null = null

  show(cues: Cue[], seconds: number) {
    this.cues = cues
    this.now = cueAt(cues, seconds)
  }

  /** True: another text */
  at(seconds: number): boolean {
    const { now } = this
    if (now && seconds >= now[0] && seconds < now[1]) return false
    this.now = cueAt(this.cues, seconds)
    return this.now !== now
  }

  /** `up`: over the controls; `beside`: next to the panel */
  draw(up: boolean, beside: boolean) {
    return (
      <div class={`subtitles${up ? ' up' : ''}${beside ? ' beside' : ''}`}>
        {this.now && this.now[2].split('\n').map((line) => <div><span>{line}</span></div>)}
      </div>
    )
  }
}

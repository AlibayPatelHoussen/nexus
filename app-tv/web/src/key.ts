/** What the remote control asks */
export type Key =
  | 'Up' | 'Down' | 'Left' | 'Right' | 'Ok' | 'Back' | 'Toggle' | 'Play' | 'Pause' | 'Stop' | 'Rewind' | 'Forward' | 'Previous' | 'Next'
  | 'ChannelUp' | 'ChannelDown' | 'Panel' | 'Info' | 'Menu' | 'Erase'

/** By their number: the televisions of before 2018 give no name to a key */
const KEYS: Record<number, Key> = {
  37: 'Left', 38: 'Up', 39: 'Right', 40: 'Down', 13: 'Ok', 27: 'Back', 8: 'Erase', 33: 'ChannelUp', 34: 'ChannelDown',
  415: 'Play', 19: 'Pause', 413: 'Stop', 412: 'Rewind', 417: 'Forward', 457: 'Info',
  // LG
  461: 'Back',
  // Samsung
  10009: 'Back', 10252: 'Toggle', 10232: 'Previous', 10233: 'Next', 427: 'ChannelUp', 428: 'ChannelDown', 10221: 'Panel', 10135: 'Menu', 18: 'Menu',
  // A keyboard plugged into the television
  179: 'Toggle', 178: 'Stop', 177: 'Previous', 176: 'Next', 93: 'Menu',
}

export const keyOf = (code: number): Key | null => KEYS[code] || null

/** The letter or the figure of a keyboard's key (the figures of the remote control too) */
export function letterOf(code: number): string {
  if (code >= 96 && code <= 105) code -= 48
  return code === 32 || (code >= 48 && code <= 57) || (code >= 65 && code <= 90) ? String.fromCharCode(code).toLowerCase() : ''
}

/** Milliseconds between two moves of a held key: a pace one can follow */
const PACE = 95
/** Without news of a key for this long, it was let go (some remote controls do not say so) */
const LET_GO = 900

/** Counts how long a key is held; null: this time is for nothing */
export class Held {
  private code = 0
  private times = 0
  private last = 0
  private seen = 0

  down(code: number, key: Key, now: number): number | null {
    const again = code === this.code && now - this.seen < LET_GO
    this.seen = now
    if (again) {
      if (now - this.last < PACE || key === 'Ok' || key === 'Back' || key === 'Toggle' || key === 'Play' || key === 'Pause' || key === 'Menu') return null
      this.times++
    } else {
      this.code = code
      this.times = 0
    }
    this.last = now
    return this.times
  }

  up() { this.code = 0 }
}

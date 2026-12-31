import type { Key } from '../key'
import { Icon } from '../ui/draw'
import { aim } from '../ui/pointer'
import { widthOf } from '../ui/ruler'
import { at } from '../ui/stage'
import './keyboard.css'

const KEYS = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('')
/** The wide ones share the width of the grid */
const LOW = ['espace', 'effacer']
const N = KEYS.length
const LINES = Math.ceil(N / 6)
const WIDE = (600 - 14 * LOW.length) / LOW.length
const lowAt = (i: number) => i * (WIDE + 14)

/** A field and its keys, six in a row, then the wide ones */
export class Keyboard {
  text = ''
  private index = 0

  constructor(private hint: string, private typed: () => void) {}

  get spoken() { return `${this.text}, ${this.index < N ? KEYS[this.index] : LOW[this.index - N]}` }

  press(key: Key): boolean {
    const { index } = this
    const low = index >= N
    const column = index % 6
    switch (key) {
      case 'Left': if (low ? index === N : !column) return false; this.index--; break
      case 'Right': if (low ? index === N + LOW.length - 1 : column === 5) return false; this.index++; break
      case 'Up':
        if (low) this.index = (LINES - 1) * 6 + Math.floor(lowAt(index - N) / 100)
        else if (index >= 6) this.index -= 6
        else return false
        break
      case 'Down':
        if (low) return false
        if (index + 6 < N) this.index += 6
        else for (let i = 0; i < LOW.length; i++) if (lowAt(i) <= column * 100 + 43) this.index = N + i
        break
      case 'Ok': this.strike(index); break
      case 'Erase': this.erase(); break
      default: return false
    }
    return true
  }

  /** From a keyboard plugged into the television, or the figures of the remote control */
  type(letter: string) { this.change(this.text + letter) }

  private strike(i: number) {
    if (i < N) this.type(KEYS[i])
    else if (LOW[i - N] === 'effacer') this.erase()
    else if (this.text && this.text.slice(-1) !== ' ') this.type(' ')
  }

  private erase() { this.change(this.text.slice(0, -1)) }

  private change(to: string) {
    this.text = to
    this.typed()
  }

  draw(focused: boolean, x: number, y: number, into: () => void) {
    // (the end of a long text is what one is writing)
    let end = this.text
    while (widthOf(end, 32, 600) > 460) end = end.slice(1)
    const key = (label: string, i: number, wide: boolean) => (
      <div key={label} class={`key${wide ? ' wide' : ''}${focused && i === this.index ? ' lit' : ''}`}
        style={wide ? at(lowAt(i - N), 120 + LINES * 94, WIDE) : at((i % 6) * 100, 120 + Math.floor(i / 6) * 94, 86)} {...aim(() => { into(); this.index = i })}>
        {label}
      </div>
    )
    return (
      <div class="keyboard" style={at(x, y)}>
        <div class="field">
          <Icon of="Search" size={31} width={2.3} />
          {end ? <span class="typed">{end.replace(/ /g, '\u00a0')}</span> : <i class="caret" />}
          {end ? <i class="caret" /> : <span class="line">{this.hint}</span>}
        </div>
        {KEYS.map((letter, i) => key(letter, i, false))}
        {LOW.map((name, i) => key(name, N + i, true))}
      </div>
    )
  }
}

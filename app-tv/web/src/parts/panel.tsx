import type { Key } from '../key'
import type { Option, Section } from '../net/model'
import { Icon } from '../ui/draw'
import { aim, onPress } from '../ui/pointer'
import { linesOf } from '../ui/ruler'
import { moved, rem } from '../ui/stage'
import { within } from './shelves'
import './panel.css'

/** What it holds, each at its place: drawn when it is in sight */
interface Line { y: number; h: number; title?: string; text?: string; hint?: string; option?: Option; number?: number }

/** Choices, or something to read, at the right of the screen */
export class Panel {
  opened = false
  private sections: Section[] = []
  private options: Option[] = []
  private lines: Line[] = []
  private hint = ''
  private index = 0
  /** How far it is scrolled, and all it holds */
  private offset = 0
  private all = 0

  constructor(private chosen: (option: Option) => void, private closed: () => void = () => {}) {}

  get spoken() {
    const on = this.options[this.index]
    return on ? `${on.label} ${on.note ?? ''}` : this.sections.map((one) => `${one.title}. ${one.text ?? ''}`).join(' ')
  }

  show(list: Section[], hint?: string | null) {
    this.sections = list
    this.hint = hint ?? ''
    this.options = []
    for (const { items } of list) if (items) this.options = this.options.concat(items)
    this.index = Math.max(0, this.options.map((one) => !!one.on).indexOf(true))
    this.lay()
    this.offset = 0
    this.reach()
    this.opened = true
  }

  close() { this.opened = false }

  /** Back, or a key that closes it */
  leave() {
    this.close()
    this.closed()
  }

  press(key: Key): boolean {
    const { options, index } = this
    switch (key) {
      case 'Up': case 'Down': {
        const way = key === 'Up' ? -1 : 1
        if (options.length) {
          if (!options[index + way]) return false
          this.index += way
          this.reach()
        } else this.offset = within(this.offset + way * 240, 0, this.all - this.sight)
        break
      }
      case 'Ok': if (options.length) this.chosen(options[index]); else this.leave(); break
      case 'Left': case 'Menu': case 'Panel': this.leave(); break
      default: return false
    }
    return true
  }

  private get sight() { return Math.min(this.all, 880) }

  private lay() {
    const lines: Line[] = []
    let y = 0
    let number = 0
    this.sections.forEach((section, i) => {
      if (i) {
        lines.push({ y: y + 26, h: 1 })
        y += 53
      }
      lines.push({ y, h: 40, title: section.title })
      y += 54
      if (section.text) {
        const h = linesOf(section.text, 524, 27, 400) * 39
        lines.push({ y, h, text: section.text })
        y += h + 12
      }
      for (const option of section.items ?? []) {
        lines.push({ y, h: 72, option, number: number++ })
        y += 72
      }
    })
    if (this.hint) {
      const h = Math.min(3, linesOf(this.hint, 524, 24, 400)) * 34
      lines.push({ y: y + 30, h, hint: this.hint })
      y += 30 + h
    }
    this.lines = lines
    this.all = y
  }

  /** The line looked at in sight, with the title above the first one */
  private reach() {
    const line = this.lines.filter((one) => one.number === this.index)[0]
    if (line) this.offset = within(Math.min(Math.max(this.offset, line.y + 72 + 90 - this.sight), line.y - 120), 0, this.all - this.sight)
  }

  draw() {
    const { opened, offset, sight } = this
    if (!this.lines.length) return null
    return [
      <div class={opened ? 'panel-veil on' : 'panel-veil'} {...onPress(() => this.leave())} />,
      <div class={opened ? 'panel on' : 'panel'} style={{ top: rem(540 - sight / 2 - 42), height: rem(sight + 84) }}>
        <div class="panel-sight" style={{ height: rem(sight + 40) }}>
          <div class="panel-in" style={moved(0, -offset)}>
            {this.lines.map((line, i) => line.y + line.h > offset - 400 && line.y < offset + sight + 400 && this.one(line, i))}
          </div>
        </div>
      </div>,
    ]
  }

  private one({ y, title, text, hint, option, number }: Line, key: number) {
    const top = rem(y)
    if (title) return <div key={key} class="panel-title line" style={{ top }}>{title}</div>
    if (text) return <div key={key} class="panel-text" style={{ top }}>{text}</div>
    if (hint) return <div key={key} class="panel-hint lines" style={{ top }}>{hint}</div>
    if (!option) return <div key={key} class="panel-rule" style={{ top }} />
    return (
      <div key={key} class={`choice${number === this.index ? ' lit' : ''}${option.on ? ' on' : ''}`} style={{ top }} {...aim(() => { this.index = number! })}>
        {option.flag ? <img src={option.flag} alt="" /> : option.on != null && <i>{option.on && <Icon of="Check" size={28} width={3} />}</i>}
        <span class="line">{option.label}</span>
        {option.note && <em>{option.note}</em>}
      </div>
    )
  }
}

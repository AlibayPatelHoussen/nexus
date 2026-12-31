import type { Key } from '../key'
import { rem } from '../ui/stage'
import { Buttons } from './buttons'
import './notice.css'

/** Something to say instead of the page, and what can be done */
export class Notice {
  title = ''
  private message = ''
  private buttons: Buttons

  constructor(chosen: (id: string) => void, private middle = 1010) { this.buttons = new Buttons(chosen, 24) }

  get shown() { return !!this.title }
  get spoken() { return `${this.title}. ${this.message} ${this.buttons.spoken}` }

  show(title: string, message = '', button = '', other = '') {
    this.title = title
    this.message = message
    this.buttons.show([{ id: 'ok', label: button }, { id: 'other', label: other }].filter((one) => one.label))
  }

  hide() { this.title = '' }
  press(key: Key) { return this.buttons.press(key) }

  draw(focused: boolean) {
    return this.shown && (
      <div class="notice" style={{ left: rem(this.middle - 500) }}>
        <h1 class="lines">{this.title}</h1>
        {this.message && <p class="lines">{this.message}</p>}
        {this.buttons.draw(focused, () => {}, false)}
      </div>
    )
  }
}

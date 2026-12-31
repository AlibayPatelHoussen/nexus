import type { App } from '../app'
import type { Job } from '../job'
import type { Key } from '../key'
import type { Found } from '../net/model'
import { CHANNEL, POSTER } from '../parts/cards'
import { Keyboard } from '../parts/keyboard'
import { Shelves } from '../parts/shelves'
import { Screen } from '../screen'
import './search.css'

export class Search extends Screen {
  private keyboard = new Keyboard('Film, série, chaîne…', () => this.typed())
  private shelves = new Shelves((shelf, card) => this.app.open(card, shelf.id), 60, 1130, {
    poster: { ...POSTER, w: 230, h: 345, space: 32, title: -4, row: 464 }, channel: { ...CHANNEL, space: 32, title: 8 },
  })
  /** Something was found */
  private found = false
  private word = ''
  /** On what was found */
  private right = false
  private asked?: Job

  constructor(app: App) { super(app) }

  get spoken() { return this.word || (this.right ? this.shelves.spoken : this.keyboard.spoken) }

  private typed() {
    const text = this.keyboard.text.trim()
    this.asked?.cancel()
    if (!text) {
      this.found = false
      this.word = ''
      return
    }
    this.asked = this.scope.run(async (job) => {
      await job.wait(400)
      const { data, error } = await job.of(this.api.get<Found>(`/api/tv/search?q=${encodeURIComponent(text)}`))
      this.word = data ? data.empty ?? '' : error
      this.found = !this.word
      if (!data || !this.found) return
      this.shelves.show(data.shelves)
      if (!this.right) this.shelves.at()
    })
  }

  press(key: Key): boolean {
    if (this.right ? this.shelves.press(key) : this.keyboard.press(key)) return true
    if (key === 'Right' && !this.right && this.found && !this.shelves.empty) this.right = true
    else if (key === 'Left' && this.right) this.right = false
    else return key === 'Right'
    return true
  }

  back() {
    const was = this.right
    this.right = false
    return was
  }

  type(letter: string) {
    this.right = false
    this.keyboard.type(letter)
    return true
  }

  draw(here: boolean) {
    return [
      this.keyboard.draw(here && !this.right, 184, 92, () => { this.right = false }),
      // (the list starts before the first card: room for its ring and its shadow)
      this.found && this.shelves.draw(here && this.right, 114, () => { this.right = true }, 790),
      <div class="search-word lines">{this.word}</div>,
    ]
  }
}

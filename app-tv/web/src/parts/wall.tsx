import type { Key } from '../key'
import type { Card } from '../net/model'
import { moved, rem } from '../ui/stage'
import { CardView, lookOf, POSTER, roomOf } from './cards'
import { within } from './shelves'

/** A long list in columns: the line looked at comes to the top, the last ones fill the screen */
export class Wall {
  cards: Card[] | null = null
  private look = POSTER
  /** Columns, the space between two, between two lines, whole lines on the screen */
  private columns = 6
  private aside = 30
  private below = 15
  private see = 1
  private index = 0
  /** The line at the top; `far`: it moved further than what was drawn around it */
  private first = 0
  private far = false

  constructor(private chosen: (card: Card) => void) {}

  get card(): Card | undefined { return this.cards?.[this.index] }
  get spoken() { return [this.card?.title, this.card?.sub].filter(Boolean).join(', ') }
  /** Lines left under the one looked at */
  get left() { return this.lastRow - Math.floor(this.index / this.columns) }

  private get last() { return (this.cards?.length ?? 0) - 1 }
  private get lastRow() { return Math.floor(Math.max(0, this.last) / this.columns) }
  private get step() { return roomOf(this.look) + this.below }

  show(list: Card[], style: string, top: number) {
    this.look = lookOf(style)
    ;[this.columns, this.aside, this.below] = style === 'video' ? [4, 40, 10] : style === 'channel' ? [5, 24, 10] : [6, 30, 15]
    this.see = Math.max(1, Math.floor((1080 - top) / this.step))
    this.cards = list
  }

  add(list: Card[]) { this.cards = (this.cards || []).concat(list) }

  press(key: Key): boolean {
    const { index, columns, last } = this
    if (last < 0) return false
    const column = index % columns
    let to: number
    switch (key) {
      case 'Left': if (!column) return false; to = index - 1; break
      case 'Right': if (column >= columns - 1 || index >= last) return false; to = index + 1; break
      case 'Up': if (index < columns) return false; to = index - columns; break
      case 'Down': if (!this.left) return false; to = index + columns; break
      case 'Rewind': case 'ChannelUp': to = index - columns * this.see; if (to < 0) to = column; break
      case 'Forward': case 'ChannelDown': to = index + columns * this.see; break
      case 'Ok': if (this.card) this.chosen(this.card); return true
      default: return false
    }
    this.index = Math.min(to, last)
    const first = within(Math.floor(this.index / columns), 0, this.lastRow - this.see + 1)
    this.far = Math.abs(first - this.first) > 1
    this.first = first
    return true
  }

  draw(focused: boolean, x: number, y: number) {
    const { cards, look, columns, step, first } = this
    if (!cards) return null
    const from = Math.max(0, first - 2) * columns
    return (
      <div class="wall" style={{ left: rem(x - 60), top: rem(y) }}>
        <div class={this.far ? 'wall-in far' : 'wall-in'} style={moved(60, -first * step)}>
          {cards.slice(from, (first + this.see + 2) * columns).map((card, n) => {
            const i = from + n
            return (
              <CardView key={`${i} ${card.id}`} card={card} look={look} lit={focused && i === this.index}
                x={i % columns * (look.w + this.aside)} y={Math.floor(i / columns) * step} pointed={() => { this.index = i }} />
            )
          })}
        </div>
      </div>
    )
  }
}

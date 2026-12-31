import type { Key } from '../key'
import { withMore, type Card, type Shelf } from '../net/model'
import { moved, rem } from '../ui/stage'
import { CardView, lookOf, roomOf, ShelfTitle, type Look } from './cards'
import './shelves.css'

/** Where the viewer is in a row: the card looked at, the first in sight; `far`: it went further than what was drawn around it */
interface Place { column: number; first: number; far: boolean }

/** A card this near the edge of the screen is not in sight */
const EDGE = 24
/** Cards drawn on each side of those in sight: a held key does not go past them while the row glides */
const ASIDE = 3

/**
 * Rows of cards. The row looked at stands at the top, those above it are gone; the focus goes along its row, which
 * moves only when it has to. Every row keeps its place.
 */
export class Shelves {
  /** Null: nothing came yet */
  rows: Shelf[] | null = null
  row = 0
  /** The row at the top: the pointer looks at others without moving them */
  private top = 0
  private places: Record<string, Place> = {}
  /** The pointer went to another card */
  looked = () => {}

  constructor(private chosen: (shelf: Shelf, card: Card) => void, private left = 184, private wide = 1920, private looks: Record<string, Look> = {}) {}

  get shelf(): Shelf | undefined { return this.rows?.[this.row] }
  get card(): Card | undefined { return this.shelf && this.shelf.items[this.place(this.shelf).column] }
  get empty() { return !this.rows?.length }
  get spoken() {
    const card = this.card
    return [this.shelf?.title, card?.title, card?.line ?? card?.sub].filter(Boolean).join(', ')
  }

  private place(shelf: Shelf) { return this.places[shelf.id] ||= { column: 0, first: 0, far: false } }
  private look(shelf: Shelf) { return this.looks[shelf.style] || lookOf(shelf.style) }

  /** The page read again: the focus stays on its card, in every row */
  show(list: Shelf[]) {
    const [was, on] = [this.rows || [], this.shelf?.id]
    const rows = list.map(withMore)
    for (const now of rows) {
      const place = this.places[now.id]
      if (!place) continue
      const card = was.filter((one) => one.id === now.id)[0]?.items[place.column]?.id
      const same = indexOf(now.items, card)
      this.aim(now, same < 0 ? place.column : same)
    }
    const same = indexOf(rows, on)
    this.row = same < 0 ? Math.min(this.row, Math.max(0, rows.length - 1)) : same
    this.top = this.row
    this.rows = rows
  }

  /** Looks at one card of the first row */
  at(id?: string | null) {
    const shelf = this.rows?.[0]
    if (!shelf) return
    this.row = this.top = 0
    this.aim(shelf, Math.max(0, indexOf(shelf.items, id)))
  }

  private aim(shelf: Shelf, column: number) {
    const { w, space } = this.look(shelf)
    const see = Math.max(1, Math.floor((this.wide - this.left - EDGE + space) / (w + space)))
    const place = this.place(shelf)
    const was = place.first
    place.column = within(column, 0, shelf.items.length - 1)
    place.first = within(within(was, place.column - see + 1, place.column), 0, shelf.items.length - see)
    place.far = Math.abs(place.first - was) > ASIDE
  }

  press(key: Key): boolean {
    const shelf = this.shelf
    if (!shelf) return false
    const { column } = this.place(shelf)
    switch (key) {
      case 'Left': if (column <= 0) return false; this.aim(shelf, column - 1); break
      case 'Right': if (column >= shelf.items.length - 1) return false; this.aim(shelf, column + 1); break
      case 'Up': if (this.row <= 0) return false; this.row--; break
      case 'Down': if (this.row >= this.rows!.length - 1) return false; this.row++; break
      case 'Ok': if (this.card) this.chosen(shelf, this.card); return true
      default: return false
    }
    this.top = this.row
    return true
  }

  /** `into`: the pointer comes on one of them */
  draw(focused: boolean, y: number, into: () => void = () => {}, x = 0) {
    const rows = this.rows
    if (!rows) return null
    const tops = [0]
    for (const shelf of rows) tops.push(tops[tops.length - 1] + this.look(shelf).row)
    const up = tops[this.top]
    return (
      <div class="shelves" style={{ left: rem(x), top: rem(y), width: rem(this.wide) }}>
        <div class="shelves-in" style={moved(0, -up)}>
          {rows.map((shelf, i) => i >= this.top - 1 && tops[i] < up + 1080 - y + this.look(shelf).row
            && this.oneRow(shelf, i, focused && i === this.row, tops[i], into))}
        </div>
      </div>
    )
  }

  private oneRow(shelf: Shelf, i: number, focused: boolean, top: number, into: () => void) {
    const look = this.look(shelf)
    const step = look.w + look.space
    const place = this.place(shelf)
    const from = Math.max(0, place.first - 1 - ASIDE)
    const to = place.first + Math.ceil((this.wide - this.left) / step) + ASIDE
    return (
      <div key={shelf.id} class={i < this.top ? 'row gone' : 'row'} style={{ top: rem(top) }}>
        {shelf.title && <ShelfTitle shelf={shelf} x={this.left} />}
        <div class={place.far ? 'row-cards far' : 'row-cards'} style={{ top: rem(shelf.title ? 40 + look.title : 0), height: rem(roomOf(look)), ...moved(-place.first * step, 0) }}>
          {shelf.items.slice(from, to).map((card, n) => {
            const column = from + n
            return (
              <CardView key={`${column} ${card.id}`} card={card} look={look} lit={focused && column === place.column} x={this.left + column * step} y={0}
                pointed={() => {
                  into()
                  this.row = i
                  place.column = column
                  this.looked()
                }} />
            )
          })}
        </div>
      </div>
    )
  }
}

export const within = (n: number, least: number, most: number) => Math.max(least, Math.min(n, Math.max(least, most)))
export const indexOf = (list: { id: string }[], id?: string | null) => {
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return i
  return -1
}

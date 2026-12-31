import type { Job, Scope } from '../job'
import type { Key } from '../key'
import type { Tab } from '../net/model'
import { aim } from '../ui/pointer'
import { widthOf } from '../ui/ruler'
import { moved, rem } from '../ui/stage'
import { indexOf } from './shelves'
import './tabs.css'

/** The seasons: the one looked at for a moment is opened */
export class Tabs {
  items: Tab[] = []
  private current = ''
  private index = 0
  private slide = 0
  private soon?: Job

  constructor(private scope: Scope, private chosen: (id: string) => void, private wide = 1656) {}

  get shown() { return this.items.length > 1 }
  get spoken() { return this.items[this.index]?.label ?? '' }

  show(list: Tab[], on?: string | null) {
    this.items = list
    this.current = on ?? ''
    this.index = Math.max(0, indexOf(list, this.current))
  }

  press(key: Key): boolean {
    if (key === 'Ok') { this.settle(); return true }
    const way = key === 'Left' ? -1 : key === 'Right' ? 1 : 0
    if (!way) return false
    if (!this.items[this.index + way]) return way > 0
    this.look(this.index + way)
    return true
  }

  private look(index: number) {
    this.index = index
    this.soon?.cancel()
    this.soon = this.scope.run(async (job) => {
      await job.wait(400)
      this.settle()
    })
  }

  /** The one looked at is the one wanted */
  settle() {
    this.soon?.cancel()
    const id = this.items[this.index]?.id
    if (!id || id === this.current) return
    this.current = id
    this.chosen(id)
  }

  draw(focused: boolean, x: number, y: number, into: () => void) {
    let next = 0
    const places = this.items.map((tab) => {
      const [left, w] = [next, Math.ceil(widthOf(tab.label, 26, 600)) + 60]
      next += w + 14
      return { left, w }
    })
    // The one under the focus stays in sight
    const on = places[this.index]
    if (on) this.slide = Math.min(Math.max(this.slide, on.left + on.w - this.wide), on.left)
    return (
      <div class="tabs" style={{ left: rem(x), top: rem(y) }}>
        <div class="tabs-in" style={moved(-this.slide, 0)}>
          {this.items.map((tab, i) => (
            <div key={tab.id} style={{ left: rem(places[i].left), width: rem(places[i].w) }}
              class={`tab${tab.id === this.current ? ' on' : ''}${focused && i === this.index ? ' lit' : ''}${places[i].left < this.slide ? ' gone' : ''}`}
              {...aim(() => { into(); if (i !== this.index) this.look(i) })}>
              {tab.label}
            </div>
          ))}
        </div>
      </div>
    )
  }
}

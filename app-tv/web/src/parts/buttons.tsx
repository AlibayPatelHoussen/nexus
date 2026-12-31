import type { Key } from '../key'
import { Icon } from '../ui/draw'
import type { Lucide } from '../ui/lucide'
import { aim } from '../ui/pointer'
import { rem } from '../ui/stage'
import './buttons.css'

/** Without a label: a round button, whose `name` is for who listens to the television */
export interface Button { id: string; label?: string; icon?: Lucide; pad?: number; red?: boolean; filled?: boolean; name?: string }

/** Capsules side by side */
export class Buttons {
  items: Button[] = []
  private index = 0

  constructor(private chosen: (id: string) => void, private gap = 22) {}

  get spoken() {
    const on = this.items[this.index]
    return on?.name ?? on?.label ?? ''
  }

  /** The focus stays on its button when the others change */
  show(list: Button[]) {
    const id = this.items[this.index]?.id
    this.items = list
    const same = list.map((one) => one.id).indexOf(id)
    this.index = same >= 0 ? same : this.index < list.length ? this.index : 0
  }

  press(key: Key): boolean {
    if (key === 'Left' && this.index > 0) this.index--
    else if (key === 'Right' && this.index < this.items.length - 1) this.index++
    else if (key === 'Ok' && this.items.length) this.chosen(this.items[this.index].id)
    else return false
    return true
  }

  /** `over` a picture they are of glass, and the one under the focus is white whatever the appearance */
  draw(focused: boolean, into: () => void, over = true) {
    return (
      <div class={over ? 'buttons over' : 'buttons'}>
        {this.items.map((one, i) => {
          const { label, icon, pad = 38, red, filled = icon === 'Play' } = one
          return (
            <div key={one.id} class={`button${label ? '' : ' round'}${red ? ' red' : ''}${focused && i === this.index ? ' lit' : ''}`}
              style={{ marginLeft: rem(i ? this.gap : 0), ...(label && { padding: `0 ${rem(pad)}` }) }} {...aim(() => { into(); this.index = i })}>
              {icon && <Icon of={icon} filled={filled} size={!label ? 31 : icon === 'Out' ? 28 : 27} width={!label ? (icon === 'Check' ? 2.6 : 2.2) : filled ? 1 : 2.3} />}
              {label && <span>{label}</span>}
            </div>
          )
        })}
      </div>
    )
  }
}

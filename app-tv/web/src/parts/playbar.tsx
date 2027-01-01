import { Component } from 'preact'
import { hourAt, nowSeconds, stamp } from '../hours'
import type { Previews } from '../net/model'
import { Icon } from '../ui/draw'
import { onPress } from '../ui/pointer'
import { widthOf } from '../ui/ruler'
import { at, moved, rem } from '../ui/stage'
import './playbar.css'

/** What to press, next to the moment being chosen: it goes nowhere by itself */
export const GO = 'OK pour y aller'

/** The line of the time, the moment, what is left; while jumping, the picture of the moment chosen */
export class PlayBar {
  /** Seconds of the film */
  at = 0
  total = 0
  paused = false
  jumping = false
  /** Nothing plays yet, or no more for a moment */
  waiting = true
  note = ''
  pictures: Previews | null = null

  /** `to`: the pointer chose a moment */
  draw(lit: boolean, to: (seconds: number) => void) {
    const { total, paused, jumping, waiting, note, pictures } = this
    if (waiting && !jumping) return [<div class="bar waits" />, note && <div class="bar-right">{note}</div>]
    const part = total > 0 ? Math.max(0, Math.min(1, this.at / total)) : 0
    const x = 96 + 1728 * part
    // The time follows the playhead, never under what is written at the right
    const right = note || (total > 0 ? `−${stamp(total - this.at)} · fin à ${hourAt(nowSeconds() + total - this.at)}` : '')
    const edge = 1824 - (right ? widthOf(right, 26, 500) + 36 : 0)
    const time = stamp(this.at)
    const w = widthOf(time, 28, 600)
    const hold = paused && !jumping
    const spot = Math.max(hold ? 128 : 96, Math.min(x - w / 2, edge - w - (jumping ? 18 + widthOf(GO, 26, 500) : 0)))
    return [
      <div class="bar" />,
      <div class="bar past" style={{ width: rem(Math.max(12, 1728 * part)) }} />,
      <div class={lit ? 'knob lit' : 'knob'} style={{ left: rem(x - 16) }} />,
      // (wider than the line: a hand is not that precise)
      <div class="bar-hand" {...onPress((event) => {
        const line = (event.currentTarget as HTMLElement).getBoundingClientRect()
        to(((event.clientX - line.left) / line.width) * total)
      })} />,
      hold && <Icon of="Pause" size={24} filled x={spot - 32} y={910} />,
      <div class="bar-time" style={{ left: rem(spot) }}>{time}{jumping && <span>{GO}</span>}</div>,
      right && <div class="bar-right">{right}</div>,
      pictures && jumping && pictures.count > 0 && <Moment how={pictures} seconds={this.at} x={x} />,
    ]
  }
}

interface Props { how: Previews; seconds: number; x: number }

/** One picture asked at a time: a held key goes faster than they come, and the last one stays until the next is there */
class Moment extends Component<Props, { shown: string }> {
  state = { shown: '' }
  private asked = ''
  private over = false

  componentDidMount() { this.ask() }
  componentDidUpdate() { this.ask() }
  componentWillUnmount() { this.over = true }

  private get wanted() {
    const { how, seconds } = this.props
    return how.url + Math.max(0, Math.min(how.count - 1, Math.round(seconds / how.interval)))
  }

  private ask() {
    const { wanted } = this
    if (this.asked || wanted === this.state.shown) return
    this.asked = wanted
    const next = new Image()
    next.onload = () => {
      this.asked = ''
      if (!this.over) this.setState({ shown: wanted })
    }
    next.onerror = () => { this.asked = '' }
    next.src = wanted
  }

  render({ how: { width, height }, x }: Props, { shown }: { shown: string }) {
    return shown && <img class="moment" src={shown} alt="" style={{ ...at(0, 848 - height, width, height), ...moved(Math.max(96, Math.min(x - width / 2, 1824 - width)), 0) }} />
  }
}

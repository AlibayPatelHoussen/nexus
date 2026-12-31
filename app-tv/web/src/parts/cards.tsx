import { Component } from 'preact'
import type { Card, Shelf } from '../net/model'
import { Icon, Picture } from '../ui/draw'
import { aim } from '../ui/pointer'
import { at, rem } from '../ui/stage'
import './cards.css'

export type Kind = 'poster' | 'wide' | 'video' | 'channel' | 'episode' | 'zap'

/**
 * The sizes of a card: its picture (w × h), the room above it (it grows with the focus) and under it (its texts),
 * the space between two, its corners; in shelves, from the title to the room, and to the next title.
 */
export interface Look { kind: Kind; w: number; h: number; pad: number; under: number; space: number; title: number; row: number; radius: number }

const look = (kind: Kind, w: number, h: number, pad: number, under: number, space: number, title: number, row: number, radius = 22): Look =>
  ({ kind, w, h, pad, under, space, title, row, radius })

export const POSTER = look('poster', 250, 375, 26, 26, 36, 6, 516, 20)
export const WIDE = look('wide', 410, 231, 18, 18, 32, 0, 358)
export const VIDEO = look('video', 380, 214, 17, 128, 40, 9, 440)
export const CHANNEL = look('channel', 320, 180, 14, 94, 34, 12, 354)
export const EPISODE = look('episode', 380, 214, 17, 99, 40, 0, 356)
export const ZAP = look('zap', 256, 144, 14, 14, 30, 0, 200)

export const roomOf = ({ pad, h, under }: Look) => pad + h + under
const LOOKS: Record<string, Look> = { wide: WIDE, video: VIDEO, channel: CHANNEL, episode: EPISODE, zap: ZAP }
export const lookOf = (style: string): Look => LOOKS[style] || POSTER

const pictureOf = (card: Card, kind: Kind) =>
  kind === 'poster' ? card.poster : kind === 'episode' ? card.still : kind === 'channel' || kind === 'zap' ? card.logo : card.wide

interface Props {
  card: Card
  look: Look
  /** Under the focus: it grows into a ring with a light on its corner */
  lit: boolean
  x: number
  y: number
  /** Pointed at */
  pointed: () => void
}

/** A card in its room */
export class CardView extends Component<Props, { missing?: string }> {
  /** Of a whole page of cards, a key changes two */
  shouldComponentUpdate(next: Props, state: { missing?: string }) {
    const now = this.props
    return next.card !== now.card || next.look !== now.look || next.lit !== now.lit || next.x !== now.x || next.y !== now.y || state.missing !== this.state.missing
  }

  // (the last one given: this card may not have been drawn again since)
  private hand = aim(() => this.props.pointed())

  render({ card, look: { kind, w, h, pad, under, radius }, lit, x, y }: Props, { missing }: { missing?: string }) {
    const more = card.act === 'list'
    return (
      <div class={`card ${kind}${more ? ' more' : ''}${lit ? ' lit' : ''}`} style={at(x, y, w, pad + h + under)} {...this.hand}>
        <div class="card-box" style={{ top: rem(pad), height: rem(h), borderRadius: rem(radius) }}>
          {more ? <div class="card-all"><Icon of="More" size={40} width={2.4} />Tout voir</div> : this.inside(card, kind, missing)}
        </div>
        {!more && (kind === 'channel' ? (
          <div class="card-under" style={{ top: rem(pad + h) }}>
            <div class="card-title line">{card.status === 'online' && <i />}{card.title}</div>
            <div class="card-line line">{card.sub}</div>
          </div>
        ) : (kind === 'episode' || kind === 'video') && (
          <div class="card-under" style={{ top: rem(pad + h) }}>
            <div class="card-line line">{kind === 'video' ? card.sub : card.line}</div>
            <div class={kind === 'video' ? 'card-title lines two' : 'card-title line'}>{card.title}</div>
          </div>
        ))}
      </div>
    )
  }

  private inside(card: Card, kind: Kind, missing?: string) {
    const picture = pictureOf(card, kind)
    return [
      !picture || missing === picture
        ? <div class="card-name"><span class="lines">{card.title}</span></div>
        : <Picture of={picture} class={card.watched ? 'card-picture seen' : 'card-picture'} missing={() => this.setState({ missing: picture })} />,
      kind === 'channel' && card.favorite && <div class="card-heart"><Icon of="Heart" size={25} width={1.5} filled /></div>,
      kind === 'wide' && (
        <div class={card.progress != null ? 'card-words begun' : 'card-words'}>
          <div class="line">{card.title}</div>
          <div class="card-sub line">{card.sub}</div>
        </div>
      ),
      card.watched
        ? <div class="card-check"><Icon of="Check" size={23} width={3} /></div>
        : !!card.progress && card.progress > 0 && <div class="card-progress"><div style={{ width: `${Math.min(100, card.progress * 100)}%` }} /></div>,
    ]
  }
}

/** The title of a shelf, after the flag of its country */
export const ShelfTitle = ({ shelf, x }: { shelf: Shelf; x: number }) => (
  <div class="shelf-title" style={{ left: rem(x) }}>
    {shelf.flag && <img src={shelf.flag} alt="" />}{shelf.title}
  </div>
)

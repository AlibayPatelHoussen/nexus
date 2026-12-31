import { Component, type ComponentChildren } from 'preact'
import { LUCIDE, type Lucide } from './lucide'
import { at, rem } from './stage'
import './draw.css'

/** `width`: of its lines, on the 24 × 24 of the drawing */
export const Icon = ({ of, size, width = 2, filled = false, x, y }: { of: Lucide; size: number; width?: number; filled?: boolean; x?: number; y?: number }) => (
  <svg class={filled ? 'icon filled' : 'icon'} viewBox="0 0 24 24" style={{ width: rem(size), height: rem(size), strokeWidth: width, ...(x !== undefined && { position: 'absolute', ...at(x, y ?? 0) }) }}>
    {LUCIDE[of].map((path) => <path d={path} />)}
  </svg>
)

export const Logo = ({ size, x, y }: { size: number; x: number; y: number }) => (
  <svg class="logo" viewBox="0 0 64 64" style={at(x, y, size, size)}>
    <rect width="64" height="64" rx="14" />
    <path d="M32 13 12 23l20 10 20-10z" /><path d="m12 32 20 10 20-10" /><path d="m12 41 20 10 20-10" />
  </svg>
)

/** The first letter of the account, on its round */
export const Face = ({ initial, size, text, x, y }: { initial: string; size: number; text: number; x: number; y: number }) => (
  <div class="face" style={{ ...at(x, y, size, size), fontSize: rem(text), lineHeight: rem(size) }}>{initial}</div>
)

/** A picture that comes softly; `missing`: it could not */
export class Picture extends Component<{ of?: string | null; class: string; missing?: () => void }, { there: string }> {
  render() {
    const { of, class: name, missing } = this.props
    return of && <img class={this.state.there === of ? `picture there ${name}` : `picture ${name}`} src={of} alt="" onLoad={() => this.setState({ there: of })} onError={missing} />
  }
}

/** « Film · 2023 · Thriller · 1 h 52 ★ 7,6 » */
export const Facts = ({ text, rating }: { text?: string | null; rating?: string | null }) => (
  <div class="facts">
    {text && <span>{text}</span>}
    {rating && <span class="rating"><Icon of="Star" size={23} width={1.5} filled />{rating}</span>}
  </div>
)

/** The shapes of what is coming, once it is slow (the styles say when): where each row stands, the size of its cards */
export const Waiting = ({ rows, left = 184 }: { rows: [y: number, look: { w: number; h: number; space: number }][]; left?: number }) => (
  <div class="waiting">
    {rows.map(([y, { w, h, space }]) => {
      const shapes: ComponentChildren[] = []
      for (let x = left; x < 1920; x += w + space) shapes.push(<div style={at(x, y, w, h)} />)
      return shapes
    })}
  </div>
)

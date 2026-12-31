import { Component } from 'preact'
import { at } from '../ui/stage'
import './backdrop.css'

interface Layer { of: string; number: number }
interface Props { of?: string | null; x: number; y: number; w: number; h: number }

/** The picture behind a page: another one comes over it once it is there */
export class Backdrop extends Component<Props, { layers: Layer[] }> {
  state = { layers: [] as Layer[] }
  private wanted = ''
  private number = 0

  componentDidMount() { this.ask() }
  componentDidUpdate() { this.ask() }
  componentWillUnmount() { this.wanted = '-' }

  private ask() {
    const wanted = this.props.of ?? ''
    if (wanted === this.wanted) return
    this.wanted = wanted
    if (!wanted) return this.show('')
    const next = new Image()
    // (what cannot be had leaves the one shown)
    next.onload = () => { if (this.wanted === wanted) this.show(wanted) }
    next.src = wanted
  }

  private show(of: string) {
    this.setState(({ layers }) => ({ layers: layers.concat({ of, number: ++this.number }) }))
  }

  render({ x, y, w, h }: Props, { layers }: { layers: Layer[] }) {
    return (
      <div class="backdrop" style={at(x, y, w, h)}>
        {layers.map(({ of, number }) => {
          // (there: nothing is seen any more of those under it)
          const there = () => this.setState((now) => ({ layers: now.layers.filter((one) => one.number >= number) }))
          return of ? <img key={number} src={of} alt="" onAnimationEnd={there} /> : <div key={number} onAnimationEnd={there} />
        })}
      </div>
    )
  }
}

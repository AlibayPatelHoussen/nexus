import type { Job } from '../job'
import type { Key } from '../key'
import type { Filter, PageOf } from '../net/model'
import { Buttons } from '../parts/buttons'
import { CHANNEL } from '../parts/cards'
import { Notice } from '../parts/notice'
import { Panel } from '../parts/panel'
import { Shelves } from '../parts/shelves'
import { Screen } from '../screen'
import { Waiting } from '../ui/draw'
import { Grid } from './grid'
import './iptv.css'

export class Iptv extends Screen {
  private filters: Filter[] = []
  private buttons = new Buttons((id) => this.pick(id), 16)
  private shelves = new Shelves((shelf, card) => this.app.open(card, shelf.id))
  private panel = new Panel((option) => this.app.add(new Grid(this.app, option.more ?? '')))
  private notice = new Notice(() => this.load())
  /** On the filters */
  private up = false
  private seen = -1
  private asked?: Job

  get spoken() {
    return this.notice.shown ? this.notice.spoken : this.panel.opened ? this.panel.spoken : this.up ? this.buttons.spoken : this.shelves.spoken
  }

  enter() { if (this.seen !== this.app.stale) this.load() }

  private load() {
    this.seen = this.app.stale
    this.asked?.cancel()
    this.asked = this.scope.run(async (job) => {
      const { data, error } = await job.of(this.api.get<PageOf>('/api/tv/page/iptv'))
      if (!data) {
        if (!this.shelves.rows) this.notice.show('Impossible d’ouvrir l’IPTV', error, 'Réessayer')
      } else if (data.empty) {
        this.notice.show(data.empty.title, data.empty.message)
      } else {
        this.notice.hide()
        this.filters = data.filters ?? []
        this.buttons.show(this.filters.map(({ id, label }) => ({ id, label, icon: id === 'country' ? 'Globe' : 'Grid', pad: 30 })))
        this.shelves.show(data.shelves)
      }
    })
  }

  private pick(id: string) {
    for (const filter of this.filters) if (filter.id === id) this.panel.show([{ title: filter.label, items: filter.options }])
  }

  press(key: Key): boolean {
    if (this.notice.shown) return this.notice.press(key)
    if (this.panel.opened) {
      this.panel.press(key)
      return true
    }
    if (this.up ? this.buttons.press(key) : this.shelves.press(key)) return true
    if (key === 'Up' && !this.up && this.buttons.items.length) this.up = true
    else if (key === 'Down' && this.up && !this.shelves.empty) this.up = false
    else return false
    return true
  }

  back() {
    if (!this.panel.opened) return false
    this.panel.leave()
    return true
  }

  draw(here: boolean) {
    const { notice, shelves, panel } = this
    const on = here && !panel.opened
    return [
      !notice.shown && shelves.draw(on && !this.up, 144, () => { this.up = false }),
      !notice.shown && <div class="side iptv-side" />,
      <div class="iptv-top"><span>IPTV</span>{!notice.shown && this.buttons.draw(on && this.up, () => { this.up = true }, false)}</div>,
      !shelves.rows && !notice.shown && <Waiting rows={[[212, CHANNEL], [566, CHANNEL], [914, CHANNEL]]} />,
      notice.draw(here),
      panel.draw(),
    ]
  }
}

import type { App } from '../app'
import type { Job } from '../job'
import type { Key } from '../key'
import type { Card, PageOf } from '../net/model'
import { Backdrop } from '../parts/backdrop'
import { Notice } from '../parts/notice'
import { Shelves } from '../parts/shelves'
import { Screen } from '../screen'
import { Facts } from '../ui/draw'
import { widthOf } from '../ui/ruler'
import './browse.css'

/** Films, Séries, Animes, YouTube, Ma liste: the title under the focus above its shelves */
export class Browse extends Screen {
  private shelves = new Shelves((shelf, card) => this.app.open(card, shelf.id))
  private notice = new Notice(() => this.load())
  private told: Card | null = null
  private coming?: Card
  private soon?: Job
  private seen = -1
  private asked?: Job

  constructor(app: App, private page: string) {
    super(app)
    this.shelves.looked = () => this.look()
  }

  get spoken() { return this.notice.shown ? this.notice.spoken : this.shelves.spoken }

  enter() { if (this.seen !== this.app.stale) this.load() }

  private load() {
    this.seen = this.app.stale
    this.asked?.cancel()
    this.asked = this.scope.run(async (job) => {
      const { data, error } = await job.of(this.api.get<PageOf>(`/api/tv/page/${this.page}`))
      if (!data) {
        // (what is shown stays)
        if (!this.shelves.rows) this.notice.show('Impossible d’ouvrir la page', error, 'Réessayer')
      } else if (data.empty) {
        this.notice.show(data.empty.title, data.empty.message)
      } else {
        this.notice.hide()
        this.shelves.show(data.shelves)
        this.look()
      }
    })
  }

  /** The title looked at for a moment is told about */
  private look() {
    const card = this.shelves.card
    if (!card || card.act === 'list' || card === this.coming) return
    this.coming = card
    this.soon?.cancel()
    if (!this.told) this.told = card
    else this.soon = this.scope.run(async (job) => {
      await job.wait(220)
      this.told = card
    })
  }

  press(key: Key) {
    if (this.notice.shown) return this.notice.press(key)
    const done = this.shelves.press(key)
    this.look()
    return done
  }

  draw(here: boolean) {
    const card = this.told
    if (this.notice.shown) return this.notice.draw(here)
    return [
      <Backdrop of={card?.back} x={420} y={0} w={1500} h={844} />,
      <div class="browse-aside" />,
      <div class="browse-melt" />,
      card && this.head(card),
      this.shelves.draw(here, 506),
      <div class="side browse-side" />,
    ]
  }

  private head(card: Card) {
    const long = widthOf(card.title, 76, 700, -.03) > 800
    const facts = card.facts || card.sub
    return (
      <div class="browse-head">
        <div class={long ? 'browse-title long lines' : 'browse-title'}>{card.title}</div>
        {facts && <Facts text={facts} rating={card.rating} />}
        <div class="browse-text lines">{card.overview}</div>
      </div>
    )
  }
}

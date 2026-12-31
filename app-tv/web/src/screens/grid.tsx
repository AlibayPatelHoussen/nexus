import type { App } from '../app'
import type { Job } from '../job'
import type { Key } from '../key'
import type { ListOf } from '../net/model'
import { POSTER } from '../parts/cards'
import { Notice } from '../parts/notice'
import { Wall } from '../parts/wall'
import { Screen } from '../screen'
import { Facts, Waiting } from '../ui/draw'
import './grid.css'

/** « Tout voir », a country, a category: `more` is the question for Nexus */
export class Grid extends Screen {
  private head: ListOf | null = null
  private wall = new Wall((card) => this.app.open(card, this.more.replace('of=iptv&', '')))
  private notice = new Notice(() => this.load())
  private next: number | null = 1
  private asked?: Job

  constructor(app: App, private more: string) { super(app) }

  get spoken() { return this.notice.shown ? this.notice.spoken : this.wall.spoken }

  enter(first: boolean) { if (first) this.load() }

  private load() {
    if (this.next === null || (this.asked && !this.asked.over)) return
    this.asked = this.scope.run(async (job) => {
      const { data, error } = await job.of(this.api.get<ListOf>(`/api/tv/list?${this.more}&page=${this.next}`))
      if (!data) {
        // (asked again with the next move)
        if (!this.head) this.notice.show('Impossible d’ouvrir la liste', error, 'Réessayer')
        return
      }
      this.next = data.next ?? null
      if (this.head) return this.wall.add(data.items)
      this.head = data
      if (!data.items.length) return this.notice.show('Rien ici pour l’instant')
      this.notice.hide()
      this.wall.show(data.items, data.style, this.top)
    })
  }

  /** The name of the poster looked at stands above them; the others have theirs under them */
  private get top() { return this.head?.style === 'poster' ? 176 : 142 }

  press(key: Key) {
    if (this.notice.shown) return this.notice.press(key)
    if (!this.wall.press(key)) return false
    if (this.wall.left < 4) this.load()
    return true
  }

  draw(here: boolean) {
    const { head, notice, wall } = this
    const card = wall.card
    if (!head) return notice.shown ? notice.draw(here) : <Waiting rows={[[202, POSTER], [644, POSTER]]} />
    return [
      wall.draw(here && !notice.shown, 184, this.top),
      <div class="grid-head"><span class="grid-title">{head.title}</span>{head.sub}</div>,
      head.style === 'poster' && card && <div class="grid-on"><span>{card.title}</span><Facts text={card.facts} rating={card.rating} /></div>,
      notice.draw(here),
    ]
  }
}

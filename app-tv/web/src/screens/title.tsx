import type { App } from '../app'
import type { Job } from '../job'
import type { Key } from '../key'
import { episodesShelf, type Card, type Season, type TitleOf } from '../net/model'
import { Backdrop } from '../parts/backdrop'
import { Buttons, type Button } from '../parts/buttons'
import { EPISODE } from '../parts/cards'
import { Notice } from '../parts/notice'
import { Panel } from '../parts/panel'
import { Shelves } from '../parts/shelves'
import { Tabs } from '../parts/tabs'
import { Screen } from '../screen'
import { Facts, Picture, Waiting } from '../ui/draw'
import { redraw } from '../ui/redraw'
import { widthOf } from '../ui/ruler'
import { moved } from '../ui/stage'
import { PlayerScreen } from './player'
import './title.css'

/** A film or a series: what it is, how to play it, its episodes, what looks like it. `card`: what is known of it already */
export class TitleScreen extends Screen {
  private data: TitleOf | null = null
  private favorite = false
  private zone: 'buttons' | 'tabs' | 'shelves' = 'buttons'
  /** Only pointed at, the shelves stay where they are */
  private still = false
  private noLogo = false
  private buttons = new Buttons((id) => this.chosen(id))
  private tabs = new Tabs(this.scope, (id) => this.season(id))
  private shelves = new Shelves((shelf, card) => (shelf.style === 'episode' ? this.play(card.id) : this.app.open(card, shelf.id)))
  private panel = new Panel((option) => this.choose(option.id, !!option.on))
  private notice = new Notice(() => this.load())
  private seen = -1
  private asked?: Job
  private turning?: Job

  constructor(app: App, private card: Card) {
    super(app)
    this.dress()
  }

  get clock() { return this.app.clear ? 'label' as const : 'white' as const }
  get spoken() {
    if (this.notice.shown) return this.notice.spoken
    if (this.panel.opened) return this.panel.spoken
    return this.zone === 'tabs' ? this.tabs.spoken : this.zone === 'shelves' ? this.shelves.spoken : `${this.card.title}, ${this.buttons.spoken}`
  }

  enter() { if (this.seen !== this.app.stale) this.load() }

  private load() {
    this.seen = this.app.stale
    this.asked?.cancel()
    this.asked = this.scope.run(async (job) => {
      const { data, error } = await job.of(this.api.get<TitleOf>(`/api/tv/title/${this.card.id}`))
      const first = !this.data
      if (!data) {
        if (first) this.notice.show('Impossible d’ouvrir ce titre', error, 'Réessayer')
        return
      }
      this.notice.hide()
      this.data = data
      this.favorite = data.favorite
      this.dress()
      this.tabs.show(data.tabs, data.tab)
      this.shelves.show((data.episodes.length ? [episodesShelf(data.episodes)] : []).concat(data.shelves))
      if (first && data.focus) this.shelves.at(data.focus)
      if (this.shelves.empty) this.zone = 'buttons'
    })
  }

  private dress() {
    const { data, favorite } = this
    if (!data) return this.buttons.show([{ id: 'play', label: 'Lecture', icon: 'Play' }])
    const list: Button[] = []
    if (data.play) list.push({ id: 'play', label: data.play.label, icon: 'Play' })
    if (data.restart) list.push({ id: 'restart', label: 'Depuis le début', icon: 'Again', pad: 32 })
    list.push({ id: 'mine', icon: favorite ? 'Check' : 'Plus', name: favorite ? 'Retirer de Ma liste' : 'Ajouter à Ma liste' })
    if (data.versions) list.push({ id: 'versions', label: data.versions.label, icon: 'Languages', pad: 32 })
    if ((data.card.full ?? '').length > (data.card.overview ?? '').length) list.push({ id: 'about', icon: 'Info', name: 'Tout le résumé' })
    this.buttons.show(list)
  }

  private chosen(id: string) {
    const { data } = this
    if (id === 'play' || id === 'restart') this.play(data?.play?.episodeId ?? null, id === 'restart')
    else if (id === 'mine') {
      this.favorite = !this.favorite
      this.app.keep(this.card.id, this.favorite)
      this.seen = this.app.stale
      this.dress()
    } else if (id === 'versions' && data?.versions) this.panel.show([{ title: data.versions.title, items: data.versions.options }], data.versions.hint)
    else if (id === 'about' && data) this.panel.show([{ title: data.card.title, text: data.card.full }])
  }

  private play(episode: string | null, restart = false) {
    this.app.add(new PlayerScreen(this.app, this.card.id, episode, this.data?.card ?? this.card, restart))
  }

  private choose(id: string, on: boolean) {
    this.panel.close()
    if (on) return
    this.scope.run(async (job) => {
      const { data, error } = await job.of(this.api.post(`/api/tv/title/${this.card.id}/choose`, { choose: id }))
      if (data) this.load()
      else this.app.say(error)
    })
  }

  /** Another season takes the place of the one shown; the other shelves stay */
  private season(id: string) {
    this.turning?.cancel()
    this.turning = this.scope.run(async (job) => {
      const { data, error } = await job.of(this.api.get<Season>(`/api/tv/title/${this.card.id}/episodes?tab=${encodeURIComponent(id)}`))
      if (!data) return this.app.say(error)
      this.shelves.show([episodesShelf(data.episodes)].concat((this.shelves.rows ?? []).slice(1)))
      this.shelves.at()
    })
  }

  // ── The remote control ──────────────────────────────

  press(key: Key): boolean {
    if (this.notice.shown) return this.notice.press(key)
    if (this.panel.opened) {
      this.panel.press(key)
      return true
    }
    if (key !== 'Ok') this.still = false
    if (this[this.zone].press(key)) return true
    if (key === 'Down') {
      if (this.zone === 'buttons' && this.tabs.shown) this.zone = 'tabs'
      else if (!this.shelves.empty) {
        if (this.zone === 'tabs') this.tabs.settle()
        this.zone = 'shelves'
      }
    } else if (key === 'Up') this.zone = this.zone === 'shelves' && this.tabs.shown ? 'tabs' : 'buttons'
    else if (key === 'Play' || key === 'Toggle') this.chosen('play')
    else return false
    return true
  }

  back() {
    if (!this.panel.opened) return false
    this.panel.leave()
    return true
  }

  // ── What is seen ────────────────────────────────────

  draw(here: boolean) {
    const { data, notice, panel, shelves, tabs, zone } = this
    const on = here && !panel.opened
    if (notice.shown) return notice.draw(here)
    const card = data?.card ?? this.card
    // Episodes stand under the pills; without episodes the first shelf shows its top
    const rest = data && !data.tabs.length ? 640 : 699
    const risen = zone === 'shelves' && !this.still && (shelves.row > 0 || rest === 640)
    return [
      <div class={risen ? 'title risen' : 'title'} style={moved(0, risen ? 118 - rest : 0)}>
        <Backdrop of={card.back} x={420} y={-116} w={1640} h={923} />
        <div class="title-aside" />
        <div class="title-melt" />
        <div class="title-top">
          {this.head(card)}
          <div class="title-buttons">{this.buttons.draw(on && zone === 'buttons', () => { this.zone = 'buttons' }, !this.app.clear)}</div>
          {tabs.shown && tabs.draw(on && zone === 'tabs', 184, 616, () => { this.zone = 'tabs' })}
        </div>
        {shelves.draw(on && zone === 'shelves', rest, () => {
          if (zone === 'shelves') return
          this.zone = 'shelves'
          this.still = true
        })}
      </div>,
      <div class={risen ? 'side title-side on' : 'side title-side'} />,
      !data && <Waiting rows={[[716, EPISODE]]} />,
      panel.draw(),
    ]
  }

  /** From the bottom: the words stand on the buttons */
  private head(card: Card) {
    // (a logo is often white: not on the light appearance)
    const logo = !this.app.clear && !this.noLogo && card.logo
    const long = !logo && widthOf(card.title, 76, 700, -.03) > 800
    return (
      <div class="title-head">
        {logo
          ? <Picture key={logo} of={logo} class="title-logo" missing={() => { this.noLogo = true; redraw() }} />
          : <div class={long ? 'title-name long lines' : 'title-name'}>{card.title}</div>}
        <Facts text={card.facts} rating={card.rating} />
        {card.overview && <div class="title-text lines">{card.overview}</div>}
      </div>
    )
  }
}

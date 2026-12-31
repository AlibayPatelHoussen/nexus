import type { Job } from '../job'
import type { Key } from '../key'
import type { Card, PageOf } from '../net/model'
import { Backdrop } from '../parts/backdrop'
import { Buttons } from '../parts/buttons'
import { WIDE } from '../parts/cards'
import { Notice } from '../parts/notice'
import { Shelves } from '../parts/shelves'
import { Screen } from '../screen'
import { Facts, Picture, Waiting } from '../ui/draw'
import { redraw } from '../ui/redraw'
import { rem } from '../ui/stage'
import { PlayerScreen } from './player'
import { TitleScreen } from './title'
import './home.css'

/** Accueil: a few titles « À la une » behind their words, one after the other, then the shelves */
export class Home extends Screen {
  private heros: Card[] = []
  private at = 0
  /** On the shelves: the picture is gone, they are at the top (`still`: only pointed at, they stay where they are) */
  private down = false
  private still = false
  /** The title whose words are seen: they go first, then those of the next one come with its picture */
  private worded: Card | null = null
  private wordless = false
  /** A logo that could not be had: the title is written */
  private noLogo = ''
  private buttons = new Buttons((id) => this.chosen(id), 24)
  private shelves = new Shelves((shelf, card) => this.app.open(card, shelf.id))
  private notice = new Notice(() => this.load())
  private seen = -1
  private asked?: Job
  private turning?: Job
  private wording?: Job
  /** How many titles the viewer went past: Left goes back as many times, then to the menu */
  private past = 0

  get spoken() {
    return this.notice.shown ? this.notice.spoken : this.down ? this.shelves.spoken : `${this.heros[this.at]?.title ?? ''}, ${this.buttons.spoken}`
  }

  private get risen() { return this.down && !this.still }
  get clock() { return this.risen || !this.heros.length || this.notice.shown ? 'label' as const : 'white' as const }

  enter() {
    if (this.seen !== this.app.stale) this.load()
    this.turnLater()
  }

  leave() { this.turning?.cancel() }
  hidden() { this.turning?.cancel() }
  shown() { this.turnLater() }

  private load() {
    this.seen = this.app.stale
    this.asked?.cancel()
    this.asked = this.scope.run(async (job) => {
      const { data, error } = await job.of(this.api.get<PageOf>('/api/tv/page/accueil'))
      if (!data) {
        if (!this.shelves.rows) this.notice.show('Impossible d’ouvrir la page', error, 'Réessayer')
      } else if (data.empty) {
        this.notice.show(data.empty.title, data.empty.message)
      } else {
        this.notice.hide()
        // The billboard stays the one shown: only the shelves move when a title was watched
        if (!this.heros.length) {
          this.heros = data.hero ?? []
          this.down = !this.heros.length
          this.worded = this.heros[0] ?? null
          this.dress()
        }
        this.shelves.show(data.shelves)
      }
    })
  }

  // ── À la une ────────────────────────────────────────

  private dress() {
    const card = this.heros[this.at]
    if (!card) return
    this.buttons.show([
      { id: 'play', label: 'Lecture', icon: 'Play', pad: 44 },
      { id: 'mine', icon: card.favorite ? 'Check' : 'Plus', name: card.favorite ? 'Retirer de Ma liste' : 'Ajouter à Ma liste' },
      { id: 'more', icon: 'Info', name: 'En savoir plus' },
    ])
  }

  private turn(way: number) {
    if (this.heros.length < 2) return
    this.at = (this.at + way + this.heros.length) % this.heros.length
    this.dress()
    this.turnLater()
    this.wording?.cancel()
    this.wordless = true
    this.wording = this.scope.run(async (job) => {
      await job.wait(160)
      this.worded = this.heros[this.at]
      this.wordless = false
    })
  }

  /** Another title after a while, as long as nobody touches anything */
  private turnLater() {
    this.turning?.cancel()
    if (!this.risen) this.turning = this.scope.run(async (job) => {
      await job.wait(12_000)
      this.past = 0
      this.turn(1)
    })
  }

  private chosen(id: string) {
    const card = this.heros[this.at]
    if (id === 'play') return this.app.add(new PlayerScreen(this.app, card.id, null, card))
    if (id === 'more') return this.app.add(new TitleScreen(this.app, card))
    this.heros = this.heros.map((one) => (one.id === card.id ? { ...one, favorite: !card.favorite } : one))
    this.app.keep(card.id, !card.favorite)
    this.dress()
    this.load()
  }

  // ── The remote control ──────────────────────────────

  press(key: Key): boolean {
    if (this.notice.shown) return this.notice.press(key)
    this.turnLater()
    if (key !== 'Ok') this.still = false
    if (this.down ? this.shelves.press(key) : this.buttons.press(key)) return true
    if (key === 'Down' && !this.down && !this.shelves.empty) {
      this.down = true
      this.turning?.cancel()
    } else if (key === 'Up' && this.down && this.heros.length) {
      this.down = false
      this.turnLater()
    } else if (key === 'Right' && !this.down && this.heros.length > 1) {
      this.past++
      this.turn(1)
    } else if (key === 'Left' && !this.down && this.past > 0) {
      this.past--
      this.turn(-1)
    } else return false
    return true
  }

  // ── What is seen ────────────────────────────────────

  draw(here: boolean) {
    const { heros, risen, notice } = this
    const card = heros[this.at]
    if (notice.shown) return notice.draw(here)
    return (
      <div class={risen ? 'home risen' : 'home'}>
        {card && <div class="hero">{this.hero(card, here && !this.down)}</div>}
        <div class="home-shelves">
          {this.shelves.draw(here && this.down, 0, () => {
            if (this.down) return
            this.down = this.still = true
          })}
        </div>
        <div class="side home-side" />
        {!this.shelves.rows && <Waiting rows={[[820, WIDE]]} />}
      </div>
    )
  }

  private hero(card: Card, focused: boolean) {
    const { heros, at, wordless } = this
    const words = this.worded ?? card
    return [
      // (the words are white: dark behind them until the picture is there, or without one)
      <div class="hero-night" />,
      <Backdrop of={words.back} x={0} y={0} w={1920} h={890} />,
      <div class="hero-shade" />,
      <div class="hero-melt" />,
      <div class={wordless ? 'hero-words gone' : 'hero-words'}>
        <div class="hero-over">À la une</div>
        {words.logo && this.noLogo !== words.logo
          ? <Picture key={words.logo} of={words.logo} class="hero-logo" missing={() => { this.noLogo = words.logo!; redraw() }} />
          : <div class="hero-title lines">{words.title}</div>}
        <Facts text={words.facts} rating={words.rating} />
        {words.overview && <div class="hero-text lines">{words.overview}</div>}
      </div>,
      <div class="hero-buttons">{this.buttons.draw(focused, () => { this.down = this.still = false })}</div>,
      // Which of them, at the right
      heros.length > 1 && <div class="hero-dots">{heros.map((one, i) => <i key={one.id} class={i === at ? 'on' : ''} style={{ marginLeft: rem(i ? 12 : 0) }} />)}</div>,
    ]
  }
}

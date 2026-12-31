import type { Key } from './key'
import { hourAt, nowSeconds } from './hours'
import { Api } from './net/api'
import { kept } from './net/kept'
import type { Card, Started, User } from './net/model'
import { Rail } from './parts/rail'
import { capsOf } from './player/caps'
import type { Screen } from './screen'
import { Browse } from './screens/browse'
import { Connect } from './screens/connect'
import { Grid } from './screens/grid'
import { Home } from './screens/home'
import { Iptv } from './screens/iptv'
import { LiveScreen } from './screens/live'
import { Opening } from './screens/opening'
import { PlayerScreen } from './screens/player'
import { Search } from './screens/search'
import { Settings } from './screens/settings'
import { TitleScreen } from './screens/title'
import { redraw } from './ui/redraw'
import './app.css'

/** What is done with the page itself (main.tsx) */
export interface Host {
  /** Out of the app */
  quit(): void
  /** Back to where the address of Nexus is typed; null: nowhere, this is an ordinary browser */
  toAddress: (() => void) | null
  /** Nexus has another version of this page */
  update(): void
}

export const VERSION = '1.0.0'

/** The whole app: its pages one over the other, the menu, the clock, a word to the viewer */
export class App {
  readonly api = new Api()
  readonly rail = new Rail((id) => this.onMenu(id))
  private stack: Screen[] = []
  user: User = { name: '', initial: '' }
  /** What the search field says while nothing is typed */
  searched = ''
  /** « clair », « sombre », else by the hour */
  look = kept.look
  /** Moves with everything watched or kept: a page shown again then reads its own again */
  stale = 0

  private word = ''
  private worded = false
  private hush = 0
  private left = 0

  constructor(readonly host: Host) {}

  get screen(): Screen | undefined { return this.stack[this.stack.length - 1] }

  // ── Opening ─────────────────────────────────────────

  begin() {
    this.api.onSignedOut = () => this.signedOut()
    setInterval(redraw, 10_000) // (the clock)
    this.start()
  }

  /** Nexus is told what this television plays; it says who is there, and what to show */
  hello() {
    return this.api.post<Started>('/api/tv/start', { app: VERSION, build: document.documentElement.getAttribute('data-build'), caps: capsOf() })
  }

  start() {
    if (!this.api.signedIn) return this.root(new Connect(this))
    const opening = new Opening(this)
    this.root(opening)
    opening.scope.run(async (job) => {
      const { data, status, error } = await job.of(this.hello())
      if (data) {
        if (data.update) this.host.update()
        this.user = this.rail.user = data.user
        this.rail.items = data.menu
        this.searched = data.search
        this.openPage(data.home)
      } else if (status === 401 || status === 403) {
        this.signedOut()
      } else {
        this.root(new Opening(this, status ? error : 'Vérifie que le serveur est allumé et que cette télévision est bien connectée.'))
      }
    })
  }

  signedOut() {
    this.user = this.rail.user = { name: '', initial: '' }
    this.rail.items = []
    if (!(this.screen instanceof Connect)) this.root(new Connect(this))
  }

  // ── Pages ───────────────────────────────────────────

  openPage(id: string) {
    this.rail.current = id
    this.root(id === 'accueil' ? new Home(this) : id === 'iptv' ? new Iptv(this) : id === 'recherche' ? new Search(this) : id === 'reglages' ? new Settings(this) : new Browse(this, id))
  }

  /** `from`: the shelf or the list of a channel, whose neighbours are then under the video */
  open(card: Card, from: string | null) {
    this.add(card.act === 'list' ? new Grid(this, card.more ?? '')
      : card.act === 'channel' ? new LiveScreen(this, card, from)
        : card.act === 'play' ? new PlayerScreen(this, card.id, card.episodeId ?? null, card)
          : new TitleScreen(this, card))
  }

  add(page: Screen) {
    this.screen?.leave(false)
    this.stack.push(page)
    page.enter(true)
    redraw()
  }

  private root(page: Screen) {
    this.rail.close()
    while (this.stack.length) this.drop()
    this.add(page)
  }

  private drop() {
    const page = this.stack.pop()
    page?.leave(true)
    page?.scope.cancel()
  }

  /** To the page below */
  close() {
    this.drop()
    this.screen?.enter(false)
    redraw()
  }

  private onMenu(id: string) {
    this.rail.close()
    if (id !== this.rail.current || this.stack.length > 1) this.openPage(id)
  }

  watched() { this.stale++ }

  /** « Ma liste », a channel's heart */
  keep(id: string, on: boolean, channel = false) {
    this.api.tell('/api/tv/favorite', { id, on, channel })
    this.stale++
  }

  wear(look: string) { this.look = kept.look = look }

  // ── The remote control ──────────────────────────────

  /** True: something was done with it */
  press(key: Key, held = 0): boolean {
    redraw()
    if (key === 'Back') {
      this.back()
      return true
    }
    if (this.rail.opened) return this.rail.press(key)
    if (!this.screen) return false
    if (this.screen.press(key, held)) return true
    if (((key === 'Left' && !held) || key === 'Menu') && this.railed) {
      this.rail.open()
      return true
    }
    return false
  }

  type(letter: string): boolean {
    redraw()
    return !this.rail.opened && !!this.screen?.type(letter)
  }

  private back() {
    if (this.rail.opened) return this.host.quit()
    if (this.screen?.back()) return
    if (this.stack.length > 1) return this.close()
    if (this.railed) this.rail.open()
    else this.host.quit()
  }

  private get railed() { return !!this.screen?.menu && this.rail.items.length > 0 }

  // ── Behind another app, and back ────────────────────

  hidden() {
    this.left = Date.now()
    this.screen?.hidden()
  }

  shown() {
    if (!this.left) return
    const away = Date.now() - this.left
    this.left = 0
    // (the television was off: what is new since)
    if (away > 3_600_000 && this.railed) this.start()
    else this.screen?.shown()
    redraw()
  }

  /** A word to the viewer, long enough to be read */
  say(text: string) {
    this.word = text
    this.worded = true
    clearTimeout(this.hush)
    this.hush = window.setTimeout(() => {
      this.worded = false
      redraw()
    }, 2000 + (text.length * 1000) / 22)
    redraw()
  }

  // ── What is seen ────────────────────────────────────

  /** « Auto »: dark in the evening and at night, by the television's own clock */
  get clear() {
    if (this.screen?.overVideo) return false
    const hour = new Date().getHours()
    return this.look === 'clair' || (this.look !== 'sombre' && hour >= 8 && hour <= 18)
  }

  draw() {
    const { screen, rail, railed, word, worded } = this
    if (!screen) return null
    return (
      <div class={`${this.clear ? 'clair' : 'sombre'}${screen.overVideo ? ' video' : ''}`}>
        <div class="page">
          <div key={screen.id} class={screen.overVideo ? 'shown' : 'shown come'}>{screen.draw(!rail.opened)}</div>
          {railed && rail.draw()}
          {screen.clock && <div class={`clock ${screen.clock}`}>{hourAt(nowSeconds())}</div>}
          <div class={worded ? 'toast on' : 'toast'}><span>{word}</span></div>
          <div class="spoken" aria-live="assertive">{worded ? word : rail.opened ? rail.spoken : screen.spoken}</div>
        </div>
      </div>
    )
  }
}

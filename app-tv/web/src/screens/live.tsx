import type { App } from '../app'
import { hourAt, nowSeconds } from '../hours'
import type { Job } from '../job'
import type { Key } from '../key'
import type { Card, Live, Programme } from '../net/model'
import { Buttons, type Button } from '../parts/buttons'
import { indexOf, Shelves } from '../parts/shelves'
import { Video, type Told } from '../player/video'
import { Screen } from '../screen'
import { Picture } from '../ui/draw'
import { overVideo } from '../ui/pointer'
import './live.css'

/** A channel, and those next to it. `from`: the shelf or the list it was opened from */
export class LiveScreen extends Screen {
  private video = new Video((what, why) => this.told(what, why))
  /** What Nexus said (app-tv/API.md) */
  private play: Live | null = null
  /** A picture was shown */
  private started = false
  private again = false
  private paused = false
  private down = false
  private word = ''
  private favorite: boolean
  private sub: string
  private logo?: string | null
  private now: Programme | null = null
  private label = ''
  private since = 0
  private stumbles = 0
  private fell = 0

  private awake = false
  private onButtons = false
  private buttons = new Buttons((id) => this.pressed(id), 18)
  private row = new Shelves((_, card) => this.chosen(card), 96)

  private asked?: Job
  private silence?: Job
  private stalled?: Job
  private programme?: Job
  private hiding?: Job

  constructor(app: App, private card: Card, private from: string | null) {
    super(app)
    this.favorite = !!card.favorite
    this.sub = card.sub ?? ''
    this.logo = card.logo
  }

  get menu() { return false }
  get overVideo() { return true }
  get clock() { return null }
  get spoken() {
    return this.down ? this.word : !this.awake ? '' : this.onButtons ? this.buttons.spoken : `${this.card.title}. ${this.row.spoken}`
  }

  enter(first: boolean) { if (first) this.tune(this.card) }

  leave() {
    this.halt()
    this.video.release()
    this.app.watched() // (« Récemment regardées »)
  }

  hidden() { this.halt() }
  shown() { this.tune(this.card) }

  // ── A channel ───────────────────────────────────────

  /** Its name shows at once; `wait`: before Nexus is asked (several channels passed one after the other) */
  private tune(card: Card, wait = 0) {
    this.halt()
    this.card = card
    this.stumbles = 0
    this.sub = card.sub ?? ''
    this.favorite = !!card.favorite
    this.logo = card.logo
    this.dress()
    this.toRow()
    this.wake()
    this.asked = this.scope.run(async (job) => {
      if (wait) await job.wait(wait)
      await this.look(job, [])
    })
  }

  private halt() {
    for (const job of [this.asked, this.silence, this.stalled, this.programme]) job?.cancel()
    this.play = null
    this.started = this.again = this.paused = this.down = false
    this.now = null
    this.word = 'Connexion à la chaîne…'
    this.video.stop()
    this.dress()
  }

  /** `tried`: the streams that did not play */
  private async look(job: Job, tried: string[], why?: string) {
    const { data, error } = await job.of(this.api.post<Live>('/api/tv/live', { id: this.card.id, tried, from: this.from, why }, 100))
    if (!data) return this.dead(error)
    this.play = data
    this.card = { ...this.card, title: data.title }
    this.sub = data.sub ?? ''
    this.favorite = data.favorite
    this.logo = data.logo
    this.follow(data.now ?? null, data.next ?? null)
    if (!this.row.rows && data.row?.items.length) {
      this.label = data.row.title
      this.row.show([{ id: 'row', title: '', style: 'zap', items: data.row.items }])
      this.toRow()
      if (this.awake && !this.down) this.onButtons = false
    }
    this.dress()
    this.video.play(data.url, 'hls', null)
    this.quiet()
  }

  /** Nothing at all for too long: another stream */
  private quiet() {
    this.silence?.cancel()
    this.silence = this.scope.run(async (job) => {
      await job.wait(25_000)
      this.broken('silence')
    })
  }

  private told(what: Told, why: string) {
    if (!this.play) return
    if (what === 'playing') {
      this.silence?.cancel()
      this.stalled?.cancel()
      this.started = true
      this.again = false
      this.wake()
    } else if (what === 'waiting') {
      if (!this.started) return
      this.stalled?.cancel()
      this.stalled = this.scope.run(async (job) => {
        await job.wait(2000)
        this.again = true
        this.wake()
      })
      this.quiet()
    } else if (what === 'paused') this.toggle(true)
    else if (what === 'over') this.broken('over')
    else if (what === 'broken') this.broken(why)
  }

  /** The next stream when this one never showed anything; all of them again when it stopped */
  private broken(why: string) {
    const { play, started } = this
    if (!play) return
    this.play = null // (what the video still says is about the one before)
    this.stalled?.cancel()
    this.silence?.cancel()
    this.video.stop()
    if (started) {
      this.stumbles = nowSeconds() - this.fell < 60 ? this.stumbles + 1 : 1
      this.fell = nowSeconds()
      if (this.stumbles > 3) return this.dead('La chaîne s’arrête sans cesse.')
    }
    this.again = true
    this.asked = this.scope.run((job) => this.look(job, started ? [] : play.tried, why))
  }

  private dead(message: string) {
    this.halt()
    this.down = true
    this.word = message
    this.dress()
    this.wake()
  }

  /** What is on, then what comes after it */
  private follow(now: Programme | null, next: Programme | null) {
    this.programme?.cancel()
    this.now = now
    if (now) this.programme = this.scope.run(async (job) => {
      await job.wait(Math.max(5, Math.min(now.end - nowSeconds(), 86_400)) * 1000)
      this.follow(next, null)
    })
  }

  // ── The controls ────────────────────────────────────

  private dress() {
    const { favorite } = this
    const list: Button[] = [
      { id: 'heart', icon: 'Heart', filled: favorite, name: favorite ? 'Retirer des favoris' : 'Ajouter aux favoris' },
      { id: 'all', label: 'Toutes les chaînes', icon: 'RadioTower', pad: 30 },
    ]
    this.buttons.show(this.down ? [{ id: 'retry', label: 'Réessayer', icon: 'Again', pad: 30 } as Button].concat(list) : list)
  }

  private pressed(id: string) {
    if (id === 'all') this.app.openPage('iptv')
    else if (id === 'retry') this.tune(this.card)
    else {
      this.favorite = !this.favorite
      this.dress()
      this.app.keep(this.card.id, this.favorite, true)
      this.app.say(this.favorite ? 'Ajoutée aux favoris' : 'Retirée des favoris')
      this.wake()
    }
  }

  private chosen(to: Card) {
    if (to.id !== this.card.id || this.down) this.tune(to)
    else if (this.started) this.hide()
  }

  private get near() { return this.row.rows?.[0]?.items ?? [] }

  /** The channel that plays stands under the focus */
  private toRow() { if (indexOf(this.near, this.card.id) >= 0) this.row.at(this.card.id) }

  private wake() {
    if (!this.awake) {
      this.awake = true
      this.onButtons = false
      this.toRow()
    }
    if (this.row.empty && this.down) this.onButtons = true
    this.hiding?.cancel()
    this.hiding = this.scope.run(async (job) => {
      await job.wait(5000)
      if (this.started && !this.paused) this.hide()
    })
  }

  private hide() {
    this.hiding?.cancel()
    this.awake = false
  }

  /** Up and down without the controls: the channel before, the one after */
  private zap(by: number) {
    const { near } = this
    const place = indexOf(near, this.card.id)
    if (place < 0) this.wake()
    else this.tune(near[(place + by + near.length) % near.length], 500)
  }

  /** A pause of a live: from the same picture if it was short, from now on otherwise */
  private toggle(to = !this.paused) {
    if (!this.started || to === this.paused) return this.wake()
    if (!to && nowSeconds() - this.since >= 20) return this.tune(this.card)
    this.paused = to
    this.since = nowSeconds()
    this.video.paused = to
    this.wake()
  }

  press(key: Key): boolean {
    const { awake } = this
    if (key === 'Toggle') this.toggle()
    else if (key === 'Play') this.toggle(false)
    else if (key === 'Pause') this.toggle(true)
    else if (key === 'Stop') this.app.close()
    else if (key === 'ChannelUp' || key === 'Previous') this.zap(-1)
    else if (key === 'ChannelDown' || key === 'Next') this.zap(1)
    else if (!awake && key === 'Up') this.zap(-1)
    else if (!awake && key === 'Down') this.zap(1)
    else if (!awake) this.wake()
    else if (this.onButtons ? this.buttons.press(key) : this.row.press(key)) {
      // (one of them may have hidden the controls, or left the page)
      if (this.awake && this.app.screen === this) this.wake()
    } else {
      if (key === 'Up') this.onButtons = true
      if (key === 'Down' && !this.row.empty) this.onButtons = false
      this.wake()
    }
    return true
  }

  back() {
    if (!this.awake || !this.started) return false
    this.hide()
    return true
  }

  // ── What is seen ────────────────────────────────────

  draw(here: boolean) {
    const { awake, now, down, paused, onButtons, logo } = this
    const live = this.started && !this.again && !paused
    return [
      // Before the picture: the channel's logo and what is going on
      !this.video.seen && (
        <div class="unseen">
          <Picture of={logo} class="live-logo" />
          <div class="live-word lines">{this.word}</div>
        </div>
      ),
      <div class="wakes" {...overVideo(() => this.wake(), () => (awake ? this.toggle() : this.wake()))} />,
      <div class={awake ? 'controls on' : 'controls'}>
        <div class="live-night" />
        <div class={now ? 'live-head on-air' : 'live-head'}>
          <div class={live ? 'pill live' : 'pill'}>{live && <i />}{paused ? 'EN PAUSE' : live ? 'EN DIRECT' : down ? 'HORS LIGNE' : 'CONNEXION…'}</div>
          <span class="live-sub">{this.sub}</span>
          <div class="live-title line">{this.card.title}</div>
        </div>
        {now && <div class="live-now line">{hourAt(now.start)} – {hourAt(now.end)} · {now.title}</div>}
        <div class="live-buttons">{this.buttons.draw(here && awake && onButtons, () => this.point(true))}</div>
        <div class="live-label line">{this.label}</div>
        {this.row.draw(here && awake && !onButtons, 844, () => this.point(false))}
      </div>,
    ]
  }

  /** Pointed at */
  private point(buttons: boolean) {
    this.wake()
    this.onButtons = buttons
  }
}

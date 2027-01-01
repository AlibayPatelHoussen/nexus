import type { App } from '../app'
import { nowSeconds, stamp } from '../hours'
import type { Job } from '../job'
import type { Key } from '../key'
import { kept } from '../net/kept'
import type { Card, Conversion, Cue, PlayAsk, Playing, Previews, Season } from '../net/model'
import { Backdrop } from '../parts/backdrop'
import { Buttons, type Button } from '../parts/buttons'
import { Episodes } from '../parts/episodes'
import { Notice } from '../parts/notice'
import { Panel } from '../parts/panel'
import { GO, PlayBar } from '../parts/playbar'
import { Subtitles } from '../parts/subtitles'
import { Video, type Told } from '../player/video'
import { Screen } from '../screen'
import { overVideo } from '../ui/pointer'
import { redraw } from '../ui/redraw'
import './player.css'

/** « Langue et sous-titres »: what the panel holds */
export function panelName(titles: string[]): string {
  const last = titles.length - 1
  return last > 0 && titles[last] === 'Sous-titres' ? `${titles[last - 1]} et sous-titres` : titles.join(' et ')
}

/** A held key goes faster and faster: `n` = the steps already made */
export const faster = (n: number) => (n > 45 ? 8 : n > 24 ? 4 : n > 10 ? 2 : 1)

/** Nothing at all for this long: it does not play */
const SILENCE = 45_000

/** A film, an episode, a video. Nexus says how this television plays it (app-tv/API.md); this follows it to the end. */
export class PlayerScreen extends Screen {
  private video = new Video((what, why) => this.told(what, why))
  private play: Playing | null = null
  /** It played, at least a moment */
  private started = false
  /** A video was given to the television, and did not fail */
  private playing = false
  private paused = false
  /** The moment of the film; the one being chosen; the one asked of the video, not there yet */
  private at = 0
  private jump: number | null = null
  private landing: number | null = null
  private total = 0
  private saved = 0
  /** The ways this file did not play here */
  private failed: string[] = []
  private stumbles = 0
  private fell = 0
  /** Of the conversion running on the server */
  private converting: string | null = null

  /** The controls are shown; on the buttons, or on the line of the time */
  private awake = false
  private onButtons = false
  private title: string
  private backdrop?: string | null
  private bar = new PlayBar()
  private subtitles = new Subtitles()
  private buttons = new Buttons((id) => this.pressed(id), 18)
  private panel = new Panel((option) => this.choose(option.id, !!option.on), () => this.wake())
  private episodes = new Episodes(this.scope, {
    ask: (which) => this.api.get<Season>(`/api/tv/title/${this.of}/episodes?${which}`),
    trouble: (error) => {
      this.closeEpisodes()
      this.app.say(error)
    },
    closed: () => this.wake(),
    chosen: (id) => {
      this.closeEpisodes()
      if (id !== this.episode) this.toEpisode(id)
    },
  })
  private notice = new Notice(() => this.again(), 960)

  private asked?: Job
  private preparing?: Job
  private words?: Job
  private pictures?: Job
  private silence?: Job
  private landed?: Job
  private stalled?: Job
  private hiding?: Job
  private watch = 0

  /** `of`: the title, `episode`: null, the one Nexus chooses */
  constructor(app: App, private of: string, private episode: string | null, card: Card | null, private restart = false) {
    super(app)
    this.title = card?.title ?? ''
    this.backdrop = card?.back
  }

  get menu() { return false }
  get overVideo() { return true }
  get clock() { return null }
  get spoken() {
    if (this.notice.shown) return this.notice.spoken
    if (this.panel.opened) return this.panel.spoken
    if (this.episodes.opened) return this.episodes.spoken
    if (this.jump !== null) return `${stamp(this.jump)}, ${GO}`
    return this.awake && this.onButtons ? this.buttons.spoken : this.paused ? 'En pause' : ''
  }

  enter(first: boolean) {
    if (!first) return
    this.wake()
    this.begin({ restart: this.restart })
  }

  leave() {
    this.save()
    this.stopVideo()
    this.video.release()
    this.app.watched()
  }

  hidden() {
    this.asked?.cancel()
    if (!this.play) return
    this.save()
    this.stopVideo()
    this.play = null
  }

  shown() {
    if (this.notice.shown || this.play) return
    this.paused = this.bar.paused = false
    this.bar.waiting = true
    this.wake()
    this.begin(this.at > 0 ? { position: this.at } : { restart: this.restart })
  }

  // ── Asking Nexus ────────────────────────────────────

  private begin(more: Partial<PlayAsk>) {
    this.asked?.cancel()
    this.asked = this.scope.run(async (job) => {
      const { data: said, error } = await job.of(this.api.post<Playing>('/api/tv/play', { id: this.of, episodeId: this.episode, failed: this.failed, ...more }, 60))
      if (!said) return this.trouble(error)
      const was = this.play
      if (said.same && was) {
        // Only the words or the sound changed: the video goes on
        const { url, mode, format, offset, conversion, status } = was
        this.play = { ...said, url, mode, format, offset, conversion, status }
        this.video.sound(said.audio)
      } else {
        this.save()
        this.stopVideo()
        this.play = said
        this.converting = said.status ?? null
        this.at = this.bar.at = said.position
        this.total = this.bar.total = said.duration ?? 0
        this.bar.waiting = true
        this.bar.note = ''
        if (said.status) this.prepare(said)
        else this.start(said)
      }
      this.episode = said.save.episodeId ?? null
      this.dress(said)
      if (was?.cues !== said.cues) this.write(said)
    })
  }

  /** What is written, what can be chosen */
  private dress(said: Playing) {
    this.backdrop = said.art.back ?? this.backdrop
    this.title = said.title
    const list: Button[] = []
    if (said.panel.length) list.push({ id: 'panel', label: panelName(said.panel.map((one) => one.title)), icon: 'Captions', pad: 30 })
    if (said.save.episodeId) list.push({ id: 'episodes', label: 'Épisodes', icon: 'Episodes', pad: 30 })
    if (said.next) list.push({ id: 'next', label: 'Épisode suivant', icon: 'Next', pad: 30 })
    this.buttons.show(list)
    if (!list.length) this.onButtons = false
    this.bar.pictures = said.previews?.ready ? said.previews : null
    this.pictures?.cancel()
    if (!this.bar.pictures) this.pictures = this.scope.run(async (job) => {
      await job.wait(20_000)
      for (;;) {
        const { data } = await job.of(this.api.get<Previews>(said.previewsUrl))
        if (!data) return
        if (data.ready) {
          this.bar.pictures = data
          return
        }
        await job.wait(30_000)
      }
    })
  }

  private write({ cues }: Playing) {
    this.words?.cancel()
    this.subtitles.show([], 0)
    if (cues) this.words = this.scope.run(async (job) => {
      const { data } = await job.of(this.api.get<Cue[]>(cues, 120))
      if (data) this.subtitles.show(data, this.at)
      else this.app.say('Ces sous-titres ne peuvent pas être lus.')
    })
  }

  // ── The video ───────────────────────────────────────

  /** A file being converted: its first part has to be there */
  private prepare(said: Playing) {
    this.preparing = this.scope.run(async (job) => {
      for (;;) {
        const { data: state, status, error } = await job.of(this.api.get<Conversion>(said.status ?? ''))
        if (state?.ready) {
          this.bar.note = ''
          return this.start(said)
        }
        if (!state && status !== 404) return this.trouble(error)
        if (!state || state.failed) return this.broken('')
        this.bar.note = `Préparation de la vidéo…${state.percent == null ? '' : ` ${state.percent}\u00a0%`}`
        await job.wait(1000)
      }
    })
  }

  private start(said: Playing) {
    this.started = false
    this.playing = true
    this.paused = this.bar.paused = false
    this.landing = said.position
    this.video.sound(said.audio)
    // (a conversion still running looks like a live channel, begun by its end if nothing says otherwise)
    this.video.play(said.url ?? '', said.format, Math.max(0, said.position - said.offset))
    this.silence?.cancel()
    this.silence = this.scope.run(async (job) => {
      await job.wait(SILENCE)
      this.broken('silence')
    })
    clearInterval(this.watch)
    this.watch = window.setInterval(() => this.move(), 100)
  }

  private stopVideo() {
    for (const job of [this.landed, this.preparing, this.pictures, this.stalled, this.silence]) job?.cancel()
    clearInterval(this.watch)
    this.playing = this.started = false
    this.jump = this.landing = null
    this.bar.jumping = false
    this.video.stop()
    if (this.converting) this.api.tell(this.converting.replace('/status?', '?'), undefined, 'DELETE')
    this.converting = null
  }

  private told(what: Told, why: string) {
    if (!this.playing) return
    this.stalled?.cancel()
    if (what === 'playing') {
      this.silence?.cancel()
      this.landing = null
      if (!this.started) this.saved = this.at
      if (this.started && !this.bar.waiting) return
      this.started = true
      this.bar.waiting = false
      this.wake()
    } else if (what === 'waiting') {
      if (this.started) this.stalled = this.scope.run(async (job) => {
        await job.wait(1000)
        this.bar.waiting = true
        this.wake()
      })
    } else if (what === 'paused') this.toggle(true)
    else if (what === 'over') {
      // Cut before its end (a conversion that broke, the network): from there again
      if (this.total > 0 && this.total - this.at > 90) this.broken(`over at ${this.at} of ${this.total}`)
      else this.over()
    } else if (what === 'broken') this.broken(why)
    else {
      // This television plays the first sound of a file, whatever is asked: Nexus gives the one wanted alone, from now on
      kept.oneSound = true
      const { at } = this
      this.stopVideo()
      this.bar.waiting = true
      this.asked?.cancel()
      this.asked = this.scope.run(async (job) => {
        await job.of(this.app.hello())
        this.begin({ position: at, version: this.play?.version })
      })
    }
  }

  /** It does not play: another way if no picture came, the same again from the moment it stopped */
  private broken(why: string) {
    const said = this.play
    if (!said) return
    this.playing = false
    this.silence?.cancel()
    clearInterval(this.watch)
    this.video.stop()
    if (!this.started) {
      this.failed = this.failed.concat(said.mode)
      if (this.failed.length > 4) return this.trouble('Cette vidéo ne démarre pas sur cette télévision.')
    } else {
      this.stumbles = nowSeconds() - this.fell < 60 ? this.stumbles + 1 : 1
      this.fell = nowSeconds()
      if (this.stumbles > 3) return this.trouble('La vidéo s’arrête sans cesse. Vérifie la connexion de la télévision.')
    }
    this.bar.waiting = true
    this.begin({ position: this.at, version: said.version, why: why || undefined })
  }

  /** Ten times a second: what is said, the line of the time */
  private move() {
    const { play: said, bar } = this
    if (!said || !this.started) return
    if (said.duration == null && this.video.duration > 0) this.total = bar.total = said.offset + this.video.duration
    const now = said.offset + this.video.position
    // (still where it was before the jump)
    if (this.landing !== null && Math.abs(now - this.landing) > 12) return
    this.landing = null
    this.at = now
    if (this.subtitles.at(now)) redraw()
    // (the second written, not each part of it)
    if (this.jump === null && this.awake && Math.floor(now) !== Math.floor(bar.at)) {
      bar.at = now
      redraw()
    }
    if (Math.abs(now - this.saved) >= 10) this.save()
  }

  private save() {
    if (!this.play || !this.started) return
    this.saved = this.at
    const { id, episodeId } = this.play.save
    this.api.tell('/api/tv/progress', { id, episodeId, position: Math.floor(this.at), duration: Math.floor(this.total) })
  }

  // ── The end, another episode ────────────────────────

  private over() {
    if (this.total > 0) this.at = this.total
    this.save()
    const next = this.play?.next
    if (next) this.toEpisode(next.episodeId)
    else this.app.close()
  }

  private toEpisode(id: string) {
    this.save()
    this.episode = id
    this.failed = []
    this.stumbles = 0
    this.paused = this.bar.paused = false
    this.stopVideo()
    this.play = null
    this.at = 0
    this.words?.cancel()
    this.subtitles.show([], 0)
    this.bar.waiting = true
    this.onButtons = false
    this.wake()
    this.begin({})
  }

  private closeEpisodes() {
    this.episodes.close()
    this.wake()
  }

  private choose(id: string, on: boolean) {
    this.panel.close()
    this.wake()
    const said = this.play
    if (on || !said) return
    if (id.indexOf('v:') === 0) this.failed = [] // another file
    this.begin({ position: this.at, choose: id, version: said.version, key: said.key })
  }

  private trouble(message: string) {
    this.stopVideo()
    this.panel.close()
    this.episodes.close()
    this.hide()
    this.notice.show('Lecture impossible', message, 'Réessayer')
  }

  private again() {
    this.notice.hide()
    this.failed = []
    this.stumbles = 0
    this.play = null
    this.shown()
  }

  // ── The controls ────────────────────────────────────

  private wake() {
    if (!this.awake) {
      this.awake = true
      if (this.jump === null) this.bar.at = this.at
    }
    this.hiding?.cancel()
    this.hiding = this.scope.run(async (job) => {
      await job.wait(this.jump === null ? 4000 : 10_000) // (the time to look at the pictures)
      if (this.started && !this.paused && !this.bar.waiting && !this.panel.opened && !this.episodes.opened) this.hide()
    })
  }

  private hide() {
    this.hiding?.cancel()
    this.awake = this.onButtons = false
    this.forget()
  }

  private toButtons() {
    this.onButtons = true
    this.forget()
  }

  private pressed(button: string) {
    if (button === 'panel') this.openPanel()
    else if (button === 'episodes') {
      this.episodes.show(this.episode ?? '')
      this.awake = false
    } else if (this.play?.next) this.toEpisode(this.play.next.episodeId)
  }

  private openPanel() {
    const said = this.play
    if (!said?.panel.length) return
    this.forget()
    this.panel.show(said.panel, said.hint)
  }

  /** « OK »: to the moment chosen, and on from there; else a pause, or its end */
  private ok() { this.toggle(!this.land() && !this.paused) }

  private toggle(to: boolean) {
    if (!this.started) return
    if (to !== this.paused) {
      this.paused = this.bar.paused = to
      this.video.paused = to
      if (to) this.save()
    }
    this.wake()
  }

  // ── Jumps ───────────────────────────────────────────

  private hop(seconds: number) { this.aim((this.jump ?? this.at) + seconds) }

  /** A moment is chosen, and nothing more: « OK » goes there. Left (Back, a button, ten seconds without a key), it is forgotten */
  private aim(to: number) {
    if (!this.started || this.total <= 0) return
    this.jump = this.bar.at = Math.max(0, Math.min(to, this.total - 2))
    this.bar.jumping = true
    this.onButtons = false
    this.wake()
  }

  private forget() {
    if (this.jump === null) return
    this.jump = null
    this.bar.jumping = false
    this.bar.at = this.at
  }

  /** To the moment chosen; false: none was */
  private land(): boolean {
    const { jump: target, play: said, video } = this
    if (target === null || !said) return false
    this.at = target
    this.forget()
    const spot = target - said.offset
    if (said.conversion && (spot < 0 || (video.duration > 0 && spot > video.duration))) {
      // Outside of what is converted so far: converted again from there
      this.begin({ position: target, version: said.version })
    } else {
      this.landing = target
      video.seek(spot)
      this.landed?.cancel()
      this.landed = this.scope.run(async (job) => {
        await job.wait(6000)
        this.landing = null
      })
    }
    return true
  }

  press(key: Key, held: number): boolean {
    const { notice, panel, episodes, buttons } = this
    if (notice.shown) return notice.press(key)
    if (panel.opened) {
      panel.press(key)
      return true
    }
    if (episodes.opened) {
      episodes.press(key)
      return true
    }
    if (this.awake && this.onButtons && buttons.press(key)) {
      if (!panel.opened && !episodes.opened) this.wake()
      return true
    }
    switch (key) {
      case 'Left': case 'Right':
        if (this.awake && this.onButtons) this.wake()
        else this.hop((key === 'Left' ? -10 : 10) * faster(held))
        break
      case 'Rewind': this.hop(-30 * faster(held)); break
      case 'Forward': this.hop(30 * faster(held)); break
      case 'Ok': case 'Toggle': this.ok(); break
      case 'Play':
        this.land()
        this.toggle(false)
        break
      case 'Pause': this.toggle(true); break
      case 'Stop': this.app.close(); break
      case 'Next':
        if (this.play?.next) this.toEpisode(this.play.next.episodeId)
        else this.wake()
        break
      case 'Previous': this.hop(-this.total); break
      case 'Panel': case 'Menu': this.openPanel(); break
      case 'Down':
        if (this.awake && buttons.items.length) this.toButtons()
        this.wake()
        break
      case 'Up':
        if (this.awake && !this.onButtons && this.started && !this.paused) {
          this.hide()
        } else {
          this.onButtons = false
          this.wake()
        }
        break
      default: return false
    }
    return true
  }

  back(): boolean {
    if (this.notice.shown) return false
    if (this.panel.opened) this.panel.leave()
    else if (this.episodes.opened) this.episodes.leave()
    else if (this.jump !== null) {
      this.forget()
      this.wake()
    } else if (this.awake && this.started) this.hide()
    else return false
    return true
  }

  // ── What is seen ────────────────────────────────────

  draw() {
    const { notice, panel, episodes, bar, started, onButtons } = this
    const shown = this.awake && !episodes.opened && !panel.opened && !notice.shown
    return [
      !this.video.seen && <div class={notice.shown ? 'unseen dim' : 'unseen'}><Backdrop of={this.backdrop} x={0} y={0} w={1920} h={1080} /></div>,
      <div class="wakes" {...overVideo(() => this.wake(), () => (shown ? this.ok() : this.wake()))} />,
      <div class={shown ? 'controls on' : 'controls'}>
        <div class="night" />
        <div class="player-over line">{this.play?.over}</div>
        <div class="player-title line">{this.title}</div>
        {bar.draw(!onButtons, (seconds) => { this.aim(seconds); this.land() })}
        <div class="player-buttons">{this.buttons.draw(shown && onButtons, () => { this.toButtons(); this.wake() })}</div>
      </div>,
      // (the picture of the moment stands there while jumping)
      started && !bar.jumping && !episodes.opened && this.subtitles.draw(shown, panel.opened),
      episodes.draw(),
      notice.draw(true),
      panel.draw(),
    ]
  }
}

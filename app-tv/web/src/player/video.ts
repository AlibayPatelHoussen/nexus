import type Hls from 'hls.js'
import hlsFile from 'hls.js/dist/hls.min.js?url'
import type { Sound } from '../net/model'
import { old } from '../old'
import { awake, television } from '../television'
import { redraw } from '../ui/redraw'

/**
 * What becomes of a video: it plays · it waits for more · the television stopped it · it is over · it does not play (and
 * what the television says of it) · the sound asked is not one it can turn on
 */
export type Told = 'playing' | 'waiting' | 'paused' | 'over' | 'broken' | 'one sound'

/** A stream is read by the television itself, or by hls.js, which gives it the parts one by one */
type Way = 'own' | 'hls.js'
type Player = typeof Hls

/** The sounds of a file, for the televisions that show them to a page */
interface Tracks { length: number; [i: number]: { enabled: boolean; language: string } }

/** Under the page (index.html). Always the same one: a television has a single decoder. */
const box = document.createElement('video')
box.setAttribute('playsinline', '')

let loading: Promise<Player | null> | undefined
/** Loaded once something needs it: half a film's page */
const hlsJs = () => loading ??= new Promise((go) => {
  const file = document.createElement('script')
  file.onload = () => go((window as { Hls?: Player }).Hls ?? null)
  file.onerror = () => {
    loading = undefined
    go(null)
  }
  file.src = hlsFile
  document.head.appendChild(file)
})

/** Nothing at all for this long: the other way */
const PATIENCE = 12_000

/** What a film or a channel asks of the player of the television. Times in seconds of what it was given. */
export class Video {
  /** Its picture is there */
  seen = false
  private url = ''
  private ways: Way[] = []
  private why: string[] = []
  private hls: Hls | null = null
  private mended = false
  /** Where it has to begin, until it is there: some only go there once they play */
  private from: number | null = null
  private tries = 0
  private want: Sound | null = null
  /** The viewer paused it */
  private still = false
  /** It goes on since the last wait */
  private going = false
  private last = 0
  /** Moves with every video given: what is said of the one before is forgotten */
  private turn = 0
  private patience = 0

  constructor(private told: (what: Told, why: string) => void) {}

  get position() { return this.from ?? box.currentTime }

  /** 0: not known. Of a file being converted: what is there so far. */
  get duration() {
    if (box.duration && isFinite(box.duration)) return box.duration
    return box.seekable.length ? box.seekable.end(box.seekable.length - 1) : 0
  }

  get paused() { return this.still }
  set paused(to: boolean) {
    this.still = to
    if (to) box.pause()
    else this.go()
    awake(!to)
  }

  /** `from`: null, where it begins by itself (a channel: now) */
  play(url: string, format: string, from: number | null) {
    this.stop()
    const { lg, samsung, year } = television
    const own = lg || samsung || !!box.canPlayType('application/vnd.apple.mpegurl')
    // A channel holds anything: the television's own player reads more. A converted film is made for hls.js, with which
    // an LG keeps its 5.1 sound and both jump at once; those of before 2018 are too slow for it.
    const ways: Way[] = from === null || (lg && year < 2018) ? ['own', 'hls.js'] : ['hls.js', 'own']
    this.ways = format === 'hls' ? ways.filter((way) => (way === 'own' ? own : !!window.MediaSource)) : ['own']
    this.why = []
    this.url = url
    this.from = from || null
    this.still = false
    const place = document.getElementById('video')
    if (box.parentNode !== place) place?.appendChild(box)
    box.onloadedmetadata = box.ondurationchange = box.oncanplay = () => {
      this.there()
      this.pick(false)
    }
    box.onplaying = () => this.plays()
    box.ontimeupdate = () => {
      // (some say nothing when they go on after a wait)
      if (box.currentTime > this.last + .05 && !box.paused && !box.seeking) this.plays()
      this.last = box.currentTime
    }
    box.onseeked = () => { if (box.paused && this.seen) this.tell('playing') }
    box.onwaiting = () => {
      if (this.seen) this.tell('waiting')
      this.going = false
    }
    box.onpause = () => { if (!this.still && !box.ended && this.seen) this.tell('paused') }
    box.onended = () => this.tell('over')
    box.onerror = () => { if (box.error) this.failed(`error ${box.error.code} ${box.error.message || ''}`) }
    this.next()
  }

  seek(to: number) {
    this.going = false
    this.last = to
    box.currentTime = to
  }

  /** The sound track to turn on, once the file is read (null: the television's own choice) */
  sound(want: Sound | null | undefined) {
    this.want = want ?? null
    if (this.seen) this.pick(true)
  }

  stop() {
    this.turn++
    clearTimeout(this.patience)
    box.onloadedmetadata = box.ondurationchange = box.oncanplay = box.onplaying = box.ontimeupdate = box.onseeked = box.onwaiting = box.onpause = box.onended = box.onerror = null
    this.empty()
    this.seen = false
    awake(false)
  }

  release() {
    this.stop()
    box.parentNode?.removeChild(box)
  }

  // ── One way after the other ─────────────────────────

  private empty() {
    this.hls?.destroy()
    this.hls = null
    this.going = false
    this.last = 0
    this.tries = 0
    this.mended = false
    if (box.getAttribute('src') === null) return
    box.pause()
    box.removeAttribute('src')
    box.load()
  }

  private next() {
    const turn = ++this.turn
    clearTimeout(this.patience)
    const way = this.ways.shift()
    if (!way) return this.tell('broken', this.why.join(' · '))
    this.empty()
    if (this.ways.length) this.patience = window.setTimeout(() => this.failed('nothing came'), PATIENCE)
    if (way === 'own') {
      box.src = this.url
      return this.go()
    }
    void hlsJs().then((player) => {
      if (turn !== this.turn) return
      if (!player?.isSupported()) return this.failed('no hls.js here')
      this.read(player)
    })
  }

  private read(player: Player) {
    const hls = this.hls = new player({
      startPosition: this.from ?? -1,
      enableWorker: !old,
      // A television has little room for what comes next, and a good connection
      maxBufferLength: 12, maxMaxBufferLength: 40, maxBufferSize: 40_000_000, backBufferLength: 8, abrEwmaDefaultEstimate: 5_000_000,
      // Nexus holds the question for a part it is still converting
      fragLoadPolicy: {
        default: {
          maxTimeToFirstByteMs: 60_000, maxLoadTimeMs: 120_000,
          timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
        },
      },
    })
    hls.on(player.Events.ERROR, (_, { fatal, type, details, response, error }) => {
      if (!fatal || hls !== this.hls) return
      if (type === player.ErrorTypes.MEDIA_ERROR && !this.mended) {
        this.mended = true
        return hls.recoverMediaError()
      }
      this.failed(`hls.js ${details} ${response?.code ?? ''} ${error?.message ?? ''}`)
    })
    hls.loadSource(this.url)
    hls.attachMedia(box)
    this.go()
  }

  private failed(why: string) {
    this.why.push(`${why} at ${Math.round(this.position)}`.replace(/https?:\/\/\S+|\/api\/\S+/g, '…'))
    if (this.seen) this.ways = [] // (it can play this one)
    this.next()
  }

  // ── What the television says ────────────────────────

  private tell(what: Told, why = '') {
    if (what === 'broken' || what === 'over') this.turn++
    this.told(what, why.slice(0, 300))
    redraw()
  }

  private go() {
    const { turn } = this
    // (the oldest ones promise nothing; asked for another one meanwhile, it says so: that is no trouble)
    const asked = box.play() as Promise<void> | undefined
    asked?.then(() => {}, (error: Error) => {
      if (turn === this.turn && error.name === 'NotAllowedError' && !this.still) this.tell('paused')
    })
  }

  private plays() {
    if (this.going || !this.there()) return
    clearTimeout(this.patience)
    this.going = true
    this.seen = true
    awake(!this.still)
    this.pick(true)
    this.tell('playing')
  }

  /** At the moment it has to begin; else it is sent there */
  private there(): boolean {
    if (this.from === null) return true
    if (box.seeking) return false
    if (Math.abs(box.currentTime - this.from) < 8 || this.tries > 3) {
      this.from = null
      return true
    }
    if (box.duration >= this.from) {
      this.tries++
      box.currentTime = this.from
    }
    return false
  }

  /** `sure`: it plays, its sounds are known */
  private pick(sure: boolean) {
    const { want } = this
    if (!want || want.count < 2) return
    const tracks = (box as { audioTracks?: Tracks }).audioTracks
    let one = -1
    if (tracks?.length === want.count) one = want.index
    else for (let i = (tracks?.length ?? 0) - 1; i >= 0; i--) if (want.langs.indexOf(tracks![i].language.toLowerCase()) >= 0) one = i
    if (!tracks || one < 0) {
      if (sure && want.index > 0) this.tell('one sound')
      return
    }
    for (let i = 0; i < tracks.length; i++) if (tracks[i].enabled !== (i === one)) tracks[i].enabled = i === one
  }
}

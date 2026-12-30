import type { IBuffer, IMarker, Terminal } from '@xterm/xterm'
import { DOUBLE_TAP_MS, DOUBLE_TAP_SLOP } from '@/utils/doubleTap'

/*
 * The finger in the terminal. xterm 6 reads the wheel and the mouse only: on a touch screen nothing scrolled
 * and nothing could be selected.
 * - one finger scrolls: the text follows it to the pixel, glides once let go and gives a little at both ends;
 *   held on the scroll bar, it goes through the whole text. In a full-screen program (less, vim, htop…) it
 *   turns the wheel, like on a computer;
 * - a long press selects the word under the finger, which extends the selection while it stays down; then its
 *   two handles do. Two taps: the word; three: the whole line;
 * - a single tap stays the browser's: the keyboard, a link.
 * A touch goes no further than the terminal: the next versions of xterm listen to them on the document, and
 * would scroll a second time.
 */

const LONG_PRESS_MS = 500
/** Held that long on the scroll bar, a finger takes it */
const BAR_MS = 200
/** A finger that moved more is scrolling, not pressing (px) */
const SLOP = 10
/** How far around a handle a finger takes it (px) */
const REACH = 22
/** A handle's round end (kit: « Text Selection ») */
export const DROP = 16
/** Selecting this close to the top or the bottom of the terminal scrolls it (px) */
const EDGE = 28
/** Cells shown in the loupe on each side of the end that moves */
const AROUND = 6
/** iOS' deceleration (UIScrollView, normal): what is left of the speed after one millisecond */
const GLIDE = 0.998
/** The same, to fall into place on a whole row or come back from beyond an end */
const SETTLE = 0.988
/** A finger slower than that when it lifts lets nothing glide (px/ms) */
const STILL = 0.05
/** The speed at which a glide arrives (px/ms): down to none, its last pixels would take a second */
const ARRIVE = 0.02

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

/* ── What is under the finger ──────────────────────────────────────────────────────────────────── */

/** Cells are counted from the buffer's first one (row × columns + column); a range is [first, after the last[ */
export type Range = [number, number]
type Lines = Pick<IBuffer, 'getLine'>

const cellAt = (buf: Lines, cols: number, n: number) => buf.getLine(Math.floor(n / cols))?.getCell(n % cols)
/** The second cell of a wide character (Chinese, emoji): empty, no width of its own */
const isHalf = (buf: Lines, cols: number, n: number) => n % cols !== 0 && cellAt(buf, cols, n)?.getWidth() === 0
const charAt = (buf: Lines, cols: number, n: number) => cellAt(buf, cols, isHalf(buf, cols, n) ? n - 1 : n)?.getChars() ?? ''

/**
 * The word under the finger, or the closest one up to two cells away, followed over the rows it is wrapped on
 * (a long address, a path). A sign on its own counts as a word; null on an empty place.
 */
export function wordAt(buf: Lines, cols: number, n: number, separators: string): Range | null {
  const inWord = (i: number) => { const c = charAt(buf, cols, i); return c.trim() !== '' && !separators.includes(c) }
  const row = Math.floor(n / cols)
  const near = [0, 1, -1, 2, -2].map((d) => n + d).find((i) => Math.floor(i / cols) === row && inWord(i))
  if (near === undefined) return charAt(buf, cols, n).trim() ? [n, n + 1] : null
  // From one row to the next, the same word only if the line was wrapped there
  const joined = (i: number) => i % cols !== 0 || !!buf.getLine(i / cols)?.isWrapped
  let [from, to] = [near, near + 1]
  while (from > 0 && joined(from) && inWord(from - 1)) from--
  while (joined(to) && inWord(to)) to++
  return [from, to]
}

/** The whole line (every row it is wrapped on) up to its last character; null when it is empty */
export function lineAt(buf: Lines, cols: number, n: number): Range | null {
  let first = Math.floor(n / cols)
  let last = first
  while (first > 0 && buf.getLine(first)?.isWrapped) first--
  while (buf.getLine(last + 1)?.isWrapped) last++
  const from = first * cols
  let to = (last + 1) * cols
  while (to > from && !charAt(buf, cols, to - 1).trim()) to--
  return to > from ? [from, to] : null
}

/** Never half a wide character: its two cells go together */
export function wholeChars(buf: Lines, cols: number, [from, to]: Range): Range {
  return [isHalf(buf, cols, from) ? from - 1 : from, isHalf(buf, cols, to) ? to + 1 : to]
}

/** An end of a range, as a row and a limit between two cells: the last one after its character, never at the
 *  start of the next row */
function limit(r: Range, side: Side, cols: number): { row: number; col: number } {
  const n = side === 'start' ? r[0] : r[1] - 1
  return { row: Math.floor(n / cols), col: n % cols + (side === 'start' ? 0 : 1) }
}

/** The text around an end of the selection, in runs: selected (`on`) or not */
export function textAround(buf: Lines, cols: number, r: Range, side: Side): { text: string; on: boolean }[] {
  const { row, col } = limit(r, side, cols)
  const runs: { text: string; on: boolean }[] = []
  for (let c = col - AROUND; c < col + AROUND; c++) {
    const n = row * cols + c
    const there = c >= 0 && c < cols
    const on = there && n >= r[0] && n < r[1]
    const text = !there ? ' ' : isHalf(buf, cols, n) ? '' : charAt(buf, cols, n) || ' '
    const last = runs[runs.length - 1]
    if (last && last.on === on) last.text += text
    else runs.push({ text, on })
  }
  return runs
}

/* ── How it moves ──────────────────────────────────────────────────────────────────────────────── */

/** The finger's speed when it lifts (px/ms), over its last tenth of a second; none if it had stopped */
export function speedOf(moves: { y: number; t: number }[], now: number): number {
  const last = moves[moves.length - 1]
  if (!last || now - last.t > 60) return 0
  let i = moves.length - 1
  while (i > 0 && last.t - moves[i - 1].t <= 100) i--
  if (i === moves.length - 1 && i > 0) i--
  const ms = last.t - moves[i].t
  return ms > 0 ? (last.y - moves[i].y) / ms : 0
}

/** How far the text goes once let go at `speed` (px/ms), `into` px from a row `row` px high: to a whole row */
export function landing(speed: number, into: number, row: number): number {
  const far = Math.abs(speed) < STILL ? 0 : speed * GLIDE / (1 - GLIDE)
  return Math.round((into + far) / row) * row - into
}

/** A place in the text (px from its beginning), in rows `row` px high: the first one shown, and what is left of
 *  it. The row cut is the last one, along the keys: at the top, the next one would come out of nowhere there */
export function rowAt(place: number, row: number): { top: number; into: number } {
  const top = Math.ceil((place - 0.05) / row)         // (many small steps add up to a hair more than a whole row)
  return { top, into: place - top * row }
}

/** Pulled `by` px beyond an end, how much it gives (iOS' rubber band, in a view `size` px high) */
export function give(by: number, size: number): number {
  return Math.sign(by) * (1 - 1 / (Math.abs(by) * 0.55 / size + 1)) * size
}

/* ── The gestures ──────────────────────────────────────────────────────────────────────────────── */

export type Side = 'start' | 'end'

export interface TouchView {
  /** Some text is selected with the finger: its handles and its menu are ours */
  selecting: boolean
  /** What the menu points at, in the box (px): the part of the selection in sight, or an empty place that was
   *  pressed (`text` false). Null while something moves, or closed */
  menu: { left: number; right: number; top: number; bottom: number; text: boolean; all: boolean } | null
  /** The end being moved, which the finger hides: where it is in the box (px), and the text around it */
  loupe: { x: number; y: number; text: { text: string; on: boolean }[] } | null
  /** Scrolled well above the end */
  away: boolean
}

export interface TerminalTouch {
  selectAll: () => void
  /** The selection and the menu go */
  clear: () => void
  toEnd: () => void
  dispose: () => void
}

/** Listens to the fingers on `term`. `handles` are placed here, frame by frame, in `box` (which holds the terminal). */
export function terminalTouch(term: Terminal, { box, handles, onView }: {
  box: HTMLElement
  handles: Record<Side, HTMLElement>
  onView: (view: TouchView) => void
}): TerminalTouch {
  const root = term.element!
  const host = root.parentElement!
  const screen = root.querySelector<HTMLElement>('.xterm-screen')!
  const bar = root.querySelector<HTMLElement>('.scrollbar.vertical')
  const slider = bar?.querySelector<HTMLElement>('.slider')

  /** press: a finger down, nothing decided yet. bar: it holds the scroll bar. select: held, it extends the
   *  selection. handle: it moves one end. off: not ours (two fingers) until every finger is up */
  let mode: 'idle' | 'press' | 'scroll' | 'bar' | 'select' | 'handle' | 'off' = 'idle'
  let at = { x: 0, y: 0 }                             // the finger
  let from = { x: 0, y: 0, t: 0 }                     // where and when it came down
  let moves: { y: number; t: number }[] = []
  let moved = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let taps = { n: 0, x: 0, y: 0, t: -Infinity }
  let lifted = -Infinity

  let into = 0                                        // px from the first row shown (never more than one row before it)
  let beyond = 0                                      // px pulled beyond an end
  let turned = 0                                      // px not yet turned into a step of the wheel
  let drawing = false                                 // rows asked to xterm, not on screen yet
  let raf = 0                                         // what moves by itself (a glide…), 0 at rest
  let pace = 0                                        // the speed of a glide (px/ms)…
  let caught: number | null = null                    // …when the finger came down on it: it stops it
  const cell = { w: 1, h: 1 }

  let mine = false                                    // the selection was made with the finger
  let all = false
  let ours = false                                    // xterm's events caused here
  let closed = false                                  // the menu, by a tap on the selection
  let blank: { x: number; y: number } | null = null   // the empty place pressed
  let held: { row: IMarker; col: number; length: number } | null = null   // what the finger extends from
  let side: Side = 'end'                              // the end it moves
  let grab = { x: 0, y: 0 }                           // from the end of the text to the finger holding its handle
  let kept: { range: Range; text: string } | null = null
  let cols = term.cols
  let shown = ''

  const buffer = () => term.buffer.active
  /** xterm draws the selection and moves it when old rows go: always asked to it */
  const selection = (): Range | null => {
    const p = mine ? term.getSelectionPosition() : undefined
    return p ? [p.start.y * term.cols + p.start.x, p.end.y * term.cols + p.end.x] : null
  }
  const reportsWheel = () => !['none', 'x10'].includes(term.modes.mouseTrackingMode)
  /** A program that has the whole screen, or the mouse: the wheel is its own */
  const program = () => reportsWheel() || buffer().type === 'alternate'

  function measure(): DOMRect {
    const r = screen.getBoundingClientRect()
    cell.w = r.width / term.cols || 1
    cell.h = r.height / term.rows || 1
    return r
  }
  /** The cell under a point; `edge`: the closest limit between two cells instead */
  function under(p: { x: number; y: number }, edge = false): number {
    const r = measure()
    const row = clamp(Math.floor((p.y - r.top) / cell.h), 0, term.rows - 1)
    const x = (p.x - r.left) / cell.w
    return (buffer().viewportY + row) * term.cols + (edge ? clamp(Math.round(x), 0, term.cols) : clamp(Math.floor(x), 0, term.cols - 1))
  }

  /* Drawing: whole rows are xterm's, the rest is a translation. New rows and their translation go on screen in
     the same frame (onRender), or the text would shake */
  function draw() {
    if (drawing) return
    const dpr = window.devicePixelRatio || 1
    const y = Math.round((into + (beyond && give(beyond, host.clientHeight))) * dpr) / dpr
    screen.style.transform = y ? `translate3d(0, ${-y}px, 0)` : ''
    place()
  }

  /** Where an end of the selection is, in the box: the top of its row */
  function spot(r: Range, which: Side): { x: number; y: number; seen: boolean } {
    const s = measure()
    const b = box.getBoundingClientRect()
    const { row, col } = limit(r, which, term.cols)
    const seen = row - buffer().viewportY
    return { x: s.left - b.left + col * cell.w, y: s.top - b.top + seen * cell.h, seen: seen >= 0 && seen < term.rows }
  }

  function place() {
    const r = selection()
    for (const which of ['start', 'end'] as const) {
      const el = handles[which]
      const p = r && spot(r, which)
      el.style.visibility = p?.seen ? 'visible' : 'hidden'
      if (!p) continue
      el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`
      el.style.height = `${cell.h}px`
    }
  }

  function menuAt(): TouchView['menu'] {
    if (mode !== 'idle' || raf) return null
    const r = blank || closed ? null : selection()
    if (!blank && !r) return null
    const b = box.getBoundingClientRect()
    if (!r) {
      const [x, y] = [blank!.x - b.left, blank!.y - b.top]
      return { left: x, right: x, top: y, bottom: y, text: false, all: false }
    }
    const [start, end] = [spot(r, 'start'), spot(r, 'end')]
    const s = measure()
    const [first, last] = [s.top - b.top, s.bottom - b.top]
    if (start.y > last - 1 || end.y + cell.h < first + 1) return null
    const oneRow = Math.abs(start.y - end.y) < 1
    return {
      left: oneRow ? start.x : s.left - b.left,
      right: oneRow ? end.x : s.right - b.left,
      top: Math.max(first, start.y) - (start.seen ? DROP : 0),
      bottom: Math.min(last, end.y + cell.h) + (end.seen ? DROP : 0),
      text: true, all,
    }
  }
  function loupeAt(): TouchView['loupe'] {
    const r = moved && (mode === 'select' || mode === 'handle') ? selection() : null
    if (!r) return null
    const { x, y } = spot(r, side)
    return { x, y, text: textAround(buffer(), term.cols, r, side) }
  }
  function emit() {
    const b = buffer()
    const away = b.type === 'normal' && b.baseY - b.viewportY > term.rows / 2
    const view: TouchView = { selecting: mine, menu: menuAt(), loupe: loupeAt(), away }
    const now = JSON.stringify(view)
    if (now !== shown) { shown = now; onView(view) }
  }

  /* Scrolling */
  function halt() { cancelAnimationFrame(raf); raf = pace = 0 }
  /** Everything back on whole rows, at once */
  function stop() { halt(); into = beyond = 0; draw() }
  /** `step` once per frame, until it says no */
  function run(step: (ms: number) => boolean) {
    halt()
    let last = performance.now()
    const tick = (now: number) => {
      const id = raf
      const on = step(Math.max(0, now - last))
      last = now
      if (raf !== id) return                          // stopped meanwhile, or something else took over (a bounce)
      if (on) raf = requestAnimationFrame(tick)
      else { halt(); emit() }
    }
    raf = requestAnimationFrame(tick)
  }

  /** Goes d px towards the end (back when negative). What could not be done: an end was reached */
  function scrollBy(d: number): number {
    const b = buffer()
    const want = b.viewportY * cell.h + into + d
    const to = clamp(want, 0, b.baseY * cell.h)
    const first = rowAt(to, cell.h)
    into = first.into
    const rows = first.top - b.viewportY
    if (rows) { drawing = true; term.scrollLines(rows) }
    draw()
    return Math.abs(want - to) < 0.01 ? 0 : want - to
  }

  /** The program's wheel: a row of the finger's way is a step; three for one that reads the mouse, whose steps
   *  are about three lines (vim, tmux…) */
  function wheel(d: number) {
    const step = cell.h * (reportsWheel() ? 3 : 1)
    turned += d
    ours = true
    for (; Math.abs(turned) >= step; turned -= Math.sign(turned) * step) {
      screen.dispatchEvent(new WheelEvent('wheel', {
        deltaMode: WheelEvent.DOM_DELTA_LINE, deltaY: Math.sign(turned), clientX: at.x, clientY: at.y, bubbles: true, cancelable: true,
      }))
    }
    ours = false
  }

  function drag(d: number) {
    if (program()) { wheel(d); return }
    if (beyond) {
      const left = beyond + d
      if (left * beyond > 0) { beyond = left; draw(); return }
      beyond = 0
      d = left
    }
    const rest = scrollBy(d)
    if (rest && buffer().baseY) { beyond = rest; draw() }
  }

  /** Let go at `speed` (px/ms, towards the end when positive) */
  function letGo(speed: number) {
    if (beyond) run((ms) => { beyond = Math.abs(beyond) < 0.5 ? 0 : beyond * SETTLE ** ms; draw(); return beyond !== 0 })
    else if (!program()) glide(landing(speed, into, cell.h), Math.abs(speed) < STILL ? SETTLE : GLIDE)
    else if (Math.abs(speed) >= STILL) glide(speed * GLIDE / (1 - GLIDE), GLIDE, (d) => { wheel(d); return 0 })
  }
  function glide(far: number, rate: number, by = scrollBy) {
    const slows = -Math.log(rate)
    const past = Math.sign(far) * ARRIVE / slows       // it aims that much further, and stops on its way
    let left = far
    if (left) run((ms) => {
      const d = (left + past) * (1 - rate ** ms)
      const there = Math.abs(d) >= Math.abs(left)
      const rest = by(there ? left : d)
      left = there ? 0 : left - d
      pace = slows * (left + past)
      if (!rest) return !there
      if (buffer().baseY) bounce(pace)
      return false
    })
  }
  /** An end reached at full speed: a little beyond it, and back */
  function bounce(speed: number) {
    let t = 0
    run((ms) => {
      t += ms
      beyond = t < 700 ? speed * t * Math.exp(-t / 80) : 0
      draw()
      return beyond !== 0
    })
  }

  const separators = () => term.options.wordSeparator ?? ' '
  /** The scroll bar's handle is under the finger, while it shows */
  function onBar(): boolean {
    const r = slider && bar!.classList.contains('visible') ? slider.getBoundingClientRect() : null
    return !!r && at.x > r.left - REACH / 2 && at.y > r.top - REACH / 2 && at.y < r.bottom + REACH / 2
  }

  /* Selecting */
  function select(r: Range) {
    const [a, b] = wholeChars(buffer(), term.cols, r)
    const now = selection()
    blank = null
    closed = false
    if (now && now[0] === a && now[1] === b) return
    mine = true
    all = false
    ours = true
    term.select(a % term.cols, Math.floor(a / term.cols), b - a)
    ours = false
    place()
    emit()
  }
  function selectAll() {
    ours = true
    term.selectAll()
    ours = false
    mine = all = true
    closed = false
    blank = kept = null
    place()
    emit()
  }
  function clear() {
    mine = all = closed = false
    blank = kept = null
    ours = true
    if (term.hasSelection()) term.clearSelection()
    ours = false
    place()
    emit()
  }
  /** Another size, and xterm forgets the selection: what it was */
  function keep() {
    const range = all ? null : selection()
    kept = range && { range, text: term.getSelection() }
  }

  /** The finger extends from there: a marker follows its row when old ones go */
  function hold(n: number, length: number) {
    release()
    const b = buffer()
    held = { row: term.registerMarker(Math.floor(n / term.cols) - b.baseY - b.cursorY), col: n % term.cols, length }
  }
  function release() { held?.row.dispose(); held = null }

  function extend() {
    if (!held) return
    const n = under({ x: at.x - grab.x, y: at.y - grab.y }, true)
    const first = Math.max(0, held.row.line) * term.cols + held.col
    side = n < first ? 'start' : 'end'
    const r: Range = [Math.min(first, n), Math.max(first + held.length, n)]
    if (r[1] > r[0]) select(r)
  }
  /** Close to the top or the bottom: the text comes, faster and faster (px/ms) */
  function pull(): number {
    if (buffer().type === 'alternate') return 0
    const r = host.getBoundingClientRect()
    return (Math.min(0, at.y - r.top - EDGE) + Math.max(0, at.y - r.bottom + EDGE)) * 0.012
  }
  function reach() {
    extend()
    if (!raf && pull()) run((ms) => {
      const by = pull()
      if (by) { scrollBy(by * ms); extend() }
      return by !== 0
    })
  }

  function longPress() {
    if (mode !== 'press') return
    navigator.vibrate?.(10)
    moved = false
    if (onBar()) { mode = 'bar'; slider!.classList.add('active'); return }
    mode = 'select'
    grab = { x: 0, y: 0 }
    const word = wordAt(buffer(), term.cols, under(at), separators())
    if (word) { hold(word[0], word[1] - word[0]); select(word); return }
    // Nothing written there: « Coller », or the start of a selection if the finger moves
    clear()
    hold(under(at, true), 0)
    blank = { ...at }
  }

  /** The handle a finger takes: the closest one */
  function handleAt(): Side | null {
    const r = selection()
    if (!r) return null
    const b = box.getBoundingClientRect()
    let best: { side: Side; far: number } | null = null
    for (const which of ['start', 'end'] as const) {
      const p = spot(r, which)
      if (!p.seen) continue
      const dx = Math.abs(at.x - b.left - p.x)
      const y = at.y - b.top - p.y
      const dy = Math.max(0, (which === 'start' ? -DROP : 0) - y, y - cell.h - (which === 'end' ? DROP : 0))
      if (dx <= REACH && dy <= REACH / 2 && (!best || dx + dy < best.far)) best = { side: which, far: dx + dy }
    }
    return best?.side ?? null
  }

  /** True when the tap is ours (the browser does nothing with it) */
  function tapped(t: number, handle: boolean): boolean {
    const again = t - taps.t < DOUBLE_TAP_MS && Math.hypot(at.x - taps.x, at.y - taps.y) < DOUBLE_TAP_SLOP
    taps = { n: again ? taps.n + 1 : 1, ...at, t }
    if (caught !== null) { taps.n = 0; return true }   // it only stopped the text
    if (blank) { clear(); return true }
    const n = under(at)
    if (taps.n > 1 && !reportsWheel()) {
      const r = taps.n === 2 ? wordAt(buffer(), term.cols, n, separators()) : lineAt(buffer(), term.cols, n)
      if (r) { select(r); return true }
    }
    const r = selection()
    if (!r) return false
    if (handle || (n >= r[0] && n < r[1])) { closed = !closed; emit() } else clear()
    return true
  }

  /* The fingers */
  const finger = (e: TouchEvent) => { const t = e.changedTouches[0]; at = { x: t.clientX, y: t.clientY } }
  function onStart(e: TouchEvent) {
    e.stopPropagation()
    clearTimeout(timer)
    if (e.touches.length > 1) {
      if (mode !== 'idle' && mode !== 'off') finish(e, false)
      mode = 'off'
      emit()
      return
    }
    finger(e)
    from = { ...at, t: e.timeStamp }
    measure()
    moved = false
    caught = raf ? pace : null
    halt()
    const end = handleAt()
    mode = end ? 'handle' : 'press'
    if (end) {
      const r = selection()!
      const p = spot(r, end)
      const b = box.getBoundingClientRect()
      grab = { x: at.x - b.left - p.x, y: at.y - b.top - p.y - cell.h / 2 }
      hold(end === 'start' ? r[1] : r[0], 0)
    } else timer = setTimeout(longPress, onBar() ? BAR_MS : LONG_PRESS_MS)
  }
  function onMove(e: TouchEvent) {
    e.stopPropagation()
    if (mode === 'off' || mode === 'idle') return
    const was = at
    finger(e)
    const far = Math.hypot(at.x - from.x, at.y - from.y)
    if (mode === 'press' && far < SLOP) return
    if (e.cancelable) e.preventDefault()
    if (mode === 'press') {
      clearTimeout(timer)
      mode = 'scroll'
      turned = 0
      moves = [from, { y: at.y, t: e.timeStamp }]
      blank = null
      emit()                                           // from here: no jump of the first few pixels
    } else if (mode === 'scroll') {
      moves.push({ y: at.y, t: e.timeStamp })
      if (moves.length > 20) moves.shift()
      drag(was.y - at.y)
    } else if (mode === 'bar') {
      scrollBy((at.y - was.y) / Math.max(1, bar!.clientHeight - slider!.offsetHeight) * buffer().baseY * cell.h)
    } else if (moved || far > (blank ? SLOP : SLOP / 2)) {
      moved = true
      reach()
      emit()
    }
  }
  /** The gesture is over; `done` false: interrupted (another finger, a call…) */
  function finish(e: TouchEvent, done: boolean) {
    clearTimeout(timer)
    const was = mode
    mode = 'idle'
    release()
    slider?.classList.remove('active')
    if (was === 'scroll') {
      const speed = done ? -speedOf(moves, e.timeStamp) : 0
      // One flick after the other: faster and faster
      letGo(speed + (caught && speed * caught > 0 && e.timeStamp - from.t < 400 ? caught : 0))
    } else {
      halt()
      if (into || beyond) letGo(0)
    }
    keep()
    emit()
  }
  function onEnd(e: TouchEvent) {
    e.stopPropagation()
    lifted = performance.now()
    if (mode === 'off' || mode === 'idle') { if (!e.touches.length) mode = 'idle'; emit(); return }
    const done = e.type === 'touchend'
    const handle = mode === 'handle'
    const tap = done && !moved && (handle || mode === 'press')
    finish(e, done)
    if ((!tap || tapped(e.timeStamp, handle)) && e.cancelable) e.preventDefault()
    if (tap) keep()
  }
  // Android's long press is a right click for xterm (it moves its text field under the finger and takes the focus)
  const onContextMenu = (e: Event) => { if (mode !== 'idle') { e.preventDefault(); e.stopPropagation() } }
  // The mouse a browser makes up after a tap never leaves: the scroll bar would stay
  const onMouseOver = (e: Event) => { if (performance.now() - lifted < 1000) e.stopPropagation() }
  // xterm's own scroll bar jumps to a finger that only meant to scroll along the edge
  const onPointerDown = (e: PointerEvent) => { if (e.pointerType === 'touch' && bar?.contains(e.target as Node)) e.stopPropagation() }

  host.addEventListener('touchstart', onStart, { passive: true })
  host.addEventListener('touchmove', onMove, { passive: false })
  host.addEventListener('touchend', onEnd)
  host.addEventListener('touchcancel', onEnd)
  host.addEventListener('contextmenu', onContextMenu, true)
  host.addEventListener('mouseover', onMouseOver, true)
  host.addEventListener('pointerdown', onPointerDown, true)

  const subscriptions = [
    term.onRender(() => { drawing = false; draw(); emit() }),
    term.onScroll(() => emit()),
    // Typed: xterm goes back to the end (not for what it answers by itself to a program)
    term.onData(() => {
      if (ours) return
      blank = null
      if (mode !== 'scroll' && buffer().viewportY === buffer().baseY) stop()
      emit()
    }),
    term.onSelectionChange(() => {
      if (ours && term.hasSelection()) return
      mine = all = closed = false                     // a mouse's, or gone (typed, another screen)
      place()
      emit()
    }),
    term.onResize(() => {
      // The keyboard coming or going changes the number of rows
      const again = mine && !all && cols === term.cols ? kept : null
      const everything = mine && all
      cols = term.cols
      blank = null
      stop()
      queueMicrotask(() => {
        if (everything) selectAll()
        else if (again) {
          select(again.range)
          if (term.getSelection() === again.text) kept = again
          else clear()
        }
      })
    }),
    term.buffer.onBufferChange(() => stop()),
  ]
  place()

  return {
    selectAll,
    clear,
    toEnd() {
      const left = () => (buffer().baseY - buffer().viewportY) * cell.h - into
      const screens = 3 * measure().height
      let t = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? Infinity : 0
      run((ms) => {
        t += ms
        // From far away: only the last three screens go by
        if (t < 900 && left() > 1) { scrollBy(Math.max(left() - screens, left() * (1 - SETTLE ** ms))); return true }
        // Text may come faster than that: from the last row, xterm follows it
        into = beyond = 0
        term.scrollToBottom()
        draw()
        return false
      })
    },
    dispose() {
      halt()
      clearTimeout(timer)
      release()
      subscriptions.forEach((s) => s.dispose())
      host.removeEventListener('touchstart', onStart)
      host.removeEventListener('touchmove', onMove)
      host.removeEventListener('touchend', onEnd)
      host.removeEventListener('touchcancel', onEnd)
      host.removeEventListener('contextmenu', onContextMenu, true)
      host.removeEventListener('mouseover', onMouseOver, true)
      host.removeEventListener('pointerdown', onPointerDown, true)
      screen.style.transform = ''
    },
  }
}

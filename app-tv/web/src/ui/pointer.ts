import type { Key } from '../key'
import { television } from '../television'
import { redraw } from './redraw'

/*
 * LG's remote control points at the screen, and the browser of a Samsung moves a pointer with its arrows: what is
 * pointed at is looked at, a click presses it, the wheel goes up and down. Pointing never moves the page: it would
 * go on by itself, something else coming under the pointer each time.
 */

let press: (key: Key) => void = () => {}
let [x, y] = [-1, -1]
/** The pointer itself has moved (a browser also says so when the page moves under it) */
let really = false
/** What it was on already */
let under: EventTarget | null = null
let wheeled = 0
let hide = 0
let edge: { key: Key; timer: number } | null = null

/** Of what can be pressed; `look`: turns the focus to it */
export const aim = (look: () => void) => ({
  onMouseMove: (event: MouseEvent) => {
    event.stopPropagation()
    if (!really || event.currentTarget === under) return
    under = event.currentTarget
    look()
    redraw()
  },
  onClick: (event: MouseEvent) => {
    event.stopPropagation()
    look()
    press('Ok')
  },
})

/** Of what stands around: a click there */
export const onPress = (what: (event: MouseEvent) => void) => ({
  onClick: (event: MouseEvent) => {
    event.stopPropagation()
    what(event)
    redraw()
  },
})

/** Of a video: the pointer moves over it, presses it */
export const overVideo = (moves: () => void, presses: () => void) => ({
  onMouseMove: () => {
    if (!really) return
    moves()
    redraw()
  },
  ...onPress(presses),
})

/** A key was pressed: where the pointer stands no longer counts */
export function forgetPointer() { under = null }

/** Without a wheel, the edges of the screen go further */
function edgeAt(event: MouseEvent): Key | null {
  if (television.lg) return null
  const [w, h] = [window.innerWidth, window.innerHeight]
  if (event.clientY > h * .965) return 'Down'
  if (event.clientY < h * .02) return 'Up'
  return event.clientX > w * .985 ? 'Right' : event.clientX < w * .01 ? 'Left' : null
}

export function watchPointer(pressed: (key: Key) => void) {
  press = pressed
  // (an LG draws its pointer itself, and takes it away by itself)
  const wear = (on: boolean) => { document.body.className = on || television.lg ? 'pointed' : '' }
  wear(false)

  window.addEventListener('mousemove', (event) => {
    really = event.screenX !== x || event.screenY !== y
    x = event.screenX
    y = event.screenY
    if (!really) return
    wear(true)
    clearTimeout(hide)
    hide = window.setTimeout(() => wear(false), 5000)
    const key = edgeAt(event)
    if (key === (edge && edge.key)) return
    if (edge) clearInterval(edge.timer)
    edge = key && { key, timer: window.setInterval(() => { if (document.body.className) press(key) }, 450) }
  }, true)

  window.addEventListener('wheel', (event) => {
    const now = Date.now()
    if (now - wheeled < 160 || !(event.deltaY || event.deltaX)) return
    wheeled = now
    if (event.deltaY) press(event.deltaY > 0 ? 'Down' : 'Up')
    else press(event.deltaX > 0 ? 'Right' : 'Left')
  })
}

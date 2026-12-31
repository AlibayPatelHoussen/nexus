let draw = () => {}
let asked = false

/** Who draws the app */
export function drawnBy(how: () => void) { draw = how }

/** Something of what is seen has changed: drawn again, once, at the next image of the screen */
export function redraw() {
  if (asked) return
  asked = true
  requestAnimationFrame(() => {
    asked = false
    draw()
  })
}

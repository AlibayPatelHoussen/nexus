/*
 * The page is 1920 × 1080 whatever the television, and the sizes in the code and in the styles are those of DESIGN.md:
 * 100 of its pixels make 1 rem.
 */

let one = 1

/** Pixels of the television for one of the page */
export const scale = () => one

export function fit() {
  one = Math.min(window.innerWidth / 1920, window.innerHeight / 1080) || 1
  document.documentElement.style.fontSize = `${one * 100}px`
}

export const rem = (px: number) => `${Math.round(px * 1000) / 100000}rem`

export const at = (x: number, y: number, w?: number, h?: number) => ({
  left: rem(x), top: rem(y), ...(w === undefined ? null : { width: rem(w) }), ...(h === undefined ? null : { height: rem(h) }),
})

/** Moved by the television's graphics, without laying the page out again */
export const moved = (x: number, y: number) => {
  const to = `translate3d(${rem(x)}, ${rem(y)}, 0)`
  return { transform: to, WebkitTransform: to }
}

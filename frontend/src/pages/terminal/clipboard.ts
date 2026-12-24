/** A Mac or an iPad with a keyboard: ⌘V pastes, Ctrl+Maj+V is not a system shortcut there. */
export function isApple(nav: Navigator = navigator): boolean {
  return /Mac|iPhone|iPad|iPod/.test(nav.platform || nav.userAgent)
}

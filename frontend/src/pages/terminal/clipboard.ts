/**
 * Pasting into the terminal without Safari's « Coller » bubble each time.
 *
 * `navigator.clipboard.readText()` from a button: Chrome / Edge ask once and remember; Safari (every browser on
 * iPhone) and Firefox ask at every read, whatever was granted before. A paste the system makes itself
 * (⌘V, Ctrl+Maj+V, « Coller » of the edit menu) asks nothing: xterm gets it as a `paste` event.
 */

/** True where reading from a button is remembered (Chromium's `clipboard-read` permission, not refused). */
export async function clipboardReadRemembered(nav: Navigator = navigator): Promise<boolean> {
  if (!nav.clipboard?.readText || !nav.permissions?.query) return false
  try {
    const { state } = await nav.permissions.query({ name: 'clipboard-read' as PermissionName })
    return state !== 'denied'
  } catch {
    return false        // Safari, Firefox: no such permission, they ask each time
  }
}

/** A Mac or an iPad with a keyboard: ⌘V pastes, Ctrl+Maj+V is not a system shortcut there. */
export function isApple(nav: Navigator = navigator): boolean {
  return /Mac|iPhone|iPad|iPod/.test(nav.platform || nav.userAgent)
}

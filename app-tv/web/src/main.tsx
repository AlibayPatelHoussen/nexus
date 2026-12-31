import './old'
import { render } from 'preact'
import { App, type Host } from './app'
import { Held, keyOf, letterOf } from './key'
import { leave, prepare } from './television'
import { watchTrouble } from './trouble'
import { forgetPointer, watchPointer } from './ui/pointer'
import { drawnBy, redraw } from './ui/redraw'
import { fit } from './ui/stage'

prepare()
fit()

/** Opened by « Media Station X », where the address of this Nexus was typed (app-tv/web/README.md) */
const byMsx = /[?&]msx\b/.test(location.search)
const MSX = 'http://msx.benzac.de/'

// ── Out of the page ───────────────────────────────────

/** What stands before this page: it is the second one here (see « Back », below) */
const out = () => history.go(-2)

/** Media Station X would open Nexus again at once: not this time, says Nexus */
function toAddress() {
  const asked = new XMLHttpRequest()
  asked.onloadend = () => {
    out()
    setTimeout(() => { location.href = MSX }, 2000) // (nothing stood before it)
  }
  asked.open('POST', '/msx/stay')
  asked.send()
}

const host: Host = {
  toAddress: byMsx ? toAddress : null,
  quit() { if (!leave()) (this.toAddress ?? out)() },
  update() {
    const build = document.documentElement.getAttribute('data-build') ?? ''
    try {
      // (once for each version: a page that stays the same must not open for ever)
      if (sessionStorage.getItem('nexus-tele-from') === build) return
      sessionStorage.setItem('nexus-tele-from', build)
    } catch { return }
    location.reload()
  },
}

// ── The page ──────────────────────────────────────────

const app = new App(host)
const stage = document.getElementById('stage')!
watchTrouble(app.api)
drawnBy(() => render(app.draw(), stage))
window.addEventListener('resize', () => {
  fit()
  redraw()
})

// ── The remote control ────────────────────────────────

const held = new Held()
let backed = 0

window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey) return
  const key = keyOf(event.keyCode)
  const letter = letterOf(event.keyCode)
  if (!key && !letter) return
  event.preventDefault()
  forgetPointer()
  if (!key) return void app.type(letter)
  const times = held.down(event.keyCode, key, Date.now())
  if (key === 'Back') backed = Date.now()
  if (times === null) return
  // (nothing to erase: a keyboard's way back)
  if (!app.press(key, times) && key === 'Erase') app.press('Back')
})
window.addEventListener('keyup', () => held.up())
watchPointer((key) => { app.press(key) })

// « Back » of a television's browser leaves the page it shows: this one stands before itself, and takes its place again
const HERE = 'nexus'
if (history.state !== HERE) history.pushState(HERE, '')
window.addEventListener('popstate', () => {
  if (history.state === HERE) return
  history.pushState(HERE, '')
  if (Date.now() - backed > 400) app.press('Back')
})

// ── Behind another app, and back ──────────────────────

const old = document as unknown as { webkitHidden?: boolean }
const seen = () => (document.hidden ?? old.webkitHidden ? app.hidden() : app.shown())
document.addEventListener(document.hidden === undefined ? 'webkitvisibilitychange' : 'visibilitychange', seen)

app.begin()

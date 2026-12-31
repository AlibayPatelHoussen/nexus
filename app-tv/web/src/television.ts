/* Which television this is, and what only its own system does: LG's webOS, Samsung's Tizen, else an ordinary browser. */

/** What webOS and Tizen put in the page (LG's is « PalmSystem », of the phones it comes from) */
interface Systems {
  PalmSystem?: { deviceInfo?: string; platformBack?: () => void }
  webOSSystem?: { deviceInfo?: string; platformBack?: () => void }
  tizen?: {
    application?: { getCurrentApplication(): { exit(): void } }
    tvinputdevice?: { registerKey(name: string): void }
  }
  webapis?: { appcommon?: { setScreenSaver(state: number): void; AppCommonScreenSaverState: { SCREEN_SAVER_ON: number; SCREEN_SAVER_OFF: number } } }
}
const systems = window as unknown as Systems
const agent = navigator.userAgent

const lg = /Web0S|webOS/i.test(agent) || !!systems.PalmSystem || !!systems.webOSSystem
const samsung = !lg && (/Tizen/i.test(agent) || !!systems.tizen)

/** Of the pages it shows: 38 is an LG of 2016, 120 one of 2025. An LG of before that has none (0). */
const chromium = Number(/Chrom(?:e|ium)\/(\d+)/.exec(agent)?.[1] ?? 0)
const tizen = Number(/Tizen (\d+(?:\.\d+)?)/.exec(agent)?.[1] ?? 0)

/** The year of its system */
const LG_YEARS: [chromium: number, year: number][] = [[120, 2025], [108, 2024], [94, 2023], [87, 2022], [79, 2021], [68, 2020], [53, 2018], [38, 2016], [0, 2014]]
const SAMSUNG_YEARS: [tizen: number, year: number][] = [[10, 2026], [9, 2025], [8, 2024], [7, 2023], [6.5, 2022], [6, 2021], [5.5, 2020], [5, 2019], [4, 2018], [3, 2017], [0, 2015]]
const yearOf = (years: [number, number][], version: number) => years.filter(([from]) => version >= from)[0][1]

function lgModel(): string {
  const said = (systems.webOSSystem ?? systems.PalmSystem)?.deviceInfo
  try { return (JSON.parse(said ?? '{}') as { modelName?: string }).modelName ?? '' } catch { return '' }
}

export const television = {
  lg, samsung,
  year: lg ? yearOf(LG_YEARS, chromium) : samsung && tizen ? yearOf(SAMSUNG_YEARS, tizen) : 0,
  /** What the phone shows of it */
  name: lg ? 'Télévision LG' : samsung ? 'Télévision Samsung' : 'Télévision',
  get model(): string {
    if (lg) return `LG ${lgModel() || `(${this.year})`}`
    return samsung ? `Samsung (${this.year})` : ''
  },
}

/** Samsung only gives these keys to a page that asks for them */
const WANTED = ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop', 'MediaRewind', 'MediaFastForward', 'MediaTrackPrevious', 'MediaTrackNext', 'ChannelUp', 'ChannelDown', 'Info', 'Caption']

export function prepare() {
  const keys = systems.tizen?.tvinputdevice
  // (a television without one of them refuses that one)
  if (keys) for (const name of WANTED) try { keys.registerKey(name) } catch { /* not on this remote control */ }
  if (samsung) {
    // Samsung's own functions, for its screen saver: given by the television in place of this file, else nothing
    const more = document.createElement('script')
    more.src = '$WEBAPIS/webapis/webapis.js'
    document.head.appendChild(more)
  }
}

/** While a video plays the television does not go to sleep (LG and the browsers know by themselves) */
export function awake(on: boolean) {
  const own = systems.webapis?.appcommon
  if (!own) return
  try { own.setScreenSaver(on ? own.AppCommonScreenSaverState.SCREEN_SAVER_OFF : own.AppCommonScreenSaverState.SCREEN_SAVER_ON) } catch { /* its own way then */ }
}

/** Out of the app, to the television's own menu; false: this one has no way of its own */
export function leave(): boolean {
  try {
    const app = systems.tizen?.application
    if (app) {
      app.getCurrentApplication().exit()
      return true
    }
    const own = systems.webOSSystem ?? systems.PalmSystem
    if (own?.platformBack) {
      own.platformBack()
      return true
    }
  } catch { /* not allowed to a page it only visits */ }
  return false
}

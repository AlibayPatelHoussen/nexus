import type { ComponentChildren } from 'preact'
import type { App } from './app'
import { Scope } from './job'
import type { Key } from './key'

/**
 * A page of the app. It is made of pieces (`parts/`) that are plain objects: they get the keys (`press`), keep what is
 * looked at, and say what is seen (`draw`). What a page or a piece does not do with a key goes to the one above it, up
 * to App. Everything is drawn again after a key, a wait or an answer of Nexus.
 */
export abstract class Screen {
  private static count = 0
  readonly id = ++Screen.count

  /** Ends with the page */
  readonly scope = new Scope()

  constructor(protected readonly app: App) {}

  protected get api() { return this.app.api }

  /** The menu stands at its left */
  get menu() { return true }

  /** Over a video everything is dark, whatever the appearance */
  get overVideo() { return false }

  /** What stands under the focus, for those who listen to their television */
  get spoken() { return '' }

  /** The colour of the clock (null: no clock) */
  get clock(): 'label' | 'white' | null { return 'label' }

  /** Shown: for the first time, or again */
  enter(_first: boolean) {}

  /** Another page is over it, or it is over (`last`) */
  leave(_last: boolean) {}

  /** `held`: how many times this key came again since it is down */
  press(_key: Key, _held: number): boolean { return false }
  back(): boolean { return false }

  /** From a keyboard plugged into the television */
  type(_letter: string): boolean { return false }

  /** The person went to another app, came back */
  hidden() {}
  shown() {}

  /** `here`: the keys are for this page (not for the menu over it) */
  abstract draw(here: boolean): ComponentChildren
}

import type { Job, Scope } from '../job'
import type { Key } from '../key'
import type { Answer } from '../net/api'
import { episodesShelf, type Season } from '../net/model'
import { Waiting } from '../ui/draw'
import { onPress } from '../ui/pointer'
import { EPISODE } from './cards'
import { Shelves } from './shelves'
import { Tabs } from './tabs'
import './episodes.css'

/** The episodes, over the film. `ask` gives a season: `tab=…`, or the one that holds an episode, `around=…` */
export class Episodes {
  opened = false
  private up = false
  private playing = ''
  private asked?: Job
  private tabs: Tabs
  private shelves = new Shelves((_, card) => this.how.chosen(card.id), 96)

  constructor(private scope: Scope, private how: {
    ask: (which: string) => Promise<Answer<Season>>
    trouble: (error: string) => void
    closed: () => void
    chosen: (id: string) => void
  }) {
    this.tabs = new Tabs(scope, (id) => this.season(`tab=${encodeURIComponent(id)}`), 1728)
  }

  get spoken() { return this.up ? this.tabs.spoken : this.shelves.spoken }

  show(episode: string) {
    this.playing = episode
    this.up = false
    this.opened = true
    this.season(`around=${episode}`)
  }

  close() { this.opened = false }

  private season(which: string) {
    this.asked?.cancel()
    this.asked = this.scope.run(async (job) => {
      const { data, error } = await job.of(this.how.ask(which))
      if (!data) return this.how.trouble(error)
      this.tabs.show(data.tabs, data.tab)
      this.shelves.show([episodesShelf(data.episodes)])
      this.shelves.at(this.playing)
    })
  }

  press(key: Key): boolean {
    if (this.up ? this.tabs.press(key) : this.shelves.press(key)) return true
    if (key === 'Up' && !this.up && this.tabs.shown) this.up = true
    else if (key === 'Down' && this.up) {
      this.tabs.settle()
      this.up = false
    } else if (key === 'Menu' || key === 'Panel') this.leave()
    else return false
    return true
  }

  leave() {
    this.close()
    this.how.closed()
  }

  draw() {
    const { opened, up, tabs, shelves } = this
    return (
      <div class={opened ? 'episodes on' : 'episodes'} {...onPress(() => this.leave())}>
        <div class="night" />
        <div class="episodes-in">
          {tabs.shown ? tabs.draw(opened && up, 96, 562, () => { this.up = true }) : <div class="shelf-title" style={{ left: '.96rem', top: '5.7rem' }}>Épisodes</div>}
          {shelves.draw(opened && !up, 645, () => { this.up = false })}
          {opened && !shelves.rows && <Waiting rows={[[662, EPISODE]]} left={96} />}
        </div>
      </div>
    )
  }
}

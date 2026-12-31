import type { Key } from '../key'
import type { MenuItem, User } from '../net/model'
import { Face, Icon, Logo } from '../ui/draw'
import type { Lucide } from '../ui/lucide'
import { aim, onPress } from '../ui/pointer'
import { rem } from '../ui/stage'
import { indexOf } from './shelves'
import './rail.css'

const ICONS: Record<string, Lucide> = {
  recherche: 'Search', accueil: 'House', films: 'Film', series: 'Clapperboard', animes: 'Tv', youtube: 'SquarePlay', liste: 'ListPlus', iptv: 'RadioTower',
}
const iconOf = (id: string): Lucide => ICONS[id] || 'Settings'

/** The menu: icons at the left; it opens over the page */
export class Rail {
  items: MenuItem[] = []
  user: User = { name: '', initial: '' }
  current = ''
  opened = false
  private index = 0

  constructor(private chosen: (id: string) => void) {}

  get spoken() { return this.items[this.index]?.label ?? '' }

  open() {
    this.index = Math.max(0, indexOf(this.items, this.current))
    this.opened = true
  }

  close() { this.opened = false }

  press(key: Key): boolean {
    switch (key) {
      case 'Up': if (this.index <= 0) return false; this.index--; break
      case 'Down': if (this.index >= this.items.length - 1) return false; this.index++; break
      case 'Ok': if (this.items[this.index]) this.chosen(this.items[this.index].id); break
      case 'Right': case 'Menu': this.close(); break
      default: return false
    }
    return true
  }

  draw() {
    const { items, current, index, user, opened } = this
    const h = items.length * 70 + 18
    return [
      <div class={opened ? 'rail off' : 'rail'} style={{ top: rem(540 - h / 2), height: rem(h) }}>
        {items.map((item, i) => (
          <div key={item.id} class={item.id === current ? 'rail-icon on' : 'rail-icon'} {...aim(() => { if (opened) return; this.index = i; this.opened = true })}>
            <Icon of={iconOf(item.id)} size={31} width={2.1} />
          </div>
        ))}
      </div>,
      <div class={opened ? 'menu-veil on' : 'menu-veil'} {...onPress(() => this.close())} />,
      <div class={opened ? 'menu on' : 'menu'}>
        <Logo size={56} x={36} y={32} />
        <div class="menu-name">Nexus</div>
        {items.map((item, i) => (
          <div key={item.id} class={`menu-line${item.id === current ? ' on' : ''}${opened && i === index ? ' lit' : ''}`} style={{ top: rem(118 + i * 80) }} {...aim(() => { this.index = i })}>
            <Icon of={iconOf(item.id)} size={31} width={item.id === current || i === index ? 2.3 : 2.1} />
            <span class="line">{item.label}</span>
          </div>
        ))}
        <div class="menu-user">
          <Face initial={user.initial} size={52} text={25} x={18} y={18} />
          <div class="line">{user.name}</div>
        </div>
      </div>,
    ]
  }
}

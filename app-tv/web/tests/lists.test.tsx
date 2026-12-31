import { render } from 'preact'
import { describe, expect, it } from 'vitest'
import type { Key } from '../src/key'
import type { Card, Shelf } from '../src/net/model'
import { Shelves } from '../src/parts/shelves'
import { cueAt } from '../src/parts/subtitles'
import { Wall } from '../src/parts/wall'

const cards = (prefix: string, n: number): Card[] => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, act: 'title', title: `${prefix} ${i}` }))
const shelf = (id: string, n: number, more: Partial<Shelf> = {}): Shelf => ({ id, title: id, style: 'poster', items: cards(id, n), ...more })
const press = (one: { press(key: Key): boolean }, ...keys: Key[]) => keys.map((key) => one.press(key))
const drawn = (what: Parameters<typeof render>[0]) => {
  const place = document.createElement('div')
  render(what, place)
  return place
}

describe('rows of cards', () => {
  it('the focus goes along its row, and each row keeps its place', () => {
    const rows = new Shelves(() => {})
    expect(rows.press('Right')).toBe(false)
    rows.show([shelf('a', 3), shelf('b', 2)])
    expect(press(rows, 'Right', 'Right', 'Right')).toEqual([true, true, false])
    expect(rows.card?.id).toBe('a2')
    press(rows, 'Down', 'Right')
    expect(rows.card?.id).toBe('b1')
    expect(press(rows, 'Down', 'Up')).toEqual([false, true])
    expect(rows.card?.id).toBe('a2')
    expect(press(rows, 'Left', 'Left', 'Left')).toEqual([true, true, false])
  })

  it('read again, the focus stays on its card', () => {
    const rows = new Shelves(() => {})
    rows.show([shelf('a', 3), shelf('b', 3)])
    press(rows, 'Down', 'Right')
    const now = shelf('b', 3)
    now.items.unshift({ id: 'new', act: 'title', title: 'New' })
    rows.show([shelf('first', 1), shelf('a', 3), now])
    expect([rows.row, rows.card?.id]).toEqual([2, 'b1'])
    // The card is gone: the one now at its place; the row is gone: the last one
    rows.show([shelf('a', 3), { ...now, items: now.items.slice(0, 1) }])
    expect(rows.card?.id).toBe('new')
    rows.show([shelf('a', 3)])
    expect(rows.card?.id).toBe('a0')
  })

  it('« Tout voir » ends a row that has more', () => {
    const told: string[] = []
    const rows = new Shelves((_, card) => told.push(`${card.act} ${card.more}`))
    rows.show([shelf('a', 1, { more: 'of=films' })])
    press(rows, 'Right', 'Ok')
    expect(told).toEqual(['list of=films'])
  })

  it('only what is near is drawn', () => {
    const rows = new Shelves(() => {})
    rows.show([shelf('a', 200), ...['b', 'c', 'd', 'e', 'f'].map((id) => shelf(id, 5))])
    expect(drawn(rows.draw(true, 0)).querySelectorAll('.row')).toHaveLength(4)
    for (let i = 0; i < 100; i++) rows.press('Right')
    const place = drawn(rows.draw(true, 0))
    expect(place.querySelectorAll('.row:first-child .card').length).toBeLessThan(20)
    expect(place.querySelectorAll('.lit')).toHaveLength(1)
  })
})

describe('a long list', () => {
  it('goes by lines, and by screens', () => {
    const wall = new Wall(() => {})
    wall.show(cards('a', 20), 'poster', 200)
    expect(press(wall, 'Up', 'Left')).toEqual([false, false])
    press(wall, 'Right', 'Down')
    expect(wall.card?.id).toBe('a7')
    expect(wall.left).toBe(2)
    press(wall, 'Down', 'Down')
    // (the last line is shorter)
    expect(wall.card?.id).toBe('a19')
    expect(press(wall, 'Down', 'Right')).toEqual([false, false])
    wall.add(cards('b', 30))
    press(wall, 'ChannelDown')
    expect(wall.card?.id).toBe('b5')
    press(wall, 'ChannelUp', 'ChannelUp', 'ChannelUp', 'ChannelUp')
    expect(wall.card?.id).toBe('a1')
  })
})

it('the subtitle of a moment', () => {
  const said = (at: number) => cueAt([[1, 2, 'one'], [3, 5, 'two'], [4, 6, 'three']], at)?.[2]
  expect([0, 1, 1.9, 2, 2.5, 3, 4.5, 6].map(said)).toEqual([undefined, 'one', 'one', undefined, undefined, 'two', 'three', undefined])
})

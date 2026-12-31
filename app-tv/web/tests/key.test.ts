import { describe, expect, it } from 'vitest'
import { Held, keyOf, letterOf } from '../src/key'

describe('the keys of a remote control', () => {
  it('are known by their number, an LG’s and a Samsung’s', () => {
    expect([461, 10009, 27].map(keyOf)).toEqual(['Back', 'Back', 'Back'])
    expect([415, 19, 10252, 413].map(keyOf)).toEqual(['Play', 'Pause', 'Toggle', 'Stop'])
    expect([33, 34, 427, 428].map(keyOf)).toEqual(['ChannelUp', 'ChannelDown', 'ChannelUp', 'ChannelDown'])
    expect(keyOf(116)).toBeNull()
  })

  it('a keyboard plugged into the television writes', () => {
    expect([65, 90, 48, 105, 32, 116].map(letterOf)).toEqual(['a', 'z', '0', '9', ' ', ''])
  })
})

describe('a key held', () => {
  it('goes on at a pace one can follow, and counts', () => {
    const held = new Held()
    expect(held.down(39, 'Right', 1000)).toBe(0)
    expect(held.down(39, 'Right', 1050)).toBeNull()
    expect(held.down(39, 'Right', 1100)).toBe(1)
    expect(held.down(39, 'Right', 1200)).toBe(2)
    held.up()
    expect(held.down(39, 'Right', 1250)).toBe(0)
  })

  it('« OK » and « Retour » held are pressed once', () => {
    const held = new Held()
    expect(held.down(13, 'Ok', 1000)).toBe(0)
    expect(held.down(13, 'Ok', 1500)).toBeNull()
    expect(held.down(13, 'Ok', 2300)).toBeNull()
    // (a remote control that does not say when a key is let go)
    expect(held.down(13, 'Ok', 3300)).toBe(0)
  })

  it('another key begins again', () => {
    const held = new Held()
    held.down(39, 'Right', 1000)
    held.down(39, 'Right', 1100)
    expect(held.down(37, 'Left', 1120)).toBe(0)
  })
})

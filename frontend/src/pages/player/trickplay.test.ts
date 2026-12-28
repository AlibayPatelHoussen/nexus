import { describe, expect, it } from 'vitest'
import { trickplayTile } from './trickplay'

const info = { interval: 10, count: 250, cols: 10, rows: 10, aspect: 16 / 9, sheets: 3 }

describe('trickplayTile', () => {
  it('finds the sheet and the place of the picture of a time', () => {
    expect(trickplayTile(info, 0)).toEqual({ sheet: 1, x: 0, y: 0 })
    // 2 min 3 s → picture 12 (2 min): second row, third column
    expect(trickplayTile(info, 123)).toEqual({ sheet: 1, x: (2 / 9) * 100, y: (1 / 9) * 100 })
    // Picture 100 begins the second sheet
    expect(trickplayTile(info, 1000)).toEqual({ sheet: 2, x: 0, y: 0 })
    // Past the end: the last picture
    expect(trickplayTile(info, 99_999)).toEqual({ sheet: 3, x: (9 / 9) * 100, y: (4 / 9) * 100 })
  })
})

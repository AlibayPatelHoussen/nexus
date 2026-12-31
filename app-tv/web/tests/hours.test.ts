import { expect, it } from 'vitest'
import { hourAt, stamp } from '../src/hours'

it('writes a length', () => {
  expect([0, 9.9, 65, 3600, 3753, -4].map(stamp)).toEqual(['0:00', '0:09', '1:05', '1:00:00', '1:02:33', '0:00'])
})

it('writes the time of day', () => {
  expect(hourAt(new Date(2026, 0, 2, 9, 5).getTime() / 1000)).toBe('9:05')
  expect(hourAt(new Date(2026, 0, 2, 20, 55).getTime() / 1000)).toBe('20:55')
})

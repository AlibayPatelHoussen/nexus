import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useStatsHistory } from './useStatsHistory'
import type { SystemStats } from '@/types'

const sample = (rx: number, tx: number, at: number) => ({
  cpu: { usage: 10, cores: 4, model: '', speed: 0 },
  memory: { total: 100, used: 50, free: 50, usedPercent: 50 },
  network: { status: 'online', ip: '', interface: 'enp3s0', rx, tx, at },
}) as unknown as SystemStats

describe('useStatsHistory', () => {
  it('counts the rate between the server’s readings, whenever the samples arrive', () => {
    const { result, rerender } = renderHook(({ s }) => useStatsHistory(s), { initialProps: { s: sample(1_000, 5_000, 10_000) } })
    expect(result.current.down).toEqual([])                       // no rate without a previous reading
    rerender({ s: sample(1_000 + 3 * 2_048, 5_000 + 3 * 1_048_576, 13_000) })
    expect(result.current.down).toEqual([2_048])                   // 2 Ko/s received
    expect(result.current.up).toEqual([1_048_576])                 // 1 Mo/s sent (a film watched from the server)
  })

  it('a counter that went back (an interface gone, a restart): no rate rather than a wrong one', () => {
    const { result, rerender } = renderHook(({ s }) => useStatsHistory(s), { initialProps: { s: sample(9_000, 9_000, 0) } })
    rerender({ s: sample(100, 100, 3_000) })
    expect(result.current.down).toEqual([0])
  })
})

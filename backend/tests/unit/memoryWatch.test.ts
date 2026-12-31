import { logger } from '../../src/utils/logger'
import { startMemoryWatch } from '../../src/utils/memoryWatch'

describe('memory watch', () => {
  it('says once what fills the memory when it comes near the limit of pm2, and again after it went down', () => {
    jest.useFakeTimers()
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger)
    const MB = 1024 * 1024
    const held = (mb: number) => jest.spyOn(process, 'memoryUsage').mockReturnValue({ rss: mb * MB, heapUsed: 90 * MB, heapTotal: 0, external: 250 * MB, arrayBuffers: 0 })
    try {
      startMemoryWatch(500 * MB)
      held(300); jest.advanceTimersByTime(20_000)
      expect(warn).not.toHaveBeenCalled()
      held(420); jest.advanceTimersByTime(30_000)
      expect(warn.mock.calls).toEqual([[expect.stringMatching(/^Memory: 420 MB of the 500 .*JavaScript 90, files and buffers 250/)]])
      held(200); jest.advanceTimersByTime(10_000)
      held(460); jest.advanceTimersByTime(10_000)
      expect(warn).toHaveBeenCalledTimes(2)
      expect(startMemoryWatch(NaN)).toBeNull()        // without pm2
    } finally { jest.useRealTimers(); jest.restoreAllMocks() }
  })
})

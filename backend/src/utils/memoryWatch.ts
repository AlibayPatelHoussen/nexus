import { logger } from './logger'

const MB = 1024 * 1024

/**
 * pm2 starts Nexus again above its limit (`max_memory_restart` in ecosystem.config.cjs) and only writes how much memory
 * there was. Close to it, the log says what kind of memory it is: with the requests written around it, what filled it
 * can be found.
 */
export function startMemoryWatch(limit = Number(process.env.max_memory_restart)): NodeJS.Timeout | null {
  if (!(limit > 0)) return null                 // not under pm2: nothing would start it again
  let high = false
  return setInterval(() => {
    const { rss, heapUsed, external } = process.memoryUsage()
    if (rss > limit * 0.8 === high) return      // said once each time it goes up
    high = !high
    if (!high) return
    const [all, objects, buffers] = [rss, heapUsed, external].map((n) => Math.round(n / MB))
    logger.warn(`Memory: ${all} MB of the ${Math.round(limit / MB)} after which pm2 starts Nexus again (JavaScript ${objects}, files and buffers ${buffers}, pictures and libraries: the rest)`)
  }, 10_000).unref()
}

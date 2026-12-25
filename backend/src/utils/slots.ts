/**
 * Limits for heavy work started by a request (ffmpeg, ffprobe, Python scripts): at most `size` run at
 * once, the others wait their turn; and one run per key, shared by everyone asking for the same thing.
 */
export function slotLimiter(size: number) {
  let busy = 0
  const waiting: (() => void)[] = []
  return async function inSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (busy < size) busy++
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try { return await fn() } finally {
      const next = waiting.shift()
      if (next) next()
      else busy--
    }
  }
}

/** The run already going for this key, else a new one (forgotten once it ends). */
export function sharedRun<T>(runs: Map<string, Promise<T>>, key: string, fn: () => Promise<T>): Promise<T> {
  const going = runs.get(key)
  if (going) return going
  const run = fn()
  runs.set(key, run)
  void run.catch(() => {}).finally(() => { if (runs.get(key) === run) runs.delete(key) })
  return run
}

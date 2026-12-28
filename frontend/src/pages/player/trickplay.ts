import { useEffect, useState } from 'react'
import { getTrickplay, trickplaySheetUrl, type Trickplay } from '@/services/playbackService'

/** The picture showing time `t`: its sheet (from 1) and its place on it, as CSS percentages. */
export function trickplayTile(info: Trickplay, t: number): { sheet: number; x: number; y: number } {
  const i = Math.max(0, Math.min(info.count - 1, Math.round(t / info.interval)))
  const perSheet = info.cols * info.rows
  const within = i % perSheet
  const col = within % info.cols
  const row = Math.floor(within / info.cols)
  return {
    sheet: Math.floor(i / perSheet) + 1,
    x: info.cols > 1 ? (col / (info.cols - 1)) * 100 : 0,
    y: info.rows > 1 ? (row / (info.rows - 1)) * 100 : 0,
  }
}

const RETRY_MS = 5000
const GIVE_UP_MS = 10 * 60_000

/**
 * The pictures of a video's bar: asked when the video opens; the server makes them the first time
 * (a minute or two), so it is asked again every few seconds until they are there. Sheets loaded
 * ahead: the first picture shows at once when the bar is touched.
 */
export function useTrickplay(filePath: string, streamToken: string): { info: Trickplay; url: (n: number) => string } | null {
  const [info, setInfo] = useState<Trickplay | null>(null)
  useEffect(() => {
    setInfo(null)
    if (!filePath || !streamToken) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const started = Date.now()
    const ask = () => {
      getTrickplay(filePath).then((state) => {
        if (cancelled) return
        if (state.ready) {
          for (let n = 1; n <= state.info.sheets; n++) new Image().src = trickplaySheetUrl(filePath, n, streamToken)
          setInfo(state.info)
        } else if (!state.reason && Date.now() - started < GIVE_UP_MS) timer = setTimeout(ask, RETRY_MS)
      }).catch(() => { /* none: the bar without pictures */ })
    }
    ask()
    return () => { cancelled = true; if (timer) clearTimeout(timer) }
  }, [filePath, streamToken])
  return info ? { info, url: (n) => trickplaySheetUrl(filePath, n, streamToken) } : null
}

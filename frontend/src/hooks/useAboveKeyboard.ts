import { useEffect, useState, type RefObject } from 'react'

export interface VisibleArea {
  /** How far down to move the block for its top to be in sight (px) */
  top: number
  /** Its height, down to the keyboard (px) */
  height: number
  /** The same for a full-screen (fixed) block */
  screen: { top: number; height: number }
}

/** Smaller than any keyboard, and than the row of shortcuts an iPad shows with a hardware one */
const KEYBOARD = 50

/** The part of `block` (its place on screen, before any move) that the keyboard leaves in sight; null without one */
export function aboveKeyboard(block: { top: number }, vv: { offsetTop: number; height: number; scale: number }, full: number): VisibleArea | null {
  // Enlarged by two fingers, the visible part is smaller too
  if (Math.abs(vv.scale - 1) > 0.01 || full - vv.height < KEYBOARD) return null
  const top = Math.max(0, vv.offsetTop - block.top)
  return { top, height: Math.max(0, vv.offsetTop + vv.height - block.top - top), screen: { top: vv.offsetTop, height: vv.height } }
}

/**
 * Where a block that holds the focused field stays whole while the on-screen keyboard is up. iOS lays nothing
 * out again for it: the keyboard covers the bottom of the page, which only slides until the field is in sight.
 * `block`: an element that keeps its place (what is moved goes inside).
 */
export function useAboveKeyboard(block: RefObject<HTMLElement | null>): VisibleArea | null {
  const [area, setArea] = useState<VisibleArea | null>(null)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const read = () => {
      const el = block.current
      const next = el?.contains(document.activeElement)
        ? aboveKeyboard(el.getBoundingClientRect(), vv, Math.max(window.innerHeight, document.documentElement.clientHeight)) : null
      setArea((a) => (JSON.stringify(a) === JSON.stringify(next) ? a : next))
    }
    let frame = 0
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read) }
    vv.addEventListener('resize', read)
    vv.addEventListener('scroll', read)
    document.addEventListener('focusin', read)
    document.addEventListener('focusout', later)
    return () => {
      cancelAnimationFrame(frame)
      vv.removeEventListener('resize', read)
      vv.removeEventListener('scroll', read)
      document.removeEventListener('focusin', read)
      document.removeEventListener('focusout', later)
    }
  }, [block])
  return area
}

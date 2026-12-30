import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ArrowDown } from 'lucide-react'
import type { Terminal } from '@xterm/xterm'
import { spring } from '@/design/motion'
import { useCoarsePointer } from '@/hooks/useDevice'
import { cn } from '@/utils'
import { DROP, terminalTouch, type TerminalTouch, type TouchView } from './touch'

const NOTHING: TouchView = { selecting: false, menu: null, loupe: null, away: false }
const GAP = 8
/** Never takes the focus: the keyboard stays as it is, open or closed */
const keepFocus = { onMouseDown: (e: React.MouseEvent) => e.preventDefault() }

/**
 * What the finger does in the terminal (touch.ts): the handles and the menu of a selection, as iOS 26 draws
 * them (kit: « Text Selection », « Edit Menu »), the loupe over the text it hides, and the way back to the end
 * once scrolled away. To be placed in the box that holds the terminal.
 */
export default function TouchLayer({ term, raised, onSelecting, onCopy, onPaste }: {
  term: Terminal | null
  /** Something is at the bottom of the box: the button goes above it */
  raised: boolean
  onSelecting: (selecting: boolean) => void
  onCopy: () => void
  onPaste: () => void
}) {
  const layer = useRef<HTMLDivElement>(null)
  const start = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const touch = useRef<TerminalTouch | null>(null)
  const [view, setView] = useState(NOTHING)
  const coarse = useCoarsePointer()

  useEffect(() => {
    if (!term || !layer.current || !start.current || !end.current) return
    const t = terminalTouch(term, { box: layer.current, handles: { start: start.current, end: end.current }, onView: setView })
    touch.current = t
    return () => { touch.current = null; setView(NOTHING); t.dispose() }
  }, [term])

  const tell = useRef(onSelecting)
  tell.current = onSelecting
  useEffect(() => { tell.current(view.selecting) }, [view.selecting])

  const { menu, loupe } = view
  const choices = menu ? [
    ...(menu.text ? [{ label: 'Copier', act: onCopy }] : []),
    { label: 'Coller', act: () => { touch.current?.clear(); onPaste() } },
    ...(menu.all ? [] : [{ label: 'Tout sélectionner', act: () => touch.current?.selectAll() }]),
  ] : []

  return (
    <div ref={layer} className="absolute inset-0 pointer-events-none">
      <div ref={start} className="invisible absolute left-0 top-0" data-testid="terminal-selection-start" aria-hidden="true">
        <span className="absolute -left-px -top-1 bottom-0 w-0.5 rounded-pill bg-accent" />
        <span className="absolute -left-2 -top-[13px] size-4 rounded-full bg-accent" style={{ boxShadow: 'var(--shadow-thumb)' }} />
      </div>
      <div ref={end} className="invisible absolute left-0 top-0" data-testid="terminal-selection-end" aria-hidden="true">
        <span className="absolute -left-px top-0 -bottom-1 w-0.5 rounded-pill bg-accent" />
        <span className="absolute -left-2 -bottom-[13px] size-4 rounded-full bg-accent" style={{ boxShadow: 'var(--shadow-thumb)' }} />
      </div>
      <AnimatePresence>
        {coarse && view.away && (
          <motion.button key="end" type="button" aria-label="Revenir en bas" {...keepFocus} onClick={() => touch.current?.toEnd()}
            className={cn('glass glass-float absolute right-3 pointer-events-auto grid place-items-center size-11 rounded-full text-label', raised ? 'bottom-[76px]' : 'bottom-3')}
            initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6 }} whileTap={{ scale: 0.92 }} transition={spring.press}>
            <ArrowDown size={20} strokeWidth={2} aria-hidden="true" />
          </motion.button>
        )}
        {loupe && <Loupe key="loupe" at={loupe} font={term?.options.fontFamily} size={(term?.options.fontSize ?? 12) * 1.6} width={layer.current?.clientWidth ?? 0} />}
        {menu && <EditMenu key="menu" at={menu} label={menu.text ? 'Texte sélectionné' : 'Terminal'} choices={choices} />}
      </AnimatePresence>
    </div>
  )
}

/** iOS 26's edit menu: a glass capsule above what it is about, below when there is no room, always whole */
function EditMenu({ at, label, choices }: {
  at: NonNullable<TouchView['menu']>
  label: string
  choices: { label: string; act: () => void }[]
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: 0, top: 0, below: false })
  useLayoutEffect(() => {
    const el = ref.current
    const box = el?.offsetParent
    if (!el || !box) return
    const [w, h] = [el.offsetWidth, el.offsetHeight]          // (not the rect: the menu grows as it comes)
    const above = at.top - GAP - h
    const below = at.bottom + GAP
    const fits = below + h <= box.clientHeight - GAP
    setPos({
      left: Math.max(GAP, Math.min((at.left + at.right - w) / 2, box.clientWidth - w - GAP)),
      top: above >= GAP / 2 ? above : fits ? below : (box.clientHeight - h) / 2,
      below: above < GAP / 2 && fits,
    })
  }, [at.left, at.right, at.top, at.bottom, choices.length])
  return (
    <motion.div ref={ref} role="toolbar" aria-label={label} data-testid="terminal-edit-menu"
      className="glass-strong absolute pointer-events-auto flex items-center max-w-[calc(100%-16px)] h-11 px-1 rounded-pill overflow-x-auto scrollbar-none"
      style={{ left: pos.left, top: pos.top, transformOrigin: pos.below ? 'top' : 'bottom' }}
      initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.12 } }} transition={spring.press}>
      {choices.map((c, i) => (
        <Fragment key={c.label}>
          {i > 0 && <span className="w-px h-[18px] shrink-0 bg-separator" aria-hidden="true" />}
          <button type="button" className="h-11 px-4 shrink-0 rounded-pill text-[15px] whitespace-nowrap active:opacity-50" {...keepFocus} onClick={c.act}>{c.label}</button>
        </Fragment>
      ))}
    </motion.div>
  )
}

const LENS = { width: 128, height: 44 }

/** The text around the end that the finger moves, larger and above it */
function Loupe({ at, font, size, width }: { at: NonNullable<TouchView['loupe']>; font?: string; size: number; width: number }) {
  return (
    <motion.div aria-hidden="true" data-testid="terminal-loupe" className="absolute grid place-items-center rounded-pill overflow-hidden whitespace-pre"
      style={{
        ...LENS, left: Math.max(GAP, Math.min(at.x - LENS.width / 2, width - LENS.width - GAP)), top: Math.max(GAP / 2, at.y - DROP - GAP - LENS.height),
        background: 'var(--term-bg)', color: 'var(--term-fg)', boxShadow: 'var(--glass-rim-strong), var(--glass-shadow-strong)', fontFamily: font, fontSize: size,
      }}
      initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.12 } }} transition={spring.press}>
      <span className="flex">
        {at.text.map((t, i) => <span key={i} style={t.on ? { background: 'var(--term-select)' } : undefined}>{t.text}</span>)}
      </span>
      <span className="absolute left-1/2 top-2 bottom-2 -ml-px w-0.5 rounded-pill bg-accent" />
    </motion.div>
  )
}

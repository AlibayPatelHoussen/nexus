import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { Check, Info, Play, Plus } from 'lucide-react'
import type { MediaItem } from '@/types'
import { useFavorites } from '@/hooks/useFavorites'
import { useShell } from '@/components/shell/shellContext'
import { spring } from '@/design/motion'
import { cn } from '@/utils'
import { isReading } from './mediaActions'
import TitleLogo from './TitleLogo'
import { posterHasTitle } from './posterTitle'

const TYPE_LABEL: Record<string, string> = {
  film: 'Film', serie: 'Série', anime: 'Anime', manga: 'Manga', webtoon: 'Webtoon',
}
const ROTATE_MS = 8000

/*
 * The Apple TV billboard (measured on tv.apple.com): full-bleed artwork,
 * 16:9 up to 90 % of the window (portrait key art ~0.7 on iPhone), three
 * gradient layers for legible white text, title + one line of facts +
 * synopsis bottom-left, a white "Lecture" capsule (40 px) and a round glass
 * "+" (clear Liquid Glass over media). Carousel with cross-fade, pagination
 * dots on a 20 px pitch; the artwork moves slower than the page (parallax).
 */
const SCRIM = [
  'linear-gradient(80deg, rgba(0,0,0,.5), transparent 52%)',
  'linear-gradient(0deg, rgba(0,0,0,.72) 0%, rgba(0,0,0,.5) 12%, rgba(0,0,0,.27) 24%, rgba(0,0,0,.09) 36%, transparent 46%)',
  'linear-gradient(180deg, rgba(0,0,0,.5) 0%, rgba(0,0,0,.18) 18%, transparent 34%)',
].join(', ')

export default function Hero({ items }: { items: MediaItem[] }) {
  const navigate = useNavigate()
  const { device } = useShell()
  const phone = device === 'phone'
  const [index, setIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const favorites = useFavorites()
  const [dir, setDir] = useState(1)
  const dragged = useRef(false)
  const art = useRef<HTMLDivElement>(null)
  const count = items.length
  const item = items[Math.min(index, count - 1)]
  const go = useCallback((step: number) => { setDir(step); setIndex((i) => (i + step + count) % count) }, [count])

  // Auto-advance (paused while hovered / focused, and when reduced motion is on)
  useEffect(() => {
    if (count < 2 || paused || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const t = setTimeout(() => go(1), ROTATE_MS)
    return () => clearTimeout(t)
  }, [index, count, paused, go])

  // Parallax: the artwork scrolls at 60 % of the page speed (transform only)
  useEffect(() => {
    const scroller: HTMLElement | Window = document.getElementById('main') ?? window
    let raf = 0
    const onScroll = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const y = scroller === window ? window.scrollY : (scroller as HTMLElement).scrollTop
        if (art.current) art.current.style.transform = `translate3d(0, ${Math.min(y, 1200) * 0.4}px, 0)`
      })
    }
    const target = phone ? window : scroller
    target.addEventListener('scroll', onScroll, { passive: true })
    return () => { target.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf) }
  }, [phone])

  if (!item) return null
  const reading = isReading(item.type)
  // Apple TV: textless key art on iPhone, the full-resolution backdrop on larger screens
  const image = phone ? (item.keyArtPath || item.posterPath || item.backdropPath) : (item.heroBackdropPath || item.backdropPath || item.posterPath)
  // The poster shown in place of the key art already has the title (Coexister): no logo over it
  const titleInArt = phone && !!image && image === item.posterPath && posterHasTitle(item)
  const facts = [TYPE_LABEL[item.type] ?? item.type, item.year, ...(item.genres?.slice(0, 2) ?? [])].filter(Boolean).join(' · ')
  const fav = favorites.isFav(item.id)

  return (
    <section
      aria-roledescription="carrousel"
      aria-label="À la une"
      className="relative overflow-hidden bg-black text-white select-none"
      style={{ height: phone ? 'min(calc(100vw / 0.6), 84svh)' : 'min(calc(100vw * 9 / 16), 90vh)', minHeight: phone ? 560 : 440 }}
      onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
    >
      {/* Swipe (touch or mouse) to the next / previous title: the artwork follows the finger */}
      <motion.div
        className="absolute inset-0"
        drag={count > 1 ? 'x' : false}
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.22}
        dragMomentum={false}
        onDragStart={() => { dragged.current = true }}
        onDragEnd={(_, info) => {
          if (info.offset.x < -60 || info.velocity.x < -450) go(1)
          else if (info.offset.x > 60 || info.velocity.x > 450) go(-1)
          setTimeout(() => { dragged.current = false }, 0)
        }}
        onClickCapture={(e) => { if (dragged.current) { e.stopPropagation(); e.preventDefault() } }}
      >
      <div ref={art} className="absolute inset-0 will-change-transform">
        <AnimatePresence initial={false}>
          <motion.div
            key={item.id}
            className="absolute inset-0"
            initial={{ opacity: 0, scale: 1.04, x: dir * 40 }}
            animate={{ opacity: 1, scale: 1, x: 0 }}
            exit={{ opacity: 0, x: dir * -40 }}
            transition={{ opacity: { duration: 0.7, ease: [0, 0, 0.2, 1] }, x: spring.soft, scale: { duration: 8, ease: 'linear' } }}
          >
            {image
              ? <img src={image} alt="" draggable={false} className="w-full h-full object-cover" style={{ objectPosition: phone ? 'center top' : 'center 25%' }} />
              : <div className="w-full h-full bg-linear-to-br from-[#2c2c2e] to-black" />}
          </motion.div>
        </AnimatePresence>
      </div>
      <div className="absolute inset-0 pointer-events-none" style={{ background: SCRIM }} aria-hidden="true" />

      {/* Lockup: title, facts, synopsis, actions */}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={item.id}
          className={cn(
            'absolute flex flex-col gap-2.5',
            phone ? 'inset-x-0 bottom-12 px-[25px] items-center text-center' : 'bottom-[72px] max-w-[min(520px,40vw)]',
          )}
          style={phone ? undefined : { left: 'calc(var(--content-left) + var(--shelf-x))' }}
          initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}
          transition={spring.soft}
        >
          <p className="text-[13px] font-semibold uppercase tracking-[0.06em] text-white/70">À la une</p>
          <h2 className={cn('font-bold leading-[1.05] tracking-tight text-white text-balance', phone ? 'text-[34px]' : 'text-[52px]')}>
            <TitleLogo title={item.title} logo={item.logoPath} className={cn('line-clamp-2', titleInArt && 'invisible')}
              logoClassName={cn('block', phone ? 'mx-auto max-h-[104px] max-w-[78vw]' : 'max-h-[150px] max-w-[min(440px,34vw)] object-left', titleInArt && 'invisible')} />
            {titleInArt && <span className="sr-only">{item.title}</span>}
          </h2>
          <p className="text-[15px] text-white/70">{facts}</p>
          {item.overview && !phone && (
            <p className="text-[15px] leading-[20.8px] text-white/70 line-clamp-3 max-w-[410px]">{item.overview}</p>
          )}
          <div className="flex items-center gap-3 mt-2">
            <button
              type="button"
              onClick={() => navigate(reading ? `/media/${item.id}` : `/player/${item.id}`)}
              className="inline-flex items-center gap-[7px] h-10 px-[30px] min-w-[100px] rounded-pill bg-white/92 text-black/88 text-[15px] font-semibold"
            >
              <Play size={15} strokeWidth={0} fill="currentColor" aria-hidden="true" />
              {reading ? 'Lire' : 'Lecture'}
            </button>
            <button
              type="button"
              onClick={() => favorites.toggle(item)}
              className="w-10 h-10 grid place-items-center rounded-full glass-clear"
              aria-pressed={fav}
              aria-label={fav ? 'Retirer de ma liste' : 'Ajouter à ma liste'}
              title={fav ? 'Retirer de ma liste' : 'Ajouter à ma liste'}
            >
              {fav ? <Check size={18} strokeWidth={2.25} /> : <Plus size={19} strokeWidth={2.25} />}
            </button>
            <button
              type="button"
              onClick={() => navigate(`/media/${item.id}`)}
              className="w-10 h-10 grid place-items-center rounded-full glass-clear"
              aria-label="Plus d’infos" title="Plus d’infos"
            >
              <Info size={18} strokeWidth={2} />
            </button>
          </div>
        </motion.div>
      </AnimatePresence>

      </motion.div>

      {/* Pagination: 20 px pitch, 8 px dots (active 9 px, white) */}
      {count > 1 && (
        <div className={cn('absolute flex justify-center bottom-5', phone ? 'inset-x-0 bottom-4' : 'right-0')} style={phone ? undefined : { left: 'var(--content-left)' }} role="tablist" aria-label="Titres à la une">
          {items.map((it, i) => (
            <button
              key={it.id}
              type="button"
              role="tab"
              aria-selected={i === index}
              aria-label={it.title}
              onClick={() => { setDir(i > index ? 1 : -1); setIndex(i) }}
              className="no-press w-5 h-5 grid place-items-center group"
            >
              <span className={cn(
                'block rounded-full transition-[transform,background-color] duration-300',
                i === index ? 'w-[9px] h-[9px] bg-white' : 'w-2 h-2 bg-white/30 group-hover:bg-white/40',
              )} />
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

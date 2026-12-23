import { useMemo } from 'react'
import { encode } from 'uqr'
import { cn } from '@/utils'

/** A QR code. Always black on white, in dark mode too: some cameras do not read the opposite. */
export default function QrCode({ text, label, className }: { text: string; label: string; className?: string }) {
  const { size, path } = useMemo(() => {
    const { data, size } = encode(text, { ecc: 'M', border: 3 })
    return { size, path: data.map((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('') }
  }, [text])
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges"
      className={cn('bg-white text-black rounded-card', className)}>
      <path d={path} fill="currentColor" />
    </svg>
  )
}

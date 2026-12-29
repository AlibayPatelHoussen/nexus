import { forwardRef, useState } from 'react'
import { cn } from '@/utils'
import { CODE_LENGTH, cleanCode } from './tvCode'

interface CodeFieldProps {
  value: string
  onChange: (code: string) => void
  /** Said under the cells, and to screen readers */
  error?: string | null
  disabled?: boolean
  autoFocus?: boolean
}

/** The code of a television: six cells like the ones on its screen, one real field over them (keyboard, paste, screen readers). */
const CodeField = forwardRef<HTMLInputElement, CodeFieldProps>(function CodeField({ value, onChange, error, disabled, autoFocus }, ref) {
  const [focused, setFocused] = useState(false)
  const at = Math.min(value.length, CODE_LENGTH - 1)
  return (
    <div className="flex flex-col items-center gap-2">
      <div className={cn('relative', disabled && 'opacity-60')}>
        <div className="flex items-center gap-1.5" aria-hidden="true">
          {Array.from({ length: CODE_LENGTH }, (_, i) => (
            <span key={i} className="contents">
              {i === CODE_LENGTH / 2 && <span className="w-2 h-[2px] rounded-pill bg-label3" />}
              <span className={cn(
                'w-11 h-14 rounded-control bg-fill2 grid place-items-center text-[26px] font-semibold text-label tabular',
                'border border-transparent transition-[border-color,box-shadow] duration-fast',
                focused && i === at && 'border-accent shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_35%,transparent)]',
                error && 'border-danger',
              )}>{value[i] ?? ''}</span>
            </span>
          ))}
        </div>
        <input
          ref={ref} value={value} disabled={disabled} autoFocus={autoFocus} data-autofocus={autoFocus || undefined}
          onChange={(e) => onChange(cleanCode(e.target.value))}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          aria-label="Code affiché par la télévision" aria-invalid={!!error || undefined} aria-describedby={error ? 'tv-code-error' : undefined}
          type="text" inputMode="text" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} enterKeyHint="go"
          className="absolute inset-0 w-full h-full bg-transparent text-transparent caret-transparent outline-hidden text-[17px] cursor-text selection:bg-transparent"
        />
      </div>
      {error && <p id="tv-code-error" role="alert" className="text-subhead text-danger-text text-center text-balance">{error}</p>}
    </div>
  )
})

export default CodeField

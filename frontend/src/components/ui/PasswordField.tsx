import { forwardRef, useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { cn } from '@/utils'
import TextField, { type TextFieldProps } from './TextField'

/** The eye of a password field: shows what is typed, then hides it again. */
export function PasswordEye({ shown, onToggle, className }: { shown: boolean; onToggle: () => void; className?: string }) {
  const Icon = shown ? EyeOff : Eye
  return (
    <button
      type="button"
      className={cn('grid place-items-center rounded-full text-label2 hoverable', className)}
      // The field keeps the cursor (and the phone its keyboard)
      onMouseDown={(e) => e.preventDefault()}
      onClick={onToggle}
      aria-label={shown ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
    >
      <Icon size={18} strokeWidth={1.5} />
    </button>
  )
}

/** A password to type, with its eye. Hidden again each time the field appears. */
const PasswordField = forwardRef<HTMLInputElement, Omit<TextFieldProps, 'type' | 'trailing'>>(function PasswordField({ className, ...props }, ref) {
  const [shown, setShown] = useState(false)
  return (
    <TextField
      ref={ref}
      // Shown as text, an iPhone would put a capital first and correct the word
      autoCapitalize="none" autoCorrect="off" spellCheck={false}
      {...props}
      // Microsoft Edge draws an eye of its own: not beside this one
      className={cn('[&_input::-ms-reveal]:hidden', className)}
      type={shown ? 'text' : 'password'}
      trailing={<PasswordEye shown={shown} onToggle={() => setShown((s) => !s)} className="size-[calc(var(--control-h)-6px)] md:[&>svg]:size-[16px] max-md:size-[44px]" />}
    />
  )
})

export default PasswordField

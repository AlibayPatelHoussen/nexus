import { useEffect, useRef, useState } from 'react'
import Sheet from '@/components/ui/Sheet'
import Button from '@/components/ui/Button'
import { cn } from '@/utils'
import { isTouchScreen } from '@/services/nativeFeel'
import { isApple } from './clipboard'

/**
 * « Coller » where the browser would ask each time (Safari, Firefox): the system's own paste in this field asks
 * nothing, and what it brings goes to the terminal at once. Typed or edited text goes with « Envoyer ».
 */
export default function PasteSheet({ open, onClose, onPaste }: {
  open: boolean
  onClose: () => void
  onPaste: (text: string) => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState('')
  useEffect(() => { if (open) setText('') }, [open])

  const send = (value: string) => {
    if (value) onPaste(value)
    onClose()
  }

  return (
    <Sheet open={open} onClose={onClose} size="sm" title="Coller dans le terminal" initialFocus={field}
      footer={<>
        <Button onClick={onClose}>Annuler</Button>
        <Button variant="primary" disabled={!text} onClick={() => send(text)}>Envoyer</Button>
      </>}>
      <div className="flex flex-col gap-1.5">
        <textarea ref={field} value={text} rows={4} spellCheck={false} autoCapitalize="none" autoCorrect="off"
          aria-label="Texte à coller" data-testid="terminal-paste-field"
          placeholder={isTouchScreen() ? 'Touche ici, puis « Coller »' : isApple() ? 'Colle ici (⌘V)' : 'Colle ici (Ctrl+V)'}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData('text/plain')
            if (!pasted || text) return        // added to what is being written: sent with « Envoyer »
            e.preventDefault()
            send(pasted)
          }}
          onChange={(e) => setText(e.target.value)}
          className={cn(
            'w-full px-3 py-2 rounded-control bg-surface text-label placeholder:text-label3 font-mono text-[13px] leading-5 resize-y',
            'border-[0.5px] border-separator outline-hidden transition-[box-shadow,border-color] duration-fast',
            'focus:border-accent focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_35%,transparent)]',
          )} />
        <p className="text-subhead text-label2">Le texte collé part tout de suite dans le terminal, sans autorisation à donner.</p>
      </div>
    </Sheet>
  )
}

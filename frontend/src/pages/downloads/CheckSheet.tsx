import { useEffect, useState } from 'react'
import type { Socket } from 'socket.io-client'
import toast from 'react-hot-toast'
import Button from '@/components/ui/Button'
import Sheet from '@/components/ui/Sheet'
import Skeleton from '@/components/ui/Skeleton'
import { downloadsService } from '@/services/downloadsService'
import { serverError } from '@/utils/errorToast'

interface Screen { id: string; image: string; width: number; height: number }

/** The server's Chrome on Cloudflare's check: seen here, touched here (a tap goes where it was put, nothing is ticked alone). */
export default function CheckSheet({ open, socket, onClose }: { open: boolean; socket: Socket | null; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Vérification scan-manga" footer={<Button onClick={onClose}>Fermer</Button>}>
      {open && socket && <Window socket={socket} onPassed={onClose} />}
    </Sheet>
  )
}

function Window({ socket, onPassed }: { socket: Socket; onPassed: () => void }) {
  const [screen, setScreen] = useState<Screen | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tap, setTap] = useState<{ x: number; y: number; n: number } | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const id = Math.random().toString(36).slice(2).padEnd(12, '0')
    let gone = false
    const onScreen = (s: Screen) => { if (s.id === id) setScreen(s) }
    const onEnd = ({ id: of, ok, error: why }: { id: string; ok: boolean; error: string | null }) => {
      if (of !== id) return
      if (ok) { toast.success('Vérification réussie : le chapitre arrive dans quelques minutes'); onPassed() }
      else { setScreen(null); setError(why ?? 'La vérification s’est arrêtée.') }
    }
    socket.on('check:screen', onScreen)
    socket.on('check:end', onEnd)
    downloadsService.startCheck(id).catch((err) => { if (!gone) setError(serverError(err)) })
    return () => {
      gone = true
      socket.off('check:screen', onScreen)
      socket.off('check:end', onEnd)
      void downloadsService.stopCheck(id).catch(() => {})
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- onPassed: the page's, made again at each render
  }, [socket, attempt])

  if (error) {
    return (
      <div className="flex flex-col items-center gap-4 py-10 text-center">
        <p role="alert" className="text-body text-label2">{error}</p>
        <Button variant="primary" onClick={() => { setError(null); setAttempt((n) => n + 1) }}>Réessayer</Button>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-subhead text-label2 text-center">
        {screen ? 'Touche la case à cocher sur l’image, puis attends quelques secondes.' : 'Ouverture du navigateur du serveur…'}
      </p>
      {screen ? (
        <button type="button" aria-label="Navigateur du serveur : touche la case à cocher"
          className="no-press relative block mx-auto overflow-hidden rounded-card border border-separator touch-manipulation"
          style={{ aspectRatio: `${screen.width} / ${screen.height}`, width: `min(100%, 480px, ${(58 * screen.width) / screen.height}dvh)` }}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            const x = (e.clientX - r.left) / r.width
            const y = (e.clientY - r.top) / r.height
            if (x < 0 || x > 1 || y < 0 || y > 1) return
            setTap((t) => ({ x, y, n: (t?.n ?? 0) + 1 }))
            downloadsService.tapCheck(x, y).catch((err) => toast.error(serverError(err)))
          }}>
          <img src={`data:image/jpeg;base64,${screen.image}`} alt="" draggable={false} className="w-full h-full" />
          {tap && (
            <span key={tap.n} aria-hidden="true" className="absolute w-8 h-8 -ml-4 -mt-4 rounded-full bg-accent opacity-40 pointer-events-none"
              style={{ left: `${tap.x * 100}%`, top: `${tap.y * 100}%`, animation: 'nx-fade-in 400ms var(--ease-out) reverse both' }} />
          )}
        </button>
      ) : <Skeleton className="mx-auto w-full max-w-[480px] aspect-square rounded-card" />}
    </div>
  )
}

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import type { Socket } from 'socket.io-client'
import { ShieldCheck } from 'lucide-react'
import Button from '@/components/ui/Button'
import { Group, ListRow } from '@/components/ui/GroupedList'
import { downloadsService } from '@/services/downloadsService'
import { useAuthStore } from '@/stores/authStore'
import CheckSheet from './CheckSheet'

/** Admins, when scan-manga wants a person: « Vérifier » shows the server's browser (the notification opens it: ?check=1). */
export default function CheckBanner({ socket }: { socket: Socket | null }) {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const [params, setParams] = useSearchParams()
  const [open, setOpen] = useState(false)
  const { data } = useQuery({ queryKey: ['downloads', 'check'], queryFn: downloadsService.check, enabled: isAdmin })
  if (!isAdmin) return null
  const asked = params.has('check')
  const close = () => {
    setOpen(false)
    if (asked) setParams((p) => { p.delete('check'); return p }, { replace: true })
  }
  return (
    <>
      {data?.needed && (
        <Group className="mb-6 max-w-[860px]">
          <ListRow wrap icon={<ShieldCheck />} iconTone="orange" title="Vérifier scan-manga"
            subtitle="Coche la case de Cloudflare, les chapitres en attente reprendront.">
            <Button size="small" variant="primary" onClick={() => setOpen(true)}>Vérifier</Button>
          </ListRow>
        </Group>
      )}
      <CheckSheet open={open || (asked && !!data?.needed)} socket={socket} onClose={close} />
    </>
  )
}

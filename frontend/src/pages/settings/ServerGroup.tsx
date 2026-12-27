import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Group, ListRow } from '@/components/ui/GroupedList'
import Toggle from '@/components/ui/Toggle'
import { systemService, type ServerScreen } from '@/services/systemService'
import { serverError, showError } from '@/utils/errorToast'

const KEY = ['server-screen']

/** Réglages › Serveur (admins): the screen plugged into the server, on or off (a root unit does it). */
export default function ServerGroup() {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: KEY, queryFn: systemService.screen })

  async function change(on: boolean) {
    if (!data) return
    qc.setQueryData<ServerScreen>(KEY, { ...data, on })
    try {
      qc.setQueryData<ServerScreen>(KEY, await systemService.setScreen(on))
    } catch (err) {
      qc.setQueryData<ServerScreen>(KEY, data)
      showError('Écran non changé', serverError(err))
    }
  }

  const subtitle = !data
    ? 'L’écran branché sur le serveur.'
    : !data.installed
      ? 'À installer une fois sur le serveur : sudo bash scripts/server-screen.sh install'
      : data.error ?? (data.on ? 'Allumé.' : 'Éteint : il se rallume d’ici.')

  return (
    <Group header="Serveur">
      <ListRow wrap title="Écran du serveur" subtitle={subtitle}>
        <Toggle checked={data?.on ?? true} disabled={!data?.installed} onChange={(v) => { void change(v) }} label="Écran du serveur" />
      </ListRow>
    </Group>
  )
}

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronsUpDown } from 'lucide-react'
import { ListRow } from '@/components/ui/GroupedList'
import PullDownMenu from '@/components/ui/PullDownMenu'
import { useShell } from '@/components/shell/shellContext'
import { downloadsService, type DownloadSettings } from '@/services/downloadsService'
import { serverError, showError } from '@/utils/errorToast'
import { cn } from '@/utils'

const KEY = ['download-settings']

/** Réglages › Bibliothèque (admins): how many downloads run at once; the others wait in the queue. */
export default function ParallelRow() {
  const qc = useQueryClient()
  const phone = useShell().device === 'phone'
  const { data } = useQuery({ queryKey: KEY, queryFn: downloadsService.settings })
  const options = Array.from({ length: data?.max ?? 8 }, (_, i) => ({ value: i + 1, label: String(i + 1) }))

  async function change(parallel: number) {
    if (!data) return
    qc.setQueryData<DownloadSettings>(KEY, { ...data, parallel })
    try {
      qc.setQueryData<DownloadSettings>(KEY, await downloadsService.setSettings(parallel))
    } catch (err) {
      qc.setQueryData<DownloadSettings>(KEY, data)
      showError('Réglage non enregistré', serverError(err))
    }
  }

  return (
    <ListRow wrap title="Téléchargements simultanés" subtitle={"Ceux qui avancent en même temps\u202f; les suivants attendent dans la file."}>
      {data && (
        // iOS 26 pop-up button: the value, a menu with a checkmark
        <PullDownMenu label="Téléchargements simultanés" value={data.parallel} options={options} onChange={change}
          className={cn('flex items-center gap-1 -mr-1.5 px-1.5 min-h-[44px] rounded-control text-label2 tabular hoverable', !phone && 'min-h-[28px]')}>
          {data.parallel}
          <ChevronsUpDown size={phone ? 16 : 13} strokeWidth={2} aria-hidden="true" />
        </PullDownMenu>
      )}
    </ListRow>
  )
}

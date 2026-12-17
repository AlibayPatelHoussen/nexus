import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { ListRow } from '@/components/ui/GroupedList'
import Button from '@/components/ui/Button'
import { downloadsService, type SiteInfo, type SiteName } from '@/services/downloadsService'
import { serverError, showError } from '@/utils/errorToast'
import { formatDay } from '@/utils'

/** The site's name in a row title / a toast, and in the field's label */
const NAMES: Record<SiteName, { label: string; field: string }> = {
  films: { label: 'Site de films', field: 'Nouvelle adresse du site de films' },
  movix: { label: 'movix', field: 'Nouvelle adresse de movix' },
}

/** How the address came: the script's, found by itself when the site moved, pasted here */
function howText(site: SiteInfo): string {
  if (site.ok === false && site.why === 'api') {
    return 'Le site répond, mais son API refuse Nexus : une notification te dira quand ça remarche'
  }
  if (site.ok === false) return 'Ne répond plus et sa nouvelle adresse n’a pas été trouvée : colle-la ici'
  const when = site.found ? ` le ${formatDay(site.found)}` : ''
  switch (site.how) {
    case 'redirect':
    case 'mirror':
    case 'official':
    case 'saved': return `Nouvelle adresse trouvée toute seule${when}`
    case 'manual': return `Collée ici${when}`
    default: return 'Suivie toute seule quand le site change d’adresse'
  }
}

/**
 * Réglages › Bibliothèque (admins): the sites the download scripts use move from one domain to
 * another (the films site, movix). Each script follows its site by itself; when it could not, the
 * new link is pasted here (tried first). The admins get a notification when it goes down, moves,
 * or must be pasted here.
 */
export default function SiteRows({ name }: { name: SiteName }) {
  const qc = useQueryClient()
  const key = ['downloads', `${name}-site`]
  const { data: site } = useQuery({ queryKey: key, queryFn: () => downloadsService.site(name) })
  const [editing, setEditing] = useState(false)
  const [link, setLink] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!site) return null
  const { label, field } = NAMES[name]
  const id = `${name}-site`

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true); setError(null)
    try {
      const next = await downloadsService.setSite(name, link)
      qc.setQueryData(key, next)
      toast.success(site?.ok === false ? `${label} : ${next.host} · une notification te dira dès que ça remarche` : `${label} : ${next.host}`)
      setEditing(false); setLink('')
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 422) setError('Ce n’est pas une adresse : colle le lien du site (https://…).')
      else showError('Adresse non enregistrée', serverError(err))
    } finally { setSaving(false) }
  }

  return (
    <>
      <ListRow wrap title={`${label} · ${site.host}`} subtitle={howText(site)} status={site.ok === false ? 'error' : undefined}>
        {!editing && <Button size="small" onClick={() => { setEditing(true); setLink('') }}>Changer…</Button>}
      </ListRow>
      {editing && (
        <form role="listitem" onSubmit={save} className="nx-row relative flex flex-col gap-2 px-4 py-2.5">
          <label htmlFor={id} className="sr-only">{field}</label>
          <input
            id={id} type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus
            value={link} onChange={(e) => { setLink(e.target.value); setError(null) }} placeholder={site.url} maxLength={500}
            className="w-full min-w-0 bg-transparent outline-hidden text-label placeholder:text-label3 py-2"
            aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined}
          />
          {error && <p id={`${id}-error`} role="alert" className="text-subhead text-danger-text">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="plain" onClick={() => { setEditing(false); setError(null) }}>Annuler</Button>
            <Button type="submit" variant="primary" loading={saving} disabled={!link.trim()}>Enregistrer</Button>
          </div>
        </form>
      )}
    </>
  )
}

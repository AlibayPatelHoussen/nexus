import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { downloadsService } from '@/services/downloadsService'
import { useDownloadsSocket } from '@/hooks/useDownloadsSocket'
import Page from '@/components/shell/Page'
import { usePageActive, useShell } from '@/components/shell/shellContext'
import SegmentedControl from '@/components/ui/SegmentedControl'
import SearchView, { EMPTY_SEARCH, type SearchState } from './SearchView'
import QueueView from './QueueView'
import CheckBanner from './CheckBanner'

type Tab = 'search' | 'queue'

/** « Téléchargements »: one search over the four scripts, and the queue. */
export default function DownloadsPage() {
  const { device } = useShell()
  const phone = device === 'phone'
  const socket = useDownloadsSocket()
  const [params, setParams] = useSearchParams()
  const tab: Tab = params.get('tab') === 'queue' ? 'queue' : 'search'
  const setTab = (t: Tab) => setParams(t === 'search' ? {} : { tab: t }, { replace: true })
  const { data } = useQuery({ queryKey: ['downloads'], queryFn: downloadsService.list, refetchInterval: 30_000 })
  const active = (data ?? []).filter((d) => d.status === 'running' || d.status === 'queued').length

  // The search lives with the page: kept between its two sections, never kept once the page is
  // left — a new page starts empty; on iPhone, where the page stays alive behind another tab,
  // it is emptied as soon as that tab is shown
  const [search, setSearch] = useState<SearchState>(EMPTY_SEARCH)
  const [input, setInput] = useState('')
  const shown = usePageActive()
  const [wasShown, setWasShown] = useState(shown)
  if (shown !== wasShown) {
    setWasShown(shown)
    if (!shown) { setSearch(EMPTY_SEARCH); setInput('') }
  }

  const tabs = (
    <SegmentedControl<Tab> label="Section" value={tab} onChange={setTab} full={phone}
      options={[
        { value: 'search', label: 'Rechercher' },
        { value: 'queue', label: <>File d’attente{active ? <span className="ml-1 tabular text-accent-text">{active}</span> : null}</> },
      ]} />
  )

  return (
    <Page title="Téléchargements" subtitle={!phone ? 'Animes, mangas, films, séries et vidéos YouTube' : undefined}
      actions={!phone ? tabs : undefined} accessory={phone ? tabs : undefined}>
      <CheckBanner socket={socket} />
      {tab === 'search'
        ? <SearchView socket={socket} state={search} setState={setSearch} input={input} setInput={setInput} />
        : <QueueView onSearch={() => setTab('search')} />}
    </Page>
  )
}

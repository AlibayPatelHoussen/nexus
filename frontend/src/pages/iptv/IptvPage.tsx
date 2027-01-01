import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { motion } from 'framer-motion'
import {
  ArrowUpDown, ChevronDown, ChevronRight, ChevronUp, Globe, Heart, History, House, Languages, LayoutGrid, ListPlus, Plus, RefreshCw,
  Settings2, Shapes, Tv,
} from 'lucide-react'
import toast from 'react-hot-toast'
import Page from '@/components/shell/Page'
import { useShell } from '@/components/shell/shellContext'
import { SectionMenu } from '@/components/media/PhoneLibraryBar'
import SearchField from '@/components/ui/SearchField'
import PullDownMenu from '@/components/ui/PullDownMenu'
import Button from '@/components/ui/Button'
import EmptyState from '@/components/ui/EmptyState'
import Skeleton from '@/components/ui/Skeleton'
import Toggle from '@/components/ui/Toggle'
import TextField from '@/components/ui/TextField'
import Sheet from '@/components/ui/Sheet'
import SegmentedControl from '@/components/ui/SegmentedControl'
import { useConfirm } from '@/components/ui/useConfirm'
import { Group, ListRow } from '@/components/ui/GroupedList'
import { useDebounce } from '@/hooks/useDebounce'
import { useAuthStore } from '@/stores/authStore'
import { iptvTab, useAccess } from '@/components/shell/access'
import { spring } from '@/design/motion'
import { cn, textMatches } from '@/utils'
import { serverError } from '@/utils/errorToast'
import {
  iptvService, type ChannelCounts, type ChannelQuery, type ChannelSort, type IptvChannel, type IptvSettings, type IptvSummary, type MyChannel, type MyImport,
} from '@/services/iptvService'
import { CHANNEL_GRID, ChannelLogo, ChannelTile, useInfiniteTrigger, useOpenChannel } from './ChannelTile'
import { MAIN_CATEGORIES, categoryName, countryName, flag, languageName, timeLeft } from './labels'

const fr = (n: number) => n.toLocaleString('fr-FR')
const many = (n: number) => (n > 1 ? 's' : '')
const works = (n: number) => `${fr(n)} marche${n > 1 ? 'nt' : ''}`

type View = 'accueil' | 'chaines' | 'favoris' | 'pays' | 'categories' | 'langues' | 'recents' | 'reglages'
const VIEWS: { id: View; label: string; icon: typeof House }[] = [
  { id: 'accueil', label: 'Accueil', icon: House },
  { id: 'chaines', label: 'Toutes les chaînes', icon: LayoutGrid },
  { id: 'favoris', label: 'Favoris', icon: Heart },
  { id: 'pays', label: 'Pays', icon: Globe },
  { id: 'categories', label: 'Catégories', icon: Shapes },
  { id: 'langues', label: 'Langues', icon: Languages },
  { id: 'recents', label: 'Récemment regardées', icon: History },
  { id: 'reglages', label: 'Paramètres IPTV', icon: Settings2 },
]
const PHONE_LABEL: Partial<Record<View, string>> = { chaines: 'Chaînes', recents: 'Récentes', reglages: 'Paramètres' }

/**
 * IPTV: the channels of iptv-org (https://github.com/iptv-org/iptv) and Free-TV
 * (https://github.com/Free-TV/IPTV), watched live in Nexus. The owner's priority countries come first.
 * Desktop: the IPTV sections in a column next to the content; iPhone: capsules under the title.
 */
export default function IptvPage() {
  const { view: raw } = useParams<{ view?: string }>()
  const view: View = (VIEWS.some((v) => v.id === raw) ? raw : 'accueil') as View
  const { device } = useShell()
  const phone = device === 'phone'
  const access = useAccess()
  const current = VIEWS.find((v) => v.id === view)!

  const content = (
    <>
      {view === 'accueil' && <HomeView />}
      {view === 'chaines' && <ChannelsView />}
      {view === 'favoris' && <FavoritesView />}
      {view === 'pays' && <FacetView kind="country" />}
      {view === 'categories' && <FacetView kind="category" />}
      {view === 'langues' && <FacetView kind="language" />}
      {view === 'recents' && <RecentView />}
      {view === 'reglages' && <SettingsView />}
    </>
  )

  return (
    <Page
      title={phone || view === 'accueil' ? 'IPTV' : current.label}
      subtitle={!phone && view === 'accueil' ? 'Chaînes de télévision en direct' : undefined}
      // Admins reach the IPTV from the media's sections menu; the others have an IPTV tab of their own
      leading={phone && access.media && !iptvTab(access) ? <SectionMenu value="iptv" /> : undefined}
      accessory={phone ? <PhoneNav view={view} /> : undefined}
    >
      {phone ? content : (
        <div className="flex gap-8 items-start">
          <DesktopNav view={view} />
          <div className="flex-1 min-w-0">{content}</div>
        </div>
      )}
    </Page>
  )
}

function DesktopNav({ view }: { view: View }) {
  return (
    <nav aria-label="Sections IPTV" className="w-60 shrink-0 sticky top-[calc(var(--toolbar-h)+16px)]">
      <ul className="flex flex-col gap-0.5">
        {VIEWS.map((v) => {
          const on = v.id === view
          return (
            <li key={v.id} className="relative">
              {on && <motion.span layoutId="iptv-nav" transition={spring.selection} className="absolute inset-0 rounded-pill bg-fill" aria-hidden="true" />}
              <Link
                to={v.id === 'accueil' ? '/iptv' : `/iptv/${v.id}`}
                aria-current={on ? 'page' : undefined}
                className={cn('relative flex items-center gap-3 h-10 px-3.5 rounded-pill text-body', on ? 'text-label font-semibold' : 'text-label2 hover:text-label')}
              >
                <v.icon size={18} strokeWidth={on ? 2.25 : 1.75} className={on ? 'text-accent' : ''} aria-hidden="true" />
                {v.label}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

function PhoneNav({ view }: { view: View }) {
  return (
    <nav aria-label="Sections IPTV" className="-mx-4 px-4 overflow-x-auto scrollbar-none">
      <ul className="flex gap-2 w-max pb-1">
        {VIEWS.map((v) => {
          const on = v.id === view
          return (
            <li key={v.id}>
              <Link
                to={v.id === 'accueil' ? '/iptv' : `/iptv/${v.id}`}
                aria-current={on ? 'page' : undefined}
                className={cn('flex items-center gap-1.5 h-9 px-3.5 rounded-pill text-subhead font-semibold transition-colors',
                  on ? 'bg-accent-fill text-white' : 'bg-fill text-label')}
              >
                <v.icon size={15} strokeWidth={2} aria-hidden="true" />
                {PHONE_LABEL[v.id] ?? v.label}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

// ─── Home ─────────────────────────────────────────────────────────────────────
function useSummary() {
  return useQuery({
    queryKey: ['iptv', 'summary'],
    queryFn: iptvService.summary,
    // While the catalogue is being downloaded, look again every few seconds
    refetchInterval: (q) => (q.state.data && (q.state.data.total === 0 || q.state.data.refresh.running) ? 4000 : false),
  })
}

function HomeView() {
  const { data, isLoading, isError, refetch } = useSummary()
  const open = useOpenChannel()
  const navigate = useNavigate()
  // A first shelf of channels: those that work once some were tested, else the catalogue A→Z
  const onlineFirst = (data?.online ?? 0) > 0
  const sample = useQuery({
    queryKey: ['iptv', 'channels', 'home', onlineFirst],
    queryFn: () => iptvService.channels({ limit: 20, sort: 'name', ...(onlineFirst ? { status: 'online' } : {}) }),
    enabled: !!data && data.total > 0,
    staleTime: 60_000,
  })
  if (isLoading) return <HomeSkeleton />
  if (isError || !data) return <EmptyState tone="error" title="IPTV indisponible" message="Le serveur n’a pas répondu." action={<Button variant="plain" onClick={() => refetch()}>Réessayer</Button>} />
  if (data.total === 0) return <EmptyCatalogue summary={data} />

  const mainCats = [...data.categories].sort((a, b) => {
    const ia = MAIN_CATEGORIES.indexOf(a.id), ib = MAIN_CATEGORIES.indexOf(b.id)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || b.count - a.count
  })
  return (
    <div className="flex flex-col gap-9">
      <dl className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="Chaînes" value={data.total} />
        <Stat label="Marchent" value={data.online} hint={data.checked ? `sur ${fr(data.checked)} testée${many(data.checked)}` : 'test en cours'} />
        <Stat label="Pays" value={data.countries.length ? (data.refresh.stats?.countries ?? data.countries.length) : 0} />
        <Stat label="Catégories" value={data.categories.length} />
      </dl>

      {data.recent.length > 0 && <Shelf title="Récemment regardées" items={data.recent} onOpen={open} more="/iptv/recents" />}
      {data.favorites.length > 0 && <Shelf title="Favoris" items={data.favorites} onOpen={open} more="/iptv/favoris" />}
      {/* The priority countries, in the owner's order. One without any channel says so: nothing is made up */}
      {data.priority.map((p) => (p.count > 0 ? (
        <Shelf key={p.code} id={`iptv-pays-${p.code}`} lead={p.flag ?? flag(p.code)} title={countryName(p.code, p.name)} items={p.items}
          note={p.online ? `${works(p.online)} sur ${fr(p.count)}` : undefined}
          onOpen={open} more={`/iptv/chaines?country=${p.code}`} />
      ) : (
        <NoChannelYet key={p.code} code={p.code} name={countryName(p.code, p.name)} />
      )))}
      {!!sample.data?.items.length && (
        <Shelf title={onlineFirst ? 'Chaînes qui marchent' : 'Toutes les chaînes'} items={sample.data.items} onOpen={open}
          more={onlineFirst ? '/iptv/chaines?status=online' : '/iptv/chaines'} />
      )}
      {/* Real plays on this server only: the sources publish no audience figures */}
      {data.popular.length > 0 && <Shelf title="Les plus regardées sur ce serveur" items={data.popular} onOpen={open} />}

      <section aria-labelledby="iptv-cats">
        <SectionTitle id="iptv-cats" title="Catégories" to="/iptv/categories" />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {mainCats.slice(0, 8).map((c) => (
            <FacetTile key={c.id} title={categoryName(c.id, c.name)} count={c.count} onClick={() => navigate(`/iptv/chaines?category=${c.id}`)} />
          ))}
        </div>
      </section>

      <section aria-labelledby="iptv-countries">
        <SectionTitle id="iptv-countries" title="Chaînes par pays" to="/iptv/pays" />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {data.countries.slice(0, 8).map((c) => (
            <FacetTile key={c.code} lead={c.flag ?? flag(c.code)} title={countryName(c.code, c.name)} count={c.count}
              onClick={() => navigate(`/iptv/chaines?country=${c.code}`)} />
          ))}
        </div>
      </section>
      <SourceNote summary={data} />
    </div>
  )
}

function Stat({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="rounded-group bg-surface px-4 py-3.5">
      <dt className="text-subhead text-label2">{label}</dt>
      <dd className="text-title text-label tabular mt-0.5">{value.toLocaleString('fr-FR')}</dd>
      {hint && <dd className="text-caption text-label2 mt-0.5">{hint}</dd>}
    </div>
  )
}

function SectionTitle({ id, title, to, lead }: { id: string; title: string; to?: string; lead?: string }) {
  const text = <>{lead && <span className="mr-2" aria-hidden="true">{lead}</span>}{title}</>
  return (
    <h2 id={id} className="mb-3 text-[17px] md:text-[19px] font-bold leading-[22px] text-label">
      {to ? (
        <Link to={to} title={`Tout voir : ${title}`} className="inline-flex items-center gap-0.5 rounded-control hover:opacity-70 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          {text}
          <ChevronRight size={20} strokeWidth={2.5} className="text-label2 translate-y-px" aria-hidden="true" />
        </Link>
      ) : text}
    </h2>
  )
}

function Shelf({ title, items, onOpen, more, lead, note, id: given }: {
  title: string; items: IptvChannel[]; onOpen: (c: IptvChannel, l: IptvChannel[]) => void; more?: string; lead?: string; id?: string
  /** Small text at the end of the title's line (« 243 marchent sur 364 ») */
  note?: string
}) {
  const id = given ?? `shelf-${title.replace(/\W+/g, '-')}`
  return (
    <section aria-labelledby={id}>
      <div className="flex items-baseline justify-between gap-3">
        <SectionTitle id={id} title={title} to={more} lead={lead} />
        {note && <p className="text-caption text-label2 tabular whitespace-nowrap">{note}</p>}
      </div>
      <div className="-mx-4 px-4 md:mx-0 md:px-0 overflow-x-auto scrollbar-none">
        <ul className="flex gap-4 w-max">
          {items.map((c) => (
            <li key={c.id} className="w-[44vw] sm:w-48">
              <ChannelTile channel={c} onOpen={(ch) => onOpen(ch, items)} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

/** A priority country no source has a channel for (Madagascar today): said plainly, in its place */
function NoChannelYet({ code, name }: { code: string; name: string }) {
  const id = `iptv-pays-${code}`
  return (
    <section aria-labelledby={id}>
      <SectionTitle id={id} title={name} lead={flag(code)} />
      <p className="rounded-group bg-surface px-4 py-3.5 text-subhead text-label2 max-w-[70ch]">
        Aucune chaîne en accès libre n’est référencée pour ce pays pour le moment. Elle apparaîtra ici dès qu’une source en publiera une.
      </p>
    </section>
  )
}

function FacetTile({ title, count, lead, onClick }: { title: string; count: number; lead?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className="flex items-center gap-3 min-h-[56px] px-4 py-3 rounded-group bg-surface text-left hoverable active:scale-[0.98] transition-transform duration-fast ease-out">
      {lead && <span className="text-[22px] leading-none" aria-hidden="true">{lead}</span>}
      <span className="flex-1 min-w-0">
        <span className="block text-body font-semibold text-label truncate">{title}</span>
        <span className="block text-caption text-label2 tabular">{count.toLocaleString('fr-FR')} chaîne{count > 1 ? 's' : ''}</span>
      </span>
    </button>
  )
}

function HomeSkeleton() {
  return (
    <div className="flex flex-col gap-8" aria-busy="true">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[92px] rounded-group" />)}</div>
      <div className={CHANNEL_GRID}>{Array.from({ length: 12 }).map((_, i) => <Skeleton key={i} className="w-full aspect-video rounded-card" />)}</div>
    </div>
  )
}

function SourceNote({ summary }: { summary: IptvSummary }) {
  const at = summary.refresh.at ? new Date(summary.refresh.at).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : null
  const freeTv = summary.refresh.sources.includes('free-tv')
  return (
    <p className="text-caption text-label2 max-w-[70ch]">
      Chaînes publiques référencées par <a className="text-accent-text" href="https://github.com/iptv-org/iptv" target="_blank" rel="noreferrer">iptv-org</a>
      {freeTv && <> et <a className="text-accent-text" href="https://github.com/Free-TV/IPTV" target="_blank" rel="noreferrer">Free-TV</a></>}
      {at ? ` · catalogue du ${at}` : ''}. Les chaînes retirées à la demande des ayants droit et les contenus pour adultes ne sont pas proposés.
      Certaines chaînes ne sont visibles que depuis leur pays ou pas 24 h/24.
    </p>
  )
}

function EmptyCatalogue({ summary }: { summary: IptvSummary }) {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const refresh = useRefresh()
  const running = summary.refresh.running || refresh.isPending
  return (
    <EmptyState
      icon={<Tv strokeWidth={1.25} />}
      tone={summary.refresh.ok === false ? 'error' : 'neutral'}
      title={running ? 'Téléchargement du catalogue…' : summary.refresh.ok === false ? 'Catalogue indisponible' : 'Catalogue pas encore téléchargé'}
      message={running ? 'Les chaînes arrivent dans quelques secondes.'
        : summary.refresh.ok === false ? summary.refresh.message ?? undefined
          : 'Le serveur télécharge la liste des chaînes au démarrage, puis une fois par jour.'}
      action={isAdmin && !running ? <Button variant="plain" onClick={() => refresh.mutate()}>Télécharger maintenant</Button> : undefined}
    />
  )
}

function useRefresh() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: iptvService.refresh,
    onSuccess: () => { toast.success('Actualisation du catalogue lancée'); void qc.invalidateQueries({ queryKey: ['iptv'] }) },
    onError: (e) => toast.error(serverError(e)),
  })
}

// ─── All channels (filters) ───────────────────────────────────────────────────
const SORTS: { value: ChannelSort; label: string; short: string }[] = [
  { value: 'top', label: 'Pays prioritaires d’abord', short: 'Priorité' },
  { value: 'name', label: 'De A à Z', short: 'A → Z' },
  { value: '-name', label: 'De Z à A', short: 'Z → A' },
]

type Scope = 'all' | 'online' | 'offline'
const SCOPES: { value: Scope; label: string }[] = [{ value: 'all', label: 'Toutes' }, { value: 'online', label: 'Marchent' }, { value: 'offline', label: 'En panne' }]

function ChannelsView() {
  const [params, setParams] = useSearchParams()
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const [text, setText] = useState(params.get('q') ?? '')
  const q = useDebounce(text, 250)
  const country = params.get('country') ?? ''
  const category = params.get('category') ?? ''
  const language = params.get('language') ?? ''
  const sort: ChannelSort = SORTS.find((o) => o.value === params.get('sort'))?.value ?? 'top'
  // (?online=1: the former address of « Marchent »)
  const scope: Scope = SCOPES.find((o) => o.value === params.get('status'))?.value ?? (params.get('online') === '1' ? 'online' : 'all')
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value); else next.delete(key)
    if (key === 'status') next.delete('online')
    setParams(next, { replace: true })
  }
  useEffect(() => { if ((params.get('q') ?? '') !== q) set('q', q) }, [q]) // eslint-disable-line react-hooks/exhaustive-deps

  const facets = useQuery({ queryKey: ['iptv', 'facets'], queryFn: iptvService.facets, staleTime: 5 * 60_000 })
  const filters = { q, country, category, language, sort, status: scope }
  const list = useInfiniteQuery({
    queryKey: ['iptv', 'channels', filters],
    queryFn: ({ pageParam }) => iptvService.channels({ ...filters, page: pageParam, limit: 60 }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.limit < last.total ? last.page + 1 : undefined),
  })
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data])
  const counts = list.data?.pages[0]?.counts
  const more = useInfiniteTrigger(() => { if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage() }, !!list.hasNextPage)
  const open = useOpenChannel()
  const f = facets.data
  const anyFilter = !!(q || country || category || language || scope !== 'all')

  return (
    <div className="flex flex-col gap-4">
      <SearchField value={text} onChange={setText} label="Rechercher une chaîne" placeholder="Rechercher une chaîne" />
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filtres">
        <FilterMenu label="Pays" value={country} onChange={(v) => set('country', v)}
          options={(f?.countries ?? []).map((c) => ({ value: c.code, label: `${c.flag ?? flag(c.code)} ${countryName(c.code, c.name)} (${c.count})` }))} />
        <FilterMenu label="Catégorie" value={category} onChange={(v) => set('category', v)}
          options={(f?.categories ?? []).map((c) => ({ value: c.id, label: `${categoryName(c.id, c.name)} (${c.count})` }))} />
        <FilterMenu label="Langue" value={language} onChange={(v) => set('language', v)}
          options={(f?.languages ?? []).map((l) => ({ value: l.code, label: `${languageName(l.code, l.name)} (${l.count})` }))} />
        <PullDownMenu label="Tri" value={sort} options={SORTS} onChange={(v) => set('sort', v === 'top' ? '' : v)}
          className="h-9 pl-3 pr-3.5 rounded-pill bg-fill text-label text-subhead font-semibold">
          <ArrowUpDown size={15} strokeWidth={2.25} aria-hidden="true" />
          {SORTS.find((o) => o.value === sort)!.short}
        </PullDownMenu>
        {anyFilter && <Button variant="plain" size="small" onClick={() => { setText(''); setParams(new URLSearchParams(), { replace: true }) }}>Effacer</Button>}
      </div>
      <SegmentedControl<Scope> label="Chaînes à afficher" options={SCOPES} value={scope} onChange={(v) => set('status', v === 'all' ? '' : v)} className="max-md:flex max-md:[&>button]:flex-1 self-start max-md:self-stretch" />
      <ListState counts={counts} action={isAdmin ? <CheckNow filters={filters} count={!counts ? 0 : scope === 'all' ? counts.online + counts.offline + counts.unknown : counts[scope]} /> : undefined} />
      {list.isLoading ? (
        <div className={CHANNEL_GRID}>{Array.from({ length: 18 }).map((_, i) => <Skeleton key={i} className="w-full aspect-video rounded-card" />)}</div>
      ) : list.isError ? (
        <EmptyState tone="error" title="Liste indisponible" message={serverError(list.error)} action={<Button variant="plain" onClick={() => list.refetch()}>Réessayer</Button>} />
      ) : items.length === 0 ? (
        <NoChannel q={q} scope={scope} counts={counts} anyFilter={anyFilter} isAdmin={isAdmin} />
      ) : (
        <>
          <ul className={CHANNEL_GRID}>
            {items.map((c) => <li key={c.id}><ChannelTile channel={c} onOpen={(ch) => open(ch, items)} /></li>)}
          </ul>
          <div ref={more} aria-hidden="true" className="h-1" />
          {list.isFetchingNextPage && <div className={CHANNEL_GRID}>{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="w-full aspect-video rounded-card" />)}</div>}
        </>
      )}
    </div>
  )
}

/** « 364 chaînes · ● 243 marchent · 121 en panne »: what the filters hold, whatever the state shown (the green dot of the tiles explained) */
function ListState({ counts, action }: { counts?: ChannelCounts; action?: React.ReactNode }) {
  const hidden = counts && counts.all < counts.online + counts.offline + counts.unknown
  const parts = !counts ? ['Chargement…'] : [
    `${fr(counts.all)} chaîne${many(counts.all)}`,
    counts.online > 0 && <><span className="inline-block w-2 h-2 rounded-full bg-ok mr-1 align-[1px]" aria-hidden="true" />{works(counts.online)}</>,
    counts.offline > 0 && `${fr(counts.offline)} en panne${hidden ? ` (masquée${many(counts.offline)})` : ''}`,
    counts.unknown > 0 && `${fr(counts.unknown)} pas encore testée${many(counts.unknown)}`,
  ].filter(Boolean)
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 min-h-[28px]">
      <p className="text-subhead text-label2 tabular" aria-live="polite">
        {parts.map((part, i) => <Fragment key={i}>{i > 0 && ' · '}<span className="whitespace-nowrap">{part}</span></Fragment>)}
      </p>
      {action}
    </div>
  )
}

/** Nothing to show: why, and where a channel no source gives for free can come from */
function NoChannel({ q, scope, counts, anyFilter, isAdmin }: { q: string; scope: Scope; counts?: ChannelCounts; anyFilter: boolean; isAdmin: boolean }) {
  const icon = <Tv strokeWidth={1.25} />
  if (scope !== 'all' && counts && counts.online + counts.offline + counts.unknown > 0) {
    const tested = counts.online + counts.offline > 0
    return <EmptyState icon={icon} title={scope === 'online' ? 'Aucune ne marche' : 'Aucune en panne'}
      message={!tested ? 'Les chaînes de cette liste n’ont pas encore été testées.'
        : scope === 'online' ? 'Aucune chaîne de cette liste n’a répondu au dernier test.' : 'Aucune chaîne de cette liste n’a échoué au dernier test.'} />
  }
  if (q) {
    return <EmptyState icon={icon} title="Aucune chaîne"
      message={`Aucune chaîne en accès libre ne correspond à « ${q} ».${isAdmin ? ' Si ton abonnement la propose, ajoute son lien dans « Mes chaînes ».' : ''}`}
      action={isAdmin ? <Link to="/iptv/reglages" className="text-accent-text">Ouvrir « Mes chaînes »</Link> : undefined} />
  }
  return <EmptyState icon={icon} title="Aucune chaîne" message={anyFilter ? 'Aucune chaîne ne correspond à ces filtres.' : 'Le catalogue est vide pour le moment.'} />
}

/** From how many channels a list takes long enough to be asked about first */
const LONG_LIST = 1000
/** « Tester maintenant »: every channel of the list (`count` of them), for real, now (admins; the background gets to each one in its turn).
 *  While a list is being tested, how far it is, the tiles following. */
function CheckNow({ filters, count }: { filters: ChannelQuery; count: number }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { data: run } = useQuery({
    queryKey: ['iptv', 'checks'], queryFn: iptvService.checks, staleTime: 0,
    refetchInterval: (q) => (q.state.data?.running ? 2000 : false),
  })
  const start = useMutation({
    mutationFn: () => iptvService.startChecks(filters),
    onSuccess: (r) => qc.setQueryData(['iptv', 'checks'], r),
    onError: (e) => { toast.error(serverError(e)); void qc.invalidateQueries({ queryKey: ['iptv', 'checks'] }) },
  })
  const stop = useMutation({ mutationFn: iptvService.stopChecks, onSuccess: (r) => qc.setQueryData(['iptv', 'checks'], r), onError: (e) => toast.error(serverError(e)) })

  // The list and its numbers follow a run seen here: every few channels, then its end, said once
  const seen = useRef<{ startedAt: string; done: number } | null>(null)
  useEffect(() => {
    if (!run) return
    const before = seen.current?.startedAt === run.startedAt ? seen.current : null
    if (run.running) {
      if (!before) { seen.current = { startedAt: run.startedAt, done: run.done }; return }
      if (run.done - before.done < 25) return
      before.done = run.done
      void qc.invalidateQueries({ queryKey: ['iptv', 'channels'] })
    } else if (before) {
      seen.current = null
      void qc.invalidateQueries({ queryKey: ['iptv'] })
      toast.success(`${run.stopped ? 'Test arrêté' : 'Test terminé'} : ${works(run.online)}, ${fr(run.offline)} en panne`)
    }
  }, [run, qc])

  if (!run?.running) {
    return (
      <Button size="small" icon={<RefreshCw size={14} aria-hidden="true" />} loading={start.isPending} disabled={!count} className="max-md:min-h-[32px] max-md:px-3"
        onClick={async () => {
          if (count > LONG_LIST && !(await confirm({
            title: `Tester ${fr(count)} chaînes ?`,
            message: 'Ça peut durer plusieurs heures. Nexus reste utilisable pendant ce temps, et tu peux arrêter quand tu veux. Choisis un pays d’abord pour aller plus vite.',
            confirmLabel: 'Tester',
          }))) return
          start.mutate()
        }}>Tester maintenant</Button>
    )
  }
  const left = timeLeft(run.startedAt, run.done, run.total)
  return (
    <div className="w-full rounded-group bg-surface px-4 py-3">
      <div className="flex items-center gap-3">
        <p className="flex-1 min-w-0 text-body text-label tabular">Test en cours : {fr(run.done)} sur {fr(run.total)}</p>
        <Button size="small" loading={stop.isPending} onClick={() => stop.mutate()} className="max-md:min-h-[32px] max-md:px-3">Arrêter</Button>
      </div>
      <div className="mt-2 h-[4px] rounded-full bg-fill overflow-hidden" role="progressbar" aria-label="Test des chaînes" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.done}>
        <div className="h-full rounded-full bg-accent transition-[width] duration-slow ease-out" style={{ width: `${Math.max(1, (run.done / run.total) * 100)}%` }} />
      </div>
      <p className="mt-1.5 text-caption text-label2 tabular">
        {[works(run.online), `${fr(run.offline)} en panne`, left && `encore ${left} environ`].filter(Boolean).join(' · ')}
      </p>
    </div>
  )
}

function FilterMenu({ label, value, options, onChange }: {
  label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void
}) {
  const current = options.find((o) => o.value === value)
  return (
    <PullDownMenu
      label={label}
      value={value || '__all'}
      options={[{ value: '__all', label: `Tous (${label.toLowerCase()})` }, ...options]}
      onChange={(v) => onChange(v === '__all' ? '' : v)}
      className={cn('h-9 pl-3.5 pr-2.5 rounded-pill text-subhead font-semibold max-w-[60vw]', value ? 'bg-accent-fill text-white' : 'bg-fill text-label')}
    >
      <span className="truncate">{current ? current.label.replace(/\s*\(\d[\d\s]*\)$/, '') : label}</span>
      <ChevronDown size={15} strokeWidth={2.5} aria-hidden="true" />
    </PullDownMenu>
  )
}

// ─── Favourites (ordered by the user) ─────────────────────────────────────────
function FavoritesView() {
  const qc = useQueryClient()
  const { data = [], isLoading } = useQuery({ queryKey: ['iptv', 'favorites'], queryFn: iptvService.favorites })
  const [editing, setEditing] = useState(false)
  const open = useOpenChannel()
  const reorder = useMutation({
    mutationFn: iptvService.reorderFavorites,
    onMutate: async (ids) => {
      const byId = new Map(data.map((c) => [c.id, c]))
      qc.setQueryData(['iptv', 'favorites'], ids.map((id) => byId.get(id)!).filter(Boolean))
    },
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['iptv'] }) },
  })
  const move = (i: number, d: -1 | 1) => {
    const ids = data.map((c) => c.id)
    const j = i + d
    if (j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    reorder.mutate(ids)
  }
  if (isLoading) return <div className={CHANNEL_GRID}>{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="w-full aspect-video rounded-card" />)}</div>
  if (!data.length) return <EmptyState icon={<Heart strokeWidth={1.25} />} title="Aucune chaîne favorite" message="Touche le cœur d’une chaîne pour la retrouver ici, dans l’ordre que tu veux." action={<Link to="/iptv/chaines" className="text-accent-text">Parcourir les chaînes</Link>} />
  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button variant="secondary" size="small" onClick={() => setEditing((e) => !e)}>{editing ? 'Terminé' : 'Organiser'}</Button>
      </div>
      {editing ? (
        <Group header="Ordre des favoris">
          {data.map((c, i) => (
            <ListRow key={c.id} title={c.name} icon={<ChannelLogo channel={c} className="w-12 h-8 rounded-control" />}>
              <div className="flex gap-1 ml-auto">
                <button type="button" className="w-11 h-11 grid place-items-center rounded-full hoverable disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Monter ${c.name}`}><ChevronUp size={18} /></button>
                <button type="button" className="w-11 h-11 grid place-items-center rounded-full hoverable disabled:opacity-30" disabled={i === data.length - 1} onClick={() => move(i, 1)} aria-label={`Descendre ${c.name}`}><ChevronDown size={18} /></button>
              </div>
            </ListRow>
          ))}
        </Group>
      ) : (
        <ul className={CHANNEL_GRID}>{data.map((c) => <li key={c.id}><ChannelTile channel={c} onOpen={(ch) => open(ch, data)} /></li>)}</ul>
      )}
    </div>
  )
}

// ─── Countries / categories / languages ───────────────────────────────────────
function FacetView({ kind }: { kind: 'country' | 'category' | 'language' }) {
  const navigate = useNavigate()
  const [text, setText] = useState('')
  const { data, isLoading } = useQuery({ queryKey: ['iptv', 'facets'], queryFn: iptvService.facets, staleTime: 5 * 60_000 })
  const items = useMemo(() => {
    if (!data) return []
    const list = kind === 'country'
      ? data.countries.map((c) => ({ key: c.code, title: countryName(c.code, c.name), lead: c.flag ?? flag(c.code), count: c.count }))
      : kind === 'category'
        ? data.categories.map((c) => ({ key: c.id, title: categoryName(c.id, c.name), lead: undefined, count: c.count }))
        : data.languages.map((l) => ({ key: l.code, title: languageName(l.code, l.name), lead: undefined, count: l.count }))
    return list.filter((x) => textMatches(x.title, text))
  }, [data, kind, text])
  const param = kind === 'country' ? 'country' : kind === 'category' ? 'category' : 'language'
  if (isLoading) return <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">{Array.from({ length: 12 }).map((_, i) => <Skeleton key={i} className="h-14 rounded-group" />)}</div>
  return (
    <div className="flex flex-col gap-4">
      {kind !== 'category' && <SearchField value={text} onChange={setText} label={kind === 'country' ? 'Rechercher un pays' : 'Rechercher une langue'} placeholder={kind === 'country' ? 'Rechercher un pays' : 'Rechercher une langue'} />}
      {items.length === 0 ? <EmptyState title="Rien à afficher" message="Le catalogue ne contient pas encore ces informations." /> : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {items.map((x) => <FacetTile key={x.key} lead={x.lead} title={x.title} count={x.count} onClick={() => navigate(`/iptv/chaines?${param}=${encodeURIComponent(x.key)}`)} />)}
        </div>
      )}
    </div>
  )
}

// ─── Recently watched ────────────────────────────────────────────────────────
function RecentView() {
  const { data = [], isLoading } = useQuery({ queryKey: ['iptv', 'history'], queryFn: iptvService.history })
  const open = useOpenChannel()
  if (isLoading) return <div className={CHANNEL_GRID}>{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="w-full aspect-video rounded-card" />)}</div>
  if (!data.length) return <EmptyState icon={<History strokeWidth={1.25} />} title="Aucune chaîne regardée" message="Les chaînes que tu regardes apparaîtront ici." />
  return <ul className={CHANNEL_GRID}>{data.map((c) => <li key={c.id}><ChannelTile channel={c} onOpen={(ch) => open(ch, data)} /></li>)}</ul>
}

// ─── Settings ───────────────────────────────────────────────────────────────
const SOURCE_NAMES: Record<string, string> = { 'iptv-org': 'iptv-org', 'free-tv': 'Free-TV' }

/**
 * The IPTV's VPN: only the IPTV goes through it (scripts/iptv-vpn.sh). Admins. Once installed,
 * « Utiliser le VPN » switches it on and off.
 */
function VpnGroup({ enabled, onEnabled, saving }: { enabled: boolean; onEnabled: (on: boolean) => void; saving: boolean }) {
  const { data: vpn, refetch, isFetching } = useQuery({ queryKey: ['iptv', 'vpn'], queryFn: () => iptvService.vpn(), refetchInterval: 60_000 })
  if (!vpn) return <Skeleton className="h-24 rounded-group" />
  const on = vpn.configured && vpn.enabled !== false
  const check = (
    <Button size="small" loading={isFetching} onClick={() => { void iptvService.vpn(true).then(() => refetch()) }} icon={<RefreshCw size={14} />}>Vérifier</Button>
  )
  return (
    <Group
      header="VPN"
      footer={!vpn.configured
        ? <>Seule l’IPTV peut passer par un VPN (pour regarder les chaînes d’un autre pays) : le reste de Nexus garde la connexion normale. Pour l’installer, sur le serveur, avec le fichier WireGuard de ton fournisseur : <code className="font-mono">sudo bash scripts/iptv-vpn.sh install fichier.conf</code></>
        : !on
          ? 'Le VPN est installé mais coupé : l’IPTV passe par la connexion normale du serveur. Rallume-le ici quand tu veux.'
          : vpn.ok
            ? 'Seule l’IPTV passe par le VPN : flux, vérifications, guide. Le reste de Nexus garde la connexion normale.'
            : <>Tant que le VPN ne répond pas, les chaînes ne se chargent pas (rien ne passe en direct) : coupe-le ici pour regarder sans VPN. Sur le serveur : <code className="font-mono">bash scripts/iptv-vpn.sh status</code></>}
    >
      {vpn.configured && (
        <ListRow title="Utiliser le VPN">
          <Toggle label="Utiliser le VPN pour l’IPTV" checked={enabled} disabled={saving} onChange={onEnabled} />
        </ListRow>
      )}
      <ListRow title="VPN de l’IPTV" status={!on ? undefined : vpn.ok ? 'ok' : 'error'}
        detail={!vpn.configured ? 'Non installé' : !on ? 'Coupé' : vpn.ok ? 'Actif' : 'Injoignable'}>
        {on && check}
      </ListRow>
      {on && vpn.ok && vpn.countryCode && <ListRow title="Sortie" detail={`${flag(vpn.countryCode)} ${vpn.country ?? vpn.countryCode}`} />}
      {on && vpn.ok && vpn.ip && <ListRow title="Adresse IP" detail={<span className="font-mono">{vpn.ip}</span>} />}
      {on && !vpn.ok && vpn.error && <ListRow wrap title="Erreur" subtitle={vpn.error} />}
    </Group>
  )
}

// ─── « Mes chaînes » (admins) ──────────────────────────────────────────────────
/**
 * Channels the owner adds with their stream address (an m3u8 link), one by one or several at
 * once from an M3U list. Shown like the other channels (in their country, first). The address
 * (it may hold the account's credentials) stays on the server: only its host comes back.
 */
function MyChannelsGroup() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const phone = useShell().device === 'phone'
  const [sheet, setSheet] = useState<'add' | 'import' | 'all' | null>(null)
  const { data: mine, isError } = useQuery({ queryKey: ['iptv', 'mine'], queryFn: iptvService.myChannels })
  const SHOWN = 6

  async function remove(c: MyChannel) {
    const ok = await confirm({
      title: `Retirer « ${c.name} » ?`,
      message: 'Elle quitte le catalogue. Si elle est dans des favoris, elle y revient si tu l’ajoutes de nouveau.',
      confirmLabel: 'Retirer', danger: true,
    })
    if (!ok) return
    try {
      await iptvService.removeMyChannel(c.id)
      toast.success(`« ${c.name} » retirée`)
      void qc.invalidateQueries({ queryKey: ['iptv'] })
    } catch (e) { toast.error(serverError(e)) }
  }

  const row = (c: MyChannel) => (
    <ListRow key={c.id} title={c.name} subtitle={[c.country ? `${flag(c.country)} ${countryName(c.country)}` : null, c.host].filter(Boolean).join(' · ')}>
      <Button size="small" variant="destructive" onClick={() => void remove(c)} aria-label={`Retirer ${c.name}`}>Retirer</Button>
    </ListRow>
  )

  return (
    <>
      <Group header="Mes chaînes"
        action={mine && mine.length > SHOWN ? <button type="button" className="text-subhead text-accent-text hover:underline" onClick={() => setSheet('all')}>Tout afficher ({mine.length})</button> : undefined}
        footer="Ajoute une chaîne avec son lien (.m3u8) : elle s’affiche comme les autres, dans son pays et en premier. Le lien reste sur ce serveur (jamais sur GitHub ni dans un navigateur) et la chaîne passe par le relais de Nexus, et par le VPN s’il est actif. Elle n’est testée qu’à l’ouverture (un fournisseur compte chaque connexion). Seulement des chaînes que tu as le droit de regarder.">
        {isError ? <ListRow wrap title="Chaînes indisponibles" subtitle="Le serveur n’a pas répondu." />
          : !mine ? <ListRow title={<span className="text-label2">Chargement…</span>} />
            : mine.slice(0, SHOWN).map(row)}
        <ListRow title={<span className="text-accent-text">Ajouter une chaîne…</span>} icon={<Plus strokeWidth={1.75} />} onClick={() => setSheet('add')} />
        <ListRow title={<span className="text-accent-text">Ajouter plusieurs chaînes…</span>} icon={<ListPlus strokeWidth={1.75} />} onClick={() => setSheet('import')} />
      </Group>
      <AddMyChannelSheet open={sheet === 'add'} onClose={() => setSheet(null)} />
      <ImportMyChannelsSheet open={sheet === 'import'} onClose={() => setSheet(null)} />
      <Sheet open={sheet === 'all'} onClose={() => setSheet(null)} title="Mes chaînes" size="md"
        phoneHeader={{ right: <Button variant="plain" className="font-semibold" onClick={() => setSheet(null)}>OK</Button> }}
        footer={phone ? undefined : <Button variant="primary" onClick={() => setSheet(null)}>OK</Button>}>
        <Group>{(mine ?? []).map(row)}</Group>
      </Sheet>
    </>
  )
}

function AddMyChannelSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const phone = useShell().device === 'phone'
  const first = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [country, setCountry] = useState('')
  const [logo, setLogo] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const urlOk = /^https?:\/\/\S+$/i.test(url.trim())
  const countryOk = !country.trim() || /^[A-Za-z]{2}$/.test(country.trim())
  const logoOk = !logo.trim() || /^https?:\/\/\S+$/i.test(logo.trim())
  const valid = !!name.trim() && name.trim().length <= 80 && urlOk && countryOk && logoOk

  function close() {
    if (saving) return
    onClose()
    setName(''); setUrl(''); setCountry(''); setLogo(''); setError(null)
  }

  async function submit() {
    if (!valid || saving) return
    setSaving(true); setError(null)
    try {
      const added = await iptvService.addMyChannel({
        name: name.trim(), url: url.trim(), ...(country.trim() ? { country: country.trim().toUpperCase() } : {}), ...(logo.trim() ? { logo: logo.trim() } : {}),
      })
      toast.success(`« ${added.name} » ajoutée`)
      void qc.invalidateQueries({ queryKey: ['iptv'] })
      setSaving(false)
      close()
    } catch (e) {
      setError(serverError(e))
      setSaving(false)
    }
  }

  const formId = 'iptv-my-channel'
  return (
    <Sheet open={open} onClose={close} title="Nouvelle chaîne" size="sm" dismissible={!saving} initialFocus={first}
      phoneHeader={{
        left: <Button variant="plain" onClick={close}>Annuler</Button>,
        right: <Button variant="plain" className="font-semibold" loading={saving} disabled={!valid} type="submit" form={formId}>Ajouter</Button>,
      }}
      footer={phone ? undefined : <><Button onClick={close}>Annuler</Button><Button variant="primary" loading={saving} disabled={!valid} type="submit" form={formId}>Ajouter</Button></>}>
      <form id={formId} className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <TextField ref={first} label="Nom" value={name} maxLength={80} placeholder="TF1"
          onChange={(e) => { setName(e.target.value); setError(null) }} hint="« FR - TF1 » range aussi la chaîne en France" />
        <TextField label="Lien du flux" type="url" inputMode="url" value={url} placeholder="https://…/index.m3u8"
          autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => { setUrl(e.target.value); setError(null) }}
          error={url && !urlOk ? 'Un lien qui commence par http:// ou https://' : undefined} />
        <TextField label="Pays (facultatif)" value={country} maxLength={2} placeholder="FR" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
          onChange={(e) => { setCountry(e.target.value); setError(null) }}
          error={!countryOk ? 'Deux lettres, par exemple FR, BE, CA' : undefined} hint="La chaîne s’affiche avec les chaînes de ce pays" />
        <TextField label="Logo (facultatif)" type="url" inputMode="url" value={logo} placeholder="https://…/logo.png"
          autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => { setLogo(e.target.value); setError(null) }}
          hint="Sans logo, celui de la même chaîne dans iptv-org est repris (TF1, Canal+, beIN…)"
          error={!logoOk ? 'Un lien qui commence par http:// ou https://' : undefined} />
        {error && <p role="alert" className="text-subhead text-danger-text">{error}</p>}
      </form>
    </Sheet>
  )
}

const MAX_LIST_BYTES = 10 * 1024 * 1024
/** « 3 ignorées : 1 film, 2 séparateurs » */
function skippedText(r: MyImport): string {
  const s = r.skipped
  const parts: [number, string, string][] = [
    [s.duplicates, 'déjà dans Mes chaînes', 'déjà dans Mes chaînes'],
    [s.vod, 'film ou épisode à la demande', 'films ou épisodes à la demande'],
    [s.separators, 'séparateur', 'séparateurs'], [s.unnamed, 'sans nom', 'sans nom'], [s.adult, 'pour adultes', 'pour adultes'],
    [s.invalid, 'lien invalide', 'liens invalides'], [s.overLimit, 'au-delà de 2 000 chaînes', 'au-delà de 2 000 chaînes'],
  ]
  return parts.filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n > 1 ? many : one}`).join(', ')
}

function ImportMyChannelsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const phone = useShell().device === 'phone'
  const [kind, setKind] = useState<'paste' | 'file'>('paste')
  const [text, setText] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const valid = kind === 'paste' ? /https?:\/\//i.test(text) : !!file && file.size > 0 && file.size <= MAX_LIST_BYTES

  function close() {
    if (saving) return
    onClose()
    setKind('paste'); setText(''); setFile(null); setError(null)
  }

  async function submit() {
    if (!valid || saving) return
    setSaving(true); setError(null)
    try {
      const r = await iptvService.importMyChannels(kind === 'paste' ? text : await file!.text())
      const skipped = skippedText(r)
      if (r.added) toast.success(`${r.added} chaîne${r.added > 1 ? 's' : ''} ajoutée${r.added > 1 ? 's' : ''}${skipped ? ` (laissées de côté : ${skipped})` : ''}`)
      else toast.error(`Aucune chaîne ajoutée${skipped ? ` : ${skipped}` : ''}`)
      void qc.invalidateQueries({ queryKey: ['iptv'] })
      setSaving(false)
      if (r.added) close()
    } catch (e) {
      setError(serverError(e))
      setSaving(false)
    }
  }

  const formId = 'iptv-my-import'
  return (
    <Sheet open={open} onClose={close} title="Ajouter plusieurs chaînes" size="sm" dismissible={!saving}
      phoneHeader={{
        left: <Button variant="plain" onClick={close}>Annuler</Button>,
        right: <Button variant="plain" className="font-semibold" loading={saving} disabled={!valid} type="submit" form={formId}>Ajouter</Button>,
      }}
      footer={phone ? undefined : <><Button onClick={close}>Annuler</Button><Button variant="primary" loading={saving} disabled={!valid} type="submit" form={formId}>Ajouter</Button></>}>
      <form id={formId} className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <SegmentedControl<'paste' | 'file'> label="Liste à ajouter" full value={kind} onChange={(v) => { setKind(v); setError(null) }}
          options={[{ value: 'paste', label: 'Coller' }, { value: 'file', label: 'Fichier' }]} />
        {kind === 'paste' ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${formId}-text`} className="text-subhead text-label2">Liste M3U</label>
            <textarea id={`${formId}-text`} value={text} rows={8} spellCheck={false} autoCapitalize="none" autoCorrect="off"
              placeholder={'#EXTINF:-1,FR - TF1 HD\nhttps://…/119.m3u8\n#EXTINF:-1,FR - M6 HD\nhttps://…/444.m3u8'}
              onChange={(e) => { setText(e.target.value); setError(null) }}
              className={cn(
                'w-full px-3 py-2 rounded-control bg-surface text-label placeholder:text-label3 font-mono text-[13px] leading-5 resize-y',
                'border-[0.5px] border-separator outline-hidden transition-[box-shadow,border-color] duration-fast',
                'focus:border-accent focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_35%,transparent)]',
              )} />
            <p className="text-subhead text-label2">Chaque chaîne : une ligne #EXTINF avec son nom, puis son lien. Les films à la demande et les séparateurs sont laissés de côté.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <input ref={fileInput} type="file" accept=".m3u,.m3u8,.txt,audio/x-mpegurl,audio/mpegurl,application/vnd.apple.mpegurl"
              className="sr-only" tabIndex={-1} aria-label="Fichier de la liste (.m3u)"
              onChange={(e) => { setFile(e.target.files?.[0] ?? null); setError(null) }} />
            <Button className="self-start" onClick={() => fileInput.current?.click()}>{file ? 'Choisir un autre fichier…' : 'Choisir un fichier…'}</Button>
            <p className="text-caption text-label2">
              {file ? `${file.name} · ${(file.size / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 0 })} Ko${file.size > MAX_LIST_BYTES ? ' : trop gros (10 Mo au plus)' : ''}`
                : 'Un fichier .m3u ou .m3u8 (10 Mo au plus).'}
            </p>
          </div>
        )}
        {error && <p role="alert" className="text-subhead text-danger-text">{error}</p>}
      </form>
    </Sheet>
  )
}

/** Whether a typed address is the one this page is open at. */
function sameHost(url: string) {
  try { return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).host === window.location.host } catch { return false }
}

function SettingsView() {
  const qc = useQueryClient()
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const { data } = useQuery({
    queryKey: ['iptv', 'settings'],
    queryFn: iptvService.settings,
    refetchInterval: (q) => (q.state.data?.refresh.running ? 3000 : false),
  })
  // What is being typed (null: the saved value)
  const [epg, setEpg] = useState<string | null>(null)
  const [countries, setCountries] = useState<string | null>(null)
  const [address, setAddress] = useState<string | null>(null)
  const { iptvHost } = useAccess()
  const save = useMutation({
    mutationFn: iptvService.saveSettings,
    onSuccess: (saved: IptvSettings) => {
      toast.success('Paramètres enregistrés')
      // The saved values at once (codes in capitals, without doubles), then everything they change
      qc.setQueryData<typeof data>(['iptv', 'settings'], (old) => (old ? { ...old, settings: saved } : old))
      setEpg(null)
      setCountries(null)
      setAddress(null)
      void qc.invalidateQueries({ queryKey: ['iptv'] })
      // The IPTV's address decides what Nexus shows at that address
      void qc.invalidateQueries({ queryKey: ['server-health'] })
    },
    onError: (e) => toast.error(serverError(e)),
  })
  const refresh = useRefresh()
  if (!data) return <Skeleton className="h-64 rounded-group" />
  const { settings, refresh: state } = data
  const at = state.at ? new Date(state.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : 'jamais'
  const typed = countries ?? settings.priorityCountries.join(', ')
  const codes = [...new Set(typed.toUpperCase().split(/[\s,;]+/).filter((c) => /^[A-Z]{2}$/.test(c)))]
  return (
    <div className="flex flex-col gap-8 max-w-[680px]">
      <Group header="Catalogue" footer="Les chaînes viennent de deux dépôts publics : iptv-org (le plus complet) et Free-TV (une courte sélection de chaînes gratuites, tenue à la main), et de « Mes chaînes » plus bas. Une chaîne « marche » (point vert) quand ses images sont vraiment arrivées au dernier test ; elle est « en panne » quand tous ses flux ont échoué. Les tests se font peu à peu en arrière-plan : favoris, chaînes regardées et pays prioritaires d’abord.">
        <ListRow title="Mise à jour" detail={state.running ? 'en cours…' : at} status={state.ok === false ? 'error' : undefined} />
        {state.sources.length > 0 && <ListRow title="Sources" detail={state.sources.map((x) => SOURCE_NAMES[x] ?? x).join(' + ')} />}
        {state.stats && <ListRow title="Chaînes" detail={(state.stats.imported ?? state.stats.channels ?? 0).toLocaleString('fr-FR')} />}
        {state.ok === false && state.message && <ListRow wrap title="Dernière erreur" subtitle={state.message} />}
        {state.notes?.length > 0 && <ListRow wrap title="Remarques" subtitle={state.notes.join(' · ')} />}
        {isAdmin && (
          <ListRow title="Actualiser maintenant">
            <Button size="small" loading={state.running || refresh.isPending} onClick={() => refresh.mutate()} icon={<RefreshCw size={14} />}>Actualiser</Button>
          </ListRow>
        )}
        {isAdmin && (
          <ListRow wrap title="Actualisation automatique" subtitle="Dès qu’iptv-org ou Free-TV publient une nouvelle version (vérifié chaque heure), au moins une fois par jour.">
            <Toggle label="Actualisation automatique" checked={settings.autoRefresh} onChange={(v) => save.mutate({ autoRefresh: v })} />
          </ListRow>
        )}
      </Group>
      {isAdmin && <VpnGroup enabled={settings.vpnEnabled} saving={save.isPending} onEnabled={(v) => save.mutate({ vpnEnabled: v })} />}
      {isAdmin && <MyChannelsGroup />}
      {isAdmin && (
        <Group header="Affichage">
          <ListRow wrap title="Masquer les chaînes en panne" subtitle="Celles dont tous les flux ont échoué au dernier test. Elles restent dans la liste « En panne ».">
            <Toggle label="Masquer les chaînes en panne" checked={settings.hideOffline} onChange={(v) => save.mutate({ hideOffline: v })} />
          </ListRow>
        </Group>
      )}
      <form
        className="flex flex-col gap-8"
        onSubmit={(e) => {
          e.preventDefault()
          if (isAdmin) {
            const url = (address ?? settings.publicUrl ?? '').trim()
            if (!iptvHost && url && sameHost(url)) {
              toast.error('C’est l’adresse de Nexus que tu utilises en ce moment : choisis une autre adresse pour l’IPTV (par exemple iptv.ton-domaine.com).')
              return
            }
            save.mutate({
              priorityCountries: typed, epgUrl: (epg ?? settings.epgUrl ?? '').trim() || null,
              publicUrl: url || null,
            })
          }
        }}
      >
        {isAdmin && (
          <Group header="Adresse de l’IPTV" footer={<>Une adresse à part pour l’IPTV, par exemple <span className="font-mono">iptv.ton-domaine.com</span> : crée-la dans Cloudflare (Zero Trust › Réseaux › Tunnels › ton tunnel › Nom d’hôte public) vers le même service que Nexus, <span className="font-mono">http://localhost:3001</span>. À cette adresse, Nexus n’affiche que l’IPTV, et les comptes « IPTV seulement » y sont envoyés.</>}>
            <div role="listitem" className="nx-row px-4 py-2">
              <TextField label="Adresse de l’IPTV" hideLabel placeholder="https://iptv.ton-domaine.com" value={address ?? settings.publicUrl ?? ''}
                onChange={(e) => setAddress(e.target.value)} inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
            </div>
          </Group>
        )}
        <Group header="Pays en priorité" footer="Les chaînes de ces pays passent en premier, dans cet ordre : sur l’accueil, dans les listes et dans les vérifications. Codes de deux lettres séparés par des virgules (FR, CA, US… et UK pour le Royaume-Uni). Un pays sans chaîne dans les sources reste affiché, avec la mention qu’aucune n’est référencée.">
          {isAdmin && (
            <div role="listitem" className="nx-row px-4 py-2">
              <TextField label="Pays en priorité (codes de deux lettres)" hideLabel placeholder="CA, FR, MG, US" value={typed} onChange={(e) => setCountries(e.target.value)}
                autoCapitalize="characters" autoCorrect="off" spellCheck={false} />
            </div>
          )}
          <ListRow wrap title="Ordre" subtitle={codes.length ? codes.map((c) => `${flag(c)} ${countryName(c)}`).join('  ·  ') : 'Aucun pays en priorité'} />
        </Group>
        <Group header="Guide TV (EPG)" footer="iptv-org ne publie pas de guide prêt à l’emploi. Indique l’adresse d’un fichier XMLTV (par exemple généré avec iptv-org/epg) : « Maintenant » et « Ensuite » s’afficheront alors dans le lecteur. Sans guide, aucun programme n’est affiché.">
          <div role="listitem" className="nx-row px-4 py-2">
            <TextField label="Adresse du guide XMLTV" hideLabel placeholder="https://…/guide.xml" value={epg ?? settings.epgUrl ?? ''} onChange={(e) => setEpg(e.target.value)} disabled={!isAdmin} inputMode="url" />
          </div>
        </Group>
        {isAdmin && <div className="flex justify-end -mt-5"><Button type="submit" variant="primary" loading={save.isPending}>Enregistrer</Button></div>}
      </form>
    </div>
  )
}

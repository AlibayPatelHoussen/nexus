import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, type AxiosResponse } from 'axios'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import toast from 'react-hot-toast'
import { downloadsService, type Details, type DetailSeason, type Download, type LibraryFile, type NewDownload, type SearchResult } from '@/services/downloadsService'
import { ConfirmProvider } from '@/components/ui/ConfirmDialog'
import DetailSheet from './DetailSheet'
import type { FromLibrary } from './SheetFrame'

const season = (id: number, episodes: number, more: DetailSeason['more'] = {}): DetailSeason => ({
  id, label: `Saison ${id}`, langs: ['VF', 'VOSTFR'], more,
  episodes: Array.from({ length: episodes }, (_, i) => ({ n: i + 1, label: `E${i + 1}`, downloaded: [], available: true, langs: ['VF', 'VOSTFR'] })),
})
const show: SearchResult = { id: 'movix:tv:1418', source: 'movix', kind: 'serie', title: 'The Big Bang Theory' }
const film: SearchResult = { id: 'movix:movie:872585', source: 'movix', kind: 'film', title: 'Oppenheimer' }
const refusal = (error: string, details?: object) =>
  new AxiosError(error, '409', undefined, undefined, { status: 409, data: { error, details } } as AxiosResponse)

const sent: NewDownload[] = []
let answer: (body: NewDownload) => Promise<Download>
const onClose = vi.fn()

function open(result: SearchResult, details: Partial<Details>, library?: FromLibrary) {
  vi.spyOn(downloadsService, 'details').mockResolvedValue({ id: result.id, kind: result.kind, title: result.title, ...details })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConfirmProvider><DetailSheet result={result} onClose={onClose} library={library} /></ConfirmProvider>
    </QueryClientProvider>)
}
const button = (name: string | RegExp) => screen.findByRole('button', { name })
const tap = async (name: string | RegExp) => fireEvent.click(await button(name))
const choose = (value: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Saison' }), { target: { value } })
const group = (name: string) => screen.queryByRole('radiogroup', { name })
const radio = (name: string) => screen.getByRole('radio', { name })
/** The question over the sheet, and its answer */
const answerTo = async (title: string, label: string) => {
  const alert = await screen.findByRole('alertdialog')
  expect(within(alert).getByText((t) => t.replace(/\u00a0/g, ' ') === title)).toBeTruthy()
  fireEvent.click(within(alert).getByRole('button', { name: label }))
}

beforeEach(() => {
  sent.length = 0
  answer = () => Promise.resolve({} as Download)
  vi.spyOn(downloadsService, 'follow').mockResolvedValue(null)
  vi.spyOn(downloadsService, 'create').mockImplementation((body) => { sent.push(body); return answer(body) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); onClose.mockReset() })

describe('movix: the picture', () => {
  it('1080p without a word; the choice only where movix has more, back to 1080p elsewhere', async () => {
    open(show, { seasons: [season(1, 2, { VF: '4K' }), season(2, 3)] })
    await tap('Tout sélectionner')
    expect(radio('1080p').getAttribute('aria-checked')).toBe('true')
    fireEvent.click(radio('4K'))
    await tap('Télécharger 2 épisodes')
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(sent[0]).toMatchObject({ id: 'movix:tv:1418', lang: 'VF', season: '1', episodes: [1, 2], quality: '4K' })

    fireEvent.click(radio('VOSTFR'))
    expect(group('Qualité')).toBeNull()
    fireEvent.click(radio('VF'))
    expect(radio('1080p').getAttribute('aria-checked')).toBe('true')
    choose('2')
    expect(group('Qualité')).toBeNull()
    await tap('Tout sélectionner')
    await tap('Télécharger 3 épisodes')
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).not.toHaveProperty('quality')
  })

  it('a film there: replaced once the person says so, in 4K when it is chosen', async () => {
    open(film, { langs: [{ lang: 'VF', downloaded: true, more: '4K' }, { lang: 'VOSTFR', downloaded: false, more: '4K' }] })
    await screen.findByText('Déjà téléchargé en VF')
    fireEvent.click(radio('4K'))
    await tap('Remplacer')
    await answerTo('Remplacer ce film ?', 'Annuler')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(sent).toHaveLength(0)
    await tap('Remplacer')
    await answerTo('Remplacer ce film ?', 'Remplacer')
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ lang: 'VF', quality: '4K', replace: true })
    // In the other language it joins the file there: nothing to replace
    fireEvent.click(radio('VOSTFR'))
    await tap('Télécharger')
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).not.toHaveProperty('replace')
  })
})

describe('« Remplacer » on a film’s page', () => {
  const file = (over: Partial<LibraryFile> = {}): LibraryFile =>
    ({ id: 'vf', label: 'VF · 720p', langs: ['VF'], shows: '720p', size: 1.2 * 1024 ** 3, replaceable: true, ...over })
  const from = (files: LibraryFile[], langs: Details['langs'], shown?: string) =>
    open(film, { langs }, { mediaId: 'the-film', episodes: [], chapters: [], files, file: shown, footer: document.body })
  const both = [{ lang: 'VF', more: '4K' }, { lang: 'VOSTFR', more: null }]
  const says = (text: RegExp) => screen.findByText((_, el) => el?.tagName === 'P' && text.test((el.textContent ?? '').replace(/\u00a0/g, ' ')))
  const off = async (name: string) => (await button(name) as HTMLButtonElement).disabled

  it('one tap: what the file is, no question; the language that is not there joins the film', async () => {
    from([file()], both)
    expect(await says(/^Fichier actuelVF · 720p · 1,2 Go$/)).toBeTruthy()
    expect(await says(/^Nexus cherche une meilleure image sur movix\. L’ancien fichier reste en place/)).toBeTruthy()
    await tap('Remplacer')
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(sent[0]).toMatchObject({ id: film.id, lang: 'VF', replace: true, media: 'vf' })
    expect(sent[0]).not.toHaveProperty('quality')
    fireEvent.click(radio('VOSTFR'))
    expect(await says(/^Pas encore en VOSTFR : elle s’ajoute au film, qui garde sa VF\.$/)).toBeTruthy()
    await tap('Ajouter la VOSTFR')
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toMatchObject({ lang: 'VOSTFR', media: 'the-film' })
    expect(sent[1]).not.toHaveProperty('replace')
  })

  it('as good already: only what movix has above it', async () => {
    from([file({ label: 'MULTi · 1080p', langs: ['VF', 'VOSTFR'], shows: '1080p' })], both)
    expect(await says(/^Déjà en 1080p : seule la 4K serait mieux\.$/)).toBeTruthy()
    expect(await off('Remplacer')).toBe(true)
    fireEvent.click(radio('4K'))
    expect(await off('Remplacer')).toBe(false)
    await tap('Remplacer')
    await waitFor(() => expect(sent[0]).toMatchObject({ lang: 'VF', quality: '4K', replace: true }))
    fireEvent.click(radio('VOSTFR'))
    expect(await says(/^Déjà en 1080p : movix n’a rien de mieux\.$/)).toBeTruthy()
    expect(await off('Remplacer')).toBe(true)
  })

  it('the version shown on the page; one that weighs nothing is told', async () => {
    from([file({ shows: '1080p' }), file({ id: 'vostfr', label: 'VOSTFR · 1080p', langs: ['VOSTFR'], shows: '480p' })], both, 'vostfr')
    expect(await says(/^Très compressé : l’image vaut plutôt du 480p\. Nexus cherche/)).toBeTruthy()
    expect(radio('VOSTFR').getAttribute('aria-checked')).toBe('true')
    await tap('Remplacer')
    await waitFor(() => expect(sent[0]).toMatchObject({ lang: 'VOSTFR', replace: true, media: 'vostfr' }))
  })

  it('a film movix has in the other language only; a file another account downloaded', async () => {
    from([file()], [{ lang: 'VF', available: false }, { lang: 'VOSTFR', available: true }])
    expect(await says(/^movix n’a ce film qu’en VOSTFR : elle s’ajoute au film, qui garde sa VF\.$/)).toBeTruthy()
    expect(await off('Ajouter la VOSTFR')).toBe(false)
    cleanup()
    from([file({ replaceable: false })], both)
    expect(await says(/^Ce n’est pas toi qui l’as téléchargé : seul un admin peut le remplacer\.$/)).toBeTruthy()
    expect(await off('Remplacer')).toBe(true)
  })
})

describe('movix: the episodes there give way to a better picture', () => {
  const library = [{ season: 1, episode: 1, langs: ['VF'] }, { season: 1, episode: 2, langs: ['VF'] }, { season: 2, episode: 1, langs: ['VF'] }]

  it('« Tout sélectionner »: the missing ones; those there when none is missing', async () => {
    open(show, { seasons: [season(1, 2), season(2, 3)], library })
    await tap('Tout sélectionner')
    await tap('Remplacer 2 épisodes')
    await answerTo('Remplacer 2 épisodes ?', 'Remplacer')
    await waitFor(() => expect(sent[0]).toMatchObject({ season: '1', episodes: [1, 2], replace: true }))

    choose('2')
    await tap('Tout sélectionner')
    await tap('Télécharger 2 épisodes')
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toMatchObject({ season: '2', episodes: [2, 3] })
    expect(sent[1]).not.toHaveProperty('replace')
    // One there among those chosen
    await tap('1')
    await tap('Télécharger 3 épisodes')
    await answerTo('1 épisode déjà téléchargé', 'Remplacer')
    await waitFor(() => expect(sent[2]).toMatchObject({ season: '2', replace: true }))
  })

  it('« Toutes les saisons »: one download each, one refused does not hold the others back', async () => {
    const told = [vi.spyOn(toast, 'success'), vi.spyOn(toast, 'error')]
    open(show, { seasons: [season(1, 2), season(2, 3, { VF: '1440p' }), season(3, 4)], library })
    await button('Tout sélectionner')
    choose('all')
    expect(await screen.findByText(/9 épisodes en VF, dont 3 déjà là/)).toBeTruthy()
    fireEvent.click(radio('1440p'))
    // What is missing first: season 1 is whole
    answer = (b) => (b.season === '3' && !b.force ? Promise.reject(refusal('Déjà téléchargé ou en file : 4', { duplicate: true })) : Promise.resolve({} as Download))
    await tap('Télécharger 6 épisodes')
    await answerTo('Déjà téléchargé', 'Télécharger')
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(sent.map((b) => [b.season, b.episodes, b.quality, b.force])).toEqual([
      ['2', [2, 3], '1440p', undefined], ['3', [1, 2, 3, 4], undefined, undefined], ['3', [1, 2, 3, 4], undefined, true]])
    expect(told[0]).toHaveBeenLastCalledWith('The Big Bang Theory : 2 saisons ajoutées à la file')

    sent.length = 0
    fireEvent.click(radio('Tous (9)'))
    answer = (b) => (b.season === '1' ? Promise.reject(refusal('Déjà dans la file : 1, 2')) : Promise.resolve({} as Download))
    await tap('Télécharger 9 épisodes')
    await answerTo('3 épisodes déjà téléchargés', 'Remplacer')
    await waitFor(() => expect(told[1]).toHaveBeenLastCalledWith('Saison 1 : Déjà dans la file : 1, 2'))
    expect(sent.map((b) => [b.season, b.replace])).toEqual([['1', true], ['2', true], ['3', true]])
    expect(told[0]).toHaveBeenLastCalledWith('The Big Bang Theory : 2 saisons ajoutées à la file')
  })

  it('another site: as before, its files stay', async () => {
    open({ id: 'anisama:anime:one-piece', source: 'anisama', kind: 'anime', title: 'One Piece' }, {
      seasons: [{ id: 'saison1', lang: 'VF', label: 'Saison 1 — VF', episodes: [{ n: 1, label: 'Episode 1', downloaded: true }, { n: 2, label: 'Episode 2', downloaded: true }] },
        { id: 'saison2', lang: 'VF', label: 'Saison 2 — VF', episodes: [] }],
    })
    await tap('Tout sélectionner')
    expect(screen.getByText(/^0 épisode sélectionné/)).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'Toutes les saisons' })).toBeNull()
    await tap('1')
    answer = (b) => (b.force ? Promise.resolve({} as Download) : Promise.reject(refusal('Déjà téléchargé ou en file : 1', { duplicate: true })))
    await tap('Télécharger 1 épisode')
    await answerTo('Déjà téléchargé', 'Télécharger')
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(sent.map((b) => [b.force, b.replace, b.quality])).toEqual([[undefined, undefined, undefined], [true, undefined, undefined]])
  })
})

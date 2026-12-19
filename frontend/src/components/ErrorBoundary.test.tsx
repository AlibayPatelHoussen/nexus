import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import ErrorBoundary from './ErrorBoundary'
import { _test, isChunkError, isExpected, reportError } from '@/services/clientErrors'

let fetchMock: ReturnType<typeof vi.fn>
const sent = () => fetchMock.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)) as Record<string, string>)

beforeEach(() => {
  _test.reset()
  fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})       // React prints the caught error
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  sessionStorage.clear()
})

let broken = true
function Page() {
  if (broken) throw new TypeError('x is undefined')
  return <p>La page</p>
}

describe('ErrorBoundary', () => {
  it('a page that crashes shows the error screen and sends the error; « Réessayer » shows it again', () => {
    broken = true
    render(<ErrorBoundary><Page /></ErrorBoundary>)
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.getByText('Cette page a rencontré un problème')).toBeTruthy()
    expect(screen.getByText('x is undefined')).toBeTruthy()
    const [report] = sent()
    expect(report.kind).toBe('render')
    expect(report.message).toBe('TypeError: x is undefined')
    expect(report.componentStack).toContain('Page')
    expect(fetchMock.mock.calls[0][0]).toBe('/api/client-errors')

    broken = false
    fireEvent.click(screen.getByText('Réessayer'))
    expect(screen.getByText('La page')).toBeTruthy()
  })

  it('another page (another address) opens normally', () => {
    broken = true
    const { rerender } = render(<ErrorBoundary resetKey="/cinema"><Page /></ErrorBoundary>)
    expect(screen.getByText('Cette page a rencontré un problème')).toBeTruthy()
    broken = false
    rerender(<ErrorBoundary resetKey="/animes"><Page /></ErrorBoundary>)
    expect(screen.getByText('La page')).toBeTruthy()
  })

  it('the code of a page gone after an update: reloads once, then says so', () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload, pathname: '/cinema' })
    function Old(): never { throw new TypeError('Failed to fetch dynamically imported module: /assets/CinemaPage-abc.js') }
    render(<ErrorBoundary><Old /></ErrorBoundary>)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
    // Already reloaded a moment ago: no loop, the screen asks
    cleanup()
    render(<ErrorBoundary><Old /></ErrorBoundary>)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Nexus a été mis à jour')).toBeTruthy()
  })
})

describe('clientErrors', () => {
  it('each message once', () => {
    reportError(new Error('boom'))
    reportError(new Error('boom'))
    reportError(new Error('other'))
    expect(sent().map((r) => r.message)).toEqual(['Error: boom', 'Error: other'])
  })

  it('tells expected errors and updates apart', () => {
    expect(isExpected(Object.assign(new Error('Request failed with status code 500'), { isAxiosError: true }))).toBe(true)
    expect(isExpected(new DOMException('play() failed', 'NotAllowedError'))).toBe(true)
    expect(isExpected(new Error('ResizeObserver loop completed with undelivered notifications.'))).toBe(true)
    expect(isExpected('just a string')).toBe(true)
    expect(isExpected(new TypeError('Cannot read properties of undefined'))).toBe(false)
    expect(isChunkError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isChunkError(new TypeError('x is undefined'))).toBe(false)
  })
})

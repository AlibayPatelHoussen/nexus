import { beforeEach, expect, it, vi } from 'vitest'
import { Api } from '../src/net/api'
import { kept } from '../src/net/kept'

interface Ask { line: string; token: string; body: unknown; answer(status: number, body?: unknown): void }
let asked: Ask[] = []

/** What a television has to ask Nexus */
class Request {
  status = 0
  responseText = ''
  timeout = 0
  onload = () => {}
  onerror = () => {}
  private line = ''
  private token = ''
  open(method: string, path: string) { this.line = `${method} ${path}` }
  setRequestHeader(name: string, value: string) { if (name === 'Authorization') this.token = value }
  send(body?: string) {
    asked.push({
      line: this.line, token: this.token, body: body && JSON.parse(body),
      answer: (status, said) => {
        this.status = status
        this.responseText = typeof said === 'string' ? said : JSON.stringify(said ?? { success: status < 300 })
        if (status) this.onload()
        else this.onerror()
      },
    })
  }
}

const soon = () => new Promise((go) => setTimeout(go))
const next = async () => {
  await soon()
  return asked.shift()!
}

beforeEach(() => {
  asked = []
  localStorage.clear()
  vi.stubGlobal('XMLHttpRequest', Request)
})

it('a session past its hour is renewed once, for all the questions asked meanwhile', async () => {
  kept.refresh = 'long'
  const api = new Api()
  const [one, two] = [api.get('/api/tv/page/films'), api.get('/api/tv/page/series')]
  const renewal = await next()
  expect([renewal.line, renewal.body, asked.length]).toEqual(['POST /api/auth/refresh', { refreshToken: 'long' }, 0])
  renewal.answer(200, { success: true, data: { accessToken: 'short' } })
  const first = await next()
  expect([first.line, first.token]).toEqual(['GET /api/tv/page/films', 'Bearer short'])
  first.answer(200, { success: true, data: 1 })
  // The second is refused: past its hour
  ;(await next()).answer(401, { success: false, error: 'Token expired' })
  ;(await next()).answer(200, { success: true, data: { accessToken: 'shorter' } })
  const again = await next()
  expect([again.line, again.token]).toEqual(['GET /api/tv/page/series', 'Bearer shorter'])
  again.answer(200, { success: true, data: 2 })
  expect([(await one).data, (await two).data]).toEqual([1, 2])
})

it('only Nexus refusing the session signs out', async () => {
  kept.refresh = 'long'
  const api = new Api()
  api.onSignedOut = vi.fn()
  for (const status of [0, 502, 429]) {
    const said = api.get('/api/tv/page/films')
    ;(await next()).answer(status, status ? '<html>' : undefined)
    expect(await said).toMatchObject({ data: null, status })
  }
  expect(api.signedIn).toBe(true)
  const said = api.get('/api/tv/page/films')
  ;(await next()).answer(401, { success: false, error: 'Session terminée' })
  expect(await said).toMatchObject({ data: null, error: 'Session terminée' })
  expect([api.signedIn, vi.mocked(api.onSignedOut).mock.calls.length]).toEqual([false, 1])
})

it('says what is wrong in words', async () => {
  const api = new Api()
  const errors: string[] = []
  for (const [status, body] of [[0, undefined], [502, '<html>'], [404, { success: false, error: 'Introuvable', code: 'GONE' }]] as const) {
    const said = api.get('/api/tv/page/films')
    ;(await next()).answer(status, body)
    errors.push((await said).error)
  }
  expect(errors).toEqual(['Nexus ne répond pas. Vérifie la connexion de la télévision.', 'Nexus a eu un problème (502). Réessaie dans un moment.', 'Introuvable'])
})

it('what is read waits for the changes on their way', async () => {
  const api = new Api()
  api.tell('/api/tv/progress', { position: 12 })
  const page = api.get('/api/tv/page/accueil')
  const change = await next()
  expect([change.line, asked.length]).toEqual(['POST /api/tv/progress', 0])
  change.answer(200)
  ;(await next()).answer(200, { success: true, data: 'after' })
  expect((await page).data).toBe('after')
})

it('somebody said yes on a phone', async () => {
  const api = new Api()
  const said = api.poll('secret')
  ;(await next()).answer(200, { success: true, data: { status: 'ok', accessToken: 'short', refreshToken: 'long' } })
  expect((await said)?.status).toBe('ok')
  expect([api.signedIn, kept.refresh]).toEqual([true, 'long'])
  void api.get('/api/tv/page/accueil')
  expect((await next()).token).toBe('Bearer short')
})

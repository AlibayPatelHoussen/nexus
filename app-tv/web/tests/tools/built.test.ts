import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { Linter } from 'eslint'
import { beforeAll, expect, it } from 'vitest'
import { build, type Rolldown } from 'vite'

/** What Vite makes of the page: name of a file → what is in it */
const files: Record<string, string> = {}

beforeAll(async () => {
  const made = await build({ root: `${import.meta.dirname}/../..`, logLevel: 'error', build: { write: false } }) as Rolldown.RolldownOutput
  for (const one of made.output) files[one.fileName] = one.type === 'chunk' ? one.code : String(one.source)
}, 60_000)

const named = (like: RegExp) => Object.keys(files).filter((name) => like.test(name))

/** Why a television of 2016 could not read it: a word of the language it does not know */
const unread = (code: string) => new Linter().verify(code, { languageOptions: { ecmaVersion: 5, sourceType: 'script' } }).filter((one) => one.fatal).map((one) => `${one.message} (${one.line}:${one.column})`)

it('is one ordinary script, in the language of 2009', () => {
  const scripts = named(/nexus-.*\.js$/)
  expect(scripts).toHaveLength(1)
  expect(unread(files[scripts[0]])).toEqual([])
})

it('hls.js too, which is loaded as it is', async () => {
  expect(named(/hls.*\.js$/)).toHaveLength(1)
  expect(unread(await readFile(createRequire(import.meta.url).resolve('hls.js/dist/hls.min.js'), 'utf8'))).toEqual([])
})

it('the page says which version it is, and asks for nothing an old television would leave out', () => {
  const page = files['index.html']
  expect(page).toMatch(/<html data-build="[\da-f]{12}" lang="fr">/)
  expect(page).toMatch(/<script defer src="\/tele\/assets\/nexus-[\w-]+\.js"><\/script>/)
  expect(page).not.toMatch(/module|crossorigin/)
})

it('the styles are written with the older names too, without what came later', () => {
  const styles = files[named(/\.css$/)[0]]
  expect(styles).toMatch(/@-webkit-keyframes/)
  expect(styles).toMatch(/-webkit-transform:/)
  expect(styles).toMatch(/-webkit-line-clamp/)
  expect(styles).toMatch(/-webkit-box-orient/)
  expect(styles).not.toMatch(/var\(|ink\(|inset:|clamp\(|:is\(|:where\(|aspect-ratio|(?:^|[;{])gap:|:grid|\bdvh|#[\da-f]{8}\b/i)
})

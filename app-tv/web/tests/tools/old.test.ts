import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { ModuleKind, ScriptTarget, transpile } from 'typescript'
import { expect, it } from 'vitest'

const page = transpile(readFileSync(join(import.meta.dirname, '../../src/old.ts'), 'utf8'), { target: ScriptTarget.ES5, module: ModuleKind.CommonJS })
const run = (before: string, then: string) => runInNewContext(`${before}; var exports = {}, window = {}; ${page}; JSON.stringify(${then})`) as string

/** An LG of 2016 or 2017 */
const TAKEN = `delete Object.assign; delete Array.from
  delete String.prototype.startsWith; delete String.prototype.includes
  delete Array.prototype.includes; delete Array.prototype.find; delete Object.getPrototypeOf(Uint8Array.prototype).indexOf`

const ASKED = `[
  Object.assign({ a: 1 }, null, { b: 2 }), 'avc1.4d'.startsWith('avc1'), 'avc1'.startsWith('1', 3), 'a,b'.includes(','), 'a'.includes('b'),
  [1, 2].includes(2), [1].includes(2), [1, 2, 3].find(function (n) { return n > 1 }), [1].find(function (n) { return n > 1 }) === undefined,
  Array.from(new Map([['br', 1]]), function (one) { return one[0] }), Array.from('ab'), new Uint8Array([0, 1, 0, 1]).indexOf(1, 2), new Uint8Array(2).indexOf(1),
]`

it('gives an older television what it lacks, and nothing that « for … in » sees', () => {
  expect(run(TAKEN, ASKED)).toBe(run('', ASKED))
  expect(run(TAKEN, `[exports.old, (function () { var seen = []; for (var name in [1]) seen.push(name); return seen })()]`)).toBe('[true,["0"]]')
})

it('leaves the others as they are', () => {
  expect(run('var own = Array.from', '[exports.old, own === Array.from]')).toBe('[false,true]')
})

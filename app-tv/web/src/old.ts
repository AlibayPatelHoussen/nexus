/*
 * The few things an older television does not know, which Preact and hls.js count on: LG's of 2016 and 2017 are Chrome 38.
 */

/** hls.js does part of its work in a worker, which is another page: these are not there */
export const old = !String.prototype.startsWith

if (!Object.assign) {
  Object.assign = (to: Record<string, unknown>, ...more: (Record<string, unknown> | null | undefined)[]) => {
    for (const from of more) for (const name in from) if (Object.prototype.hasOwnProperty.call(from, name)) to[name] = from[name]
    return to
  }
}

/** Not seen by « for … in », like the television's own */
const add = (to: object, name: string, value: (...given: never[]) => unknown) => {
  if (!(name in to)) Object.defineProperty(to, name, { value, configurable: true, writable: true })
}

add(String.prototype, 'startsWith', function (this: string, start: string, at = 0) { return this.substr(at, start.length) === start })
add(String.prototype, 'includes', function (this: string, part: string) { return this.indexOf(part) >= 0 })
add(Array.prototype, 'includes', function (this: unknown[], one: unknown) { return this.indexOf(one) >= 0 })
add(Array.prototype, 'find', function (this: unknown[], is: (one: unknown, i: number, all: unknown[]) => boolean) { return this.filter(is)[0] })
add(Uint8Array.prototype, 'indexOf', function (this: Uint8Array, one: number, at = 0) {
  for (let i = at; i < this.length; i++) if (this[i] === one) return i
  return -1
})
add(Array, 'from', (all: Iterable<unknown>, made = (one: unknown) => one) => {
  const list: unknown[] = []
  const each = all[Symbol.iterator]()
  for (let one = each.next(); !one.done; one = each.next()) list.push(made(one.value))
  return list
})

if (!window.queueMicrotask) window.queueMicrotask = (work) => { void Promise.resolve().then(work) }

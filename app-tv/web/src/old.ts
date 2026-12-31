/** The few things an older television does not know, which Preact and hls.js count on */

if (!Object.assign) {
  Object.assign = (to: Record<string, unknown>, ...more: (Record<string, unknown> | null | undefined)[]) => {
    for (const from of more) for (const name in from) if (Object.prototype.hasOwnProperty.call(from, name)) to[name] = from[name]
    return to
  }
}

if (!window.queueMicrotask) window.queueMicrotask = (work) => { void Promise.resolve().then(work) }

export {}

import { createHash } from 'node:crypto'
import { transformAsync } from '@babel/core'
import type { Plugin } from 'vite'

/** The oldest engine the page is written for: Chromium 38, the one of the LG of 2016 and 2017 (webOS 3) */
export const OLDEST = { chrome: '38' }

/**
 * What a television reads: one ordinary script (a module is too new for those of before 2019), in the language of 2009, and
 * a page that says which version it is (`data-build`: services/tv/web.ts tells it at each opening).
 */
export const forTelevisions = (): Plugin => ({
  name: 'for-televisions',
  apply: 'build',
  enforce: 'post',
  async renderChunk(code) {
    const done = await transformAsync(code, {
      babelrc: false, configFile: false, sourceType: 'script', compact: true, comments: false,
      // (no polyfill comes by itself: src/old.ts has the few the page needs)
      presets: [['@babel/preset-env', { targets: OLDEST, modules: false }]],
      assumptions: { noDocumentAll: true, noClassCalls: true, setPublicClassFields: true, constantSuper: true },
    })
    return { code: done?.code ?? code, map: null }
  },
  transformIndexHtml: {
    order: 'post',
    handler(html) {
      const old = html.replace(/<script type="module" crossorigin/g, '<script defer').replace(/<link rel="stylesheet" crossorigin/g, '<link rel="stylesheet"')
      if (/type="module"|crossorigin/.test(old)) throw new Error('A script or a style that an old television would not read')
      // (the names of the files say what is in them)
      return old.replace('<html ', `<html data-build="${createHash('sha256').update(old).digest('hex').slice(0, 12)}" `)
    },
  },
})

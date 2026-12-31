import type { Declaration, Plugin, Rule } from 'postcss'

/** The colours of DESIGN.md: Sombre, Clair. In the styles: `ink(label)`, `ink(bg, .86)`. */
export const INK: Record<string, [string, string]> = {
  bg: ['#1c1c1e', '#f5f5f7'], surface: ['#2c2c2e', '#ffffff'], plate: ['#3a3a3d', '#e3e3e8'],
  label: ['#f5f5f7', '#1d1d1f'], label2: ['#b4b4ba', '#5f5f65'],
  fill: ['rgba(120, 120, 128, .26)', 'rgba(120, 120, 128, .14)'], sep: ['rgba(255, 255, 255, .1)', 'rgba(60, 60, 67, .16)'],
  /* A button that is not over a picture (one may still be behind it) */
  button: ['rgba(120, 120, 128, .26)', 'rgba(228, 228, 233, .9)'],
  /* Behind the current page's icon; that icon at rest; behind the current season */
  on: ['rgba(255, 255, 255, .2)', 'rgba(0, 0, 0, .08)'], icon: ['rgba(255, 255, 255, .82)', '#3a3a3e'], pill: ['rgba(255, 255, 255, .24)', 'rgba(0, 0, 0, .1)'],
  ring: ['#ffffff', '#0071e3'], focus: ['#ffffff', '#0071e3'], front: ['#111113', '#ffffff'], front2: ['#4a4a4e', 'rgba(255, 255, 255, .85)'],
  red: ['#ff6961', '#d70015'], green: ['#30d158', '#34c759'],
  /* A translucent surface: its fill, the thin edge around it, the light on its top */
  rail: ['rgba(62, 62, 67, .72)', 'rgba(255, 255, 255, .86)'], 'rail-rim': ['rgba(255, 255, 255, .12)', 'rgba(0, 0, 0, .06)'], 'rail-top': ['rgba(255, 255, 255, .3)', '#ffffff'],
  panel: ['#2c2c30', '#ffffff'], 'panel-rim': ['rgba(255, 255, 255, .12)', 'rgba(0, 0, 0, .06)'], 'panel-top': ['rgba(255, 255, 255, .28)', '#ffffff'],
  /* The shadow of a card, of a panel */
  lift: ['rgba(0, 0, 0, .55)', 'rgba(0, 0, 0, .3)'],
}

const USED = /ink\(([\w-]+)(?:,\s*([\d.]+))?\)/g

function colour(name: string, alpha: string | undefined, look: 0 | 1): string {
  const found = INK[name]?.[look]
  if (!found) throw new Error(`ink(${name}): no such colour`)
  if (alpha === undefined) return found
  if (!/^#[\da-f]{6}$/.test(found)) throw new Error(`ink(${name}, ${alpha}): only a plain colour can be made clearer`)
  return `rgba(${[1, 3, 5].map((at) => parseInt(found.slice(at, at + 2), 16)).join(', ')}, ${alpha})`
}

/**
 * Old televisions know no `var()`: a rule with `ink(…)` is written twice, for Sombre, then for Clair under `.clair`
 * (the page wears it).
 */
export const ink = (): Plugin => ({
  postcssPlugin: 'ink',
  Once(root) {
    const rules: Rule[] = []
    root.walkRules((rule) => { rules.push(rule) })
    for (const rule of rules) {
      const clear: Declaration[] = []
      rule.each((part) => {
        if (part.type !== 'decl' || !part.value.includes('ink(')) return
        const told = part.value
        const wear = (look: 0 | 1) => told.replace(USED, (_, name: string, alpha?: string) => colour(name, alpha, look))
        if (wear(1) !== wear(0)) clear.push(part.clone({ value: wear(1) }))
        part.value = wear(0)
      })
      if (clear.length) rule.after(rule.clone({ selectors: rule.selectors.map((one) => `.clair ${one}`), nodes: clear }))
    }
  },
})

/**
 * The styles are written in pixels of the 1920 × 1080 page; `rem` follows the television's own size (ui/stage.ts).
 * A line of 1 px stays one of the television: on a smaller page, the older ones make nothing of it.
 */
export const rem = (): Plugin => ({
  postcssPlugin: 'rem',
  OnceExit(root) {
    root.walkDecls((part) => {
      part.value = part.value.replace(/(-?\d*\.?\d+)px\b/g, (given, n: string) => (n === '1' ? given : `${Math.round(Number(n) * 1000) / 100_000}rem`))
    })
  },
})

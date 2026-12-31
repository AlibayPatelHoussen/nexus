/** Writes ui/Lucide.kt, and the ui/lucide.ts of the LG / Samsung app, from the web app's icons (Lucide, ISC): `node icons.mjs`. */
import fs from 'node:fs'
import path from 'node:path'

const here = path.dirname(new URL(import.meta.url).pathname)
const icons = path.join(here, '../../../node_modules/lucide-react/dist/esm/icons')
const OUT = path.join(here, '../app/src/main/kotlin/app/nexus/tv/ui/Lucide.kt')
const WEB = path.join(here, '../../web/src/ui/lucide.ts')

const WANTED = {
  Search: 'search', House: 'house', Film: 'film', Clapperboard: 'clapperboard', Tv: 'tv', SquarePlay: 'square-play', ListPlus: 'list-plus',
  RadioTower: 'radio-tower', Settings: 'settings', Play: 'play', Pause: 'pause', Again: 'rotate-ccw', Languages: 'languages', Layers: 'layers',
  Grid: 'layout-grid', Globe: 'globe', Captions: 'captions', Episodes: 'list-video', Next: 'skip-forward', Out: 'log-out', Plus: 'plus',
  Check: 'check', Info: 'info', Heart: 'heart', Star: 'star', Mic: 'mic', Wifi: 'wifi', More: 'chevron-right', Alert: 'triangle-alert',
}

/** Every shape as a path: the app draws nothing else */
const round = (n) => String(Math.round(n * 1000) / 1000)
const n = (v, d = 0) => Number(v ?? d)
const ellipse = (cx, cy, rx, ry) => `M${round(cx - rx)} ${round(cy)}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0z`
const shapes = {
  path: (a) => a.d,
  line: (a) => `M${a.x1} ${a.y1}L${a.x2} ${a.y2}`,
  circle: (a) => ellipse(n(a.cx), n(a.cy), n(a.r), n(a.r)),
  ellipse: (a) => ellipse(n(a.cx), n(a.cy), n(a.rx), n(a.ry)),
  polyline: (a) => `M${a.points.trim().split(/\s+/).join('L').replace(/,/g, ' ')}`,
  polygon: (a) => `${shapes.polyline(a)}z`,
  rect: (a) => {
    const [x, y, w, h] = [n(a.x), n(a.y), n(a.width), n(a.height)], r = n(a.rx ?? a.ry)
    return r ? `M${round(x + r)} ${y}h${round(w - 2 * r)}a${r} ${r} 0 0 1 ${r} ${r}v${round(h - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${r}h${round(2 * r - w)}a${r} ${r} 0 0 1 ${-r} ${-r}v${round(2 * r - h)}a${r} ${r} 0 0 1 ${r} ${-r}z` : `M${x} ${y}h${w}v${h}h${-w}z`
  },
}

const lines = []
const web = []
for (const [name, file] of Object.entries(WANTED)) {
  // (an icon with a new name: its file only points to the other one)
  const other = /from '\.\/([\w-]+)\.mjs'/.exec(fs.readFileSync(`${icons}/${file}.mjs`, 'utf8'))?.[1]
  const { __iconData: { node } } = await import(`${icons}/${other ?? file}.mjs`)
  const paths = node.map(([tag, at]) => {
    if (!shapes[tag]) throw new Error(`${file}: <${tag}>`)
    return `"${shapes[tag](at)}"`
  })
  lines.push(`    ${name}(${paths.join(', ')}),`)
  web.push(`  ${name}: [${paths.join(', ').replaceAll('"', "'")}],`)
}
fs.writeFileSync(OUT, `package app.nexus.tv.ui

import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.vector.PathParser

/** The icons of the web app (Lucide, ISC licence), 24 × 24. Written by dev/icons.mjs. */
enum class Lucide(private vararg val data: String) {
${lines.join('\n').replace(/,$/, ';')}

    val paths: List<Path> by lazy { data.map { PathParser().parsePathString(it).toPath() } }
}
`)
fs.writeFileSync(WEB, `/** The icons of the web app (Lucide, ISC licence), 24 × 24. Written by app-tv/android/dev/icons.mjs. */
export const LUCIDE = {
${web.join('\n')}
}
export type Lucide = keyof typeof LUCIDE
`)
console.log(`${lines.length} icons`)

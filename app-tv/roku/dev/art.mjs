/**
 * Draws every picture of the Roku app (../images) from DESIGN.md: `node art.mjs`.
 * A Roku draws rectangles, pictures and texts, nothing else: round shapes are « 9-patch » pictures (name.9.png: a border of
 * one pixel says which middle stretches), white so that the app tints them with the theme's colours (blendColor).
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const here = path.dirname(new URL(import.meta.url).pathname)
const root = path.join(here, '../../..')
const sharp = createRequire(path.join(root, 'backend/package.json'))('sharp')
const OUT = path.join(here, '../images')
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true })

const svg = (w, h, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`)
const save = async (name, w, h, body) => sharp(svg(w, h, body)).png({ compressionLevel: 9 }).toFile(`${OUT}/${name}.png`)
/** The middle [x, x + 2] × [y, y + 2] stretches */
async function nine(name, w, h, body, x = w / 2 - 1, y = h / 2 - 1) {
  const picture = await sharp(svg(w, h, body)).png().toBuffer()
  const marks = svg(w + 2, h + 2, `<path d="M${x + 1} 0h2v1h-2z M0 ${y + 1}h1v2h-1z" fill="#000" shape-rendering="crispEdges"/>`)
  await sharp({ create: { width: w + 2, height: h + 2, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: picture, left: 1, top: 1 }, { input: marks, left: 0, top: 0 }]).png({ compressionLevel: 9 }).toFile(`${OUT}/${name}.9.png`)
}
const rect = (x, y, w, h, r, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`

/* ── Round shapes ───────────────────────────────────── */
for (const r of [3, 6, 10, 16, 20, 21, 22, 24, 26, 28, 32, 36, 38, 42, 44]) await nine(`round-${r}`, 2 * r, 2 * r, rect(0, 0, 2 * r, 2 * r, r, '#fff'))
/** Focus: 5 px around a shape of radius r */
for (const r of [20, 22, 28]) {
  const s = 2 * (r + 5)
  await nine(`ring-${r}`, s, s, `<rect x="2.5" y="2.5" width="${s - 5}" height="${s - 5}" rx="${r + 2.5}" fill="none" stroke="#fff" stroke-width="5"/>`)
}
/** Glass: a fill, a thin bright edge, more light at the top */
const glass = (s, r, fill, rim, top) => `<defs><mask id="m"><rect width="${s}" height="${s}" fill="#000"/>${rect(0, 0, s, s, r, '#fff')}${rect(0, 1.5, s, s, r, '#000')}</mask></defs>
${rect(0, 0, s, s, r, fill)}<rect x=".5" y=".5" width="${s - 1}" height="${s - 1}" rx="${r - 0.5}" fill="none" stroke="${rim}"/><rect width="${s}" height="${s}" fill="${top}" mask="url(#m)"/>`
await nine('over', 72, 72, glass(72, 36, 'rgba(255,255,255,.18)', 'rgba(255,255,255,.2)', 'rgba(255,255,255,.45)'))
await nine('tile', 56, 56, glass(56, 28, 'rgba(255,255,255,.12)', 'rgba(255,255,255,.12)', 'rgba(255,255,255,.32)'))
await nine('rail-dark', 88, 88, glass(88, 44, 'rgba(62,62,67,.72)', 'rgba(255,255,255,.12)', 'rgba(255,255,255,.3)'))
await nine('rail-light', 88, 88, glass(88, 44, 'rgba(255,255,255,.86)', 'rgba(0,0,0,.06)', '#fff'))
await nine('panel-dark', 88, 88, glass(88, 44, '#2c2c30', 'rgba(255,255,255,.12)', 'rgba(255,255,255,.28)'))
await nine('panel-light', 88, 88, glass(88, 44, '#ffffff', 'rgba(0,0,0,.06)', '#fff'))
/** Shadows, soft, so drawn small and stretched: under a card (by its width), a button, a round one, a panel; `pad` pixels around the shape.
    `end`: over this far under the picture (which is 34 px higher than its shadow, Card.brs), before the end of its row, where a Roku cuts it (Shelves.brs) */
for (const [name, w, h, r, pad, blur, alpha, scale, end] of [
  ['250', 250, 375, 20, 90, 35, 0.55, 3, 38], ['230', 230, 345, 20, 90, 35, 0.55, 3], ['410', 410, 231, 22, 90, 35, 0.55, 3, 46], ['380', 380, 214, 22, 90, 35, 0.55, 3],
  ['320', 320, 180, 22, 90, 35, 0.55, 3], ['256', 256, 144, 22, 90, 35, 0.55, 3, 30], ['440', 440, 248, 28, 90, 35, 0.55, 3],
  ['button', 240, 72, 36, 44, 17, 0.45, 2], ['round', 72, 72, 36, 44, 17, 0.45, 2], ['key', 86, 80, 24, 44, 17, 0.45, 2], ['panel', 392, 972, 44, 110, 45, 0.55, 4],
]) {
  const W = w + 2 * pad, H = h + 2 * pad
  const from = pad - 34 + h, over = end && `<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" y1="${from}" x2="0" y2="${from + end}">${[[0, 1], [0.35, 0.68], [0.7, 0.2], [1, 0]].map(([o, a]) => `<stop offset="${o}" stop-color="#fff" stop-opacity="${a}"/>`).join('')}</linearGradient><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="url(#g)"/></mask>`
  const body = `<defs><filter id="b" x="0" y="0" width="${W}" height="${H}" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="${blur}"/></filter>${over ?? ''}</defs><g${over ? ' mask="url(#m)"' : ''}><rect x="${pad}" y="${pad}" width="${w}" height="${h}" rx="${r}" fill="#000" fill-opacity="${alpha}" filter="url(#b)"/></g>`
  await sharp(svg(W, H, body)).resize(Math.round(W / scale), Math.round(H / scale)).png({ compressionLevel: 9 }).toFile(path.join(OUT, `lift-${name}.png`))
}

/* ── Over the pictures ──────────────────────────────── */
for (const [w, h, r] of [[250, 375, 20], [230, 345, 20], [410, 231, 22], [380, 214, 22], [320, 180, 22], [256, 144, 22], [440, 248, 28]]) {
  // (155deg of CSS)
  const a = (155 * Math.PI) / 180, l = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a)), dx = (Math.sin(a) * l) / 2, dy = (-Math.cos(a) * l) / 2
  await save(`sheen-${w}`, w, h, `<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="${w / 2 - dx}" y1="${h / 2 - dy}" x2="${w / 2 + dx}" y2="${h / 2 + dy}"><stop offset="0" stop-color="#fff" stop-opacity=".34"/><stop offset=".26" stop-color="#fff" stop-opacity=".08"/><stop offset=".44" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>${rect(0, 0, w, h, r, 'url(#g)')}`)
}
await save('shade-410', 410, 231, `<defs><linearGradient id="g" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-opacity=".9"/><stop offset="${0.48 * 200 / 231}" stop-opacity=".66"/><stop offset="${200 / 231}" stop-opacity="0"/></linearGradient></defs>${rect(0, 0, 410, 231, 22, 'url(#g)')}`)

/* ── Pictures melting into the page (white, tinted) ─── */
const fade = (name, stops, vertical) => {
  const at = stops.map(([o, a]) => `<stop offset="${o}" stop-color="#fff" stop-opacity="${a}"/>`).join('')
  const [w, h] = vertical ? [4, 540] : [960, 4]
  return save(`fade-${name}`, w, h, `<defs><linearGradient id="g" ${vertical ? 'x1="0" y1="1" x2="0" y2="0"' : 'x1="0" x2="1"'}>${at}</linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/>`)
}
await fade('home-left', [[0, 0.9], [0.27, 0.66], [0.54, 0.18], [0.68, 0]])
await fade('home-bottom', [[0, 1], [0.18, 1], [0.26, 0.86], [0.38, 0.3], [0.5, 0]], true)
await fade('page-left', [[0, 1], [0.2, 0.86], [0.46, 0.34], [0.68, 0]])
await fade('page-bottom', [[0, 1], [0.26, 0.9], [0.62, 0.32], [1, 0]], true)
await fade('title-left', [[0, 1], [0.22, 1], [0.34, 0.9], [0.52, 0.46], [0.72, 0]])
await fade('title-bottom', [[0, 1], [0.25, 1], [0.34, 0.9], [0.48, 0.34], [0.62, 0]], true)
await fade('play-bottom', [[0, 0.88], [0.22, 0.66], [0.46, 0.2], [0.6, 0]], true)
await fade('live-bottom', [[0, 0.92], [0.26, 0.76], [0.48, 0.3], [0.64, 0]], true)
await fade('panel-right', [[0, 0], [0.38, 0], [0.6, 0.3], [1, 0.62]])
await fade('menu', [[0, 0.72], [0.4, 0.5], [1, 0.4]])
await fade('rail', [[0, 1], [0.7, 1], [1, 0]])

/* ── Icons (Lucide), at the size they are shown ─────── */
const icons = path.join(root, 'node_modules/lucide-react/dist/esm/icons')
const icon = async (name, size, sw = 2, fill = 'none') => {
  // (an icon with a new name: its file only points to the other one)
  const other = /from '\.\/([\w-]+)\.mjs'/.exec(fs.readFileSync(`${icons}/${name}.mjs`, 'utf8'))?.[1]
  const { __iconData: { node: nodes } } = await import(`${icons}/${other ?? name}.mjs`)
  return `<svg x="0" y="0" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill}" stroke="#fff" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${nodes.map(([tag, { key: _, ...at }]) => `<${tag} ${Object.entries(at).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('')}</svg>`
}
const MENU = { recherche: 'search', accueil: 'house', films: 'film', series: 'clapperboard', animes: 'tv', youtube: 'square-play', liste: 'list-plus', iptv: 'radio-tower', reglages: 'settings' }
for (const [id, name] of Object.entries(MENU)) await save(`menu-${id}`, 31, 31, await icon(name, 31, 2.1))
for (const [name, icn, size, sw, fill] of [
  // buttons with a text
  ['b-play', 'play', 27, 2, '#fff'], ['b-restart', 'rotate-ccw', 27, 2.3], ['b-languages', 'languages', 27, 2.3], ['b-versions', 'layers', 27, 2.3], ['b-categories', 'layout-grid', 27, 2.3], ['b-pays', 'globe', 27, 2.3],
  ['b-captions', 'captions', 27, 2.3], ['b-episodes', 'list-video', 27, 2.3], ['b-next', 'skip-forward', 27, 2.3], ['b-channels', 'radio-tower', 27, 2.3], ['b-logout', 'log-out', 28, 2.3], ['b-retry', 'rotate-ccw', 27, 2.3],
  // round ones
  ['r-plus', 'plus', 31, 2.2], ['r-check', 'check', 31, 2.6], ['r-info', 'info', 31, 2.2], ['r-heart', 'heart', 31, 2.2], ['r-heart-on', 'heart', 31, 2, '#fff'],
  // small ones
  ['star', 'star', 23, 1.5, '#fff'], ['heart', 'heart', 25, 1.5, '#fff'], ['on', 'check', 28, 3], ['mic', 'mic', 30, 2.1], ['search', 'search', 31, 2.3], ['wifi', 'wifi', 31, 2.3], ['more', 'chevron-right', 40, 2.4], ['alert', 'triangle-alert', 64, 1.8],
  ['play', 'play', 64, 1.6, '#fff'], ['pause', 'pause', 64, 1.6, '#fff'],
]) await save(name, size, size, await icon(icn, size, sw, fill))
await save('seen', 42, 42, `<defs><mask id="m"><rect width="42" height="42"/><circle cx="21" cy="21" r="21" fill="#fff"/><circle cx="21" cy="22" r="21" fill="#000"/></mask></defs><circle cx="21" cy="21" r="21" fill="rgba(40,40,44,.72)"/><circle cx="21" cy="21" r="20.5" fill="none" stroke="rgba(255,255,255,.18)"/><rect width="42" height="42" fill="rgba(255,255,255,.4)" mask="url(#m)"/><g transform="translate(9.5 9.5)">${await icon('check', 23, 3)}</g>`)
await save('radio-on', 32, 32, `<circle cx="16" cy="16" r="16" fill="#0071e3"/><g transform="translate(6 6)">${await icon('check', 20, 3.6)}</g>`)
await save('radio-off', 32, 32, '<circle cx="16" cy="16" r="14.5" fill="none" stroke="#fff" stroke-width="3"/>')
await save('dot', 12, 12, '<circle cx="6" cy="6" r="6" fill="#fff"/>')
await save('wait', 72, 72, `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff"/></linearGradient></defs><circle cx="36" cy="36" r="31" fill="none" stroke="#fff" stroke-opacity=".2" stroke-width="6"/><path d="M36 5a31 31 0 0 1 31 31" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/>`)

/* ── Nexus ──────────────────────────────────────────── */
const mark = fs.readFileSync(path.join(root, 'frontend/public/favicon.svg'), 'utf8')
const logo = (size, x = 0, y = 0) => mark.replace(/<\?xml.*?\?>|<!--.*?-->/gs, '').replace(/<svg[^>]*?(viewBox="[^"]*")[^>]*>/, `<svg x="${x}" y="${y}" width="${size}" height="${size}" $1>`)
await save('logo-56', 56, 56, logo(56)); await save('logo-80', 80, 80, logo(80)); await save('logo-180', 180, 180, logo(180))
const wide = (w, h, size) => save(`${{ 540: 'icon-fhd', 290: 'icon-hd', 1920: 'splash-fhd', 1280: 'splash-hd' }[w]}`, w, h, `<rect width="${w}" height="${h}" fill="#1c1c1e"/>${logo(size, (w - size) / 2, (h - size) / 2)}`)
await wide(540, 405, 210); await wide(290, 218, 113); await wide(1920, 1080, 180); await wide(1280, 720, 120)
await sharp(svg(960, 540, `<defs><linearGradient id="v" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#232327"/><stop offset="1" stop-color="#161618"/></linearGradient><radialGradient id="r" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(729.6 248.4) scale(385 266)"><stop offset="0" stop-color="#0071e3" stop-opacity=".34"/><stop offset="1" stop-color="#0071e3" stop-opacity="0"/></radialGradient></defs><rect width="960" height="540" fill="url(#v)"/><rect width="960" height="540" fill="url(#r)"/>`)).webp({ quality: 95 }).toFile(`${OUT}/connect.webp`)

/* ── Réglages: a small television in each appearance ── */
const T = { Sombre: { bg: '#1c1c1e', sky: '#4b5a64', rail: '#4a4a4e', label: '#f5f5f7', label2: '#b4b4ba' }, Clair: { bg: '#f5f5f7', sky: '#a9bcc8', rail: '#ffffff', label: '#1d1d1f', label2: '#5f5f65' } }
const one = (k, clip = '') => { const t = T[k]; return `<g${clip}><rect width="344" height="194" fill="${t.bg}"/><rect x="96" width="248" height="118" fill="${t.sky}"/><rect x="95" y="60" width="250" height="59" fill="url(#g${k})"/><rect x="95" width="151" height="119" fill="url(#h${k})"/><rect x="14" y="42" width="18" height="110" rx="9" fill="${t.rail}"/><rect x="48" y="28" width="104" height="13" rx="6.5" fill="${t.label}"/><rect x="48" y="50" width="76" height="7" rx="3.5" fill="${t.label2}"/><rect x="48" y="62" width="88" height="7" rx="3.5" fill="${t.label2}"/>${['#c8553d', '#588b8b', '#f2c14e', '#5b7db1', '#8e6c8a', '#6a994e'].map((c, i) => `<rect x="${48 + i * 50}" y="112" width="40" height="60" rx="6" fill="${c}"/>`).join('')}</g>` }
const melt = Object.entries(T).map(([k, t]) => `<linearGradient id="g${k}" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${t.bg}"/><stop offset="1" stop-color="${t.bg}" stop-opacity="0"/></linearGradient><linearGradient id="h${k}"><stop offset="0" stop-color="${t.bg}"/><stop offset="1" stop-color="${t.bg}" stop-opacity="0"/></linearGradient>`).join('')
for (const [mode, body] of [['auto', one('Clair', ' clip-path="url(#other)"') + one('Sombre', ' clip-path="url(#half)"')], ['clair', one('Clair')], ['sombre', one('Sombre')]]) {
  await save(`look-${mode}`, 440, 248, `<defs>${melt}<clipPath id="half"><path d="M200 0H344V194H144z"/></clipPath><clipPath id="other"><path d="M0 0H201L145 194H0z"/></clipPath><clipPath id="round"><rect width="440" height="248" rx="28"/></clipPath></defs><g clip-path="url(#round)"><g transform="scale(${440 / 344} ${248 / 194})">${body}</g></g><rect x="1" y="1" width="438" height="246" rx="27" fill="none" stroke="rgb(128,128,136)" stroke-opacity=".42" stroke-width="2"/>`)
}
const files = fs.readdirSync(OUT)
console.log(files.length, 'pictures,', Math.round(files.reduce((n, f) => n + fs.statSync(`${OUT}/${f}`).size, 0) / 1024), 'KB')

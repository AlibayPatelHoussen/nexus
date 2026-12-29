/** Draws the app's banner and its icons (../app/src/main/res) from the web app's: `node pictures.mjs`. */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const here = path.dirname(new URL(import.meta.url).pathname)
const root = path.join(here, '../../..')
const sharp = createRequire(path.join(root, 'backend/package.json'))('sharp')
const res = path.join(here, '../app/src/main/res')
const font = fs.readFileSync(path.join(root, 'app-tv/roku/fonts/InterDisplay-Bold.otf')).toString('base64')
const mark = fs.readFileSync(path.join(root, 'frontend/public/favicon.svg'), 'utf8')
const logo = (size, x, y) => mark.replace(/<svg[^>]*?(viewBox="[^"]*")[^>]*>/, `<svg x="${x}" y="${y}" width="${size}" height="${size}" $1>`)
const svg = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`
const out = (file) => { fs.mkdirSync(path.dirname(`${res}/${file}`), { recursive: true }); return `${res}/${file}` }

/* The launcher of a television shows this, 320 × 180: the logo, the name (as paths, by a browser: fonts are not sharp's thing) */
const { chromium } = createRequire(path.join(root, 'package.json'))('playwright')
const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM })
for (const [density, scale] of [['xhdpi', 1], ['xxxhdpi', 2]]) {
  const page = await browser.newPage({ viewport: { width: 320, height: 180 }, deviceScaleFactor: scale })
  await page.setContent(`<style>@font-face{font-family:Inter;src:url(data:font/otf;base64,${font})}
body{margin:0;width:320px;height:180px;display:flex;align-items:center;justify-content:center;gap:16px;background:linear-gradient(#232327,#161618);position:relative;overflow:hidden}
body:before{content:"";position:absolute;inset:0;background:radial-gradient(70% 90% at 24% 46%,rgba(0,113,227,.42),transparent)}
svg{position:relative}b{position:relative;font:700 52px/1 Inter;letter-spacing:-.035em;color:#fff;margin-right:4px}</style>${logo(76, 0, 0)}<b>Nexus</b>`)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: out(`drawable-${density}/banner.png`) })
  await page.close()
}
await browser.close()

/* Before Android 8 an icon is a picture, afterwards mipmap-anydpi-v26/icon.xml */
for (const [density, size] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) {
  await sharp(Buffer.from(svg(64, 64, logo(58, 3, 3))), { density: 72 * size / 64 * 2 }).resize(size, size).png({ compressionLevel: 9 }).toFile(out(`mipmap-${density}/icon.png`))
}
for (const density of ['xhdpi', 'xxxhdpi']) {
  const file = `${res}/drawable-${density}/banner.png`
  fs.writeFileSync(file, await sharp(file).png({ compressionLevel: 9, palette: true, quality: 100 }).toBuffer())
}

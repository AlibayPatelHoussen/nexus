import express, { Router, type RequestHandler } from 'express'
import path from 'path'
import { isTvBrowser, msxScreen, msxStart, stayThere, webBuild, webDist, WEB_PATH } from '../services/tv/web'

/*
 * What an LG or a Samsung opens (services/tv/web.ts), without an account: the two files read by « Media Station X » and
 * the app itself, a page whose own requests then go to /api like the other televisions'.
 */

/**
 * Read by a page of another site (Media Station X runs from its own address), over http too: before the way to https and
 * the rules of who may read /api. They say nothing but this Nexus' address, already known to whoever asks.
 */
export const msxRoutes = Router()
msxRoutes.use((req, res, next) => {
  res.set({
    'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Origin, Content-Type, Accept',
    'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Private-Network': 'true', 'Cache-Control': 'no-store',
  })
  if (req.method === 'OPTIONS') { res.sendStatus(204); return }
  next()
})
msxRoutes.get('/start.json', (req, res) => { res.json(msxStart(req)) })
msxRoutes.get('/nexus.json', (req, res) => { res.json(msxScreen(req)) })
msxRoutes.post('/stay', (req, res) => { stayThere(req); res.sendStatus(204) })

/**
 * The page's own rules: everything from this Nexus; never sent to https by itself, a television at home comes by http.
 * (`child-src` is `worker-src` for the televisions of before 2019.)
 */
const RULES = [
  "default-src 'self'", "img-src 'self' data:", "media-src 'self' blob:", "worker-src 'self' blob:", "child-src 'self' blob:",
  "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'",
].join(';')

let files: RequestHandler | undefined
export const teleRoutes = Router()
teleRoutes.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', RULES)
  files ??= express.static(webDist(), {
    setHeaders: (response, file) => response.setHeader('Cache-Control',
      file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache'),
  })
  files(req, res, next)
})
teleRoutes.use((_req, res) => { res.status(404).type('text/plain').send('La page des télévisions n’est pas là : Nexus la prépare à chaque mise à jour (scripts/deploy.sh).') })

/** Nexus opened in a television's own browser: the app made for its remote control (`/?web`: the usual one all the same) */
export const toTele: RequestHandler = (req, res, next) => {
  res.vary('User-Agent')
  if (req.query.web === undefined && isTvBrowser(req.get('user-agent')) && webBuild()) { res.redirect(302, WEB_PATH); return }
  next()
}

import type { NextFunction, Request, Response } from 'express'

/**
 * A Roku keeps the names it is given in small letters (app-tv/roku/README.md, « What a Roku does its own way »): what a
 * television sends is read whatever their capitals. Every name it sends with one (app-tv/API.md) is here.
 */
const NAMES = new Map(['deviceCode', 'refreshToken', 'episodeId', 'tsHevc'].map((n) => [n.toLowerCase(), n]))

/** `deep`: how far inside (`caps` is one level down) */
export function named(said: unknown, deep = 1): unknown {
  if (!said || typeof said !== 'object' || Array.isArray(said)) return said
  return Object.fromEntries(Object.entries(said)
    // (the right name is there too: it is the one)
    .filter(([name]) => !(NAMES.has(name) && Object.hasOwn(said, NAMES.get(name)!)))
    .map(([name, value]) => [NAMES.get(name) ?? name, deep ? named(value, deep - 1) : value]))
}

export function tvNames(req: Request, _res: Response, next: NextFunction): void {
  req.body = named(req.body)
  next()
}

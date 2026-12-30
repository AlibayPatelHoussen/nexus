import { rateLimit } from 'express-rate-limit'
import type { Request } from '../types/http'

const windowMs = parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10) // 15 min

const handler: Parameters<typeof rateLimit>[0] = {
  windowMs,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, error: 'Trop de tentatives : réessaie dans 15 minutes.', code: 'RATE_LIMITED' },
}

/** Brute-force protection for login / refresh. Successful logins are not counted. */
export const authLimiter = rateLimit({
  ...handler,
  limit: parseInt(process.env.AUTH_RATE_LIMIT_MAX || '10', 10),
  skipSuccessfulRequests: true,
})

/**
 * Wrong passwords counted per account too, whatever the address they come from (an attacker with
 * many addresses still gets few tries on one account). Successful sign-ins are not counted.
 */
export const accountLoginLimiter = rateLimit({
  ...handler,
  limit: parseInt(process.env.ACCOUNT_LOGIN_RATE_LIMIT_MAX || process.env.AUTH_RATE_LIMIT_MAX || '20', 10),
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const name = (req as Request).body?.username
    return `login:${typeof name === 'string' ? name.trim().toLowerCase().slice(0, 100) : ''}`
  },
})

/**
 * Televisions asking for a code to sign in (services/tv/login.ts): one lasts 10 minutes. Nobody tries anything there,
 * and few wait at once whatever is asked: only a loop is stopped, in words made for the television's screen, and for a
 * minute only — once put right, the app of that same television gets its code without waiting for a quarter of an hour.
 */
export const tvCodeLimiter = rateLimit({
  ...handler,
  windowMs: 60_000,
  limit: parseInt(process.env.TV_CODE_RATE_LIMIT_MAX || '20', 10),
  message: { success: false, error: 'Trop de codes demandés : un nouveau dans une minute.', code: 'RATE_LIMITED' },
})

/** … then asking every 3 seconds whether it was accepted, several televisions behind one address. */
export const tvPollLimiter = rateLimit({
  ...handler,
  windowMs: 60_000,
  limit: parseInt(process.env.TV_POLL_RATE_LIMIT_MAX || '100', 10),
  message: { success: false, error: 'Trop de demandes de cette télévision : encore une minute.', code: 'RATE_LIMITED' },
})

/** Codes typed on the phone: the wrong ones are counted per account, so nobody guesses a television's code. */
export const tvTypedLimiter = rateLimit({
  ...handler,
  limit: parseInt(process.env.AUTH_RATE_LIMIT_MAX || '10', 10),
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `tv:${(req as Request).user!.userId}`,
})

/** The short addresses of the Android app (`/tv/482915`, services/tv/android.ts): the wrong ones are counted. */
export const tvLinkLimiter = rateLimit({
  ...handler,
  limit: parseInt(process.env.AUTH_RATE_LIMIT_MAX || '10', 10),
  skipSuccessfulRequests: true,
})

/**
 * Searches and title details start Python scripts on the server: a fair use per account.
 */
export const scriptLimiter = rateLimit({
  ...handler,
  limit: parseInt(process.env.SCRIPT_RATE_LIMIT_MAX || '300', 10),
  message: { success: false, error: 'Trop de recherches : réessaie dans quelques minutes.', code: 'RATE_LIMITED' },
  keyGenerator: (req) => `scripts:${(req as Request).user!.userId}`,
})

/**
 * Play information (a probe of the video by ffprobe on a cache miss): per account, generous for
 * players that ask once per file, enough to stop a loop of probes.
 */
export const probeLimiter = rateLimit({
  ...handler,
  limit: parseInt(process.env.PROBE_RATE_LIMIT_MAX || '600', 10),
  keyGenerator: (req) => `probe:${(req as Request).user!.userId}`,
})

/**
 * The current password asked again inside a session (new password, new name): wrong ones are counted
 * per account, so a device left signed in cannot be used to guess it; the other devices are not concerned.
 */
export const passwordLimiter = rateLimit({
  ...handler,
  limit: parseInt(process.env.AUTH_RATE_LIMIT_MAX || '10', 10),
  skipSuccessfulRequests: true,
  keyGenerator: (req) => (req as Request).user!.userId,
})

/**
 * General API limiter. Media streaming (video range requests, HLS segments,
 * manga pages) is excluded: a single session easily issues hundreds of requests.
 */
export const apiLimiter = rateLimit({
  ...handler,
  limit: parseInt(process.env.RATE_LIMIT_MAX || '1000', 10),
  message: { success: false, error: 'Trop de demandes depuis cette connexion : réessaie dans quelques minutes.', code: 'RATE_LIMITED' },
  // Playback (direct streaming, HLS playlists / segments) is never limited here (play-info: probeLimiter)
  skip: (req) => /^\/files\/(stream|transcode|archive-page)(\/|$)/.test(req.path) || req.path.startsWith('/images/')
    || req.path.startsWith('/iptv/play/')
    || /^\/media\/chapters\/[^/]+\/page\//.test(req.path)
    // (a television and its code: their own limits above, it shares its address with the whole home; one moving along a
    // film's bar: a picture at each step)
    || req.path === '/auth/tv/code' || req.path === '/auth/tv/poll' || req.path === '/tv/preview',
})

/**
 * Password-forced deletion (sudo): few attempts, wrong passwords only are
 * counted, so the server password cannot be guessed through Nexus.
 */
export const sudoLimiter = rateLimit({
  ...handler,
  limit: parseInt(process.env.SUDO_RATE_LIMIT_MAX || '5', 10),
  skipSuccessfulRequests: true,
  message: { success: false, error: 'Trop d\'essais de mot de passe : réessaie dans 15 minutes' },
})

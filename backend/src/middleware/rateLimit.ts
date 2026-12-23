import rateLimit from 'express-rate-limit'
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
  // Playback (direct streaming, HLS playlists / segments, play info) is never limited
  skip: (req) => /^\/files\/(stream|transcode|play-info|archive-page)(\/|$)/.test(req.path) || req.path.startsWith('/images/')
    || req.path.startsWith('/iptv/play/')
    || /^\/media\/chapters\/[^/]+\/page\//.test(req.path),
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

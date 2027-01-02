import type { Response } from 'express'
import type { Request } from '../types/http'
import { body, validationResult } from 'express-validator'
import { AuthService } from '../services/auth'
import * as twoFactor from '../services/twoFactor'
import { setPassword } from '../services/users'
import { ValidationError } from '../utils/errors'
import { DEVICE_COOKIE, clientInfo } from '../utils/device'

function validate(req: Request) {
  const errors = validationResult(req)
  if (!errors.isEmpty()) {
    throw new ValidationError(errors.array()[0].msg as string)
  }
}

// ─── Validators ───────────────────────────────────────
export const loginValidators = [
  body('username').isString().withMessage('Username is required').trim().notEmpty().withMessage('Username is required')
    .isLength({ max: 254 }).withMessage('Invalid credentials'),
  body('password').isString().withMessage('Password is required').notEmpty().withMessage('Password is required')
    .isLength({ max: 1024 }).withMessage('Invalid credentials'),
  body('code').optional().isString().isLength({ max: 40 }).withMessage('Invalid code'),
]

/** bcrypt only reads the first 72 bytes: a longer password would be cut without a word */
const MAX_PASSWORD_BYTES = 72
const passwordRule = (field: string) => body(field)
  .isString().withMessage('Password is required')
  .isLength({ min: 8 })
  .withMessage('Password must be at least 8 characters')
  .custom((v: string) => Buffer.byteLength(v, 'utf8') <= MAX_PASSWORD_BYTES)
  .withMessage('Password must be at most 72 characters')
  .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
  .withMessage('Password must contain uppercase, lowercase, and a number')

const usernameRule = () => body('username')
  .isString().withMessage('Username is required')
  .trim()
  .isLength({ min: 3, max: 50 })
  .withMessage('Username must be 3–50 characters')
  .matches(/^[a-zA-Z0-9_-]+$/)
  .withMessage('Username can only contain letters, numbers, _ and -')

export const changeUsernameValidators = [
  usernameRule(),
  body('currentPassword').isString().notEmpty().withMessage('Current password is required'),
]

export const registerValidators = [
  usernameRule(),
  // Optional. Kept as typed but for its capitals: the account signs in with it (normalizeEmail() took the
  // dots out of a Gmail address, which then no longer opened the account)
  body('email').optional({ values: 'falsy' }).isString().withMessage('Valid email required').trim()
    .isEmail().withMessage('Valid email required').isLength({ max: 254 }).withMessage('Valid email required').toLowerCase(),
  passwordRule('password'),
  // Account opened for a limited time: its end (ISO date, in the future), or null
  body('access').optional().isIn(['all', 'media', 'iptv']).withMessage('Access must be all, media or iptv'),
  body('expiresAt').optional({ values: 'null' }).isISO8601().withMessage('Invalid expiry date')
    .custom((v: string) => new Date(v).getTime() > Date.now()).withMessage('The expiry date must be in the future'),
]

export const changePasswordValidators = [
  body('currentPassword').isString().notEmpty().withMessage('Current password is required'),
  passwordRule('newPassword'),
]

export const resetPasswordValidators = [passwordRule('password')]

/** Double authentication: the code of the app, or a recovery code */
const codeRule = () => body('code').isString().withMessage('Code is required').trim().isLength({ min: 1, max: 40 }).withMessage('Code is required')
const passwordAgain = () => body('password').isString().withMessage('Password is required').notEmpty().withMessage('Password is required')
export const setUpTwoFactorValidators = [passwordAgain()]
export const enableTwoFactorValidators = [codeRule()]
export const confirmTwoFactorValidators = [passwordAgain(), codeRule()]

// ─── Handlers ─────────────────────────────────────────
export async function login(req: Request, res: Response): Promise<void> {
  validate(req)
  const { username, password, code } = req.body
  const result = await AuthService.login(username, password, clientInfo(req), code)
  if ('deviceKey' in result) {
    const { deviceKey, ...data } = result
    // The browser's own id, kept 400 days, sent back to the sign-in only (never readable by a page)
    res.cookie(DEVICE_COOKIE, deviceKey, {
      httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/api/auth', maxAge: 400 * 24 * 3600_000,
    })
    res.json({ success: true, data })
    return
  }
  res.json({ success: true, data: result })
}

export async function logout(req: Request, res: Response): Promise<void> {
  const { refreshToken } = req.body
  if (refreshToken) await AuthService.logout(refreshToken)
  res.json({ success: true })
}

export async function refresh(req: Request, res: Response): Promise<void> {
  const { refreshToken } = req.body
  if (!refreshToken) throw new ValidationError('Refresh token required')
  const result = await AuthService.refresh(refreshToken, clientInfo(req))
  res.json({ success: true, data: result })
}

export async function register(req: Request, res: Response): Promise<void> {
  validate(req)
  const { username, email, password, expiresAt, access } = req.body
  const user = await AuthService.register({
    username, email: email || null, password, access, expiresAt: expiresAt ? new Date(expiresAt) : null, by: req.user!.username,
  })
  res.status(201).json({ success: true, data: user })
}

export function streamToken(req: Request, res: Response): void {
  res.json({ success: true, data: { token: AuthService.generateStreamToken(req.user!) } })
}

export function me(req: Request, res: Response): void {
  res.json({ success: true, data: req.user })
}

export async function changePassword(req: Request, res: Response): Promise<void> {
  validate(req)
  const { currentPassword, newPassword } = req.body
  // The other devices are signed out; this one gets new tokens (session version + 1)
  const tokens = await AuthService.changePassword(req.user!.userId, currentPassword, newPassword, { sid: req.user!.sid, client: clientInfo(req) })
  res.json({ success: true, message: 'Password updated', data: tokens })
}

/** Réglages › Utilisateurs « Nouveau mot de passe… » (admins) */
export async function resetPassword(req: Request, res: Response): Promise<void> {
  validate(req)
  await setPassword(req.params.id, req.body.password)
  res.json({ success: true })
}

export async function changeUsername(req: Request, res: Response): Promise<void> {
  validate(req)
  const { username, currentPassword } = req.body
  const data = await AuthService.changeUsername(req.user!.userId, username, currentPassword, req.user)
  res.json({ success: true, data })
}

export async function updateTheme(req: Request, res: Response): Promise<void> {
  const { theme } = req.body
  if (!['dark', 'light'].includes(theme)) {
    throw new ValidationError('Theme must be dark or light')
  }
  await AuthService.updateTheme(req.user!.userId, theme)
  res.json({ success: true })
}

// ─── Double authentication (Réglages) ─────────────────
export async function twoFactorState(req: Request, res: Response): Promise<void> {
  res.json({ success: true, data: await twoFactor.twoFactorState(req.user!.userId) })
}

export async function setUpTwoFactor(req: Request, res: Response): Promise<void> {
  validate(req)
  res.json({ success: true, data: await twoFactor.setUp(req.user!.userId, req.body.password) })
}

export async function enableTwoFactor(req: Request, res: Response): Promise<void> {
  validate(req)
  const { userId, sid } = req.user!
  const recoveryCodes = await twoFactor.enable(userId, req.body.code)
  // A device signed in with the password alone does not stay in
  const tokens = await AuthService.signOutOthers(userId, { sid, client: clientInfo(req) })
  res.json({ success: true, data: { recoveryCodes, ...tokens } })
}

export async function disableTwoFactor(req: Request, res: Response): Promise<void> {
  validate(req)
  await twoFactor.disable(req.user!.userId, req.body.password, req.body.code)
  res.json({ success: true })
}

export async function renewRecoveryCodes(req: Request, res: Response): Promise<void> {
  validate(req)
  const { password, code } = req.body
  res.json({ success: true, data: { recoveryCodes: await twoFactor.renewRecoveryCodes(req.user!.userId, password, code) } })
}

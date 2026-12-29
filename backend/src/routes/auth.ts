import { Router } from 'express'
import asyncHandler from 'express-async-handler'
import { authenticate, requireAdmin } from '../middleware/auth'
import { accountLoginLimiter, authLimiter, passwordLimiter } from '../middleware/rateLimit'
import * as controller from '../controllers/auth'
import tvAuth from './tvAuth'

const router = Router()

router.post('/login',    authLimiter, accountLoginLimiter, controller.loginValidators, asyncHandler(controller.login))
router.post('/logout',   asyncHandler(controller.logout))
router.post('/refresh',  authLimiter, asyncHandler(controller.refresh))
router.post('/register', authenticate, requireAdmin, controller.registerValidators, asyncHandler(controller.register))
router.get('/me',        authenticate, asyncHandler(controller.me))
router.get('/stream-token', authenticate, controller.streamToken)
router.patch('/password', authenticate, passwordLimiter, controller.changePasswordValidators, asyncHandler(controller.changePassword))
router.patch('/username', authenticate, passwordLimiter, controller.changeUsernameValidators, asyncHandler(controller.changeUsername))
router.patch('/theme',    authenticate, asyncHandler(controller.updateTheme))

// Double authentication of the account signed in (a wrong password or code counts like a wrong password)
router.get('/two-factor',                 authenticate, asyncHandler(controller.twoFactorState))
router.post('/two-factor/setup',          authenticate, passwordLimiter, controller.setUpTwoFactorValidators, asyncHandler(controller.setUpTwoFactor))
router.post('/two-factor/enable',         authenticate, passwordLimiter, controller.enableTwoFactorValidators, asyncHandler(controller.enableTwoFactor))
router.post('/two-factor/disable',        authenticate, passwordLimiter, controller.confirmTwoFactorValidators, asyncHandler(controller.disableTwoFactor))
router.post('/two-factor/recovery-codes', authenticate, passwordLimiter, controller.confirmTwoFactorValidators, asyncHandler(controller.renewRecoveryCodes))

// Televisions: a code typed or scanned on the phone, no password on the remote control
router.use('/tv', tvAuth)

export default router

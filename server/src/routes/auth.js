import { Router } from 'express'
import { createAuthController } from '../controllers/auth.js'
import { limiter, requireAuth } from '../middleware/auth.js'
import { mountSmsDemo } from './sms-demo.js'

export function authRoutes(config, smsState) {
  const router = Router()
  const controller = createAuthController(config)
  const loginLimit = limiter(15 * 60_000, 30)
  router.get('/options', controller.getOptions)
  if (config.SMS_GATEWAY_TOKEN) mountSmsDemo(router, config, controller.createSession, smsState)
  router.post('/register', limiter(15 * 60_000, 10), controller.register)
  router.post('/login', loginLimit, controller.login)
  router.post('/refresh', limiter(60_000, 60), controller.refresh)
  router.post('/logout', controller.logout)
  router.post('/password', requireAuth(config), loginLimit, controller.changePassword)
  return router
}

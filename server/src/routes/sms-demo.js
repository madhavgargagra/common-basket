import { createSmsDemoController } from '../controllers/sms-demo.js'
import { limiter } from '../middleware/auth.js'

export function mountSmsDemo(router, config, createSession, sharedState) {
  const controller = createSmsDemoController(config, createSession, sharedState)
  router.use(['/sms', '/sms-gateway'], (_req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  router.post('/sms-gateway/claim', limiter(60_000, 90), controller.gateway, controller.claimMessage)
  router.post('/sms-gateway/jobs/:id/result', limiter(60_000, 30), controller.gateway, controller.reportMessageResult)
  router.post('/sms/request', limiter(60_000, 15), controller.requestCode)
  router.post('/sms/verify', limiter(60_000, 30), controller.verifyCode)
}

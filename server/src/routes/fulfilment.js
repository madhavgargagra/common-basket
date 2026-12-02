import { Router } from 'express'
import * as controller from '../controllers/fulfilment.js'
import { allow, limiter, requireAuth } from '../middleware/auth.js'

export function fulfilmentRoutes(config) {
  const router = Router()
  const auth = requireAuth(config)
  const admin = [auth, allow('ADMIN')]
  const delivery = [auth, allow('ADMIN', 'DELIVERY')]
  const operations = [auth, allow('ADMIN', 'WAREHOUSE_MANAGER')]
  router.get('/admin/settings', ...admin, controller.getDeliverySettings)
  router.patch('/admin/settings', ...admin, controller.updateDeliverySettings)
  router.get('/admin/exceptions', ...admin, controller.listExceptions)
  router.post('/batches/:id/prepare', ...operations, controller.prepareBatch)
  router.post('/batches/:id/unavailable', ...operations, controller.recordUnavailableItems)
  router.patch('/batches/:id/picking', ...operations, controller.updatePicking)
  router.patch('/batches/:id/picking/all', ...operations, controller.updateAllPicking)
  router.post('/orders/:id/receive-return', ...operations, controller.receiveReturn)
  router.get('/trips', ...delivery, controller.listTrips)
  router.get('/trips/:id', ...delivery, controller.getTrip)
  router.get('/trips/:id/stops/:stopId/orders', ...delivery, controller.listStopOrders)
  router.post('/trips/plan', ...admin, controller.planTrip)
  for (const [action, previous, status] of [
    ['confirm', 'PLANNING', 'CONFIRMED'], ['dispatch', 'CONFIRMED', 'DISPATCHED']
  ]) {
    router.post('/trips/:id/' + action, ...admin, controller.transitionTrip(action, previous, status))
  }
  router.patch('/trips/:id/stops/:stopId', ...delivery, controller.updateStop)
  router.post('/trips/:id/stops/:stopId/verify-pickup', ...delivery, limiter(60_000, 35), controller.verifyPickup)
  router.post('/trips/:id/stops/:stopId/report-inaccessible', ...delivery, controller.reportInaccessibleStop)
  return router
}

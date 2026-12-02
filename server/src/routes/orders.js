import { Router } from 'express'
import { createOrderController } from '../controllers/orders.js'
import { allow, limiter, requireAuth } from '../middleware/auth.js'

export function orderRoutes(config, events, gateway) {
  const router = Router()
  const controller = createOrderController(config, events, gateway)
  const auth = requireAuth(config)
  const customer = [auth, allow('CUSTOMER')]
  const operations = [auth, allow('ADMIN', 'WAREHOUSE_MANAGER')]
  router.post('/orders', ...customer, limiter(60_000, 30), controller.placeOrder)
  router.get('/orders/my', ...customer, controller.listMyOrders)
  router.get('/orders/:id', auth, allow('CUSTOMER', 'ADMIN', 'WAREHOUSE_MANAGER'), controller.getOrder)
  router.post('/orders/:id/reorder', ...customer, controller.reorder)
  router.post('/orders/:id/cancel', ...customer, controller.cancelOrder)
  router.post('/payments/create', ...customer, limiter(60_000, 20), controller.createPayment)
  router.get('/payments/:id', ...customer, controller.getPayment)
  router.get('/wallet', ...customer, controller.getWallet)
  router.get('/wallet/transactions', ...customer, controller.listWalletTransactions)
  router.get('/batches/current', ...customer, controller.getCurrentBatch)
  router.get('/batches', ...operations, controller.listBatches)
  router.get('/batches/:id', ...operations, controller.getBatch)
  router.post('/batches/:id/trigger', auth, allow('ADMIN'), controller.triggerBatch)
  router.get('/notifications', auth, controller.listNotifications)
  router.patch('/notifications/:id/read', auth, controller.markNotificationRead)
  router.post('/notifications/read-all', auth, controller.markAllNotificationsRead)
  return router
}

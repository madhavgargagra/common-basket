import multer from 'multer'
import { Router } from 'express'
import { createSettlementController } from '../controllers/settlement.js'
import { allow, limiter, requireAuth } from '../middleware/auth.js'

const receiptUpload = multer({ limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 3, parts: 5 } }).single('receipt')

export function settlementRoutes(config, receiptStore) {
  const router = Router()
  const controller = createSettlementController(config, receiptStore)
  const auth = requireAuth(config)
  const admin = [auth, allow('ADMIN')]
  const customer = [auth, allow('CUSTOMER')]
  const expenses = [auth, allow('ADMIN', 'DELIVERY')]
  router.post('/trips/:id/expenses', auth, allow('DELIVERY'), limiter(60_000, 10), receiptUpload, controller.submitExpense)
  router.get('/trips/:id/expenses', ...expenses, controller.listExpenses)
  router.get('/trips/:id/expenses/:expenseId/receipt', ...expenses, controller.getReceipt)
  router.post('/trips/:id/expenses/:expenseId/approve', ...admin, controller.approveExpense)
  router.post('/trips/:id/settle', ...admin, controller.settleDeliveryTrip)
  router.get('/settlements/my', ...customer, controller.listMySettlements)
  router.post('/disputes', ...customer, controller.createDispute)
  router.get('/disputes/my', ...customer, controller.listMyDisputes)
  router.get('/admin/disputes', ...admin, controller.listDisputes)
  router.get('/admin/disputes/:id', ...admin, controller.getDispute)
  router.patch('/admin/disputes/:id', ...admin, controller.updateDispute)
  return router
}

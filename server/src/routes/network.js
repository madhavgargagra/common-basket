import { Router } from 'express'
import * as controller from '../controllers/network.js'
import { allow, limiter, requireAuth } from '../middleware/auth.js'

export function networkRoutes(config) {
  const router = Router()
  const auth = requireAuth(config)
  router.get('/pickup-points/match', limiter(60_000, 30), controller.matchPickupPoint)
  router.get('/users/me', auth, controller.getProfile)
  router.patch('/users/me', auth, allow('CUSTOMER'), controller.updateProfile)
  router.patch('/users/me/address', auth, allow('CUSTOMER'), controller.updateAddress)
  router.get('/pickup-points/me', auth, allow('CUSTOMER'), controller.getPickupPoint)
  router.use('/admin', auth, allow('ADMIN'))
  router.get('/admin/dashboard', controller.getDashboard)
  router.get('/admin/pending-payments', controller.listPendingPayments)
  router.get('/admin/warehouses', controller.listWarehouses)
  router.post('/admin/warehouses', controller.createWarehouse)
  router.patch('/admin/warehouses/:id', controller.updateWarehouse)
  router.get('/admin/pickup-points', controller.listPickupPoints)
  router.post('/admin/pickup-points', controller.createPickupPoint)
  router.patch('/admin/pickup-points/:id', controller.updatePickupPoint)
  router.patch('/admin/pickup-points/:id/accessibility', controller.updateAccessibility)
  router.get('/admin/staff', controller.listStaff)
  router.post('/admin/staff', controller.createStaff)
  router.patch('/admin/staff/:id', controller.updateStaff)
  router.get('/admin/audit-logs', controller.listAuditLogs)
  return router
}

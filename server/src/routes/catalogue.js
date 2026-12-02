import { Router } from 'express'
import * as controller from '../controllers/catalogue.js'
import { allow, requireAuth } from '../middleware/auth.js'

export function catalogueRoutes(config) {
  const router = Router()
  const auth = requireAuth(config)
  router.get('/categories', auth, allow('CUSTOMER'), controller.listCategories)
  router.get('/products', auth, allow('CUSTOMER'), controller.listProducts)
  router.get('/products/:id', auth, allow('CUSTOMER'), controller.getProduct)
  const admin = [auth, allow('ADMIN')]
  router.get('/admin/categories', ...admin, controller.listAdminCategories)
  router.post('/admin/categories', ...admin, controller.createCategory)
  router.patch('/admin/categories/:id', ...admin, controller.updateCategory)
  router.get('/admin/products', ...admin, controller.listAdminProducts)
  router.post('/admin/products', ...admin, controller.createProduct)
  router.patch('/admin/products/:id', ...admin, controller.updateProduct)
  const operations = [auth, allow('ADMIN', 'WAREHOUSE_MANAGER')]
  router.get('/inventory', ...operations, controller.listInventory)
  router.post('/inventory', ...operations, controller.addInventory)
  router.patch('/inventory/:id', ...operations, controller.adjustInventory)
  return router
}

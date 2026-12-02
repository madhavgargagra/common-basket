import { Router } from 'express'
import mongoose from 'mongoose'
import { z } from 'zod'
import { allow, requireAuth } from './auth.js'
import { HttpError, id, name } from './http.js'
import { Category, Inventory, InventoryAdjustment, Product, Warehouse } from './models.js'
import { findRecord, list, match, mutation } from './network.js'

const category = z.strictObject({
  name,
  slug: z.string().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  active: z.boolean().optional()
})
const product = z.strictObject({
  name,
  sku: z.string().trim().toUpperCase().max(80).regex(/^[A-Z0-9][A-Z0-9_-]*$/),
  categoryId: id,
  description: z.string().trim().max(2000).optional(),
  imageUrl: z.url({ protocol: /^https?$/ }).nullable().optional(),
  pricePaise: z.number().int().min(1).max(100_000_000),
  active: z.boolean().optional()
})
const stockAmount = z.number().int().min(0).max(1_000_000)
const inventoryEntry = z.strictObject({
  warehouseId: id,
  productId: id,
  available: stockAmount,
  unavailable: stockAmount.default(0),
  reason: name
})
const adjustment = z.strictObject({
  availableDelta: z.number().int().min(-1_000_000).max(1_000_000).default(0),
  unavailableDelta: z.number().int().min(-1_000_000).max(1_000_000).default(0),
  reason: name
}).refine(data => data.availableDelta || data.unavailableDelta, 'Specify a stock change.')
const catalogueSort = {
  'name-asc': { name: 1, id: 1 },
  'name-desc': { name: -1, id: 1 },
  'price-asc': { pricePaise: 1, name: 1, id: 1 },
  'price-desc': { pricePaise: -1, name: 1, id: 1 }
}
const catalogueQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  ids: z.string().transform(value => value.split(',')).pipe(z.array(id).min(1).max(30)).optional(),
  categoryId: id.optional(),
  search: z.string().trim().max(80).optional(),
  sort: z.enum(Object.keys(catalogueSort)).default('name-asc')
})

export async function customerWarehouse(user) {
  const point = user.address && await match(user.address.pincode)
  if (!point) throw new HttpError(422, 'Save an address in a served area first.')
  return point
}

function warehouseScope(user, warehouseId) {
  if (user.role === 'ADMIN') return warehouseId ? { warehouseId } : {}
  if (!user.warehouseId || (warehouseId && String(user.warehouseId) !== warehouseId)) {
    throw new HttpError(403, 'You do not have permission for this warehouse.')
  }
  return { warehouseId: user.warehouseId }
}

function productPipeline(warehouseId, query = {}, productId) {
  const filter = { active: true }
  if (productId) filter._id = new mongoose.Types.ObjectId(productId)
  if (query.ids) filter._id = { $in: query.ids.map(value => new mongoose.Types.ObjectId(value)) }
  if (query.categoryId) filter.categoryId = new mongoose.Types.ObjectId(query.categoryId)
  if (query.search) Object.assign(filter, productSearch(query.search))
  return [
    { $match: filter },
    { $lookup: { from: 'categories', localField: 'categoryId', foreignField: '_id', as: 'category' } },
    { $unwind: '$category' },
    { $match: { 'category.active': true } },
    { $lookup: {
      from: 'inventories', localField: '_id', foreignField: 'productId', as: 'stock',
      pipeline: [{ $match: { warehouseId } }]
    } },
    { $unwind: '$stock' },
    { $project: {
      _id: 0, id: '$_id', name: 1, sku: 1, description: 1, imageUrl: 1, pricePaise: 1,
      categoryId: 1, categoryName: '$category.name', available: '$stock.available'
    } }
  ]
}

function productSearch(search) {
  const expression = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  return { $or: [{ name: expression }, { sku: expression }] }
}

async function recordAdjustment(record, actorId, data, session) {
  const event = new InventoryAdjustment({
    inventoryId: record.id,
    actorId,
    ...data
  })
  await event.save({ session })
}

export function catalogueRoutes(config) {
  const router = Router()
  const auth = requireAuth(config)
  router.get('/categories', auth, allow('CUSTOMER'), async (req, res) => {
    await customerWarehouse(req.user)
    res.json(await list(Category, req.query, { active: true }))
  })
  router.get('/products', auth, allow('CUSTOMER'), async (req, res) => {
    const { warehouseId } = await customerWarehouse(req.user)
    const query = catalogueQuery.parse(req.query)
    const [{ items, count }] = await Product.aggregate([
      ...productPipeline(warehouseId, query),
      { $facet: {
        items: [{ $sort: catalogueSort[query.sort] }, { $skip: (query.page - 1) * query.limit }, { $limit: query.limit }],
        count: [{ $count: 'total' }]
      } }
    ]).collation({ locale: 'en', strength: 2 })
    res.json({ items, total: count[0]?.total ?? 0, page: query.page, limit: query.limit })
  })
  router.get('/products/:id', auth, allow('CUSTOMER'), async (req, res) => {
    const { warehouseId } = await customerWarehouse(req.user)
    const [item] = await Product.aggregate(productPipeline(warehouseId, {}, id.parse(req.params.id)))
    if (!item) throw new HttpError(404, 'Product not found in this catalogue.')
    res.json(item)
  })

  const admin = [auth, allow('ADMIN')]
  router.get('/admin/categories', ...admin, async (req, res) => res.json(await list(Category, req.query)))
  router.post('/admin/categories', ...admin, async (req, res) => {
    res.status(201).json(await Category.create(category.parse(req.body)))
  })
  router.patch('/admin/categories/:id', ...admin, async (req, res) => {
    const record = await findRecord(Category, req.params.id)
    record.set(mutation(category, req.body))
    res.json(await record.save())
  })
  router.get('/admin/products', ...admin, async (req, res) => res.json(await list(Product, req.query)))
  router.post('/admin/products', ...admin, async (req, res) => {
    const data = product.parse(req.body)
    await findRecord(Category, data.categoryId)
    res.status(201).json(await Product.create(data))
  })
  router.patch('/admin/products/:id', ...admin, async (req, res) => {
    const record = await findRecord(Product, req.params.id)
    const data = mutation(product, req.body)
    if (data.categoryId) await findRecord(Category, data.categoryId)
    record.set(data)
    res.json(await record.save())
  })

  const operations = [auth, allow('ADMIN', 'WAREHOUSE_MANAGER')]
  router.get('/inventory', ...operations, async (req, res) => {
    const query = z.object({ warehouseId: id.optional(), productId: id.optional(), search: z.string().trim().max(80).optional() }).parse(req.query)
    const scope = warehouseScope(req.user, query.warehouseId)
    if (query.productId) scope.productId = query.productId
    if (query.search) {
      const matches = await Product.find({ ...productSearch(query.search), ...(query.productId && { _id: query.productId }) }).distinct('_id')
      scope.productId = { $in: matches }
    }
    const result = await list(Inventory, req.query, scope)
    const [products, warehouses] = await Promise.all([
      Product.find({ _id: { $in: result.items.map(item => item.productId) } }).select('name'),
      Warehouse.find({ _id: { $in: result.items.map(item => item.warehouseId) } }).select('name')
    ])
    const names = records => new Map(records.map(record => [record.id, record.name]))
    const productNames = names(products)
    const warehouseNames = names(warehouses)
    res.json({ ...result, items: result.items.map(item => ({
      ...item.toObject(), productName: productNames.get(String(item.productId)), warehouseName: warehouseNames.get(String(item.warehouseId))
    })) })
  })
  router.post('/inventory', ...operations, async (req, res) => {
    const { reason, ...data } = inventoryEntry.parse(req.body)
    warehouseScope(req.user, data.warehouseId)
    const record = await mongoose.connection.transaction(async session => {
      await findRecord(Warehouse, data.warehouseId, { active: true }).session(session)
      await findRecord(Product, data.productId).session(session)
      const record = await new Inventory(data).save({ session })
      await recordAdjustment(record, req.user.id, {
        reason, availableDelta: data.available, unavailableDelta: data.unavailable
      }, session)
      return record
    })
    res.status(201).json(record)
  })
  router.patch('/inventory/:id', ...operations, async (req, res) => {
    const changes = adjustment.parse(req.body)
    const record = await mongoose.connection.transaction(async session => {
      const item = await findRecord(Inventory, req.params.id, warehouseScope(req.user)).session(session)
      const fields = []
      for (const quantity of ['available', 'unavailable']) {
        const path = quantity + 'Delta'
        const next = item[quantity] + changes[path]
        if (next < 0 || next > 1_000_000) {
          fields.push({ path, message: next < 0
            ? `Only ${item[quantity]} units can be subtracted from this count.`
            : `Add at most ${1_000_000 - item[quantity]} units to this count.` })
        }
        item[quantity] = next
      }
      if (fields.length) throw new HttpError(422, 'Correct the highlighted stock changes.', fields)
      await item.save({ session })
      await recordAdjustment(item, req.user.id, changes, session)
      return item
    })
    res.json(record)
  })
  return router
}

import { Router } from 'express'
import { z } from 'zod'
import { allow, hashPassword, limiter, publicUser, requireAuth } from './auth.js'
import { HttpError, id, name, password, phone, pincode } from './http.js'
import { Audit, Batch, Dispute, Order, PickupPoint, Trip, User, Warehouse } from './models.js'

const addressLine = z.string().trim().min(1).max(250)
const address = z.strictObject({ line: addressLine, area: name, city: name, pincode, landmark: z.string().trim().max(120).optional() })
const warehouse = z.strictObject({ name, address: addressLine, active: z.boolean().optional() })
const money = z.number().int().min(0).max(100_000_000)
const pickupPoint = z.strictObject({
  name,
  address: addressLine,
  warehouseId: id,
  pincodes: z.array(pincode).min(1).max(500).refine(list => new Set(list).size === list.length, 'Enter each pincode once.'),
  location: z.strictObject({ coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]) }),
  thresholdConfig: z.strictObject({
    metric: z.enum(['CUSTOMERS', 'ORDERS', 'VALUE_PAISE']),
    value: z.number().int().min(1).max(100_000_000)
  }),
  feeCapPaise: money,
  baselineFeePaise: money,
  maxWaitHours: z.number().int().min(1).max(720).optional(),
  active: z.boolean().optional()
})
const staff = z.strictObject({
  name,
  phone,
  password,
  role: z.enum(['ADMIN', 'WAREHOUSE_MANAGER', 'DELIVERY']),
  warehouseId: id.nullable().optional(),
  active: z.boolean().optional()
})
export const pagination = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25)
})
const accessibility = z.strictObject({ status: z.enum(['ACCESSIBLE', 'INACCESSIBLE', 'PENDING_VERIFICATION']) })

async function activeWarehouse(warehouseId) {
  if (!warehouseId || !await Warehouse.exists({ _id: warehouseId, active: true })) {
    throw new HttpError(422, 'Select an active warehouse.')
  }
}

export async function match(pincodeValue) {
  const point = await PickupPoint.findOne({ pincodes: pincodeValue, active: true })
  if (!point || !await Warehouse.exists({ _id: point.warehouseId, active: true })) return null
  return point
}

function customerPoint(point) {
  return point && { id: point.id, name: point.name, address: point.address }
}

export async function list(model, query, filter = {}, map = item => item) {
  const { page: current, limit } = pagination.parse(query)
  const [items, total] = await Promise.all([
    model.find(filter).sort({ _id: -1 }).skip((current - 1) * limit).limit(limit),
    model.countDocuments(filter)
  ])
  return { items: items.map(map), total, page: current, limit }
}

export function findRecord(model, rawId, filter = {}) {
  return model.findOne({ ...filter, _id: id.parse(rawId) }).orFail(() => new HttpError(404, 'Record not found.'))
}

export function mutation(schema, body) {
  const changes = schema.partial().parse(body)
  if (!Object.keys(changes).length) throw new HttpError(400, 'Provide at least one field to update.')
  return changes
}

async function audit(req, action, record) {
  await Audit.create({ actorId: req.user.id, action, targetId: record.id })
}

export function networkRoutes(config) {
  const router = Router()
  const auth = requireAuth(config)
  router.get('/pickup-points/match', limiter(60_000, 30), async (req, res) => {
    const point = await match(pincode.parse(req.query.pincode))
    res.json({ served: Boolean(point), pickupPoint: customerPoint(point) })
  })
  router.get('/users/me', auth, (req, res) => res.json({ user: publicUser(req.user) }))
  router.patch('/users/me', auth, allow('CUSTOMER'), async (req, res) => {
    const update = z.strictObject({ name }).parse(req.body)
    const user = await User.findByIdAndUpdate(req.user.id, update, { returnDocument: 'after', runValidators: true })
    res.json({ user: publicUser(user) })
  })
  router.patch('/users/me/address', auth, allow('CUSTOMER'), async (req, res) => {
    const data = z.strictObject({ name: name.optional(), address }).parse(req.body)
    const point = await match(data.address.pincode)
    if (!point) throw new HttpError(422, 'This pincode is not served yet.')
    if (!data.name && !req.user.name) throw new HttpError(400, 'Enter your name.')
    const user = await User.findByIdAndUpdate(req.user.id, {
      ...data, pickupPointId: point.id
    }, { returnDocument: 'after', runValidators: true })
    res.json({ user: publicUser(user), pickupPoint: customerPoint(point) })
  })
  router.get('/pickup-points/me', auth, allow('CUSTOMER'), async (req, res) => {
    const point = req.user.address && await match(req.user.address.pincode)
    res.json({ pickupPoint: point ? { ...customerPoint(point), deliveryFeeCapPaise: point.feeCapPaise } : null })
  })

  router.use('/admin', auth, allow('ADMIN'))
  router.get('/admin/dashboard', async (_req, res) => {
    const [openBatches, pendingOrders, activeTrips, unresolvedDisputes] = await Promise.all([
      Batch.countDocuments({ status: 'OPEN' }),
      Order.countDocuments({ paymentStatus: 'PENDING' }),
      Trip.countDocuments({ status: { $in: ['CONFIRMED', 'DISPATCHED', 'IN_PROGRESS'] } }),
      Dispute.countDocuments({ status: { $in: ['OPEN', 'IN_REVIEW'] } })
    ])
    res.json({ openBatches, pendingOrders, activeTrips, unresolvedDisputes })
  })
  router.get('/admin/pending-payments', async (req, res) => {
    res.json(await list(Order, req.query, { paymentStatus: 'PENDING' }, order => ({
      id: order.id, createdAt: order.createdAt, expiresAt: order.expiresAt, gatewayPaise: order.gatewayPaise
    })))
  })
  router.get('/admin/warehouses', async (req, res) => res.json(await list(Warehouse, req.query)))
  router.post('/admin/warehouses', async (req, res) => {
    const record = await Warehouse.create(warehouse.parse(req.body))
    await audit(req, 'WAREHOUSE_CREATED', record)
    res.status(201).json(record)
  })
  router.patch('/admin/warehouses/:id', async (req, res) => {
    const record = await findRecord(Warehouse, req.params.id)
    record.set(mutation(warehouse, req.body))
    await record.save()
    await audit(req, 'WAREHOUSE_UPDATED', record)
    res.json(record)
  })
  router.get('/admin/pickup-points', async (req, res) => res.json(await list(PickupPoint, req.query)))
  router.post('/admin/pickup-points', async (req, res) => {
    const data = pickupPoint.parse(req.body)
    await activeWarehouse(data.warehouseId)
    const record = await PickupPoint.create({ ...data, location: { type: 'Point', ...data.location } })
    await audit(req, 'PICKUP_POINT_CREATED', record)
    res.status(201).json(record)
  })
  router.patch('/admin/pickup-points/:id', async (req, res) => {
    const record = await findRecord(PickupPoint, req.params.id)
    const data = mutation(pickupPoint, req.body)
    if (data.location) data.location = { type: 'Point', ...data.location }
    record.set(data)
    if (record.active) await activeWarehouse(record.warehouseId)
    if (data.location || data.address) record.set('accessibility', { status: 'PENDING_VERIFICATION' })
    await record.save()
    await audit(req, 'PICKUP_POINT_UPDATED', record)
    res.json(record)
  })
  router.patch('/admin/pickup-points/:id/accessibility', async (req, res) => {
    const record = await findRecord(PickupPoint, req.params.id)
    const { status } = accessibility.parse(req.body)
    record.accessibility = { status, checkedAt: new Date(), checkedBy: req.user.id }
    await record.save()
    await audit(req, 'ACCESSIBILITY_UPDATED', record)
    res.json(record)
  })
  router.get('/admin/staff', async (req, res) => {
    const filter = { role: { $in: ['ADMIN', 'WAREHOUSE_MANAGER', 'DELIVERY'] } }
    res.json(await list(User, req.query, filter, user => ({
      ...publicUser(user), phone: typeof user.phone === 'string' ? '****' + user.phone.slice(-4) : null
    })))
  })
  router.post('/admin/staff', async (req, res) => {
    const { password: secret, ...data } = staff.parse(req.body)
    if (data.role !== 'ADMIN' || data.warehouseId) await activeWarehouse(data.warehouseId)
    const record = await User.create({ ...data, passwordHash: await hashPassword(secret) })
    await audit(req, 'STAFF_CREATED', record)
    res.status(201).json({ user: publicUser(record) })
  })
  router.patch('/admin/staff/:id', async (req, res) => {
    const record = await findRecord(User, req.params.id, { role: { $ne: 'CUSTOMER' } })
    const { password: secret, ...data } = mutation(staff, req.body)
    if (record.id === req.user.id && (data.active === false || (data.role && data.role !== 'ADMIN'))) {
      throw new HttpError(409, 'You cannot deactivate or demote your own admin account.')
    }
    record.set(data)
    if (secret) record.passwordHash = await hashPassword(secret)
    if (record.active && (record.role !== 'ADMIN' || record.warehouseId)) await activeWarehouse(record.warehouseId)
    if (['role', 'active', 'phone', 'warehouseId', 'passwordHash'].some(field => record.isModified(field))) {
      record.$inc('sessionVersion', 1)
    }
    await record.save()
    await audit(req, 'STAFF_UPDATED', record)
    res.json({ user: publicUser(record) })
  })
  router.get('/admin/audit-logs', async (req, res) => {
    const { action, targetId } = z.object({ action: z.string().regex(/^[A-Z0-9_]{1,80}$/).optional(), targetId: id.optional() }).parse(req.query)
    const result = await list(Audit, req.query, { ...(action && { action: { $regex: '^' + action } }), ...(targetId && { targetId }) })
    const actors = await User.find({ _id: { $in: result.items.map(item => item.actorId) } }).select('name role')
    const byId = new Map(actors.map(actor => [actor.id, actor]))
    res.json({ ...result, items: result.items.map(item => {
      const actor = byId.get(String(item.actorId))
      return { ...item.toObject(), actorName: actor?.name, actorRole: actor?.role }
    }) })
  })
  return router
}

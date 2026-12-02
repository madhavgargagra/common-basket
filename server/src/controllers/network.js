import { z } from 'zod'
import { HttpError, id, name, password, phone, pincode } from '../http.js'
import { Audit, Batch, Dispute, Order, PickupPoint, Trip, User, Warehouse } from '../models/index.js'
import { list, findRecord, mutation } from '../services/records.js'
import { match } from '../services/pickup-points.js'
import { hashPassword, publicUser } from '../services/auth.js'

const addressLine = z.string().trim().min(1).max(250)

const address = z.strictObject({ line: addressLine, area: name, city: name, pincode })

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

const accessibility = z.strictObject({ status: z.enum(['ACCESSIBLE', 'INACCESSIBLE', 'PENDING_VERIFICATION']) })

async function activeWarehouse(warehouseId) {
  if (!warehouseId || !await Warehouse.exists({ _id: warehouseId, active: true })) {
    throw new HttpError(422, 'Select an active warehouse.')
  }
}

function customerPoint(point) {
  return point && { id: point.id, name: point.name, address: point.address }
}

async function audit(req, action, record) {
  await Audit.create({ actorId: req.user.id, action, targetId: record.id })
}

export async function matchPickupPoint(req, res) {
  const point = await match(pincode.parse(req.query.pincode))
  res.json({ served: Boolean(point), pickupPoint: customerPoint(point) })
}

export function getProfile(req, res) {
  return res.json({ user: publicUser(req.user) })
}

export async function updateProfile(req, res) {
  const update = z.strictObject({ name }).parse(req.body)
  const user = await User.findByIdAndUpdate(req.user.id, update, { returnDocument: 'after', runValidators: true })
  res.json({ user: publicUser(user) })
}

export async function updateAddress(req, res) {
  const data = z.strictObject({ name: name.optional(), address }).parse(req.body)
  const point = await match(data.address.pincode)
  if (!point) throw new HttpError(422, 'This pincode is not served yet.')
  if (!data.name && !req.user.name) throw new HttpError(400, 'Enter your name.')
  const user = await User.findByIdAndUpdate(req.user.id, {
    ...data, pickupPointId: point.id
  }, { returnDocument: 'after', runValidators: true })
  res.json({ user: publicUser(user), pickupPoint: customerPoint(point) })
}

export async function getPickupPoint(req, res) {
  const point = req.user.address && await match(req.user.address.pincode)
  res.json({ pickupPoint: point ? { ...customerPoint(point), deliveryFeeCapPaise: point.feeCapPaise } : null })
}

export async function getDashboard(_req, res) {
  const [openBatches, pendingOrders, activeTrips, unresolvedDisputes] = await Promise.all([
    Batch.countDocuments({ status: 'OPEN' }),
    Order.countDocuments({ paymentStatus: 'PENDING' }),
    Trip.countDocuments({ status: { $in: ['CONFIRMED', 'DISPATCHED', 'IN_PROGRESS'] } }),
    Dispute.countDocuments({ status: { $in: ['OPEN', 'IN_REVIEW'] } })
  ])
  res.json({ openBatches, pendingOrders, activeTrips, unresolvedDisputes })
}

export async function listPendingPayments(req, res) {
  res.json(await list(Order, req.query, { paymentStatus: 'PENDING' }, order => ({
    id: order.id, createdAt: order.createdAt, expiresAt: order.expiresAt, gatewayPaise: order.gatewayPaise
  })))
}

export async function listWarehouses(req, res) {
  return res.json(await list(Warehouse, req.query))
}

export async function createWarehouse(req, res) {
  const record = await Warehouse.create(warehouse.parse(req.body))
  await audit(req, 'WAREHOUSE_CREATED', record)
  res.status(201).json(record)
}

export async function updateWarehouse(req, res) {
  const record = await findRecord(Warehouse, req.params.id)
  record.set(mutation(warehouse, req.body))
  await record.save()
  await audit(req, 'WAREHOUSE_UPDATED', record)
  res.json(record)
}

export async function listPickupPoints(req, res) {
  return res.json(await list(PickupPoint, req.query))
}

export async function createPickupPoint(req, res) {
  const data = pickupPoint.parse(req.body)
  await activeWarehouse(data.warehouseId)
  const record = await PickupPoint.create({ ...data, location: { type: 'Point', ...data.location } })
  await audit(req, 'PICKUP_POINT_CREATED', record)
  res.status(201).json(record)
}

export async function updatePickupPoint(req, res) {
  const record = await findRecord(PickupPoint, req.params.id)
  const data = mutation(pickupPoint, req.body)
  if (data.location) data.location = { type: 'Point', ...data.location }
  record.set(data)
  if (record.active) await activeWarehouse(record.warehouseId)
  if (data.location || data.address) record.set('accessibility', { status: 'PENDING_VERIFICATION' })
  await record.save()
  await audit(req, 'PICKUP_POINT_UPDATED', record)
  res.json(record)
}

export async function updateAccessibility(req, res) {
  const record = await findRecord(PickupPoint, req.params.id)
  const { status } = accessibility.parse(req.body)
  record.accessibility = { status, checkedAt: new Date(), checkedBy: req.user.id }
  await record.save()
  await audit(req, 'ACCESSIBILITY_UPDATED', record)
  res.json(record)
}

export async function listStaff(req, res) {
  const filter = { role: { $in: ['ADMIN', 'WAREHOUSE_MANAGER', 'DELIVERY'] } }
  res.json(await list(User, req.query, filter, user => ({
    ...publicUser(user), phone: typeof user.phone === 'string' ? '****' + user.phone.slice(-4) : null
  })))
}

export async function createStaff(req, res) {
  const { password: secret, ...data } = staff.parse(req.body)
  if (data.role !== 'ADMIN' || data.warehouseId) await activeWarehouse(data.warehouseId)
  const record = await User.create({ ...data, passwordHash: await hashPassword(secret) })
  await audit(req, 'STAFF_CREATED', record)
  res.status(201).json({ user: publicUser(record) })
}

export async function updateStaff(req, res) {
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
}

export async function listAuditLogs(req, res) {
  const { action, targetId } = z.object({ action: z.string().regex(/^[A-Z0-9_]{1,80}$/).optional(), targetId: id.optional() }).parse(req.query)
  const result = await list(Audit, req.query, { ...(action && { action: { $regex: '^' + action } }), ...(targetId && { targetId }) })
  const actors = await User.find({ _id: { $in: result.items.map(item => item.actorId) } }).select('name role')
  const byId = new Map(actors.map(actor => [actor.id, actor]))
  res.json({ ...result, items: result.items.map(item => {
    const actor = byId.get(String(item.actorId))
    return { ...item.toObject(), actorName: actor?.name, actorRole: actor?.role }
  }) })
}

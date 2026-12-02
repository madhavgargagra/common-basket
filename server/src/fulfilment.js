import { randomInt } from 'node:crypto'
import { Router } from 'express'
import mongoose from 'mongoose'
import { z } from 'zod'
import { allow, limiter, requireAuth } from './auth.js'
import { HttpError, id } from './http.js'
import { Audit, Batch, Inventory, InventoryAdjustment, Order, PickupPoint, Settings, Trip, User } from './models.js'
import { findRecord, list, mutation, pagination } from './network.js'
import { notify, notifyAdmins } from './notifications.js'
import { lockPickupPoint, restoreStock, returnOrder, walletMovement } from './order-service.js'

const transaction = callback => mongoose.connection.transaction(callback)
export const activeOrders = { paymentStatus: 'PAID', refundStatus: { $ne: 'FULL' }, fulfilmentStatus: { $ne: 'CANCELLED' } }
const settingsInput = z.strictObject({
  radiusKm: z.number().positive().max(100),
  maxOrders: z.number().int().min(1).max(500),
  maxStops: z.number().int().min(1).max(20),
  accessibilityMinutes: z.number().int().min(1).max(720),
  pickupMinutes: z.number().int().min(1).max(60),
  holdHours: z.number().int().min(1).max(720),
  holdAttempts: z.number().int().min(1).max(10)
})

export async function deliverySettings(session) {
  return await Settings.findById('delivery').session(session) ?? new Settings({ _id: 'delivery' })
}

export async function audit(actorId, action, targetId, session) {
  await new Audit({ actorId, action, targetId }).save({ session })
}

function accessible(point, settings, now = Date.now()) {
  return point?.active && point.accessibility.status === 'ACCESSIBLE' &&
    now - point.accessibility.checkedAt <= settings.accessibilityMinutes * 60_000
}

function distance(a, b) {
  const radians = value => value * Math.PI / 180
  const [longitudeA, latitudeA] = a.map(radians)
  const [longitudeB, latitudeB] = b.map(radians)
  const arc = Math.sin((latitudeB - latitudeA) / 2) ** 2 +
    Math.cos(latitudeA) * Math.cos(latitudeB) * Math.sin((longitudeB - longitudeA) / 2) ** 2
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(arc)))
}

async function hold(batch, session) {
  batch.status = 'READY_FOR_TRIP'
  batch.tripId = undefined
  batch.isHeld = true
  batch.heldReason = 'INACCESSIBLE_PICKUP'
  batch.heldSince ??= new Date()
  batch.heldAttempts++
  await batch.save({ session })
  await Order.updateMany({ batchId: batch.id, ...activeOrders }, {
    $set: { isHeld: true, heldReason: batch.heldReason },
    $unset: { tripId: 1 }
  }, { session })
}

function driverScope(user) {
  return user.role === 'ADMIN' ? {} : { driverId: user.id }
}

function getStop(trip, stopId) {
  const stop = trip.stops.id(id.parse(stopId))
  if (!stop) throw new HttpError(404, 'Trip stop not found.')
  return stop
}

function pickupDeadline(stop, settings) {
  return stop.arrivedAt ? new Date(stop.arrivedAt.getTime() + settings.pickupMinutes * 60_000) : null
}

async function finishTrip(trip, session) {
  if (!trip.stops.every(stop => ['COMPLETED', 'SKIPPED', 'EXCEPTION'].includes(stop.status))) return
  trip.set({ status: 'COMPLETED', completedAt: new Date() })
  await Order.updateMany({ tripId: trip.id, fulfilmentStatus: 'COLLECTED' }, { fulfilmentStatus: 'DELIVERED' }, { session })
  await Batch.updateMany({ tripId: trip.id, status: 'DISPATCHED' }, { status: 'COMPLETED' }, { session })
}

export function fulfilmentRoutes(config) {
  const router = Router()
  const auth = requireAuth(config)
  const admin = [auth, allow('ADMIN')]
  const delivery = [auth, allow('ADMIN', 'DELIVERY')]
  const operations = [auth, allow('ADMIN', 'WAREHOUSE_MANAGER')]

  router.get('/admin/settings', ...admin, async (_req, res) => res.json(await deliverySettings()))
  router.patch('/admin/settings', ...admin, async (req, res) => {
    const changes = mutation(settingsInput, req.body)
    const settings = await Settings.findByIdAndUpdate('delivery', changes, { upsert: true, returnDocument: 'after' })
    res.json(settings)
  })

  router.get('/admin/exceptions', ...admin, async (req, res) => {
    const { kind } = z.object({ kind: z.enum(['held', 'pickup', 'returns']).default('held') }).parse(req.query)
    if (kind === 'pickup') {
      const settings = await deliverySettings()
      const cutoff = new Date(Date.now() - settings.accessibilityMinutes * 60_000)
      const result = await list(PickupPoint, req.query, { active: true, $or: [
        { 'accessibility.status': { $ne: 'ACCESSIBLE' } },
        { 'accessibility.checkedAt': null },
        { 'accessibility.checkedAt': { $lt: cutoff } }
      ] })
      res.json({ ...result, items: result.items.map(point => ({
        _id: point.id, name: point.name, address: point.address,
        status: point.accessibility?.status === 'ACCESSIBLE' ? 'STALE' : point.accessibility?.status ?? 'PENDING_VERIFICATION',
        checkedAt: point.accessibility?.checkedAt
      })) })
      return
    }
    if (kind === 'returns') {
      const result = await list(Order, req.query, { returnStockPending: true })
      await Order.populate(result.items, { path: 'warehouseId', select: 'name' })
      res.json({ ...result, items: result.items.map(order => ({
        _id: order.id, batchId: order.batchId, warehouseName: order.warehouseId?.name,
        pickupName: order.pickupPoint?.name, status: order.fulfilmentStatus, updatedAt: order.updatedAt
      })) })
      return
    }
    const result = await list(Batch, req.query, { isHeld: true, orderCount: { $gt: 0 } })
    await Batch.populate(result.items, [{ path: 'pickupPointId', select: 'name' }, { path: 'warehouseId', select: 'name' }])
    res.json({ ...result, items: result.items.map(batch => ({
      _id: batch.id, pickupName: batch.pickupPointId?.name, warehouseName: batch.warehouseId?.name,
      heldReason: batch.heldReason, heldSince: batch.heldSince, heldAttempts: batch.heldAttempts, orderCount: batch.orderCount
    })) })
  })

  router.post('/batches/:id/prepare', ...operations, async (req, res) => {
    const { status, requirePacked } = z.strictObject({
      status: z.enum(['PREPARING', 'READY_FOR_TRIP']), requirePacked: z.boolean().optional()
    }).parse(req.body)
    const batch = await transaction(async session => {
      const scope = req.user.role === 'ADMIN' ? {} : { warehouseId: req.user.warehouseId }
      const batch = await findRecord(Batch, req.params.id, scope).session(session)
      if (batch.status === status) return batch
      const previous = status === 'PREPARING' ? 'LOCKED' : 'PREPARING'
      if (batch.status !== previous) throw new HttpError(409, 'The batch cannot move to that state.')
      if (status === 'READY_FOR_TRIP' && requirePacked) {
        const orders = await Order.find({ ...activeOrders, batchId: batch.id, fulfilmentStatus: 'PREPARING' }).session(session)
        if (orders.some(order => order.items.some(item => item.quantity > (item.unavailableQuantity ?? 0) && !item.packed))) {
          throw new HttpError(409, 'Pack all available items before using the bulk ready action.')
        }
      }
      batch.status = status
      await batch.save({ session })
      await Order.updateMany({ ...activeOrders, batchId: batch.id }, {
        fulfilmentStatus: status === 'PREPARING' ? 'PREPARING' : 'READY_FOR_DISPATCH'
      }, { session })
      await audit(req.user.id, 'BATCH_' + status, batch.id, session)
      if (status === 'READY_FOR_TRIP') await notifyAdmins(batch.id + '-ready', 'BATCH_READY_FOR_TRIP', { session, batchId: batch.id })
      return batch
    })
    res.json(batch)
  })

  router.post('/batches/:id/unavailable', ...operations, async (req, res) => {
    const input = z.strictObject({ orderId: id, productId: id, unavailableQuantity: z.number().int().min(1).max(100) }).parse(req.body)
    const order = await transaction(async session => {
      const scope = req.user.role === 'ADMIN' ? {} : { warehouseId: req.user.warehouseId }
      const batch = await findRecord(Batch, req.params.id, scope).session(session)
      if (batch.status !== 'PREPARING') throw new HttpError(409, 'The batch must be in preparation.')
      const order = await findRecord(Order, input.orderId, { batchId: batch.id, ...activeOrders }).session(session)
      const item = order.items.find(item => String(item.productId) === input.productId)
      if (!item || input.unavailableQuantity > item.quantity || input.unavailableQuantity < item.unavailableQuantity) {
        throw new HttpError(422, 'Invalid unavailable quantity.')
      }
      const units = input.unavailableQuantity - item.unavailableQuantity
      if (!units) return order
      item.unavailableQuantity += units
      item.packed = false
      await Inventory.updateOne({ _id: item.inventoryId }, { $inc: { unavailable: units, __v: 1 } }, { session })
      await new InventoryAdjustment({ inventoryId: item.inventoryId, actorId: req.user.id, availableDelta: 0,
        unavailableDelta: units, reason: 'Unavailable during preparation' }).save({ session })
      const entirelyUnavailable = order.items.every(item => item.unavailableQuantity === item.quantity)
      await walletMovement(order, order.id + '-item-' + item.productId + '-' + item.unavailableQuantity, 'WALLET_CREDIT',
        units * item.pricePaise, session)
      if (entirelyUnavailable) {
        await returnOrder(order, 'CANCELLED', true, session)
      } else {
        order.refundStatus = 'PARTIAL'
        await order.save({ session })
      }
      await notify(order.customerId, order.id + '-missing-' + item.productId + '-' + item.unavailableQuantity,
        'ORDER_ITEM_REFUNDED', { session, batchId: batch.id })
      await audit(req.user.id, 'ORDER_ITEM_UNAVAILABLE', order.id, session)
      return order
    })
    res.json(order)
  })

  router.patch('/batches/:id/picking', ...operations, async (req, res) => {
    const input = z.strictObject({ orderId: id, productId: id, packed: z.boolean() }).parse(req.body)
    const packed = await transaction(async session => {
      const scope = req.user.role === 'ADMIN' ? {} : { warehouseId: req.user.warehouseId }
      const batch = await findRecord(Batch, req.params.id, scope).session(session)
      if (batch.status !== 'PREPARING') throw new HttpError(409, 'The batch must be in preparation.')
      const order = await findRecord(Order, input.orderId, { ...activeOrders, batchId: batch.id, fulfilmentStatus: 'PREPARING' }).session(session)
      const item = order.items.find(item => String(item.productId) === input.productId.toLowerCase())
      if (!item || item.unavailableQuantity >= item.quantity) throw new HttpError(422, 'There are no available units to pack for this item.')
      if (item.packed !== input.packed) {
        item.packed = input.packed
        await order.save({ session })
      }
      return item.packed
    })
    res.json({ packed })
  })

  router.patch('/batches/:id/picking/all', ...operations, async (req, res) => {
    const { packed } = z.strictObject({ packed: z.boolean() }).parse(req.body)
    const updated = await transaction(async session => {
      const scope = req.user.role === 'ADMIN' ? {} : { warehouseId: req.user.warehouseId }
      const batch = await findRecord(Batch, req.params.id, scope).session(session)
      if (batch.status !== 'PREPARING') throw new HttpError(409, 'The batch must be in preparation.')
      // Share the batch write lock with preparation transitions.
      await Batch.updateOne({ _id: batch.id }, { $inc: { __v: 1 } }, { session })
      const orders = await Order.find({ ...activeOrders, batchId: batch.id, fulfilmentStatus: 'PREPARING' }).session(session)
      let changed = 0
      for (const order of orders) {
        const items = order.items.filter(item => item.quantity > (item.unavailableQuantity ?? 0) && Boolean(item.packed) !== packed)
        if (!items.length) continue
        for (const item of items) item.packed = packed
        await order.save({ session })
        changed += items.length
      }
      return changed
    })
    res.json({ updated })
  })

  router.post('/orders/:id/receive-return', ...operations, async (req, res) => {
    const order = await transaction(async session => {
      const scope = req.user.role === 'ADMIN' ? {} : { warehouseId: req.user.warehouseId }
      const order = await findRecord(Order, req.params.id, scope).session(session)
      if (order.returnedAt) return order
      if (!order.returnStockPending) throw new HttpError(409, 'This order has no pending warehouse return.')
      await restoreStock(order, session)
      order.set({ returnStockPending: false, returnedAt: new Date() })
      await order.save({ session })
      await audit(req.user.id, 'WAREHOUSE_RETURN_RECEIVED', order.id, session)
      return order
    })
    res.json({ id: order.id, returnedAt: order.returnedAt })
  })

  router.get('/trips', ...delivery, async (req, res) => {
    const { stage } = z.object({ stage: z.literal('active').optional() }).parse(req.query)
    const scope = driverScope(req.user)
    if (stage) scope.status = { $in: ['CONFIRMED', 'DISPATCHED', 'IN_PROGRESS'] }
    res.json(await list(Trip, req.query, scope))
  })
  router.get('/trips/:id', ...delivery, async (req, res) => {
    const trip = await findRecord(Trip, req.params.id, driverScope(req.user))
    const data = trip.toObject()
    const activeStops = data.stops.filter(stop => ['ARRIVED', 'WAITING'].includes(stop.status))
    if (activeStops.length) {
      const settings = await deliverySettings()
      for (const stop of activeStops) stop.pickupDeadline = pickupDeadline(stop, settings)
    }
    res.json({ ...data, serverNow: new Date() })
  })
  router.get('/trips/:id/stops/:stopId/orders', ...delivery, async (req, res) => {
    const trip = await findRecord(Trip, req.params.id, driverScope(req.user))
    const stop = getStop(trip, req.params.stopId)
    const filter = { tripId: trip.id, batchId: { $in: stop.batchIds }, ...activeOrders }
    const canContact = req.user.role === 'DELIVERY' && ['PLANNED', 'ARRIVED', 'WAITING'].includes(stop.status) &&
      ['CONFIRMED', 'DISPATCHED', 'IN_PROGRESS'].includes(trip.status)
    const waitingStatuses = ['READY_FOR_DISPATCH', 'DISPATCHED', 'AT_PICKUP_POINT']
    const orderDetails = order => ({
      id: order.id,
      items: order.items.filter(item => item.quantity > (item.unavailableQuantity ?? 0)).map(item => ({
        name: item.name, quantity: item.quantity - (item.unavailableQuantity ?? 0)
      }))
    })
    async function contacts(orders, includePhone = canContact) {
      const customers = await User.find({ _id: { $in: orders.map(order => order.customerId) } })
        .select(includePhone ? 'name phone' : 'name')
      return new Map(customers.map(customer => [customer.id, customer]))
    }
    function customerDetails(order, byId) {
      const customer = byId.get(String(order.customerId))
      return {
        customerId: order.customerId, customerName: customer?.name,
        ...(canContact && waitingStatuses.includes(order.fulfilmentStatus) && { customerPhone: customer?.phone })
      }
    }

    res.set('Cache-Control', 'private, no-store')
    if (req.query.grouped !== 'true') {
      const result = await list(Order, req.query, filter)
      const byId = await contacts(result.items)
      return res.json({ ...result, items: result.items.map(order => ({
        ...orderDetails(order), ...customerDetails(order, byId), fulfilmentStatus: order.fulfilmentStatus
      })) })
    }

    const { page, limit, search, pickup } = pagination.extend({
      search: z.string().trim().toLowerCase().max(120).optional(),
      pickup: z.enum(['awaiting', 'collected']).optional()
    }).parse(req.query)
    if (pickup === 'awaiting') filter.fulfilmentStatus = { $in: waitingStatuses }
    if (pickup === 'collected') filter.fulfilmentStatus = { $in: ['COLLECTED', 'DELIVERED'] }
    const orders = await Order.find(filter).select('batchId customerId fulfilmentStatus items +pickupCode').sort({ _id: -1 })
    // Group before pagination so one pickup never appears as two forms on different pages.
    const groups = [...Map.groupBy(orders, order => order.pickupCode && waitingStatuses.includes(order.fulfilmentStatus)
      ? `${order.batchId}:${order.customerId}:${order.fulfilmentStatus}:${order.pickupCode}` : order.id).values()]
    const names = search ? await contacts(orders, false) : null
    const reference = search?.replace(/^#/, '')
    const matching = search ? groups.filter(group =>
      names.get(String(group[0].customerId))?.name?.toLowerCase().includes(search) ||
      (reference && group.some(order => order.id.endsWith(reference)))) : groups
    const visible = matching.slice((page - 1) * limit, page * limit)
    const byId = await contacts(visible.map(group => group[0]))
    res.json({ page, limit, total: matching.length, items: visible.map(group => {
      const first = group[0]
      return { id: first.id, fulfilmentStatus: first.fulfilmentStatus, ...customerDetails(first, byId),
        orders: group.map(orderDetails) }
    }) })
  })

  router.post('/trips/plan', ...admin, async (req, res) => {
    const input = z.strictObject({ warehouseId: id, driverId: id,
      plannedAt: z.iso.datetime({ offset: true }).transform(value => new Date(value)),
      anchorPickupPointId: id }).parse(req.body)
    if (input.plannedAt <= new Date()) throw new HttpError(422, 'Choose a future pickup time.')
    const settings = await deliverySettings()
    const anchor = await findRecord(PickupPoint, input.anchorPickupPointId, { warehouseId: input.warehouseId })
    const nearby = await PickupPoint.aggregate([{ $geoNear: {
      near: { type: 'Point', coordinates: anchor.location.coordinates }, distanceField: 'distance', maxDistance: settings.radiusKm * 1000,
      spherical: true, query: { warehouseId: anchor.warehouseId, active: true }
    } }])
    const result = await transaction(async session => {
      const driver = await findRecord(User, input.driverId, { role: 'DELIVERY', active: true, warehouseId: input.warehouseId }).session(session)
      const batches = await Batch.find({
        pickupPointId: { $in: nearby.map(point => point._id) }, warehouseId: input.warehouseId, status: 'READY_FOR_TRIP'
      }).sort({ isHeld: -1, createdAt: 1 }).session(session)
      const trip = new Trip({ warehouseId: input.warehouseId, driverId: driver.id })
      const excluded = []
      let remaining = settings.maxOrders
      const locations = new Map()
      for (const batch of batches) {
        const point = await lockPickupPoint(batch.pickupPointId, session)
        if (!accessible(point, settings)) {
          await hold(batch, session)
          excluded.push(batch.id)
          continue
        }
        if (distance(anchor.location.coordinates, point.location.coordinates) > settings.radiusKm) continue
        const count = await Order.countDocuments({ ...activeOrders, batchId: batch.id }).session(session)
        if (!count || count > remaining) continue
        let stop = trip.stops.find(stop => String(stop.pickupPointId) === point.id)
        if (!stop) {
          if (trip.stops.length >= settings.maxStops) continue
          locations.set(point.id, point.location.coordinates)
          trip.stops.push({ pickupPointId: point.id, name: point.name, plannedAt: input.plannedAt })
          stop = trip.stops.at(-1)
        }
        stop.batchIds.push(batch.id)
        remaining -= count
        batch.set({ status: 'ASSIGNED_TO_TRIP', tripId: trip.id, isHeld: false })
        await batch.save({ session })
        await Order.updateMany({ ...activeOrders, batchId: batch.id }, {
          $set: { tripId: trip.id, isHeld: false }, $unset: { heldReason: 1 }
        }, { session })
      }
      if (!trip.stops.length) return { trip: null, excluded }
      let previous = anchor.location.coordinates
      const ordered = []
      const candidates = [...trip.stops]
      while (candidates.length) {
        candidates.sort((a, b) => distance(previous, locations.get(String(a.pickupPointId))) -
          distance(previous, locations.get(String(b.pickupPointId))))
        const closest = candidates.shift()
        ordered.push(closest)
        previous = locations.get(String(closest.pickupPointId))
      }
      trip.stops = ordered
      await trip.save({ session })
      await audit(req.user.id, 'TRIP_PLANNED', trip.id, session)
      return { trip, excluded }
    })
    res.status(result.trip ? 201 : 200).json(result)
  })

  for (const [action, previous, status] of [
    ['confirm', 'PLANNING', 'CONFIRMED'], ['dispatch', 'CONFIRMED', 'DISPATCHED']
  ]) {
    router.post('/trips/:id/' + action, ...admin, async (req, res) => {
      const result = await transaction(async session => {
        const trip = await findRecord(Trip, req.params.id).session(session)
        if (trip.status === status) return { trip, excluded: [] }
        if (trip.status !== previous) throw new HttpError(409, 'The trip cannot move to that state.')
        await findRecord(User, trip.driverId.toString(), { active: true, role: 'DELIVERY', warehouseId: trip.warehouseId }).session(session)
        const settings = await deliverySettings(session)
        const excluded = []
        for (const stop of [...trip.stops]) {
          const point = await lockPickupPoint(stop.pickupPointId, session)
          if (!accessible(point, settings)) {
            for (const batch of await Batch.find({ _id: { $in: stop.batchIds } }).session(session)) {
              await hold(batch, session)
              excluded.push(batch.id)
            }
            trip.stops.pull(stop.id)
          }
        }
        if (!trip.stops.length) {
          trip.set({ status: 'COMPLETED', completedAt: new Date() })
        } else {
          trip.status = status
          if (action === 'confirm') {
            await notify(trip.driverId, trip.id + '-driver-assigned', 'DRIVER_TRIP_ASSIGNED', { session, tripId: trip.id })
          }
          if (action === 'dispatch') {
            trip.dispatchedAt = new Date()
            await notify(trip.driverId, trip.id + '-driver-dispatch', 'DRIVER_TRIP_DISPATCHED', { session, tripId: trip.id })
            await Batch.updateMany({ tripId: trip.id }, { status: 'DISPATCHED' }, { session })
            const orders = await Order.find({ ...activeOrders, tripId: trip.id }).session(session)
            const codes = new Map()
            for (const order of orders) {
              const group = String(order.batchId) + ':' + order.customerId
              if (!codes.has(group)) codes.set(group, String(randomInt(1_000_000)).padStart(6, '0'))
              order.set({ fulfilmentStatus: 'DISPATCHED', pickupCode: codes.get(group) })
              await order.save({ session })
              await notify(order.customerId, group + '-dispatch-' + trip.id, 'ORDER_DISPATCHED', { session, batchId: order.batchId })
            }
          }
        }
        await trip.save({ session })
        await audit(req.user.id, 'TRIP_' + trip.status, trip.id, session)
        return { trip, excluded }
      })
      res.json(result)
    })
  }

  router.patch('/trips/:id/stops/:stopId', ...delivery, async (req, res) => {
    const { status } = z.strictObject({ status: z.enum(['ARRIVED', 'WAITING', 'COMPLETED']) }).parse(req.body)
    const trip = await transaction(async session => {
      const trip = await findRecord(Trip, req.params.id, driverScope(req.user)).session(session)
      const stop = getStop(trip, req.params.stopId)
      if (stop.status === status) return trip
      if (!['DISPATCHED', 'IN_PROGRESS'].includes(trip.status)) throw new HttpError(409, 'The trip is not in progress.')
      if (status === 'ARRIVED' && stop.status === 'PLANNED') {
        if (trip.stops.some(other => ['ARRIVED', 'WAITING'].includes(other.status))) throw new HttpError(409, 'Complete the current stop first.')
        stop.arrivedAt = new Date()
        trip.status = 'IN_PROGRESS'
        await Order.updateMany({ tripId: trip.id, batchId: { $in: stop.batchIds }, fulfilmentStatus: 'DISPATCHED' },
          { fulfilmentStatus: 'AT_PICKUP_POINT' }, { session })
        const customers = await Order.distinct('customerId', { tripId: trip.id, batchId: { $in: stop.batchIds },
          fulfilmentStatus: 'AT_PICKUP_POINT' }).session(session)
        for (const customerId of customers) await notify(customerId, stop.id + '-arrived', 'PICKUP_ARRIVED', { session })
      } else if (status === 'WAITING' && stop.status === 'ARRIVED') {
        // The waiting clock starts at arrival.
      } else if (status === 'COMPLETED' && ['ARRIVED', 'WAITING'].includes(stop.status)) {
        const waiting = await Order.find({ tripId: trip.id, batchId: { $in: stop.batchIds }, fulfilmentStatus: 'AT_PICKUP_POINT' }).session(session)
        const settings = await deliverySettings(session)
        if (waiting.length && Date.now() < pickupDeadline(stop, settings)) {
          throw new HttpError(409, 'The pickup window is still open.')
        }
        for (const order of waiting) await returnOrder(await Order.findById(order.id).session(session), 'NO_SHOW', false, session)
        stop.completedAt = new Date()
      } else {
        throw new HttpError(409, 'Invalid stop transition.')
      }
      stop.status = status
      await finishTrip(trip, session)
      await trip.save({ session })
      return trip
    })
    res.json(trip)
  })

  router.post('/trips/:id/stops/:stopId/verify-pickup', ...delivery, limiter(60_000, 35), async (req, res) => {
    const input = z.strictObject({ orderId: id, code: z.string().regex(/^\d{6}$/, 'Enter the six-digit pickup code.') }).parse(req.body)
    const collected = await transaction(async session => {
      const trip = await findRecord(Trip, req.params.id, driverScope(req.user)).session(session)
      const stop = getStop(trip, req.params.stopId)
      const settings = await deliverySettings(session)
      if (!['ARRIVED', 'WAITING'].includes(stop.status) || Date.now() >= pickupDeadline(stop, settings)) {
        throw new HttpError(409, 'This stop is outside its pickup window.')
      }
      const order = await Order.findOne({ _id: input.orderId, tripId: trip.id, batchId: { $in: stop.batchIds },
        fulfilmentStatus: 'AT_PICKUP_POINT', pickupCode: input.code }).session(session)
      if (!order) throw new HttpError(422, 'Invalid pickup code or order.', [{
        path: 'code', message: 'The code did not match this pickup. Check the six digits and try again.'
      }])
      const group = { tripId: trip.id, batchId: order.batchId, customerId: order.customerId,
        fulfilmentStatus: 'AT_PICKUP_POINT', pickupCode: input.code }
      const orders = await Order.find(group).select('_id').session(session)
      await Order.updateMany(group, { $set: { fulfilmentStatus: 'COLLECTED', collectedAt: new Date() },
        $unset: { pickupCode: 1 } }, { session })
      for (const item of orders) await audit(req.user.id, 'ORDER_COLLECTED', item.id, session)
      await notify(order.customerId, order.id + '-collected', 'ORDER_COLLECTED', { session, batchId: order.batchId })
      return orders.map(item => item.id)
    })
    res.json({ orderId: input.orderId, orderIds: collected, status: 'COLLECTED' })
  })

  router.post('/trips/:id/stops/:stopId/report-inaccessible', ...delivery, async (req, res) => {
    const trip = await transaction(async session => {
      const trip = await findRecord(Trip, req.params.id, driverScope(req.user)).session(session)
      const stop = getStop(trip, req.params.stopId)
      if (stop.status === 'EXCEPTION') return trip
      if (!['DISPATCHED', 'IN_PROGRESS'].includes(trip.status) || !['PLANNED', 'ARRIVED', 'WAITING'].includes(stop.status)) {
        throw new HttpError(409, 'This stop cannot be marked inaccessible.')
      }
      const orders = await Order.find({ tripId: trip.id, batchId: { $in: stop.batchIds },
        fulfilmentStatus: { $in: ['DISPATCHED', 'AT_PICKUP_POINT'] } }).session(session)
      for (const order of orders) await returnOrder(await Order.findById(order.id).session(session), 'RETURNED_TO_WAREHOUSE', true, session)
      stop.set({ status: 'EXCEPTION', completedAt: new Date() })
      await PickupPoint.updateOne({ _id: stop.pickupPointId }, {
        accessibility: { status: 'INACCESSIBLE', checkedAt: new Date(), checkedBy: req.user.id }
      }, { session })
      await audit(req.user.id, 'DELIVERY_ACCESSIBILITY_EXCEPTION', trip.id, session)
      await finishTrip(trip, session)
      await trip.save({ session })
      return trip
    })
    res.json(trip)
  })
  return router
}

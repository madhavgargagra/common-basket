import express, { Router } from 'express'
import mongoose from 'mongoose'
import { z } from 'zod'
import { allow, limiter, requireAuth } from './auth.js'
import { customerWarehouse } from './catalogue.js'
import { paymentGateway, verifyWebhook } from './gateway.js'
import { HttpError, id, name } from './http.js'
import { Audit, Batch, Ledger, Notification, Order, Settings, Wallet } from './models.js'
import { findRecord, list } from './network.js'
import { notifyBatchLocked } from './notifications.js'
import { checkoutItems, createCheckout, lockPickupPoint, releaseReservation, returnOrder, settlePayment } from './order-service.js'

const checkout = z.strictObject({
  checkoutKey: z.uuid(),
  useWallet: z.boolean().default(true),
  items: z.array(z.strictObject({ productId: id, quantity: z.number().int().min(1).max(100) })).min(1).max(30)
    .refine(items => new Set(items.map(item => item.productId.toLowerCase())).size === items.length, 'List each product once.')
})

const capturedEvent = z.object({
  payload: z.object({
    payment: z.object({
      entity: z.object({
        id: z.string().regex(/^pay_[a-zA-Z0-9]+$/),
        order_id: z.string().regex(/^order_[a-zA-Z0-9]+$/),
        amount: z.number().int().positive(),
        currency: z.literal('INR'),
        status: z.literal('captured')
      })
    })
  })
})

async function paidCancellation(order, session) {
  if (order.paymentStatus !== 'PAID' || !order.batchId || order.refundStatus === 'FULL' ||
      (order.fulfilmentStatus !== 'IN_OPEN_BATCH' && !order.isHeld)) return null
  const batch = await Batch.findById(order.batchId).session(session)
  if (!batch) return null

  if (batch.status === 'OPEN') {
    return { batch, refundFee: Date.now() - batch.createdAt >= batch.maxWaitHours * 3600_000 }
  }
  if (order.isHeld && batch.isHeld) {
    const settings = await Settings.findById('delivery').session(session) ?? new Settings()
    if (batch.heldAttempts >= settings.holdAttempts || Date.now() - batch.heldSince >= settings.holdHours * 3600_000) {
      return { batch, refundFee: true }
    }
  }
  return null
}

export function paymentWebhook(config, events) {
  return [express.raw({ type: 'application/json', limit: '128kb' }), async (req, res) => {
    if (!verifyWebhook(config.RAZORPAY_WEBHOOK_SECRET, req.body, req.get('x-razorpay-signature'))) {
      throw new HttpError(401, 'Invalid webhook signature.')
    }
    let message
    try {
      message = JSON.parse(req.body)
    } catch {
      throw new HttpError(400, 'Invalid webhook JSON.')
    }
    if (message?.event !== 'payment.captured') return res.sendStatus(204)
    const payment = capturedEvent.parse(message).payload.payment.entity
    const order = await Order.findOne({ gatewayOrderId: payment.order_id })
    if (order) {
      const updated = await settlePayment(order.id, payment)
      if (updated.batchId) await events.batch(updated.pickupPointId)
    }
    return res.sendStatus(204)
  }]
}

export function orderRoutes(config, events, gateway = paymentGateway(config)) {
  const router = Router()
  const auth = requireAuth(config)
  const customer = [auth, allow('CUSTOMER')]
  const operations = [auth, allow('ADMIN', 'WAREHOUSE_MANAGER')]

  router.post('/orders', ...customer, limiter(60_000, 30), async (req, res) => {
    const input = checkout.parse(req.body)
    input.items = input.items.map(item => ({ ...item, productId: item.productId.toLowerCase() }))
    const point = await customerWarehouse(req.user)
    const order = await createCheckout(config, req.user, point, input)
    res.status(201).json(order)
  })

  router.get('/orders/my', ...customer, async (req, res) => {
    const { held } = z.object({ held: z.enum(['true', 'false']).optional() }).parse(req.query)
    const scope = { customerId: req.user.id }
    if (held !== undefined) scope.isHeld = held === 'true'
    res.json(await list(Order, req.query, scope))
  })
  router.get('/orders/:id', auth, allow('CUSTOMER', 'ADMIN', 'WAREHOUSE_MANAGER'), async (req, res) => {
    const scope = { CUSTOMER: { customerId: req.user.id }, WAREHOUSE_MANAGER: { warehouseId: req.user.warehouseId }, ADMIN: {} }
    const order = await findRecord(Order, req.params.id, scope[req.user.role])
    if (req.user.role === 'CUSTOMER' && ['DISPATCHED', 'AT_PICKUP_POINT'].includes(order.fulfilmentStatus)) {
      await order.populate('tripId', 'status stops')
      const data = order.toObject()
      const trip = data.tripId
      data.tripId = trip?._id
      data.pickup = trip?.stops.find(stop => String(stop.pickupPointId) === String(order.pickupPointId))
      if (data.pickup) delete data.pickup.batchIds
      data.pickupCode = (await Order.findById(order.id).select('+pickupCode')).pickupCode
      return res.json(data)
    }
    if (req.user.role === 'CUSTOMER' && order.paymentStatus === 'PAID') {
      const cancellation = await paidCancellation(order)
      return res.json({ ...order.toObject(), cancellation: cancellation && {
        mayKeepDeliveryFee: !cancellation.refundFee && order.deliveryFeePaise > 0
      } })
    }
    if (req.user.role === 'WAREHOUSE_MANAGER') order.address = undefined
    if (req.user.role === 'CUSTOMER' && order.paymentStatus === 'PENDING') {
      return res.json({ ...order.toObject(), serverNow: new Date() })
    }
    res.json(order)
  })
  router.post('/orders/:id/reorder', ...customer, async (req, res) => {
    const order = await findRecord(Order, req.params.id, { customerId: req.user.id })
    const point = await customerWarehouse(req.user)
    const items = await checkoutItems(point, order.items)
    const available = new Set(items.map(item => item.productId))
    res.json({
      items: items.map(({ inventoryId, ...item }) => item),
      skipped: order.items.filter(item => !available.has(String(item.productId))).map(item => item.name)
    })
  })
  router.post('/orders/:id/cancel', ...customer, async (req, res) => {
    const order = await mongoose.connection.transaction(async session => {
      const order = await findRecord(Order, req.params.id, { customerId: req.user.id }).session(session)
      if (order.fulfilmentStatus === 'CANCELLED') return order
      if (order.paymentStatus === 'PENDING') {
        order.fulfilmentStatus = 'CANCELLED'
        await releaseReservation(order, 'FAILED', session)
        return order
      }
      if (order.paymentStatus !== 'PAID') throw new HttpError(409, 'This order cannot be cancelled.')
      await lockPickupPoint(order.pickupPointId, session)
      const cancellation = await paidCancellation(order, session)
      if (!cancellation) throw new HttpError(409, 'This order can no longer be cancelled.')
      const { batch, refundFee } = cancellation
      await returnOrder(order, 'CANCELLED', refundFee, session)
      batch.orderCount--
      batch.totalPaise -= order.subtotalPaise
      if (!await Order.exists({ batchId: batch.id, customerId: order.customerId,
        fulfilmentStatus: { $ne: 'CANCELLED' }, refundStatus: { $ne: 'FULL' } }).session(session)) batch.customerCount--
      await batch.save({ session })
      await new Audit({ actorId: req.user.id, action: 'ORDER_CANCELLED', targetId: order.id }).save({ session })
      return order
    })
    if (order.batchId) await events.batch(order.pickupPointId)
    res.json(order)
  })
  router.post('/payments/create', ...customer, limiter(60_000, 20), async (req, res) => {
    const { orderId } = z.strictObject({ orderId: id }).parse(req.body)
    const order = await findRecord(Order, orderId, { customerId: req.user.id })
    if (order.paymentStatus === 'PAID') return res.json({ order })
    if (order.paymentStatus !== 'PENDING' || order.expiresAt <= new Date()) {
      throw new HttpError(409, 'This checkout expired or was cancelled.')
    }
    if (!order.gatewayPaise) {
      const paid = await settlePayment(order.id)
      if (paid.batchId) await events.batch(paid.pickupPointId)
      return res.json({ order: paid })
    }
    if (!order.gatewayOrderId) {
      const provider = await gateway.createOrder(order)
      if (provider.amount !== order.gatewayPaise || provider.currency !== 'INR') {
        throw new HttpError(502, 'Gateway order does not match the checkout.')
      }
      order.gatewayOrderId = provider.id
      await order.save()
    }
    res.json({ order, checkout: { key: config.RAZORPAY_KEY_ID, order_id: order.gatewayOrderId, amount: order.gatewayPaise, currency: 'INR' } })
  })
  router.get('/payments/:id', ...customer, async (req, res) => {
    const order = await findRecord(Order, req.params.id, { customerId: req.user.id })
    res.json({ orderId: order.id, paymentStatus: order.paymentStatus, refundStatus: order.refundStatus })
  })
  router.get('/wallet', ...customer, async (req, res) => {
    const wallet = await Wallet.findById(req.user.id)
    res.json({ balancePaise: wallet?.balancePaise ?? 0 })
  })
  router.get('/wallet/transactions', ...customer, async (req, res) => {
    const filter = { customerId: req.user.id, type: { $in: ['CHECKOUT_DEBIT', 'CHECKOUT_RELEASE', 'DELIVERY_FEE_ADJUSTMENT', 'WALLET_CREDIT'] } }
    res.json(await list(Ledger, req.query, filter))
  })
  router.get('/batches/current', ...customer, async (req, res) => {
    const point = await customerWarehouse(req.user)
    const batch = await Batch.findOne({ pickupPointId: point.id, status: 'OPEN' })
    return res.json({ batch, thresholdConfig: batch?.thresholdConfig ?? point.thresholdConfig })
  })
  router.get('/batches', ...operations, async (req, res) => {
    const scope = req.user.role === 'ADMIN' ? {} : { warehouseId: req.user.warehouseId }
    const { status } = z.object({ status: z.enum(Batch.schema.path('status').enumValues).optional() }).parse(req.query)
    if (status) scope.status = status
    res.json(await list(Batch, req.query, scope))
  })
  router.get('/batches/:id', ...operations, async (req, res) => {
    const scope = req.user.role === 'ADMIN' ? {} : { warehouseId: req.user.warehouseId }
    const batch = await findRecord(Batch, req.params.id, scope)
    const orders = await list(Order, req.query, { batchId: batch.id }, order => {
      const data = order.toObject()
      delete data.address
      return data
    })
    const picking = batch.status === 'PREPARING' && (await Order.aggregate([
      { $match: { batchId: batch._id, fulfilmentStatus: 'PREPARING', paymentStatus: 'PAID' } },
      { $unwind: '$items' },
      { $match: { $expr: { $gt: ['$items.quantity', { $ifNull: ['$items.unavailableQuantity', 0] }] } } },
      { $group: { _id: null, total: { $sum: 1 }, packed: { $sum: { $cond: ['$items.packed', 1, 0] } } } }
    ]))[0]
    const [payments] = await Order.aggregate([
      { $match: { batchId: batch._id, paymentStatus: 'PAID' } },
      { $group: { _id: null, gatewayPaise: { $sum: '$gatewayPaise' }, walletPaise: { $sum: '$walletPaise' } } }
    ])
    const pendingReturns = await Order.countDocuments({ batchId: batch.id, returnStockPending: true })
    res.json({ batch, orders, pendingReturns, payments: { gatewayPaise: payments?.gatewayPaise ?? 0, walletPaise: payments?.walletPaise ?? 0 },
      ...(batch.status === 'PREPARING' && { picking: { total: picking?.total ?? 0, packed: picking?.packed ?? 0 } }) })
  })
  router.post('/batches/:id/trigger', auth, allow('ADMIN'), async (req, res) => {
    const { reason } = z.strictObject({ reason: name }).parse(req.body)
    const batch = await mongoose.connection.transaction(async session => {
      const batch = await findRecord(Batch, req.params.id).session(session)
      await lockPickupPoint(batch.pickupPointId, session)
      if (batch.status !== 'OPEN') throw new HttpError(409, 'Only an open batch can be triggered.')
      batch.set({ status: 'LOCKED', lockReason: 'ADMIN_EARLY_TRIGGER', lockedAt: new Date() })
      await batch.save({ session })
      await new Audit({ actorId: req.user.id, action: 'BATCH_LOCKED_EARLY', targetId: batch.id, reason }).save({ session })
      await notifyBatchLocked(batch, session)
      return batch
    })
    await events.batch(batch.pickupPointId)
    res.json(batch)
  })
  router.get('/notifications', auth, async (req, res) => {
    const { unread } = z.object({ unread: z.enum(['true', 'false']).optional() }).parse(req.query)
    const filter = { userId: req.user.id, ...(unread === 'true' && { readAt: null }) }
    res.json(await list(Notification, req.query, filter))
  })
  router.patch('/notifications/:id/read', auth, async (req, res) => {
    const notification = await findRecord(Notification, req.params.id, { userId: req.user.id })
    if (!notification.readAt) {
      notification.readAt = new Date()
      await notification.save()
    }
    res.json(notification)
  })
  router.post('/notifications/read-all', auth, async (req, res) => {
    const result = await Notification.updateMany({ userId: req.user.id, readAt: null }, { readAt: new Date() })
    res.json({ updated: result.modifiedCount })
  })
  return router
}

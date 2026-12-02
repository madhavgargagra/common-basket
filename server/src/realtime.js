import { Server } from 'socket.io'
import { authenticate } from './services/auth.js'
import { customerWarehouse } from './services/pickup-points.js'
import { Audit, Batch, Category, Dispute, Expense, Inventory, Ledger, Notification, Order, PickupPoint, Product, Settings, Trip, User, Warehouse } from './models/index.js'

export function realtime(config) {
  let io
  const streams = []
  async function publish(room, event, payload, eligible) {
    const sockets = await io.in(room).fetchSockets()
    for (const socket of sockets) {
      try {
        const user = await authenticate(config, socket.handshake.auth.token)
        if (!await eligible(user)) {
          socket.disconnect(true)
          continue
        }
        socket.emit(event, payload)
      } catch {
        socket.disconnect(true)
      }
    }
  }

  async function invalidate(room, resource) {
    // This signal contains no record data. The refetch uses the regular API permissions.
    io.to(room).emit('resource:changed', resource)
  }

  function operations(warehouseId) {
    return invalidate(['role:ADMIN', 'staff:' + warehouseId], 'operations')
  }

  function watch(model, match, onChange) {
    const stream = model.watch([{ $match: match }], { fullDocument: 'updateLookup' })
    const report = error => console.error(JSON.stringify({ event: 'live_stream_error', type: error.name }))
    stream.on('error', report)
    stream.on('change', change => {
      if (!change.fullDocument) return
      Promise.resolve().then(() => onChange(change.fullDocument, change)).catch(report)
    })
    streams.push(stream)
  }
  return {
    attach(httpServer) {
      io = new Server(httpServer, {
        cors: { origin: config.CLIENT_ORIGIN },
        // Same-origin polling can omit Origin. Socket authentication still runs before joining any room.
        allowRequest: (req, callback) => callback(null, !req.headers.origin || req.headers.origin === config.CLIENT_ORIGIN)
      })
      io.use(async (socket, next) => {
        try {
          const user = await authenticate(config, socket.handshake.auth.token)
          await socket.join('user:' + user.id)
          await socket.join('role:' + user.role)
          if (user.role !== 'CUSTOMER' && user.warehouseId) await socket.join('staff:' + user.warehouseId)
          if (user.role === 'CUSTOMER' && user.address) {
            const point = await customerWarehouse(user).catch(error => {
              if (error.status !== 422) throw error
            })
            if (point) await socket.join(['pickup:' + point.id, 'stock:' + point.warehouseId])
          }
          next()
        } catch {
          next(new Error('Sign in to receive updates.'))
        }
      })
    },
    startStreams() {
      const writes = { operationType: { $in: ['insert', 'update', 'replace'] } }
      watch(Notification, writes, (notice, change) => {
        const room = 'user:' + notice.userId
        if (change.operationType !== 'insert') return invalidate(room, 'notifications')
        return publish(room, 'notification:new',
          { id: notice.id ?? notice._id, type: notice.type, batchId: notice.batchId, tripId: notice.tripId, createdAt: notice.createdAt },
          user => user.id === String(notice.userId))
      })
      watch(Order, writes, (order, change) => {
        const fields = change.updateDescription?.updatedFields ?? {}
        if (change.operationType === 'update' &&
            !['paymentStatus', 'fulfilmentStatus', 'refundStatus', 'isHeld'].some(field => field in fields)) {
          return operations(order.warehouseId)
        }
        return Promise.all([
          operations(order.warehouseId),
          publish('user:' + order.customerId, 'order:updated', { id: order._id, paymentStatus: order.paymentStatus,
            fulfilmentStatus: order.fulfilmentStatus, refundStatus: order.refundStatus, isHeld: order.isHeld },
          user => user.id === String(order.customerId))
        ])
      })
      watch(Inventory, writes, stock => invalidate(['stock:' + stock.warehouseId, 'staff:' + stock.warehouseId, 'role:ADMIN'], 'stock'))
      watch(Batch, writes, batch => Promise.all([
        operations(batch.warehouseId), invalidate('pickup:' + batch.pickupPointId, 'batch')
      ]))
      watch(Trip, writes, trip => operations(trip.warehouseId))
      watch(Expense, writes, async expense => {
        const trip = await Trip.findById(expense.tripId).select('warehouseId').lean()
        if (trip) await operations(trip.warehouseId)
      })
      watch(Dispute, writes, dispute => invalidate(['role:ADMIN', 'user:' + dispute.customerId], 'operations'))
      watch(Ledger, { operationType: 'insert' }, entry => invalidate('user:' + entry.customerId, 'wallet'))
      watch(Audit, { operationType: 'insert' }, () => invalidate('role:ADMIN', 'audit'))
      for (const model of [Category, Product]) watch(model, writes, () => invalidate(['role:ADMIN', 'role:CUSTOMER'], 'catalogue'))
      for (const model of [User, Settings, Warehouse]) watch(model, writes, () => invalidate('role:ADMIN', 'network'))
      watch(PickupPoint, { $or: [{ operationType: { $in: ['insert', 'replace'] } },
        { 'updateDescription.updatedFields.updatedAt': { $exists: true } }] },
      point => invalidate(['role:ADMIN', 'staff:' + point.warehouseId, 'pickup:' + point._id], 'network'))
    },
    async close() {
      await Promise.all(streams.map(stream => stream.close()))
      if (io) await io.close()
    },
    async batch(pickupPointId) {
      if (!io) return
      try {
        const batch = await Batch.findOne({ pickupPointId }).sort({ _id: -1 })
        if (!batch) return
        await publish('pickup:' + pickupPointId, 'batch:updated', {
          id: batch.id, status: batch.status, orderCount: batch.orderCount,
          customerCount: batch.customerCount, thresholdConfig: batch.thresholdConfig
        }, async user => user.role === 'CUSTOMER' && (await customerWarehouse(user)).id === String(pickupPointId))
      } catch (error) {
        console.error(JSON.stringify({ event: 'batch_publish_failed', type: error.name }))
      }
    }
  }
}

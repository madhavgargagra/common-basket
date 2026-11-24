import { Server } from 'socket.io'
import { authenticate } from './auth.js'
import { customerWarehouse } from './catalogue.js'
import { Batch, Notification, Order } from './models.js'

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

  function watch(model, match, project) {
    const stream = model.watch([{ $match: match }], { fullDocument: 'updateLookup' })
    const report = error => console.error(JSON.stringify({ event: 'live_stream_error', type: error.name }))
    stream.on('error', report)
    stream.on('change', change => {
      if (!change.fullDocument) return
      const { userId, event, payload } = project(change.fullDocument)
      publish('user:' + userId, event, payload, user => user.id === String(userId)).catch(report)
    })
    streams.push(stream)
  }
  return {
    attach(httpServer) {
      io = new Server(httpServer, {
        cors: { origin: config.CLIENT_ORIGIN },
        allowRequest: (req, callback) => callback(null, req.headers.origin === config.CLIENT_ORIGIN)
      })
      io.use(async (socket, next) => {
        try {
          const user = await authenticate(config, socket.handshake.auth.token)
          await socket.join('user:' + user.id)
          if (user.role === 'CUSTOMER' && user.address) {
            const point = await customerWarehouse(user)
            await socket.join('pickup:' + point.id)
          }
          next()
        } catch {
          next(new Error('Sign in to receive updates.'))
        }
      })
    },
    startStreams() {
      watch(Notification, { operationType: 'insert' }, notice => ({
        userId: notice.userId, event: 'notification:new',
        payload: { id: notice._id, type: notice.type, batchId: notice.batchId, tripId: notice.tripId, createdAt: notice.createdAt }
      }))
      watch(Order, { operationType: 'update', $or: [
        { 'updateDescription.updatedFields.paymentStatus': { $exists: true } },
        { 'updateDescription.updatedFields.fulfilmentStatus': { $exists: true } },
        { 'updateDescription.updatedFields.refundStatus': { $exists: true } },
        { 'updateDescription.updatedFields.isHeld': { $exists: true } }
      ] }, order => ({
        userId: order.customerId, event: 'order:updated',
        payload: { id: order._id, paymentStatus: order.paymentStatus, fulfilmentStatus: order.fulfilmentStatus,
          refundStatus: order.refundStatus, isHeld: order.isHeld }
      }))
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

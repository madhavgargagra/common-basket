import { Queue, Worker } from 'bullmq'
import Redis from 'ioredis'
import mongoose from 'mongoose'
import { paymentGateway } from './services/gateway.js'
import { Batch, GatewayRefund, Order } from './models/index.js'
import { notify } from './services/notifications.js'
import { releaseReservation } from './services/order-service.js'

export async function expireOrder(orderId) {
  return mongoose.connection.transaction(async session => {
    const order = await Order.findOne({
      _id: orderId, paymentStatus: 'PENDING', expiresAt: { $lte: new Date() }
    }).session(session)
    if (order) await releaseReservation(order, 'EXPIRED', session)
  })
}

async function notifyWaitingCustomers() {
  const now = Date.now()
  const batches = Batch.find({
    status: 'OPEN',
    $expr: { $lte: [{ $add: ['$createdAt', { $multiply: ['$maxWaitHours', 3600_000] }] }, new Date(now)] }
  }).cursor()
  for await (const batch of batches) {
    const customers = await Order.distinct('customerId', {
      batchId: batch.id, paymentStatus: 'PAID', fulfilmentStatus: 'IN_OPEN_BATCH'
    })
    for (const userId of customers) {
      await notify(userId, batch.id + '-max-wait', 'BATCH_MAX_WAIT', { batchId: batch.id })
    }
  }
}

export function startJobs(config) {
  if (!config.REDIS_URL) {
    console.info('Redis URL is missing. Background jobs are disabled.')
    return
  }
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null })
  const queueName = 'bulk-delivery-maintenance'
  const queue = new Queue(queueName, { connection, defaultJobOptions: {
    attempts: 4, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 100, removeOnFail: 100
  } })
  const gateway = paymentGateway(config)
  const processJob = async job => {
    if (job.name === 'expire-reservations') {
      const overdue = Order.find({ paymentStatus: 'PENDING', expiresAt: { $lte: new Date() } }).select('_id').cursor()
      for await (const order of overdue) await expireOrder(order.id)
    } else if (job.name === 'max-wait-notices') {
      await notifyWaitingCustomers()
    } else if (job.name === 'gateway-refunds') {
      const pending = GatewayRefund.find({ state: 'PENDING' }).cursor()
      for await (const refund of pending) {
        const result = await gateway.refund(refund)
        await GatewayRefund.updateOne({ _id: refund.id, state: 'PENDING' }, {
          state: 'SUBMITTED', providerRefundId: result.id
        })
      }
    }
  }
  let worker
  let stopped = false
  let retry
  let lastReport = 0
  let lastReason
  const report = error => {
    const reason = /max (?:daily |monthly )?requests? limit exceeded/i.test(error.message)
      ? 'redis_request_quota_exceeded'
      : 'redis_queue_unavailable'
    if (reason === lastReason && Date.now() - lastReport < 30_000) return
    lastReason = reason
    lastReport = Date.now()
    console.error(JSON.stringify({ event: 'queue_error', type: error.name, reason }))
  }
  connection.on('error', report)
  queue.on('error', report)
  async function scheduleJobs() {
    try {
      await queue.upsertJobScheduler('reservation-scan', { every: 15_000 }, { name: 'expire-reservations' })
      await queue.upsertJobScheduler('max-wait-scan', { every: 60_000 }, { name: 'max-wait-notices' })
      await queue.upsertJobScheduler('refund-scan', { every: 15_000 }, { name: 'gateway-refunds' })
      if (stopped) return
      worker = new Worker(queueName, processJob, { connection, concurrency: 3 })
      worker.on('error', report)
      console.info(JSON.stringify({ event: 'queue_scheduled' }))
    } catch (error) {
      if (stopped) return
      report(error)
      retry = setTimeout(scheduleJobs, 60_000)
    }
  }
  void scheduleJobs()
  return async () => {
    stopped = true
    clearTimeout(retry)
    try {
      await worker?.close()
      await queue.close()
    } finally {
      connection.disconnect()
    }
  }
}

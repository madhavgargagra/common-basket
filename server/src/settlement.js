import { v2 as cloudinary } from 'cloudinary'
import { Router } from 'express'
import mongoose from 'mongoose'
import multer from 'multer'
import { z } from 'zod'
import { allow, limiter, requireAuth } from './auth.js'
import { audit } from './fulfilment.js'
import { HttpError, id } from './http.js'
import { Dispute, Expense, Ledger, Order, Settlement, Trip } from './models.js'
import { findRecord, list } from './network.js'
import { notify, notifyAdmins } from './notifications.js'
import { walletMovement } from './order-service.js'

const receiptUpload = multer({ limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 3, parts: 5 } }).single('receipt')
const transaction = callback => mongoose.connection.transaction(callback)
const note = z.string().trim().min(1).max(1000)

function cloud(config) {
  if (!config.CLOUDINARY_CLOUD_NAME || !config.CLOUDINARY_API_KEY || !config.CLOUDINARY_API_SECRET) {
    throw new HttpError(503, 'Receipt storage has not been configured.')
  }
  return {
    cloud_name: config.CLOUDINARY_CLOUD_NAME, api_key: config.CLOUDINARY_API_KEY,
    api_secret: config.CLOUDINARY_API_SECRET, secure: true
  }
}

function receiptFormat(file) {
  const header = file?.buffer.subarray(0, 8).toString('hex')
  if (file?.mimetype === 'image/png' && header === '89504e470d0a1a0a') return 'png'
  if (file?.mimetype === 'image/jpeg' && header?.startsWith('ffd8ff')) return 'jpg'
  throw new HttpError(422, 'Upload a PNG or JPEG receipt under 3 MB.')
}

async function uploadReceipt(config, file, publicId, format) {
  const credentials = cloud(config)
  try {
    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream({
        ...credentials, public_id: publicId, type: 'authenticated', resource_type: 'image',
        overwrite: false, allowed_formats: [format], timeout: 20_000
      }, (error, result) => error ? reject(error) : resolve(result))
      stream.end(file.buffer)
    })
    return result.public_id
  } catch {
    throw new HttpError(502, 'Could not store the receipt. Try again.')
  }
}

export async function settleTrip(tripId, actorId) {
  return transaction(async session => {
    const trip = await findRecord(Trip, tripId).session(session)
    if (trip.settledAt) return trip
    if (trip.status !== 'COMPLETED' || !trip.dispatchedAt) throw new HttpError(409, 'Complete a dispatched trip before settlement.')
    const expenses = await Expense.find({ tripId: trip.id }).session(session)
    if (expenses.some(expense => expense.status === 'PENDING')) {
      throw new HttpError(409, 'Review all submitted expenses before settlement.')
    }
    const approved = expenses.reduce((total, expense) => total + (expense.status === 'APPROVED' ? expense.amountPaise : 0), 0)
    const orders = await Order.find({ tripId: trip.id, fulfilmentStatus: 'DELIVERED', refundStatus: { $ne: 'FULL' } })
      .sort({ paidAt: 1, _id: 1 }).session(session)
    const customers = Map.groupBy(orders, order => String(order.customerId))
    let absorbed = customers.size ? 0 : approved
    let remainder = customers.size ? approved % customers.size : 0
    const baseShare = customers.size ? Math.floor(approved / customers.size) : 0
    for (const [customerId, customerOrders] of customers) {
      const actualSharePaise = baseShare + (remainder > 0 ? 1 : 0)
      remainder--
      const paidFeePaise = customerOrders.reduce((total, order) => total + order.deliveryFeePaise, 0)
      const first = customerOrders.find(order => order.deliveryFeePaise > 0) ?? customerOrders[0]
      const chargedSharePaise = Math.min(paidFeePaise, first.feeCapPaise, actualSharePaise)
      const walletCreditPaise = paidFeePaise - chargedSharePaise
      const platformAbsorbedPaise = actualSharePaise - chargedSharePaise
      const settlement = await new Settlement({
        tripId: trip.id, customerId, orderIds: customerOrders.map(order => order.id),
        eligibleCustomers: customers.size, approvedExpensePaise: approved, actualSharePaise, chargedSharePaise,
        paidFeePaise, walletCreditPaise, platformAbsorbedPaise,
        savingsPaise: Math.max(0, first.baselineFeePaise - chargedSharePaise)
      }).save({ session })
      await walletMovement(first, settlement.id + '-wallet', 'WALLET_CREDIT', walletCreditPaise, session)
      await new Ledger({
        customerId, orderId: first.id, key: settlement.id + '-settlement',
        type: 'TRIP_SETTLEMENT', amountPaise: chargedSharePaise
      }).save({ session })
      if (platformAbsorbedPaise) {
        await new Ledger({
          customerId, orderId: first.id, key: settlement.id + '-absorbed',
          type: 'PLATFORM_ABSORBED', amountPaise: platformAbsorbedPaise
        }).save({ session })
      }
      await notify(customerId, settlement.id + '-settled', 'TRIP_SETTLED', { session })
      absorbed += platformAbsorbedPaise
    }
    trip.set({
      settledAt: new Date(), approvedExpensePaise: approved,
      eligibleCustomers: customers.size, platformAbsorbedPaise: absorbed
    })
    await trip.save({ session })
    await audit(actorId, 'TRIP_SETTLED', trip.id, session)
    return trip
  })
}

export function settlementRoutes(config, receiptStore = uploadReceipt) {
  const router = Router()
  const auth = requireAuth(config)
  const admin = [auth, allow('ADMIN')]
  const customer = [auth, allow('CUSTOMER')]
  const expenses = [auth, allow('ADMIN', 'DELIVERY')]
  const driverScope = user => user.role === 'ADMIN' ? {} : { driverId: user.id }

  router.post('/trips/:id/expenses', auth, allow('DELIVERY'), limiter(60_000, 10), receiptUpload, async (req, res) => {
    const input = z.strictObject({
      description: note, amountPaise: z.coerce.number().int().min(1).max(100_000_000), submissionKey: z.uuid()
    }).parse(req.body)
    const trip = await findRecord(Trip, req.params.id, driverScope(req.user))
    const receiptId = 'bulk-delivery/' + trip.id + '/' + input.submissionKey
    const retry = await Expense.findOne({ receiptId })
    if (retry) {
      if (retry.description !== input.description || retry.amountPaise !== input.amountPaise) {
        throw new HttpError(409, 'This submission key belongs to another expense.')
      }
      return res.json(retry)
    }
    if (!trip.dispatchedAt || trip.settledAt) throw new HttpError(409, 'This trip cannot receive expenses.')
    const format = receiptFormat(req.file)
    const uploadedId = await receiptStore(config, req.file, receiptId, format)
    const expense = await transaction(async session => {
      const current = await findRecord(Trip, trip.id, driverScope(req.user)).session(session)
      if (current.settledAt) throw new HttpError(409, 'This trip is already settled.')
      current.$inc('expenseRevision', 1)
      await current.save({ session })
      const expense = await new Expense({
        tripId: trip.id, submittedBy: req.user.id, receiptId: uploadedId, receiptFormat: format,
        description: input.description, amountPaise: input.amountPaise
      }).save({ session })
      await audit(req.user.id, 'EXPENSE_SUBMITTED', expense.id, session)
      await notifyAdmins(expense.id + '-submitted', 'EXPENSE_SUBMITTED', { session, tripId: trip.id })
      return expense
    })
    res.status(201).json(expense)
  })
  router.get('/trips/:id/expenses', ...expenses, async (req, res) => {
    const trip = await findRecord(Trip, req.params.id, driverScope(req.user))
    res.json(await list(Expense, req.query, { tripId: trip.id }))
  })
  router.get('/trips/:id/expenses/:expenseId/receipt', ...expenses, async (req, res) => {
    const trip = await findRecord(Trip, req.params.id, driverScope(req.user))
    const expense = await findRecord(Expense, req.params.expenseId, { tripId: trip.id })
    const url = cloudinary.utils.private_download_url(expense.receiptId, expense.receiptFormat, {
      ...cloud(config), type: 'authenticated', resource_type: 'image', expires_at: Math.floor(Date.now() / 1000) + 300
    })
    res.json({ url })
  })
  router.post('/trips/:id/expenses/:expenseId/approve', ...admin, async (req, res) => {
    const { status } = z.strictObject({ status: z.enum(['APPROVED', 'REJECTED']).default('APPROVED') }).parse(req.body ?? {})
    const expense = await transaction(async session => {
      const trip = await findRecord(Trip, req.params.id).session(session)
      const expense = await findRecord(Expense, req.params.expenseId, { tripId: trip.id }).session(session)
      if (expense.status === status) return expense
      if (trip.settledAt || expense.status !== 'PENDING') throw new HttpError(409, 'This expense cannot be reviewed.')
      trip.$inc('expenseRevision', 1)
      await trip.save({ session })
      expense.set({ status, reviewedBy: req.user.id, reviewedAt: new Date() })
      await expense.save({ session })
      await audit(req.user.id, 'EXPENSE_' + status, expense.id, session)
      await notify(expense.submittedBy, expense.id + '-reviewed', 'EXPENSE_' + status, { session, tripId: trip.id })
      return expense
    })
    res.json(expense)
  })
  router.post('/trips/:id/settle', ...admin, async (req, res) => res.json(await settleTrip(req.params.id, req.user.id)))
  router.get('/settlements/my', ...customer, async (req, res) => {
    const customerId = req.user.id
    const result = await list(Settlement, req.query, { customerId })
    const disputes = await Dispute.find({ customerId, settlementId: { $in: result.items.map(item => item.id) } })
      .select('settlementId status message resolution')
    const bySettlement = new Map(disputes.map(dispute => [String(dispute.settlementId), dispute]))
    res.json({ ...result, items: result.items.map(item => ({ ...item.toObject(), dispute: bySettlement.get(item.id) ?? null })) })
  })
  router.post('/disputes', ...customer, async (req, res) => {
    const input = z.strictObject({ settlementId: id, message: note }).parse(req.body)
    await findRecord(Settlement, input.settlementId, { customerId: req.user.id })
    res.status(201).json(await Dispute.create({ ...input, customerId: req.user.id }))
  })
  router.get('/disputes/my', ...customer, async (req, res) => res.json(await list(Dispute, req.query, { customerId: req.user.id })))
  router.get('/admin/disputes', ...admin, async (req, res) => {
    const { stage } = z.object({ stage: z.literal('open').optional() }).parse(req.query)
    res.json(await list(Dispute, req.query, stage ? { status: { $in: ['OPEN', 'IN_REVIEW'] } } : {}))
  })
  router.get('/admin/disputes/:id', ...admin, async (req, res) => {
    const dispute = await findRecord(Dispute, req.params.id).populate('settlementId')
    const receipts = await Expense.find({ tripId: dispute.settlementId.tripId })
    res.json({ dispute, receipts })
  })
  router.patch('/admin/disputes/:id', ...admin, async (req, res) => {
    const data = z.strictObject({ status: z.enum(['IN_REVIEW', 'RESOLVED', 'REJECTED']), resolution: note.optional() })
      .refine(input => input.status === 'IN_REVIEW' || Boolean(input.resolution), 'Enter a resolution note.').parse(req.body)
    const dispute = await transaction(async session => {
      const dispute = await findRecord(Dispute, req.params.id).session(session)
      if (['RESOLVED', 'REJECTED'].includes(dispute.status)) throw new HttpError(409, 'This dispute is closed.')
      dispute.set({ ...data, handledBy: req.user.id })
      await dispute.save({ session })
      await audit(req.user.id, 'DISPUTE_' + data.status, dispute.id, session)
      await notify(dispute.customerId, dispute.id + '-' + data.status, 'DISPUTE_' + data.status, { session })
      return dispute
    })
    res.json(dispute)
  })
  return router
}

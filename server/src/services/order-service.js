import mongoose from 'mongoose'
import { HttpError } from '../http.js'
import { Audit, Batch, Category, GatewayRefund, Inventory, Ledger, Order, PickupPoint, Product, Wallet } from '../models/index.js'
import { notify, notifyBatchLocked } from './notifications.js'

const liveOrders = { paymentStatus: 'PAID', fulfilmentStatus: { $ne: 'CANCELLED' }, refundStatus: { $ne: 'FULL' } }

export async function lockPickupPoint(pickupPointId, session) {
  return PickupPoint.findOneAndUpdate({ _id: pickupPointId }, {
    $inc: { checkoutRevision: 1 }
  }, { session, timestamps: false })
}

export async function checkoutItems(point, items, session) {
  const result = []
  for (const item of items) {
    const product = await Product.findOne({ _id: item.productId, active: true }).session(session)
    if (!product || !await Category.exists({ _id: product.categoryId, active: true }).session(session)) continue
    const stock = await Inventory.findOne({ warehouseId: point.warehouseId, productId: product.id }).session(session)
    if (stock && stock.available >= item.quantity) {
      result.push({ productId: product.id, inventoryId: stock.id, name: product.name, pricePaise: product.pricePaise, quantity: item.quantity, available: stock.available })
    }
  }
  return result
}

async function moveStock(item, condition, changes, session) {
  const updated = await Inventory.updateOne(
    { _id: item.inventoryId, ...condition },
    { $inc: { ...changes, __v: 1 } },
    { session }
  )
  if (updated.matchedCount !== 1) throw new HttpError(409, 'Stock changed. Review your order and try again.')
}

export async function walletMovement(order, key, type, amountPaise, session) {
  if (amountPaise === 0) return
  const customerId = order.customerId
  if (amountPaise > 0) {
    await Wallet.updateOne({ _id: customerId }, { $inc: { balancePaise: amountPaise } }, { upsert: true, session })
  } else {
    const written = await Wallet.updateOne(
      { _id: customerId, balancePaise: { $gte: -amountPaise } },
      { $inc: { balancePaise: amountPaise } }, { session }
    )
    if (written.modifiedCount !== 1) throw new HttpError(409, 'Your wallet balance changed.')
  }
  await new Ledger({ customerId, orderId: order.id, key, type, amountPaise }).save({ session })
}

async function feeCarrier(batchId, customerId, session) {
  if (!batchId) return null
  return Order.findOne({ ...liveOrders, batchId, customerId, deliveryFeePaise: { $gt: 0 } }).session(session)
}

export async function createCheckout(config, user, point, input) {
  return mongoose.connection.transaction(async session => {
    const prior = await Order.findOne({ customerId: user.id, checkoutKey: input.checkoutKey }).session(session)
    if (prior) {
      const quantities = new Map(prior.items.map(item => [String(item.productId), item.quantity]))
      if (prior.useWallet !== input.useWallet || input.items.length !== quantities.size ||
          input.items.some(item => quantities.get(item.productId) !== item.quantity)) {
        throw new HttpError(409, 'This checkout key already belongs to a different cart or wallet selection.')
      }
      return prior
    }
    const current = await lockPickupPoint(point.id, session)
    if (!current?.active || String(current.warehouseId) !== String(point.warehouseId)) {
      throw new HttpError(409, 'The assigned pickup point changed. Refresh and try again.')
    }
    if (await Order.exists({ customerId: user.id, paymentStatus: 'PENDING' }).session(session)) {
      throw new HttpError(409, 'Finish or cancel your current checkout first.')
    }
    const items = await checkoutItems(current, input.items, session)
    if (items.length !== input.items.length) throw new HttpError(409, 'One or more items are unavailable.')
    for (const item of items) {
      await moveStock(item, { available: { $gte: item.quantity } }, { available: -item.quantity, reserved: item.quantity }, session)
    }
    const subtotalPaise = items.reduce((total, item) => total + item.pricePaise * item.quantity, 0)
    const batch = await Batch.findOne({ pickupPointId: current.id, status: 'OPEN' }).session(session)
    const carrier = await feeCarrier(batch?.id, user.id, session)
    const deliveryFeePaise = carrier ? 0 : current.feeCapPaise
    const wallet = input.useWallet ? await Wallet.findById(user.id).session(session) : null
    const walletPaise = Math.min(wallet?.balancePaise ?? 0, subtotalPaise + deliveryFeePaise)
    const order = await new Order({
      customerId: user.id, pickupPointId: current.id, warehouseId: current.warehouseId, address: user.address,
      pickupPoint: { name: current.name, address: current.address },
      items: items.map(({ available, ...item }) => item), subtotalPaise, feeCapPaise: current.feeCapPaise, baselineFeePaise: current.baselineFeePaise,
      deliveryFeePaise, useWallet: input.useWallet, walletPaise, gatewayPaise: subtotalPaise + deliveryFeePaise - walletPaise,
      expiresAt: new Date(Date.now() + config.RESERVATION_MINUTES * 60_000), checkoutKey: input.checkoutKey
    }).save({ session })
    await walletMovement(order, order.id + '-wallet-debit', 'CHECKOUT_DEBIT', -walletPaise, session)
    return order
  })
}

export async function releaseReservation(order, status, session) {
  for (const item of order.items) {
    await moveStock(item, { reserved: { $gte: item.quantity } }, { reserved: -item.quantity, available: item.quantity }, session)
  }
  await walletMovement(order, order.id + '-release', 'CHECKOUT_RELEASE', order.walletPaise, session)
  order.paymentStatus = status
  await order.save({ session })
  if (status === 'EXPIRED') await notify(order.customerId, order.id + '-expired', 'RESERVATION_EXPIRED', { session })
}

export async function queueGatewayRefund(order, paymentId, amountPaise, key, session) {
  if (amountPaise === 0) return
  await GatewayRefund.updateOne({ key }, {
    $setOnInsert: { key, orderId: order.id, paymentId, amountPaise, state: 'PENDING' }
  }, { upsert: true, session })
}

async function rejectCapture(order, payment, session) {
  if (!payment) return
  await queueGatewayRefund(order, payment.id, payment.amount, payment.id + '-unaccepted', session)
  await notify(order.customerId, payment.id + '-unaccepted', 'PAYMENT_REFUND_REQUESTED', { session })
}

export async function originalRefund(source, amount, key, session) {
  if (!amount) return
  const wallet = Math.min(amount, source.walletPaise - source.originalWalletRefundedPaise)
  const gateway = amount - wallet
  if (gateway > source.gatewayPaise - source.originalGatewayRefundedPaise || (gateway && !source.gatewayPaymentId)) {
    throw new HttpError(409, 'The refund exceeds the collected payment.')
  }
  await walletMovement(source, key + '-wallet', 'WALLET_CREDIT', wallet, session)
  await queueGatewayRefund(source, source.gatewayPaymentId, gateway, key, session)
  if (gateway) {
    await new Ledger({ customerId: source.customerId, orderId: source.id, key: key + '-gateway',
      type: 'GATEWAY_REFUND_REQUESTED', amountPaise: gateway }).save({ session })
  }
  source.originalWalletRefundedPaise += wallet
  source.originalGatewayRefundedPaise += gateway
  await source.save({ session })
}

export async function returnOrder(order, nextStatus, refundFee, session) {
  const remaining = order.items.filter(item => item.quantity > item.unavailableQuantity)
  if (nextStatus === 'CANCELLED') await restoreStock(order, session)
  const productRefund = remaining.reduce((total, item) => total + item.pricePaise * (item.quantity - item.unavailableQuantity), 0)
  await originalRefund(order, productRefund, order.id + '-products-return', session)
  if (order.deliveryFeePaise > 0) {
    const another = await Order.findOne({
      batchId: order.batchId, customerId: order.customerId, _id: { $ne: order.id },
      fulfilmentStatus: { $nin: ['CANCELLED', 'RETURNED_TO_WAREHOUSE', 'NO_SHOW'] },
      refundStatus: { $ne: 'FULL' }
    }).session(session)
    const origin = order.feeOriginId ? await Order.findById(order.feeOriginId).session(session) : order
    if (another) {
      another.deliveryFeePaise = order.deliveryFeePaise
      another.feeOriginId = origin.id
      await another.save({ session })
    } else if (refundFee) {
      await originalRefund(origin, order.deliveryFeePaise, order.id + '-fee-return', session)
    } else {
      await new Ledger({ customerId: order.customerId, orderId: order.id, key: order.id + '-retained-fee',
        type: 'CANCELLATION_FEE', amountPaise: order.deliveryFeePaise }).save({ session })
    }
    if (another || refundFee) order.deliveryFeePaise = 0
  }
  order.set({ fulfilmentStatus: nextStatus, refundStatus: order.deliveryFeePaise ? 'PARTIAL' : 'FULL',
    isHeld: false, returnStockPending: nextStatus !== 'CANCELLED' && remaining.length > 0, pickupCode: undefined })
  await order.save({ session })
  await notify(order.customerId, order.id + '-' + nextStatus, 'ORDER_' + nextStatus, { session, batchId: order.batchId })
}

export async function restoreStock(order, session) {
  for (const item of order.items) {
    const units = item.quantity - item.unavailableQuantity
    if (units > 0) await moveStock(item, {}, { available: units }, session)
  }
}

export async function settlePayment(orderId, payment) {
  return mongoose.connection.transaction(async session => {
    const order = await Order.findById(orderId).session(session)
    if (!order) throw new HttpError(404, 'Order not found.')
    if (payment) {
      if (payment.order_id !== order.gatewayOrderId || payment.amount !== order.gatewayPaise ||
          payment.currency !== 'INR' || payment.status !== 'captured') {
        throw new HttpError(422, 'Captured payment does not match the order.')
      }
      if (order.gatewayPaymentId === payment.id) return order
    } else if (order.gatewayPaise !== 0) {
      throw new HttpError(409, 'Payment is required.')
    }
    if (order.paymentStatus === 'PAID' || order.paymentStatus === 'FAILED') {
      await rejectCapture(order, payment, session)
      return order
    }
    const point = await lockPickupPoint(order.pickupPointId, session)
    let batch = await Batch.findOne({ pickupPointId: order.pickupPointId, status: 'OPEN' }).session(session)
    const carrier = await feeCarrier(batch?.id, order.customerId, session)
    const fee = carrier ? 0 : order.feeCapPaise
    const alreadyExpired = order.paymentStatus === 'EXPIRED'
    if (alreadyExpired) {
      // Expiry released the cart and wallet hold. Recheck both before accepting a late capture.
      for (const item of order.items) {
        if (!await Inventory.exists({ _id: item.inventoryId, available: { $gte: item.quantity } }).session(session)) {
          await rejectCapture(order, payment, session)
          return order
        }
      }
      if (order.walletPaise && !await Wallet.exists({ _id: order.customerId, balancePaise: { $gte: order.walletPaise } }).session(session)) {
        await rejectCapture(order, payment, session)
        return order
      }
    }
    if (!point?.active || String(point.warehouseId) !== String(order.warehouseId) || fee > order.deliveryFeePaise) {
      if (!alreadyExpired) await releaseReservation(order, 'FAILED', session)
      await rejectCapture(order, payment, session)
      return order
    }
    if (payment && await GatewayRefund.exists({ key: payment.id + '-unaccepted' }).session(session)) return order
    if (alreadyExpired) {
      await walletMovement(order, order.id + '-late-wallet-debit', 'CHECKOUT_DEBIT', -order.walletPaise, session)
    }
    for (const item of order.items) {
      const stockField = alreadyExpired ? 'available' : 'reserved'
      await moveStock(item, { [stockField]: { $gte: item.quantity } }, { [stockField]: -item.quantity }, session)
    }
    await walletMovement(order, order.id + '-fee-adjustment', 'DELIVERY_FEE_ADJUSTMENT', order.deliveryFeePaise - fee, session)
    if (!batch) {
      batch = await new Batch({
        pickupPointId: point.id, warehouseId: order.warehouseId, thresholdConfig: point.thresholdConfig, maxWaitHours: point.maxWaitHours
      }).save({ session })
    }
    const sameCustomer = await Order.exists({ ...liveOrders, batchId: batch.id, customerId: order.customerId }).session(session)
    order.set({
      batchId: batch.id, deliveryFeePaise: fee, paidAt: new Date(), paymentStatus: 'PAID',
      fulfilmentStatus: 'IN_OPEN_BATCH', ...(payment && { gatewayPaymentId: payment.id })
    })
    await order.save({ session })
    batch.orderCount++
    batch.totalPaise += order.subtotalPaise
    if (!sameCustomer) batch.customerCount++
    const value = batch.thresholdConfig.metric === 'VALUE_PAISE' ? batch.totalPaise : batch.customerCount
    if (value >= batch.thresholdConfig.value) {
      batch.set({ status: 'LOCKED', lockReason: 'THRESHOLD_MET', lockedAt: new Date() })
      await new Audit({ actorId: order.customerId, action: 'BATCH_LOCKED_THRESHOLD', targetId: batch.id }).save({ session })
      await notifyBatchLocked(batch, session)
    }
    await batch.save({ session })
    await new Ledger({
      customerId: order.customerId, orderId: order.id, key: order.id + '-payment',
      type: 'PAYMENT_CAPTURED', amountPaise: order.gatewayPaise
    }).save({ session })
    await new Audit({ actorId: order.customerId, action: 'ORDER_PAID', targetId: order.id }).save({ session })
    await notify(order.customerId, order.id + '-paid', 'ORDER_PAID', { session, batchId: batch.id })
    return order
  })
}

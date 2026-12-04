import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { on, once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import mongoose from 'mongoose'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { io } from 'socket.io-client'
import { createApp } from '../src/app.js'
import { hashPassword } from '../src/services/auth.js'
import { loadConfig } from '../src/config.js'
import { connectDatabase } from '../src/database.js'
import { Batch, GatewayRefund, Inventory, InventoryAdjustment, Order, Trip, User, Wallet } from '../src/models/index.js'
import { expireOrder } from '../src/jobs.js'
import { realtime } from '../src/realtime.js'
import { createSmsState } from '../src/services/sms-state.js'

const origin = 'http://localhost:5173'
const password = 'fixture-password-12345'
const gatewayToken = randomBytes(32).toString('hex')

async function waitForEvent(socket, event, matches) {
  for await (const args of on(socket, event, { signal: AbortSignal.timeout(5000) })) {
    if (matches(args[0])) return args
  }
}

test('production SMS requires pilot opt-in and works without Redis configuration', () => {
  const env = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://localhost', JWT_SECRET: 'a'.repeat(32) }
  const pilot = { ...env, SMS_GATEWAY_TOKEN: gatewayToken, SMS_OTP_TEST_NUMBERS: '+16505550103' }
  assert.equal(loadConfig(env).SMS_PUBLIC_PILOT, false)
  assert.throws(() => loadConfig(pilot), /SMS_PUBLIC_PILOT/)
  assert.throws(() => loadConfig({ ...env, SMS_PUBLIC_PILOT: 'true' }), /gateway token/)
  assert.equal(loadConfig({ ...pilot, SMS_PUBLIC_PILOT: 'true' }).SMS_PUBLIC_PILOT, true)
})

test('password authentication and order lifecycle through trip settlement', { timeout: 120_000 }, async t => {
  const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
  let events
  t.after(async () => {
    await events?.close()
    await mongoose.disconnect()
    await mongo.stop()
  })
  const config = loadConfig({
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), CLIENT_ORIGIN: origin,
    JWT_SECRET: 'access-test-secret'.repeat(3), SMS_GATEWAY_TOKEN: gatewayToken,
    SMS_OTP_TEST_NUMBERS: '+16505550101,+16505550103,+16505550108,+16505550109',
    SMS_PUBLIC_PILOT: 'true',
    RAZORPAY_WEBHOOK_SECRET: 'test-webhook-secret', RAZORPAY_KEY_ID: 'rzp_test_fixture'
  })
  await connectDatabase(config.MONGODB_URI)
  await User.create({ name: 'Admin', phone: '+16505550101', role: 'ADMIN', passwordHash: await hashPassword(password) })
  await User.create({ phone: '+16505550105', role: 'CUSTOMER' })

  events = realtime(config)
  const smsState = createSmsState(config)
  const server = createServer(createApp(config, {
    events, smsState,
    gateway: { createOrder: async order => ({ id: 'order_' + order.id, amount: order.gatewayPaise, currency: 'INR' }) },
    receiptStore: async (_config, file, receiptId) => {
      assert.equal(file.mimetype, 'image/png')
      return receiptId
    }
  }))
  events.attach(server)
  events.startStreams()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  async function call(path, expected, { method = 'GET', body, token, cookie } = {}) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api' + path, {
      method,
      headers: {
        origin,
        ...(body && { 'content-type': 'application/json' }),
        ...(token && { authorization: 'Bearer ' + token }),
        ...(cookie && { cookie })
      },
      body: body && JSON.stringify(body)
    })
    const data = response.status === 204 ? null : await response.json()
    if (expected !== undefined) assert.equal(response.status, expected, JSON.stringify(data))
    return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }

  const post = (path, expected, body, token) => call(path, expected, { method: 'POST', body, token })
  const patch = (path, expected, body, token) => call(path, expected, { method: 'PATCH', body, token })
  async function login(phone, role) {
    const verified = await post('/auth/login', 200, { phone, password })
    assert.equal(verified.data.user.role, role)
    assert.equal(verified.data.user.passwordHash, undefined)
    return verified
  }

  await call('/health', 200)
  await call('/users/me', 401)
  await post('/auth/login', 401, { phone: '+16505550101', password: 'incorrect-password' })
  await post('/auth/login', 401, { phone: '+16505550105', password })
  await post('/auth/register', 409, { phone: '+16505550105', password })
  await post('/auth/register', 400, { phone: '+16505550103', password, role: 'ADMIN' })
  await post('/auth/register', 400, { phone: '+16505550103', password: '🧪'.repeat(19) })
  await post('/auth/register', 201, { phone: '+16505550103', password })
  const customerRecord = await User.findOne({ phone: '+16505550103' }).select('+passwordHash')
  assert.match(customerRecord.passwordHash, /^\$2[aby]\$12\$/)
  assert.equal((await User.findById(customerRecord.id)).passwordHash, undefined)
  const smsBody = { phone: '+16505550103' }
  const claimPath = '/auth/sms-gateway/claim'
  assert.deepEqual((await call('/auth/options', 200)).data, { smsDemo: true })
  await post(claimPath, 401, {}, 'b'.repeat(64))
  await post('/auth/sms/request', 503, smsBody)
  await post(claimPath, 204, {}, gatewayToken)
  await post('/auth/sms/request', 403, { phone: '+16505550101' })
  await post('/auth/sms/request', 403, { phone: '+16505550104' })
  const { data: challenge } = await post('/auth/sms/request', 202, smsBody)
  assert.deepEqual(Object.keys(challenge).sort(), ['challengeId', 'expiresAt'])
  await post('/auth/sms/request', 429, smsBody)
  const claims = await Promise.all(Array.from({ length: 2 }, () => post(claimPath, undefined, {}, gatewayToken)))
  assert.deepEqual(claims.map(result => result.status).sort(), [200, 204])
  const { data: job } = claims.find(result => result.status === 200)
  assert.equal(job.phone, smsBody.phone)
  assert.equal(job.jobId, challenge.challengeId)
  await post(claimPath, 204, {}, gatewayToken)
  await post('/auth/sms-gateway/jobs/' + job.jobId + '/result', 204, { status: 'sent' }, gatewayToken)
  const code = job.message.match(/\b\d{6}\b/)[0]
  const check = { challengeId: job.jobId, code }
  await post('/auth/sms/verify', 401, { ...check, code: code === '000000' ? '000001' : '000000' })
  const verifications = await Promise.all(Array.from({ length: 2 }, () => post('/auth/sms/verify', undefined, check)))
  assert.deepEqual(verifications.map(result => result.status).sort(), [200, 401])
  const smsSession = verifications.find(result => result.status === 200)
  assert.equal(smsSession.data.user.id, customerRecord.id)
  await call('/auth/logout', 204, { method: 'POST', cookie: smsSession.cookie })
  await post('/auth/sms/verify', 401, check)
  for (const [phone, role] of [['+16505550108', 'WAREHOUSE_MANAGER'], ['+16505550109', 'DELIVERY']]) {
    await User.create({ phone, role, passwordHash: customerRecord.passwordHash })
    const { data: { challengeId } } = await post('/auth/sms/request', 202, { phone })
    const { data: staffJob } = await post(claimPath, 200, {}, gatewayToken)
    assert.equal(staffJob.phone, phone)
    assert.equal(staffJob.jobId, challengeId)
    const staffCode = staffJob.message.match(/\b\d{6}\b/)[0]
    const { data: staffSession } = await post('/auth/sms/verify', 200, { challengeId, code: staffCode })
    assert.equal(staffSession.user.role, role)
  }
  const adminSession = await login('+16505550101', 'ADMIN')
  const admin = adminSession.data.accessToken
  const warehouse = (await post('/admin/warehouses', 201, { name: 'Main', address: 'Warehouse road' }, admin)).data
  const other = (await post('/admin/warehouses', 201, { name: 'North', address: 'Warehouse road' }, admin)).data
  const pickupBody = {
    name: 'Campus pickup', address: 'Main gate', warehouseId: warehouse._id,
    pincodes: ['302026'], location: { coordinates: [75.7, 26.8] },
    thresholdConfig: { metric: 'CUSTOMERS', value: 3 }, feeCapPaise: 6000, baselineFeePaise: 8000
  }
  const point = (await post('/admin/pickup-points', 201, pickupBody, admin)).data
  await post('/admin/pickup-points', 409, { ...pickupBody, name: 'Duplicate pincode' }, admin)
  assert.deepEqual((await call('/pickup-points/match?pincode=302026', 200)).data.pickupPoint, {
    id: point._id, name: 'Campus pickup', address: 'Main gate'
  })

  const managerPhone = '+16505550102'
  const manager = (await post('/admin/staff', 201, {
    name: 'Manager', phone: managerPhone, password, role: 'WAREHOUSE_MANAGER', warehouseId: warehouse._id
  }, admin)).data.user
  const managerToken = (await login(managerPhone, 'WAREHOUSE_MANAGER')).data.accessToken
  const driver = (await post('/admin/staff', 201, {
    name: 'Driver', phone: '+16505550104', password, role: 'DELIVERY', warehouseId: warehouse._id
  }, admin)).data.user
  const driverToken = (await login('+16505550104', 'DELIVERY')).data.accessToken
  await post('/admin/staff', 201, { name: 'Unassigned driver', phone: '+16505550106', password,
    role: 'DELIVERY', warehouseId: warehouse._id }, admin)
  const otherDriverToken = (await login('+16505550106', 'DELIVERY')).data.accessToken
  await call('/inventory', 403, { token: driverToken })

  const customerSession = await login('+16505550103', 'CUSTOMER')
  const customer = customerSession.data.accessToken
  await call('/products', 422, { token: customer })
  await call('/admin/staff', 403, { token: customer })
  const legacyStaff = await User.collection.insertMany([
    { name: 'Legacy warehouse manager', role: 'WAREHOUSE_MANAGER', active: true },
    { name: 'Legacy driver role', role: 'DELIVERY_PERSONNEL', active: true }
  ])
  const staffList = (await call('/admin/staff?limit=100', 200, { token: admin })).data.items
  assert.equal(staffList.find(item => item.id === String(legacyStaff.insertedIds[0])).phone, null)
  assert(!staffList.some(item => item.id === String(legacyStaff.insertedIds[1])))
  assert.equal(staffList.find(item => item.id === driver.id).phone, '****0104')
  const address = { line: 'Room 13', area: 'Campus', city: 'Jaipur', pincode: '302026' }
  await patch('/users/me/address', 422, { name: 'Customer', address: { ...address, pincode: '000000' } }, customer)
  const onboarding = await patch('/users/me/address', 200, { name: 'Customer', address }, customer)
  assert.equal(onboarding.data.pickupPoint.id, point._id)
  assert.equal((await call('/pickup-points/me', 200, { token: customer })).data.pickupPoint.deliveryFeeCapPaise, 6000)

  const category = (await post('/admin/categories', 201, { name: 'Pantry', slug: 'pantry' }, admin)).data
  const product = (await post('/admin/products', 201, {
    name: 'Rice', sku: 'RICE-1', categoryId: category._id, pricePaise: 5000
  }, admin)).data
  const later = (await post('/admin/products', 201, {
    name: 'Pasta', sku: 'PASTA-1', categoryId: category._id, pricePaise: 7000
  }, admin)).data
  const stockBody = { warehouseId: warehouse._id, productId: product._id, available: 5, reason: 'Initial stock' }
  const stock = (await post('/inventory', 201, stockBody, managerToken)).data
  await post('/inventory', 403, { ...stockBody, warehouseId: other._id }, managerToken)
  await post('/inventory', 201, { ...stockBody, productId: later._id, warehouseId: other._id }, admin)
  const invalidStock = (await patch('/inventory/' + stock._id, 422, { availableDelta: -6, unavailableDelta: -1, reason: 'Invalid' }, managerToken)).data
  assert.deepEqual(invalidStock.fields.map(field => field.path), ['availableDelta', 'unavailableDelta'])
  assert.match(invalidStock.fields[0].message, /Only 5 units/)
  await patch('/inventory/' + stock._id, 200, { availableDelta: -2, unavailableDelta: 2, reason: 'Damage' }, managerToken)
  assert.equal(await InventoryAdjustment.countDocuments({ inventoryId: stock._id }), 2)
  assert.equal((await call('/inventory?search=rice-1', 200, { token: managerToken })).data.items[0]._id, stock._id)
  assert.equal((await call('/inventory?search=Pasta', 200, { token: managerToken })).data.total, 0)
  assert.equal((await call('/inventory?search=Pasta', 200, { token: admin })).data.total, 1)
  assert.equal((await call('/inventory?search=.*', 200, { token: admin })).data.total, 0)
  const products = (await call('/products?search=rice', 200, { token: customer })).data
  assert.equal(products.total, 1)
  assert.equal(products.items[0].available, 3)
  const productDetail = (await call('/products/' + product._id, 200, { token: customer })).data
  assert.equal(productDetail.categoryName, 'Pantry')
  assert.equal(productDetail.pricePaise, 5000)
  assert.equal(productDetail.available, 3)
  await call('/products/' + later._id, 404, { token: customer })

  async function capture(order, valid = true) {
    const payload = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: {
        id: 'pay_' + order._id, order_id: order.gatewayOrderId,
        amount: order.gatewayPaise, currency: 'INR', status: 'captured'
      } } }
    })
    const signature = createHmac('sha256', config.RAZORPAY_WEBHOOK_SECRET).update(payload).digest('hex')
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/payments/webhook', {
      method: 'POST', body: payload,
      headers: { 'content-type': 'application/json', 'x-razorpay-signature': valid ? signature : '0'.repeat(64) }
    })
    assert.equal(response.status, valid ? 204 : 401, await response.text())
  }

  await patch('/admin/pickup-points/' + point._id, 200, { thresholdConfig: { metric: 'ORDERS', value: 2 } }, admin)
  const cart = { checkoutKey: randomUUID(), items: [{ productId: product._id, quantity: 1 }] }
  const socket = io('http://127.0.0.1:' + server.address().port, {
    auth: { token: customer }, transports: ['polling'], reconnection: false
  })
  t.after(() => socket.disconnect())
  await once(socket, 'connect', { signal: AbortSignal.timeout(5000) })
  const stockUpdate = waitForEvent(socket, 'resource:changed', resource => resource === 'stock')
  const first = (await post('/orders', 201, cart, customer)).data
  const reserved = (await call('/orders/' + first._id, 200, { token: customer })).data
  assert(Date.parse(reserved.serverNow) < Date.parse(reserved.expiresAt))
  const pending = (await call('/admin/pending-payments', 200, { token: admin })).data
  assert.deepEqual(pending.items.map(item => item.id), [first._id])
  await call('/admin/pending-payments', 403, { token: managerToken })
  assert.equal(Date.parse(first.expiresAt) - Date.parse(first.createdAt) >= 299_000, true)
  assert.equal(Date.parse(first.expiresAt) - Date.parse(first.createdAt) <= 300_000, true)
  assert.deepEqual(await stockUpdate, ['stock'])
  const reservedProducts = (await call('/products?ids=' + product._id + ',' + later._id, 200, { token: customer })).data
  assert.deepEqual(reservedProducts.items.map(({ id, available }) => [id, available]), [[product._id, 2]])
  assert.equal(first.deliveryFeePaise, 6000)
  assert.equal((await post('/orders', 201, cart, customer)).data._id, first._id)
  assert.equal((await Inventory.findById(stock._id)).reserved, 1)
  const firstPayment = (await post('/payments/create', 200, { orderId: first._id }, customer)).data.order
  const batchUpdate = once(socket, 'batch:updated', { signal: AbortSignal.timeout(5000) })
  const orderUpdate = waitForEvent(socket, 'order:updated', order => order.id === first._id && order.paymentStatus === 'PAID')
  await capture(firstPayment, false)
  await capture(firstPayment)
  const [[liveBatch], [liveOrder]] = await Promise.all([batchUpdate, orderUpdate])
  assert.equal(liveBatch.orderCount, 1)
  assert.equal(liveOrder.id, first._id)
  assert.equal(liveOrder.paymentStatus, 'PAID')
  await capture(firstPayment)
  const open = (await call('/batches/current', 200, { token: customer })).data.batch
  assert.equal((await call('/batches?status=OPEN', 200, { token: managerToken })).data.items[0]._id, open._id)
  assert.equal((await call('/batches?status=LOCKED', 200, { token: managerToken })).data.total, 0)
  assert.equal(open.orderCount, 1)
  const openOrder = (await call('/orders/' + first._id, 200, { token: customer })).data
  assert.equal(openOrder.cancellation.mayKeepDeliveryFee, true)
  const reorder = (await post('/orders/' + first._id + '/reorder', 200, undefined, customer)).data
  assert.deepEqual(reorder.items, [{ productId: product._id, name: 'Rice', pricePaise: 5000, quantity: 1, available: 2 }])
  const second = (await post('/orders', 201, { ...cart, checkoutKey: randomUUID() }, customer)).data
  assert.equal(second.deliveryFeePaise, 0)
  const secondPayment = (await post('/payments/create', 200, { orderId: second._id }, customer)).data.order
  await capture(secondPayment)
  assert.equal((await Batch.findById(open._id)).status, 'OPEN')
  assert.equal((await Batch.findById(open._id)).customerCount, 1)
  assert.equal((await Batch.findById(open._id)).orderCount, 2)
  const batchPayments = (await call('/batches/' + open._id + '?limit=1', 200, { token: managerToken })).data
  assert.deepEqual(batchPayments.payments, { gatewayPaise: 16000, walletPaise: 0 })
  assert.equal(batchPayments.orders.items[0].items[0].pricePaise, 5000)
  await post('/batches/' + open._id + '/trigger', 200, { reason: 'Test preparation' }, admin)
  assert.equal((await call('/orders/' + first._id, 200, { token: customer })).data.cancellation, null)
  await post('/orders/' + first._id + '/cancel', 409, undefined, customer)
  assert.equal((await call('/batches/current', 200, { token: customer })).data.batch, null)
  const third = (await post('/orders', 201, { ...cart, checkoutKey: randomUUID() }, customer)).data
  assert.equal(third.deliveryFeePaise, 6000)
  await Order.updateOne({ _id: third._id }, { expiresAt: new Date(0) })
  await expireOrder(third._id)
  await expireOrder(third._id)
  assert.equal((await Order.findById(third._id)).paymentStatus, 'EXPIRED')
  assert.equal((await Inventory.findById(stock._id)).available, 1)
  assert.equal((await Inventory.findById(stock._id)).reserved, 0)

  await patch('/inventory/' + stock._id, 200, { availableDelta: 2, reason: 'Stock replenishment' }, managerToken)
  const nextPoint = (await post('/admin/pickup-points', 201, {
    ...pickupBody, name: 'Library', pincodes: ['302027'], location: { coordinates: [75.702, 26.802] },
    thresholdConfig: { metric: 'ORDERS', value: 1 }
  }, admin)).data
  const blockedPoint = (await post('/admin/pickup-points', 201, {
    ...pickupBody, name: 'Closed gate', pincodes: ['302028'], location: { coordinates: [75.704, 26.804] },
    thresholdConfig: { metric: 'ORDERS', value: 1 }
  }, admin)).data

  async function placeAt(pincode) {
    await patch('/users/me/address', 200, { address: { ...address, pincode } }, customer)
    const order = (await post('/orders', 201, { ...cart, checkoutKey: randomUUID() }, customer)).data
    const payment = (await post('/payments/create', 200, { orderId: order._id }, customer)).data.order
    await capture(payment)
    return Order.findById(order._id)
  }
  const libraryOrder = await placeAt('302027')
  const blockedOrder = await placeAt('302028')
  for (const batchId of [open._id, libraryOrder.batchId, blockedOrder.batchId]) {
    await post('/batches/' + batchId + '/prepare', 200, { status: 'PREPARING' }, managerToken)
    if (batchId === open._id) {
      const batchPath = '/batches/' + batchId
      const mark = { orderId: first._id, productId: product._id, packed: true }
      assert.deepEqual((await call(batchPath, 200, { token: managerToken })).data.picking, { total: 2, packed: 0 })
      await patch(batchPath + '/picking', 403, mark, driverToken)
      await patch(batchPath + '/picking', 200, mark, managerToken)
      await patch(batchPath + '/picking', 200, mark, managerToken)
      assert.deepEqual((await call(batchPath, 200, { token: managerToken })).data.picking, { total: 2, packed: 1 })
      await patch(batchPath + '/picking', 200, { ...mark, packed: false }, managerToken)
      assert.deepEqual((await call(batchPath, 200, { token: managerToken })).data.picking, { total: 2, packed: 0 })
      await post(batchPath + '/prepare', 409, { status: 'READY_FOR_TRIP', requirePacked: true }, managerToken)
      await patch(batchPath + '/picking/all', 403, { packed: true }, driverToken)
      assert.deepEqual((await patch(batchPath + '/picking/all', 200, { packed: true }, managerToken)).data, { updated: 2 })
      assert.deepEqual((await patch(batchPath + '/picking/all', 200, { packed: true }, managerToken)).data, { updated: 0 })
      assert.deepEqual((await patch(batchPath + '/picking/all', 200, { packed: false }, managerToken)).data, { updated: 2 })
      await patch(batchPath + '/picking/all', 200, { packed: true }, managerToken)
    }
    await post('/batches/' + batchId + '/prepare', 200, { status: 'READY_FOR_TRIP', requirePacked: batchId === open._id }, managerToken)
  }
  for (const pickup of [point, nextPoint]) {
    await patch('/admin/pickup-points/' + pickup._id + '/accessibility', 200, { status: 'ACCESSIBLE' }, admin)
  }
  const plannedAt = new Date(Date.now() + 30 * 60_000).toISOString()
  const plan = (await post('/trips/plan', 201, {
    warehouseId: warehouse._id, anchorPickupPointId: point._id, driverId: driver.id,
    plannedAt
  }, admin)).data
  assert.equal(plan.trip.stops.length, 2)
  assert(plan.trip.stops.every(stop => stop.plannedAt === plannedAt))
  assert.deepEqual(plan.excluded, [String(blockedOrder.batchId)])
  assert.equal((await Order.findById(blockedOrder.id)).isHeld, true)
  const exceptions = (await call('/admin/exceptions?kind=held', 200, { token: admin })).data
  assert.deepEqual(exceptions.items.map(item => item._id), [String(blockedOrder.batchId)])
  assert.equal(exceptions.items[0].pickupName, 'Closed gate')
  const pickupExceptions = (await call('/admin/exceptions?kind=pickup', 200, { token: admin })).data.items
  assert(pickupExceptions.some(item => item._id === blockedPoint._id))
  assert(!pickupExceptions.some(item => item._id === point._id))
  await call('/admin/exceptions?kind=held', 403, { token: managerToken })
  const heldOrders = (await call('/orders/my?held=true', 200, { token: customer })).data.items
  assert.deepEqual(heldOrders.map(order => order._id), [blockedOrder.id])
  assert.equal((await call('/orders/' + blockedOrder.id, 200, { token: customer })).data.cancellation, null)
  await Batch.updateOne({ _id: blockedOrder.batchId }, { heldAttempts: 2 })
  assert.equal((await call('/orders/' + blockedOrder.id, 200, { token: customer })).data.cancellation.mayKeepDeliveryFee, false)
  await Batch.updateOne({ _id: blockedOrder.batchId }, { heldAttempts: 1 })
  const tripPath = '/trips/' + plan.trip._id
  const driverSocket = io('http://127.0.0.1:' + server.address().port, {
    auth: { token: driverToken }, extraHeaders: { origin }, transports: ['websocket'], reconnection: false
  })
  t.after(() => driverSocket.disconnect())
  await once(driverSocket, 'connect', { signal: AbortSignal.timeout(5000) })
  const assignment = once(driverSocket, 'notification:new', { signal: AbortSignal.timeout(5000) })
  await post(tripPath + '/confirm', 200, {}, admin)
  assert.equal((await call('/trips?stage=active', 200, { token: admin })).data.items[0]._id, plan.trip._id)
  assert.equal((await assignment)[0].type, 'DRIVER_TRIP_ASSIGNED')
  const confirmedStop = tripPath + '/stops/' + plan.trip.stops[0]._id + '/orders?grouped=true'
  assert.equal((await call(confirmedStop, 200, { token: driverToken })).data.items[0].customerPhone, '+16505550103')
  assert.equal((await call(confirmedStop, 200, { token: admin })).data.items[0].customerPhone, undefined)
  await call(confirmedStop, 404, { token: otherDriverToken })
  const dispatch = once(driverSocket, 'notification:new', { signal: AbortSignal.timeout(5000) })
  await post(tripPath + '/dispatch', 200, {}, admin)
  assert.equal((await dispatch)[0].type, 'DRIVER_TRIP_DISPATCHED')
  const driverNotices = (await call('/notifications?unread=true', 200, { token: driverToken })).data.items
  assert(driverNotices.some(notice => notice.type === 'DRIVER_TRIP_DISPATCHED' && notice.tripId === plan.trip._id))
  await call(tripPath, 403, { token: customer })
  for (const stop of plan.trip.stops) {
    const stopPath = tripPath + '/stops/' + stop._id
    await patch(stopPath, 200, { status: 'ARRIVED' }, driverToken)
    const tripDetail = (await call(tripPath, 200, { token: driverToken })).data
    const arrived = tripDetail.stops.find(item => item._id === stop._id)
    assert.equal(Date.parse(arrived.pickupDeadline) - Date.parse(arrived.arrivedAt), 15 * 60_000)
    await patch(stopPath, 409, { status: 'COMPLETED' }, driverToken)
    const orders = stop.pickupPointId === point._id ? [first._id, second._id] : [libraryOrder.id]
    const contacts = (await call(stopPath + '/orders', 200, { token: driverToken })).data.items
    assert.equal(contacts[0].customerId, customerRecord.id)
    assert.equal(contacts[0].customerName, 'Customer')
    assert.equal(contacts[0].customerPhone, '+16505550103')
    assert.equal(contacts[0].pickupCode, undefined)
    assert.equal((await call(stopPath + '/orders', 200, { token: admin })).data.items[0].customerPhone, undefined)
    await call(stopPath + '/orders', 404, { token: otherDriverToken })
    const details = await Promise.all(orders.map(orderId => call('/orders/' + orderId, 200, { token: customer })))
    const code = details[0].data.pickupCode
    assert.match(code, /^\d{6}$/)
    assert(details.every(detail => detail.data.pickupCode === code))
    const groupedPath = stopPath + '/orders?grouped=true&limit=1'
    const grouped = (await call(groupedPath, 200, { token: driverToken })).data
    assert.equal((await call(groupedPath + '&pickup=awaiting&search=customer', 200, { token: driverToken })).data.total, 1)
    assert.equal((await call(groupedPath + '&search=' + encodeURIComponent('#' + orders.at(-1).slice(-6).toUpperCase()), 200, { token: driverToken })).data.items[0].orders.length, orders.length)
    assert.equal((await call(groupedPath + '&search=missing', 200, { token: driverToken })).data.total, 0)
    assert.equal(grouped.total, 1)
    assert.deepEqual(grouped.items[0].orders.map(item => item.id).sort(), [...orders].sort())
    assert.equal(grouped.items[0].customerPhone, '+16505550103')
    assert.equal(grouped.items[0].pickupCode, undefined)
    assert(grouped.items[0].orders.every(item => item.pickupCode === undefined))
    if (orders.length === 2) {
      const legacyCode = code === '000000' ? '000001' : '000000'
      await Order.updateOne({ _id: orders[1] }, { pickupCode: legacyCode })
      assert.equal((await call(groupedPath, 200, { token: driverToken })).data.total, 2)
      await Order.updateOne({ _id: orders[1] }, { pickupCode: code })
    }
    const wrongCode = code === '000000' ? '000001' : '000000'
    const rejected = await post(stopPath + '/verify-pickup', 422, { orderId: orders[0], code: wrongCode }, driverToken)
    assert.equal(rejected.data.fields[0].path, 'code')
    const verified = await post(stopPath + '/verify-pickup', 200, { orderId: orders[0], code }, driverToken)
    assert.deepEqual(verified.data.orderIds.sort(), orders.sort())
    assert((await call(stopPath + '/orders', 200, { token: driverToken })).data.items.every(item => !item.customerPhone))
    assert((await call(groupedPath, 200, { token: driverToken })).data.items.every(item => !item.customerPhone))
    assert.equal((await call(groupedPath + '&pickup=awaiting', 200, { token: driverToken })).data.total, 0)
    const collected = (await call(groupedPath + '&pickup=collected&search=customer', 200, { token: driverToken })).data
    assert.equal(collected.total, orders.length)
    assert(collected.items.every(item => !item.customerPhone))
    await patch(stopPath, 200, { status: 'COMPLETED' }, driverToken)
  }
  const form = new FormData()
  form.append('amountPaise', '9000')
  form.append('description', 'Fuel')
  form.append('submissionKey', randomUUID())
  form.append('receipt', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'fuel.png')
  const expenseResponse = await fetch('http://127.0.0.1:' + server.address().port + '/api' + tripPath + '/expenses', {
    method: 'POST', body: form, headers: { authorization: 'Bearer ' + driverToken }
  })
  const expense = await expenseResponse.json()
  assert.equal(expenseResponse.status, 201, JSON.stringify(expense))
  await post(tripPath + '/settle', 409, {}, admin)
  await post(tripPath + '/expenses/' + expense._id + '/approve', 200, {}, admin)
  await post(tripPath + '/settle', 200, {}, admin)
  await post(tripPath + '/settle', 200, {}, admin)
  const tripAudit = (await call(`/admin/audit-logs?action=TRIP_SETTLED&targetId=${plan.trip._id}`, 200, { token: admin })).data
  assert.equal(tripAudit.total, 1)
  assert.equal(tripAudit.items[0].actorRole, 'ADMIN')
  await call('/admin/audit-logs', 403, { token: customer })
  const settlements = (await call('/settlements/my', 200, { token: customer })).data
  assert.equal(settlements.total, 1)
  const settlement = settlements.items[0]
  assert.equal(settlement.eligibleCustomers, 1)
  assert.equal(settlement.chargedSharePaise, 6000)
  assert.equal(settlement.walletCreditPaise, 6000)
  assert.equal(settlement.platformAbsorbedPaise, 3000)
  assert.equal(settlement.savingsPaise, 2000)
  assert.equal((await call('/wallet', 200, { token: customer })).data.balancePaise, 6000)
  const dispute = (await post('/disputes', 201, { settlementId: settlement._id, message: 'Please review the fuel receipt.' }, customer)).data
  const disputePath = '/admin/disputes/' + dispute._id
  await call(disputePath, 403, { token: customer })
  await patch(disputePath, 200, { status: 'IN_REVIEW' }, admin)
  assert.equal((await call('/admin/disputes?stage=open', 200, { token: admin })).data.items[0]._id, dispute._id)
  await patch('/admin/disputes/' + dispute._id, 200, { status: 'RESOLVED', resolution: 'Receipt reviewed.' }, admin)
  assert.equal((await call('/admin/disputes?stage=open', 200, { token: admin })).data.total, 0)
  const updatedSettlement = (await call('/settlements/my', 200, { token: customer })).data.items[0]
  assert.equal(updatedSettlement.dispute.status, 'RESOLVED')
  assert.equal(updatedSettlement.dispute.resolution, 'Receipt reviewed.')
  assert.equal(updatedSettlement.dispute.handledBy, undefined)
  const alerts = (await call('/notifications?unread=true', 200, { token: customer })).data.items
  assert(alerts.some(item => item.type === 'DISPUTE_RESOLVED'))
  const beforeRead = (await call('/notifications?unread=true', 200, { token: customer })).data.total
  assert.equal((await post('/notifications/read-all', 200, undefined, customer)).data.updated, beforeRead)
  assert.equal((await call('/notifications?unread=true', 200, { token: customer })).data.total, 0)
  assert((await call('/notifications?unread=true', 200, { token: driverToken })).data.total > 0)

  await patch('/admin/pickup-points/' + blockedPoint._id + '/accessibility', 200, { status: 'ACCESSIBLE' }, admin)
  const retryTrip = (await post('/trips/plan', 201, {
    warehouseId: warehouse._id, anchorPickupPointId: blockedPoint._id, driverId: driver.id,
    plannedAt: new Date(Date.now() + 3600_000).toISOString()
  }, admin)).data.trip
  const retryPath = '/trips/' + retryTrip._id
  await post(retryPath + '/confirm', 200, {}, admin)
  await post(retryPath + '/dispatch', 200, {}, admin)
  const retryStopPath = retryPath + '/stops/' + retryTrip.stops[0]._id
  await patch(retryStopPath, 200, { status: 'ARRIVED' }, driverToken)
  await Trip.updateOne({ _id: retryTrip._id }, { 'stops.0.arrivedAt': new Date(Date.now() - 16 * 60_000) })
  await patch(retryStopPath, 200, { status: 'COMPLETED' }, driverToken)
  const noShow = await Order.findById(blockedOrder.id)
  assert.equal(noShow.fulfilmentStatus, 'NO_SHOW')
  assert.equal(noShow.deliveryFeePaise, 6000)
  assert.equal(noShow.returnStockPending, true)
  const returns = (await call('/admin/exceptions?kind=returns', 200, { token: admin })).data.items
  assert.equal(returns[0]._id, noShow.id)
  assert.equal(returns[0].address, undefined)
  assert.equal((await GatewayRefund.findOne({ orderId: noShow.id })).amountPaise, 5000)
  const beforeReturn = (await Inventory.findById(stock._id)).available
  await post('/orders/' + noShow.id + '/receive-return', 200, {}, managerToken)
  await post('/orders/' + noShow.id + '/receive-return', 200, {}, managerToken)
  assert.equal((await Inventory.findById(stock._id)).available, beforeReturn + 1)
  assert.equal((await call('/admin/exceptions?kind=returns', 200, { token: admin })).data.total, 0)

  const cancellable = await placeAt('302026')
  const cancelPath = '/orders/' + cancellable.id + '/cancel'
  await Batch.collection.updateOne({ _id: cancellable.batchId }, { $set: { createdAt: new Date(0) } })
  assert.equal((await call('/orders/' + cancellable.id, 200, { token: customer })).data.cancellation.mayKeepDeliveryFee, false)
  const stockBeforeCancel = (await Inventory.findById(stock._id)).available
  const cancelled = (await post(cancelPath, 200, undefined, customer)).data
  assert.equal(cancelled.fulfilmentStatus, 'CANCELLED')
  assert.equal(cancelled.refundStatus, 'FULL')
  await post(cancelPath, 200, undefined, customer)
  assert.equal((await Inventory.findById(stock._id)).available, stockBeforeCancel + 1)

  await Wallet.updateOne({ _id: customerRecord.id }, { balancePaise: 16000 }, { upsert: true })
  const optOutCart = { ...cart, checkoutKey: randomUUID(), useWallet: false }
  const optOut = (await post('/orders', 201, optOutCart, customer)).data
  assert.equal(optOut.walletPaise, 0)
  assert.equal(optOut.gatewayPaise, 11000)
  await post('/orders', 409, { ...optOutCart, useWallet: true }, customer)
  await Order.updateOne({ _id: optOut._id }, { expiresAt: new Date(0) })
  await expireOrder(optOut._id)
  assert.equal((await call('/wallet', 200, { token: customer })).data.balancePaise, 16000)
  const optIn = (await post('/orders', 201, { ...cart, checkoutKey: randomUUID(), useWallet: true }, customer)).data
  assert.equal(optIn.walletPaise, 11000)
  assert.equal(optIn.gatewayPaise, 0)
  await post('/payments/create', 200, { orderId: optIn._id }, customer)
  assert.equal((await call('/wallet', 200, { token: customer })).data.balancePaise, 5000)

  await patch('/admin/staff/' + manager.id, 200, { active: false }, admin)
  await call('/inventory', 401, { token: managerToken })
  const refreshed = await call('/auth/refresh', 200, { method: 'POST', cookie: customerSession.cookie })
  await call('/auth/refresh', 401, { method: 'POST', cookie: customerSession.cookie })
  const newPassword = 'another-fixture-password'
  await post('/auth/password', 204, { currentPassword: password, newPassword }, refreshed.data.accessToken)
  await call('/users/me', 401, { token: refreshed.data.accessToken })
  await call('/auth/refresh', 401, { method: 'POST', cookie: refreshed.cookie })
  await post('/auth/login', 401, { phone: '+16505550103', password })
  const changed = await post('/auth/login', 200, { phone: '+16505550103', password: newPassword })
  await call('/auth/logout', 204, { method: 'POST', cookie: changed.cookie })
  await call('/users/me', 401, { token: changed.data.accessToken })
})

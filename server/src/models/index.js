import mongoose from 'mongoose'

const { Schema, model } = mongoose
const objectId = Schema.Types.ObjectId
const timestamps = { timestamps: true }
export const roles = ['CUSTOMER', 'ADMIN', 'WAREHOUSE_MANAGER', 'DELIVERY']

const address = new Schema({
  line: { type: String, required: true },
  area: { type: String, required: true },
  city: { type: String, required: true },
  pincode: { type: String, required: true, match: /^\d{6}$/ }
}, { _id: false })

const userSchema = new Schema({
  phone: { type: String, required: true, match: /^\+[1-9]\d{7,14}$/ },
  name: String,
  passwordHash: { type: String, select: false },
  role: { type: String, enum: roles, required: true },
  active: { type: Boolean, default: true },
  sessionVersion: { type: Number, default: 0 },
  warehouseId: { type: objectId, ref: 'Warehouse' },
  pickupPointId: { type: objectId, ref: 'PickupPoint' },
  address
}, timestamps)
userSchema.index({ phone: 1 }, {
  name: 'unique_user_phone',
  unique: true,
  partialFilterExpression: { phone: { $type: 'string' } }
})
export const User = model('User', userSchema)

export const Warehouse = model('Warehouse', new Schema({
  name: { type: String, required: true },
  address: { type: String, required: true },
  active: { type: Boolean, default: true }
}, timestamps))

const pickupPoint = new Schema({
  name: { type: String, required: true },
  address: { type: String, required: true },
  warehouseId: { type: objectId, ref: 'Warehouse', required: true },
  pincodes: [{ type: String, match: /^\d{6}$/ }],
  active: { type: Boolean, default: true },
  location: {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: { type: [Number], required: true }
  },
  thresholdConfig: {
    metric: { type: String, enum: ['CUSTOMERS', 'ORDERS', 'VALUE_PAISE'], required: true },
    value: { type: Number, min: 1, required: true }
  },
  feeCapPaise: { type: Number, min: 0, required: true },
  baselineFeePaise: { type: Number, min: 0, required: true },
  maxWaitHours: { type: Number, min: 1, default: 72 },
  checkoutRevision: { type: Number, default: 0, select: false },
  accessibility: {
    status: { type: String, enum: ['ACCESSIBLE', 'INACCESSIBLE', 'PENDING_VERIFICATION'], default: 'PENDING_VERIFICATION' },
    checkedAt: Date,
    checkedBy: { type: objectId, ref: 'User' }
  }
}, timestamps)
pickupPoint.index({ pincodes: 1 }, { unique: true, partialFilterExpression: { active: true } })
pickupPoint.index({ location: '2dsphere' })
export const PickupPoint = model('PickupPoint', pickupPoint)

export const Session = model('Session', new Schema({
  userId: { type: objectId, required: true, ref: 'User' },
  digest: { type: String, required: true, unique: true },
  version: { type: Number, required: true },
  expiresAt: { type: Date, required: true }
}, timestamps))
Session.schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const SmsState = model('SmsState', new Schema({
  _id: String,
  revision: { type: String, required: true },
  snapshot: { type: String, required: true },
  expiresAt: { type: Date, required: true }
}))
SmsState.schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const Audit = model('Audit', new Schema({
  actorId: { type: objectId, required: true, ref: 'User' },
  action: { type: String, required: true },
  targetId: { type: objectId, required: true },
  reason: String
}, timestamps))

export const Category = model('Category', new Schema({
  name: { type: String, required: true },
  slug: { type: String, unique: true, required: true },
  active: { type: Boolean, default: true }
}, timestamps))

export const Product = model('Product', new Schema({
  name: { type: String, required: true },
  sku: { type: String, unique: true, required: true },
  categoryId: { type: objectId, ref: 'Category', required: true },
  description: { type: String, default: '' },
  imageUrl: String,
  pricePaise: { type: Number, required: true, min: 1 },
  active: { type: Boolean, default: true }
}, timestamps))
Product.schema.index({ categoryId: 1, active: 1 })

export const Inventory = model('Inventory', new Schema({
  warehouseId: { type: objectId, ref: 'Warehouse', required: true },
  productId: { type: objectId, ref: 'Product', required: true },
  available: { type: Number, default: 0, min: 0 },
  reserved: { type: Number, default: 0, min: 0 },
  unavailable: { type: Number, default: 0, min: 0 }
}, { ...timestamps, optimisticConcurrency: true }))
Inventory.schema.index({ warehouseId: 1, productId: 1 }, { unique: true })

export const InventoryAdjustment = model('InventoryAdjustment', new Schema({
  inventoryId: { type: objectId, ref: 'Inventory', required: true },
  actorId: { type: objectId, ref: 'User', required: true },
  availableDelta: { type: Number, required: true },
  unavailableDelta: { type: Number, required: true },
  reason: { type: String, required: true }
}, timestamps))

export const Batch = model('Batch', new Schema({
  pickupPointId: { type: objectId, ref: 'PickupPoint', required: true },
  warehouseId: { type: objectId, ref: 'Warehouse', required: true },
  status: { type: String, enum: ['OPEN', 'LOCKED', 'PREPARING', 'READY_FOR_TRIP', 'ASSIGNED_TO_TRIP', 'DISPATCHED', 'COMPLETED'], default: 'OPEN' },
  thresholdConfig: { metric: String, value: Number },
  maxWaitHours: Number,
  orderCount: { type: Number, default: 0 },
  customerCount: { type: Number, default: 0 },
  totalPaise: { type: Number, default: 0 },
  lockReason: String,
  lockedAt: Date,
  isHeld: { type: Boolean, default: false },
  heldReason: String,
  heldSince: Date,
  heldAttempts: { type: Number, default: 0 },
  tripId: { type: objectId, ref: 'Trip' }
}, timestamps))
Batch.schema.index({ pickupPointId: 1 }, { unique: true, partialFilterExpression: { status: 'OPEN' } })
Batch.schema.index({ warehouseId: 1, status: 1 })

const orderItem = new Schema({
  productId: { type: objectId, ref: 'Product', required: true },
  inventoryId: { type: objectId, ref: 'Inventory', required: true },
  name: { type: String, required: true },
  pricePaise: { type: Number, required: true, min: 1 },
  quantity: { type: Number, required: true, min: 1 },
  packed: { type: Boolean, default: false },
  unavailableQuantity: { type: Number, default: 0, min: 0 }
}, { _id: false })

export const Order = model('Order', new Schema({
  customerId: { type: objectId, ref: 'User', required: true },
  pickupPointId: { type: objectId, ref: 'PickupPoint', required: true },
  warehouseId: { type: objectId, ref: 'Warehouse', required: true },
  batchId: { type: objectId, ref: 'Batch' },
  pickupPoint: { name: String, address: String },
  address,
  items: [orderItem],
  subtotalPaise: { type: Number, required: true },
  feeCapPaise: { type: Number, required: true },
  baselineFeePaise: { type: Number, required: true },
  deliveryFeePaise: { type: Number, required: true },
  useWallet: { type: Boolean, default: true },
  walletPaise: { type: Number, required: true },
  gatewayPaise: { type: Number, required: true },
  paymentStatus: { type: String, enum: ['PENDING', 'PAID', 'FAILED', 'EXPIRED'], default: 'PENDING' },
  fulfilmentStatus: { type: String, enum: ['CREATED', 'IN_OPEN_BATCH', 'PREPARING', 'READY_FOR_DISPATCH', 'DISPATCHED', 'AT_PICKUP_POINT', 'COLLECTED', 'DELIVERED', 'CANCELLED', 'NO_SHOW', 'RETURNED_TO_WAREHOUSE', 'EXCEPTION'], default: 'CREATED' },
  refundStatus: { type: String, enum: ['NONE', 'PARTIAL', 'FULL'], default: 'NONE' },
  expiresAt: { type: Date, required: true },
  paidAt: Date,
  checkoutKey: { type: String, required: true },
  gatewayOrderId: String,
  gatewayPaymentId: String,
  feeOriginId: { type: objectId, ref: 'Order' },
  originalWalletRefundedPaise: { type: Number, default: 0 },
  originalGatewayRefundedPaise: { type: Number, default: 0 },
  tripId: { type: objectId, ref: 'Trip' },
  pickupCode: { type: String, select: false },
  collectedAt: Date,
  returnStockPending: { type: Boolean, default: false },
  returnedAt: Date,
  isHeld: { type: Boolean, default: false },
  heldReason: String
}, timestamps))
Order.schema.index({ customerId: 1, checkoutKey: 1 }, { unique: true })
Order.schema.index({ customerId: 1 }, { unique: true, partialFilterExpression: { paymentStatus: 'PENDING' } })
Order.schema.index({ gatewayOrderId: 1 }, { unique: true, sparse: true })
Order.schema.index({ gatewayPaymentId: 1 }, { unique: true, sparse: true })
Order.schema.index({ batchId: 1, customerId: 1 })
Order.schema.index({ paymentStatus: 1, expiresAt: 1 })

export const Wallet = model('Wallet', new Schema({
  _id: { type: objectId, ref: 'User' },
  balancePaise: { type: Number, min: 0, default: 0 }
}, timestamps))

export const Ledger = model('Ledger', new Schema({
  customerId: { type: objectId, ref: 'User', required: true },
  orderId: { type: objectId, ref: 'Order' },
  key: { type: String, required: true, unique: true },
  type: { type: String, required: true },
  amountPaise: { type: Number, required: true }
}, timestamps))
Ledger.schema.index({ customerId: 1, createdAt: -1 })

export const GatewayRefund = model('GatewayRefund', new Schema({
  orderId: { type: objectId, ref: 'Order', required: true },
  paymentId: { type: String, required: true },
  key: { type: String, required: true, unique: true },
  amountPaise: { type: Number, min: 1, required: true },
  state: { type: String, enum: ['PENDING', 'SUBMITTED'], default: 'PENDING' },
  providerRefundId: String
}, timestamps))

export const Notification = model('Notification', new Schema({
  userId: { type: objectId, ref: 'User', required: true },
  key: { type: String, required: true },
  type: { type: String, required: true },
  batchId: { type: objectId, ref: 'Batch' },
  tripId: { type: objectId, ref: 'Trip' },
  readAt: Date
}, timestamps))
Notification.schema.index({ userId: 1, key: 1 }, { unique: true })

const tripStop = new Schema({
  pickupPointId: { type: objectId, ref: 'PickupPoint', required: true },
  batchIds: [{ type: objectId, ref: 'Batch' }],
  name: String,
  plannedAt: Date,
  arrivedAt: Date,
  completedAt: Date,
  status: { type: String, enum: ['PLANNED', 'ARRIVED', 'WAITING', 'COMPLETED', 'SKIPPED', 'EXCEPTION'], default: 'PLANNED' }
})

export const Trip = model('Trip', new Schema({
  warehouseId: { type: objectId, ref: 'Warehouse', required: true },
  driverId: { type: objectId, ref: 'User', required: true },
  status: { type: String, enum: ['PLANNING', 'CONFIRMED', 'DISPATCHED', 'IN_PROGRESS', 'COMPLETED'], default: 'PLANNING' },
  stops: [tripStop],
  dispatchedAt: Date,
  completedAt: Date,
  settledAt: Date,
  approvedExpensePaise: Number,
  eligibleCustomers: Number,
  platformAbsorbedPaise: Number,
  expenseRevision: { type: Number, default: 0, select: false }
}, { ...timestamps, optimisticConcurrency: true }))
Trip.schema.index({ driverId: 1, status: 1 })

export const Settings = model('Settings', new Schema({
  _id: String,
  radiusKm: { type: Number, default: 5 },
  maxOrders: { type: Number, default: 40 },
  maxStops: { type: Number, default: 5 },
  accessibilityMinutes: { type: Number, default: 120 },
  pickupMinutes: { type: Number, default: 15 },
  holdHours: { type: Number, default: 72 },
  holdAttempts: { type: Number, default: 2 }
}))

export const Expense = model('Expense', new Schema({
  tripId: { type: objectId, ref: 'Trip', required: true },
  submittedBy: { type: objectId, ref: 'User', required: true },
  amountPaise: { type: Number, required: true, min: 1 },
  description: { type: String, required: true },
  receiptId: { type: String, required: true, unique: true },
  receiptFormat: { type: String, enum: ['jpg', 'png'], required: true },
  status: { type: String, enum: ['PENDING', 'APPROVED', 'REJECTED'], default: 'PENDING' },
  reviewedBy: { type: objectId, ref: 'User' },
  reviewedAt: Date
}, timestamps))
Expense.schema.index({ tripId: 1 })

export const Settlement = model('Settlement', new Schema({
  tripId: { type: objectId, ref: 'Trip', required: true },
  customerId: { type: objectId, ref: 'User', required: true },
  orderIds: [{ type: objectId, ref: 'Order' }],
  eligibleCustomers: Number,
  approvedExpensePaise: Number,
  actualSharePaise: Number,
  chargedSharePaise: Number,
  paidFeePaise: Number,
  walletCreditPaise: Number,
  platformAbsorbedPaise: Number,
  savingsPaise: Number
}, timestamps))
Settlement.schema.index({ tripId: 1, customerId: 1 }, { unique: true })
Settlement.schema.index({ customerId: 1, createdAt: -1 })

export const Dispute = model('Dispute', new Schema({
  settlementId: { type: objectId, ref: 'Settlement', required: true },
  customerId: { type: objectId, ref: 'User', required: true },
  message: { type: String, required: true },
  status: { type: String, enum: ['OPEN', 'IN_REVIEW', 'RESOLVED', 'REJECTED'], default: 'OPEN' },
  resolution: String,
  handledBy: { type: objectId, ref: 'User' }
}, timestamps))
Dispute.schema.index({ settlementId: 1, customerId: 1 }, { unique: true })

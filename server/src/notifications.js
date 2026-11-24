import { Notification, User } from './models.js'

export async function notify(userId, key, type, { session, batchId, tripId } = {}) {
  const now = new Date()
  await Notification.updateOne({ userId, key }, {
    $setOnInsert: { userId, key, type, batchId, tripId, createdAt: now, updatedAt: now }
  }, { upsert: true, session, timestamps: false })
}

export async function notifyBatchLocked(batch, session) {
  const staff = await User.find({
    active: true,
    $or: [{ role: 'ADMIN' }, { role: 'WAREHOUSE_MANAGER', warehouseId: batch.warehouseId }]
  }).select('_id').session(session)
  for (const user of staff) {
    await notify(user.id, batch.id + '-locked', 'BATCH_LOCKED', { session, batchId: batch.id })
  }
}

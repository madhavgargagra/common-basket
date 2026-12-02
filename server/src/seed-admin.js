import mongoose from 'mongoose'
import { hashPassword } from './services/auth.js'
import { loadConfig } from './config.js'
import { connectDatabase } from './database.js'
import { name, password, phone } from './http.js'
import { User } from './models/index.js'

try {
  const config = loadConfig()
  const phoneNumber = phone.parse(process.env.ADMIN_PHONE)
  const adminName = name.parse(process.env.ADMIN_NAME ?? 'Central Admin')
  const adminPassword = password.parse(process.env.ADMIN_PASSWORD)
  await connectDatabase(config.MONGODB_URI)
  const existing = await User.findOne({ phone: phoneNumber }).select('+passwordHash')
  if (existing && (existing.role !== 'ADMIN' || !existing.active)) {
    throw new Error('Use a phone number that is not already assigned to another or inactive account.')
  }
  if (!existing && await User.exists({ role: 'ADMIN' })) throw new Error('An admin already exists. Register additional staff from the admin API.')
  if (!existing) {
    await User.create({ phone: phoneNumber, name: adminName, role: 'ADMIN', passwordHash: await hashPassword(adminPassword) })
  } else if (!existing.passwordHash) {
    await User.updateOne({ _id: existing.id, passwordHash: { $exists: false }, active: true, role: 'ADMIN' }, {
      $set: { passwordHash: await hashPassword(adminPassword) }, $inc: { sessionVersion: 1 }
    })
  }
  console.info('Admin account is ready.')
} catch (error) {
  console.error('Admin setup failed.', error.name === 'ZodError' ? 'Check ADMIN_PHONE, ADMIN_NAME and ADMIN_PASSWORD.' :
    error.name === 'Error' ? error.message : error.name)
  process.exitCode = 1
} finally {
  await mongoose.disconnect()
}

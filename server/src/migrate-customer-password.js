import mongoose from 'mongoose'
import { hashPassword } from './services/auth.js'
import { loadConfig } from './config.js'
import { connectDatabase } from './database.js'
import { password, phone } from './http.js'
import { User } from './models/index.js'

try {
  const number = phone.parse(process.env.LEGACY_CUSTOMER_PHONE)
  const secret = password.parse(process.env.LEGACY_CUSTOMER_PASSWORD)
  await connectDatabase(loadConfig().MONGODB_URI)
  const result = await User.updateOne(
    { phone: number, role: 'CUSTOMER', active: true, passwordHash: { $exists: false } },
    { $set: { passwordHash: await hashPassword(secret) }, $inc: { sessionVersion: 1 } }
  )
  if (result.modifiedCount !== 1) {
    console.error('No active customer without a password matched that phone number.')
    process.exitCode = 1
  } else {
    console.info('Customer password set.')
  }
} catch (error) {
  console.error('Customer migration failed.', error.name === 'ZodError' ?
    'Check LEGACY_CUSTOMER_PHONE and LEGACY_CUSTOMER_PASSWORD.' : error.name)
  process.exitCode = 1
} finally {
  await mongoose.disconnect()
}

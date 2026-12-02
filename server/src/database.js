import mongoose from 'mongoose'
import './models/index.js'

export async function connectDatabase(uri) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 })
  await Promise.all(Object.values(mongoose.models).map(model => model.init()))
}

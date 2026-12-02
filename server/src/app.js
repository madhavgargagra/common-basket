import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import mongoose from 'mongoose'
import { authRoutes } from './routes/auth.js'
import { catalogueRoutes } from './routes/catalogue.js'
import { errorHandler } from './http.js'
import { fulfilmentRoutes } from './routes/fulfilment.js'
import { networkRoutes } from './routes/network.js'
import { orderRoutes } from './routes/orders.js'
import { paymentWebhook } from './controllers/orders.js'
import { settlementRoutes } from './routes/settlement.js'

export function createApp(config, { events = { batch: async () => {} }, gateway, receiptStore, smsState } = {}) {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', config.TRUST_PROXY_HOPS)
  app.use(helmet())
  app.use(cors({ origin: config.CLIENT_ORIGIN, credentials: true }))
  app.post('/api/payments/webhook', express.raw({ type: 'application/json', limit: '128kb' }), paymentWebhook(config, events))
  app.use(express.json({ limit: '64kb' }))
  app.use(cookieParser())
  app.get('/api/health', (_req, res) => {
    const ready = mongoose.connection.readyState === 1
    res.status(ready ? 200 : 503).json({ ready })
  })
  app.use('/api/auth', authRoutes(config, smsState))
  app.use('/api', catalogueRoutes(config))
  app.use('/api', orderRoutes(config, events, gateway))
  app.use('/api', fulfilmentRoutes(config))
  app.use('/api', settlementRoutes(config, receiptStore))
  app.use('/api', networkRoutes(config))
  app.use((_req, res) => res.status(404).json({ error: 'Endpoint not found.' }))
  app.use(errorHandler)
  return app
}

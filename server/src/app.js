import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import mongoose from 'mongoose'
import { authRoutes } from './auth.js'
import { catalogueRoutes } from './catalogue.js'
import { errorHandler } from './http.js'
import { fulfilmentRoutes } from './fulfilment.js'
import { networkRoutes } from './network.js'
import { orderRoutes, paymentWebhook } from './orders.js'
import { settlementRoutes } from './settlement.js'

export function createApp(config, { events = { batch: async () => {} }, gateway, receiptStore, smsState } = {}) {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', config.TRUST_PROXY_HOPS)
  app.use(helmet())
  app.use(cors({ origin: config.CLIENT_ORIGIN, credentials: true }))
  app.post('/api/payments/webhook', ...paymentWebhook(config, events))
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

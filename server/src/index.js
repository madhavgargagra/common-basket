import mongoose from 'mongoose'
import { createServer } from 'node:http'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { connectDatabase } from './database.js'
import { startJobs } from './jobs.js'
import { realtime } from './realtime.js'
import { createSmsState } from './services/sms-state.js'

let smsState
try {
  const config = loadConfig()
  await connectDatabase(config.MONGODB_URI)
  const host = config.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'
  const events = realtime(config)
  smsState = createSmsState(config)
  const server = createServer(createApp(config, { events, smsState }))
  events.attach(server)
  const stopJobs = startJobs(config)
  events.startStreams()
  async function shutdown() {
    smsState?.close()
    await Promise.all([events.close(), stopJobs?.()])
    await mongoose.disconnect()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  server.listen(config.PORT, host, () => console.info('API listening on port %s', config.PORT))
} catch (error) {
  smsState?.close()
  console.error(JSON.stringify({ event: 'startup_failed', type: error.name }))
  if (error.name === 'ZodError') console.error('Check configuration keys:', error.issues.map(issue => issue.path.join('.')).join(', '))
  await mongoose.disconnect()
  process.exitCode = 1
}

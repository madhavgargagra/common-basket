import { createHash } from 'node:crypto'
import Redis from 'ioredis'
import { HttpError } from '../http.js'

export const newSmsState = () => ({ lastPoll: 0, recipients: {} })

export function createSmsState(config) {
  if (!config.SMS_PUBLIC_PILOT) return

  const redis = new Redis(config.REDIS_URL, {
    lazyConnect: true, connectTimeout: 3000, commandTimeout: 3000, maxRetriesPerRequest: 1
  })
  redis.on('error', error => console.warn(JSON.stringify({ event: 'sms_redis_error', type: error.name })))
  const key = 'common-basket:sms:' + createHash('sha256').update(config.SMS_GATEWAY_TOKEN).digest('hex')
  // Compare the whole snapshot so simultaneous requests cannot claim or consume the same code.
  redis.defineCommand('updateSmsState', { numberOfKeys: 1, lua: `
    local current = redis.call('GET', KEYS[1])
    if (current or '') ~= ARGV[1] then return 0 end
    redis.call('SET', KEYS[1], ARGV[2], 'EX', 3600)
    return 1
  ` })

  return {
    async update(mutate) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const raw = await redis.get(key).catch(unavailable)
        const state = raw ? JSON.parse(raw) : newSmsState()
        const result = mutate(state)
        const next = JSON.stringify(state)
        if (next === raw || await redis.updateSmsState(key, raw ?? '', next).catch(unavailable)) return result
      }
      return unavailable()
    },
    close() { redis.disconnect() }
  }
}

function unavailable() {
  throw new HttpError(503, 'SMS sign-in is temporarily unavailable. Sign in with your password.')
}

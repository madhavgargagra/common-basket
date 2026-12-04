import { createHash, randomUUID } from 'node:crypto'
import { HttpError } from '../http.js'
import { SmsState } from '../models/index.js'

export const newSmsState = () => ({ lastPoll: 0, recipients: {} })

export function createSmsState(config) {
  if (!config.SMS_PUBLIC_PILOT) return

  const key = createHash('sha256').update(config.SMS_GATEWAY_TOKEN).digest('hex')
  return {
    async update(mutate) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const current = await SmsState.findById(key).lean().catch(unavailable)
        const before = current?.expiresAt > new Date() ? current.snapshot : JSON.stringify(newSmsState())
        const state = JSON.parse(before)
        const result = mutate(state)
        const snapshot = JSON.stringify(state)
        if (snapshot === before) return result

        // Match the revision so concurrent requests cannot claim or consume the same code.
        const next = { snapshot, revision: randomUUID(), expiresAt: new Date(Date.now() + 3600_000) }
        if (current) {
          const write = await SmsState.updateOne({ _id: key, revision: current.revision }, { $set: next }).catch(unavailable)
          if (write.matchedCount) return result
        } else {
          try {
            await SmsState.create({ _id: key, ...next })
            return result
          } catch (error) {
            if (error.code !== 11000) unavailable(error)
          }
        }
      }
      return unavailable()
    }
  }
}

function unavailable(error) {
  if (error) console.warn(JSON.stringify({ event: 'sms_state_error', type: error.name }))
  throw new HttpError(503, 'SMS sign-in is temporarily unavailable. Sign in with your password.')
}

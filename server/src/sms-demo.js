import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { HttpError, phone } from './http.js'
import { User } from './models.js'
import { newSmsState } from './sms-state.js'

const codeLifetime = 5 * 60_000
const allowedAccount = { role: 'CUSTOMER', active: true, passwordHash: { $type: 'string' } }
const requestBody = z.strictObject({ phone })
const verifyBody = z.strictObject({ challengeId: z.uuid(), code: z.string().regex(/^\d{6}$/) })
const resultBody = z.strictObject({ status: z.enum(['sent', 'failed']) })

export function mountSmsDemo(router, config, createSession, limiter, sharedState) {
  if (config.SMS_PUBLIC_PILOT && !sharedState) throw new Error('Hosted SMS requires shared state.')

  const token = Buffer.from(config.SMS_GATEWAY_TOKEN, 'hex')
  const sign = (purpose, value) => createHmac('sha256', config.JWT_SECRET).update(purpose + ':' + value).digest()
  const codeFor = id => String(Number(sign('sms-code', id).readBigUInt64BE() % 1_000_000n)).padStart(6, '0')
  const recipientKey = number => sign('sms-recipient', number).toString('hex')
  const allowed = new Map(config.SMS_OTP_TEST_NUMBERS.map(number => [recipientKey(number), number]))
  const localState = newSmsState()
  const update = sharedState ? mutate => sharedState.update(mutate) : async mutate => mutate(localState)
  const offline = () => new HttpError(503, 'The sender phone is offline. Open the gateway app or sign in with your password.')

  function findJob(state, id) {
    for (const [key, recipient] of Object.entries(state.recipients)) {
      if (allowed.has(key) && recipient.job?.id === id && recipient.job.expiresAt > Date.now()) return [key, recipient]
    }
    return []
  }

  router.use(['/sms', '/sms-gateway'], (_req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  function gateway(req, res, next) {
    const credential = req.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)
    if (!credential || !timingSafeEqual(token, Buffer.from(credential[1], 'hex'))) {
      throw new HttpError(401, 'Gateway credentials are invalid.')
    }
    next()
  }

  router.post('/sms-gateway/claim', limiter(60_000, 90), gateway, async (_req, res) => {
    const claimed = await update(state => {
      const now = Date.now()
      state.lastPoll = now
      for (const [key, recipient] of Object.entries(state.recipients)) {
        if (!allowed.has(key) || now - recipient.requests.at(-1) >= 3600_000) delete state.recipients[key]
        else if (recipient.job?.expiresAt <= now) delete recipient.job
      }
      const queued = Object.entries(state.recipients).find(([, recipient]) => recipient.job?.status === 'queued')
      if (!queued) return
      const [key, { job }] = queued
      job.status = 'claimed'
      return { jobId: job.id, phone: allowed.get(key),
        message: 'Community Bulk Delivery sign-in code: ' + codeFor(job.id) + '. Expires 5 minutes after you request it. Do not share.' }
    })
    if (claimed) return res.json(claimed)
    res.sendStatus(204)
  })

  router.post('/sms-gateway/jobs/:id/result', limiter(60_000, 30), gateway, async (req, res) => {
    const id = z.uuid().parse(req.params.id)
    const { status } = resultBody.parse(req.body)
    await update(state => {
      const [, recipient] = findJob(state, id)
      if (recipient?.job.status === 'claimed') recipient.job.status = status
    })
    res.sendStatus(204)
  })

  router.post('/sms/request', limiter(60_000, 15), async (req, res) => {
    const { phone: number } = requestBody.parse(req.body)
    const key = recipientKey(number)
    const denied = () => new HttpError(403, 'SMS sign-in is limited to registered demo customers.')
    if (!allowed.has(key)) throw denied()
    const user = await User.findOne({ phone: number, ...allowedAccount }).select('sessionVersion')
    if (!user) throw denied()

    const challenge = await update(state => {
      const now = Date.now()
      if (now - state.lastPoll > 30_000) throw offline()
      const requests = (state.recipients[key]?.requests ?? []).filter(time => time > now - 3600_000)
      if (requests.length >= 5 || now - requests.at(-1) < 60_000) {
        throw new HttpError(429, 'Wait at least one minute between texts. Up to five can be requested per hour.')
      }
      const id = randomUUID()
      const expiresAt = now + codeLifetime
      state.recipients[key] = { requests: [...requests, now],
        job: { id, expiresAt, status: 'queued', attempts: 0, userId: user.id, version: user.sessionVersion } }
      return { challengeId: id, expiresAt: new Date(expiresAt) }
    })
    res.status(202).json(challenge)
  })

  router.post('/sms/verify', limiter(60_000, 30), async (req, res) => {
    const { challengeId, code } = verifyBody.parse(req.body)
    const invalid = () => new HttpError(401, 'Invalid or expired code. Request a new one or sign in with your password.')
    const verified = await update(state => {
      const [key, recipient] = findJob(state, challengeId)
      const job = recipient?.job
      if (!job || job.attempts >= 5 || !['claimed', 'sent'].includes(job.status)) return
      job.attempts++
      if (!timingSafeEqual(Buffer.from(code), Buffer.from(codeFor(challengeId)))) return
      delete recipient.job
      return { number: allowed.get(key), job }
    })
    if (!verified) throw invalid()
    const { number, job } = verified
    const user = await User.findOne({ _id: job.userId, phone: number, sessionVersion: job.version, ...allowedAccount })
    if (!user) throw invalid()
    await createSession(res, user)
  })
}

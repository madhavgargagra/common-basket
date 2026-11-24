import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { HttpError, phone } from './http.js'
import { User } from './models.js'

const codeLifetime = 5 * 60_000
const allowedAccount = { role: 'CUSTOMER', active: true, passwordHash: { $type: 'string' } }
const requestBody = z.strictObject({ phone })
const verifyBody = z.strictObject({ challengeId: z.uuid(), code: z.string().regex(/^\d{6}$/) })
const resultBody = z.strictObject({ status: z.enum(['sent', 'failed']) })

export function mountSmsDemo(router, config, createSession, limiter) {
  const allowed = new Set(config.SMS_OTP_TEST_NUMBERS)
  const token = Buffer.from(config.SMS_GATEWAY_TOKEN, 'hex')
  const hashKey = randomBytes(32)
  const digest = (challengeId, code) => createHmac('sha256', hashKey).update(challengeId + ':' + code).digest()
  // shortcut: one Express process holds short-lived demo jobs, use a shared queue if adding instances.
  const challenges = new Map()
  const recentRequests = new Map()
  let lastPoll = -Infinity

  function gateway(req, res, next) {
    const credential = req.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)
    if (!credential || !timingSafeEqual(token, Buffer.from(credential[1], 'hex'))) {
      throw new HttpError(401, 'Gateway credentials are invalid.')
    }
    res.set('Cache-Control', 'no-store')
    next()
  }

  router.post('/sms-gateway/claim', limiter(60_000, 90), gateway, (_req, res) => {
    const now = Date.now()
    lastPoll = now
    for (const [number, job] of challenges) {
      if (job.expiresAt <= now) {
        challenges.delete(number)
        continue
      }
      if (job.status !== 'queued') continue
      job.status = 'claimed'
      const message = 'Community Bulk Delivery sign-in code: ' + job.code + '. Expires in 5 minutes. Do not share.'
      delete job.code
      return res.json({ jobId: job.id, phone: number, message })
    }
    res.sendStatus(204)
  })

  router.post('/sms-gateway/jobs/:id/result', limiter(60_000, 30), gateway, (req, res) => {
    const id = z.uuid().parse(req.params.id)
    const { status } = resultBody.parse(req.body)
    const job = [...challenges.values()].find(job => job.id === id && job.expiresAt > Date.now())
    if (job?.status === 'claimed') job.status = status
    res.sendStatus(204)
  })

  router.post('/sms/request', limiter(60_000, 15), async (req, res) => {
    const { phone: number } = requestBody.parse(req.body)
    if (!allowed.has(number)) throw new HttpError(403, 'SMS sign-in is limited to registered demo customers.')
    if (Date.now() - lastPoll > 20_000) throw new HttpError(503, 'The sender phone is offline. Open the gateway app or sign in with your password.')
    const user = await User.findOne({ phone: number, ...allowedAccount })
    if (!user) throw new HttpError(403, 'SMS sign-in is limited to registered demo customers.')

    const now = Date.now()
    const requests = (recentRequests.get(number) ?? []).filter(time => time > now - 3600_000)
    if (requests.length >= 5 || now - requests.at(-1) < 60_000) {
      throw new HttpError(429, 'Wait at least one minute between texts. Up to five can be requested per hour.')
    }
    recentRequests.set(number, [...requests, now])
    const id = randomUUID()
    const code = String(randomInt(1_000_000)).padStart(6, '0')
    const expiresAt = now + codeLifetime
    challenges.set(number, { id, code, expiresAt, digest: digest(id, code), status: 'queued',
      attempts: 0, userId: user.id, version: user.sessionVersion })
    res.status(202).json({ challengeId: id, expiresAt: new Date(expiresAt) })
  })

  router.post('/sms/verify', limiter(60_000, 30), async (req, res) => {
    const { challengeId, code } = verifyBody.parse(req.body)
    const entry = [...challenges.entries()].find(([, job]) => job.id === challengeId)
    const invalid = () => new HttpError(401, 'Invalid or expired code. Request a new one or sign in with your password.')
    if (!entry) throw invalid()
    const [number, job] = entry
    if (job.expiresAt <= Date.now() || job.attempts >= 5 || !['claimed', 'sent'].includes(job.status)) throw invalid()
    job.attempts++
    if (!timingSafeEqual(job.digest, digest(challengeId, code))) throw invalid()
    challenges.delete(number)
    const user = await User.findOne({ _id: job.userId, phone: number, sessionVersion: job.version, ...allowedAccount })
    if (!user) throw invalid()
    await createSession(res, user)
  })
}

import { createHash, randomBytes } from 'node:crypto'
import { compare, hash } from 'bcryptjs'
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import { HttpError, id, password, phone } from './http.js'
import { Session, User } from './models.js'
import { mountSmsDemo } from './sms-demo.js'

const refreshLifetime = 7 * 86400_000
const refreshCookie = 'bulk_refresh'
const credentials = z.strictObject({ phone, password })
const digestToken = token => createHash('sha256').update(token).digest('hex')
const dummyHash = await hash(randomBytes(32).toString('hex'), 12)
export const hashPassword = value => hash(value, 12)

export function publicUser(user) {
  return {
    id: user.id,
    phone: user.phone,
    name: user.name,
    role: user.role,
    active: user.active,
    warehouseId: user.warehouseId,
    pickupPointId: user.pickupPointId,
    address: user.address
  }
}

export function limiter(windowMs, limit) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many requests. Try again later.' }
  })
}

function accessToken(config, user, session) {
  return jwt.sign({ sid: session.id, role: user.role }, config.JWT_SECRET, {
    algorithm: 'HS256',
    subject: user.id,
    audience: 'bulk-delivery',
    expiresIn: '15m'
  })
}

export async function authenticate(config, token) {
  let claims
  try {
    claims = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'], audience: 'bulk-delivery' })
    id.parse(claims.sub)
    id.parse(claims.sid)
  } catch {
    throw new HttpError(401, 'Sign in to continue.')
  }
  const [session, user] = await Promise.all([
    Session.findOne({ _id: claims.sid, userId: claims.sub, expiresAt: { $gt: new Date() } }),
    User.findOne({ _id: claims.sub, active: true, passwordHash: { $type: 'string' } })
  ])
  if (!user || !session || user.sessionVersion !== session.version) {
    throw new HttpError(401, 'Your session has ended. Sign in again.')
  }
  return user
}

export const requireAuth = config => async (req, _res, next) => {
  req.user = await authenticate(config, req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1])
  next()
}

export const allow = (...roles) => (req, _res, next) => {
  if (!roles.includes(req.user.role)) throw new HttpError(403, 'You do not have permission.')
  next()
}

export function authRoutes(config, smsState) {
  const router = Router()
  const loginLimit = limiter(15 * 60_000, 30)
  const cookie = { httpOnly: true, secure: config.NODE_ENV === 'production', sameSite: config.COOKIE_SAME_SITE, path: '/api/auth' }

  function respond(res, user, session, token) {
    res.cookie(refreshCookie, token, { ...cookie, maxAge: refreshLifetime })
    res.json({ accessToken: accessToken(config, user, session), user: publicUser(user) })
  }

  async function createSession(res, user) {
    const token = randomBytes(32).toString('base64url')
    const session = await Session.create({
      userId: user.id, version: user.sessionVersion, digest: digestToken(token),
      expiresAt: new Date(Date.now() + refreshLifetime)
    })
    respond(res, user, session, token)
  }

  router.get('/options', (_req, res) => res.json({ smsDemo: Boolean(config.SMS_GATEWAY_TOKEN) }))
  if (config.SMS_GATEWAY_TOKEN) mountSmsDemo(router, config, createSession, limiter, smsState)

  router.post('/register', limiter(15 * 60_000, 10), async (req, res) => {
    const { phone: phoneNumber, password: secret } = credentials.parse(req.body)
    const passwordHash = await hashPassword(secret)
    await User.create({ phone: phoneNumber, role: 'CUSTOMER', passwordHash })
    res.status(201).json({ message: 'Account created. Sign in with your password.' })
  })

  router.post('/login', loginLimit, async (req, res) => {
    const { phone: phoneNumber, password: secret } = credentials.parse(req.body)
    const user = await User.findOne({ phone: phoneNumber, active: true }).select('+passwordHash')
    const matches = await compare(secret, user?.passwordHash || dummyHash)
    if (!matches || !user?.passwordHash) throw new HttpError(401, 'Invalid phone number or password.')
    await createSession(res, user)
  })

  router.post('/refresh', limiter(60_000, 60), async (req, res) => {
    if (req.get('origin') !== config.CLIENT_ORIGIN) throw new HttpError(403, 'Invalid request origin.')
    const current = req.cookies[refreshCookie]
    if (typeof current !== 'string') throw new HttpError(401, 'Sign in to continue.')
    const filter = { digest: digestToken(current), expiresAt: { $gt: new Date() } }
    const previous = await Session.findOne(filter)
    const user = previous && await User.findOne({ _id: previous.userId, active: true, sessionVersion: previous.version, passwordHash: { $type: 'string' } })
    if (!user) throw new HttpError(401, 'Your session has ended. Sign in again.')
    const token = randomBytes(32).toString('base64url')
    const session = await Session.findOneAndUpdate(filter, {
      digest: digestToken(token), expiresAt: new Date(Date.now() + refreshLifetime)
    }, { returnDocument: 'after' })
    if (!session) throw new HttpError(401, 'Your session has ended. Sign in again.')
    respond(res, user, session, token)
  })

  router.post('/logout', async (req, res) => {
    if (req.get('origin') !== config.CLIENT_ORIGIN) throw new HttpError(403, 'Invalid request origin.')
    const token = req.cookies[refreshCookie]
    if (typeof token === 'string') await Session.deleteOne({ digest: digestToken(token) })
    res.clearCookie(refreshCookie, cookie).sendStatus(204)
  })

  router.post('/password', requireAuth(config), loginLimit, async (req, res) => {
    const { currentPassword, newPassword } = z.strictObject({ currentPassword: password, newPassword: password }).parse(req.body)
    const user = await User.findById(req.user.id).select('+passwordHash')
    if (!user?.passwordHash || !await compare(currentPassword, user.passwordHash)) {
      throw new HttpError(401, 'Current password is incorrect.')
    }
    const passwordHash = await hashPassword(newPassword)
    const result = await User.updateOne({ _id: user.id, active: true, sessionVersion: req.user.sessionVersion }, {
      $set: { passwordHash }, $inc: { sessionVersion: 1 }
    })
    if (result.modifiedCount !== 1) throw new HttpError(409, 'Account changed. Sign in again.')
    res.clearCookie(refreshCookie, cookie).sendStatus(204)
  })
  return router
}

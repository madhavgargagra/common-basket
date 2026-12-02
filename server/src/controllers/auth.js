import { randomBytes } from 'node:crypto'
import { compare, hash } from 'bcryptjs'
import { z } from 'zod'
import { HttpError, password, phone } from '../http.js'
import { Session, User } from '../models/index.js'
import { accessToken, digestToken, hashPassword, publicUser } from '../services/auth.js'

const refreshLifetime = 7 * 86400_000
const refreshCookie = 'bulk_refresh'
const credentials = z.strictObject({ phone, password })
const dummyHash = await hash(randomBytes(32).toString('hex'), 12)

export function createAuthController(config) {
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

  const getOptions = (_req, res) => res.json({ smsDemo: Boolean(config.SMS_GATEWAY_TOKEN) })

  const register = async (req, res) => {
    const { phone: phoneNumber, password: secret } = credentials.parse(req.body)
    const passwordHash = await hashPassword(secret)
    await User.create({ phone: phoneNumber, role: 'CUSTOMER', passwordHash })
    res.status(201).json({ message: 'Account created. Sign in with your password.' })
  }

  const login = async (req, res) => {
    const { phone: phoneNumber, password: secret } = credentials.parse(req.body)
    const user = await User.findOne({ phone: phoneNumber, active: true }).select('+passwordHash')
    const matches = await compare(secret, user?.passwordHash || dummyHash)
    if (!matches || !user?.passwordHash) throw new HttpError(401, 'Invalid phone number or password.')
    await createSession(res, user)
  }

  const refresh = async (req, res) => {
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
  }

  const logout = async (req, res) => {
    if (req.get('origin') !== config.CLIENT_ORIGIN) throw new HttpError(403, 'Invalid request origin.')
    const token = req.cookies[refreshCookie]
    if (typeof token === 'string') await Session.deleteOne({ digest: digestToken(token) })
    res.clearCookie(refreshCookie, cookie).sendStatus(204)
  }

  const changePassword = async (req, res) => {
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
  }

  return { getOptions, register, login, refresh, logout, changePassword, createSession }
}

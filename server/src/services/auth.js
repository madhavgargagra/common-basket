import { createHash } from 'node:crypto'
import { hash } from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { HttpError, id } from '../http.js'
import { Session, User } from '../models/index.js'

export const digestToken = token => createHash('sha256').update(token).digest('hex')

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

export function accessToken(config, user, session) {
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

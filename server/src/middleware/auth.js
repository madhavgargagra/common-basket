import { rateLimit } from 'express-rate-limit'
import { HttpError } from '../http.js'
import { authenticate } from '../services/auth.js'

export function limiter(windowMs, limit) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many requests. Try again later.' }
  })
}

export const requireAuth = config => async (req, _res, next) => {
  req.user = await authenticate(config, req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1])
  next()
}

export const allow = (...roles) => (req, _res, next) => {
  if (!roles.includes(req.user.role)) throw new HttpError(403, 'You do not have permission.')
  next()
}

import { ZodError, z } from 'zod'

export class HttpError extends Error {
  constructor(status, message, fields) {
    super(message)
    this.status = status
    this.fields = fields
  }
}

export const id = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid ID.')
export const name = z.string().trim().min(1).max(120)
export const pincode = z.string().regex(/^\d{6}$/, 'Enter a six-digit pincode.')
export const password = z.string().min(12, 'Use at least 12 characters.').max(72)
  .refine(value => Buffer.byteLength(value, 'utf8') <= 72, 'Password must fit within 72 UTF-8 bytes.')
export const phone = z.string().trim().transform(value => {
  const normalized = value.replace(/[\s()-]/g, '')
  return /^\d{10}$/.test(normalized) ? '+91' + normalized : normalized
}).pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, 'Enter a valid international phone number.'))

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error)
  if (error instanceof ZodError) {
    return res.status(400).json({
      error: 'Invalid input.',
      fields: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message }))
    })
  }
  if (error.code === 11000) return res.status(409).json({ error: 'That value is already in use.' })
  if (error.name === 'VersionError') return res.status(409).json({ error: 'The record changed. Reload and retry.' })
  if (error.name === 'MulterError') return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: 'Invalid receipt upload.' })
  if (error.name === 'ValidationError') return res.status(400).json({ error: 'Invalid data.' })
  if (error instanceof HttpError) return res.status(error.status).json({ error: error.message, fields: error.fields })
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON.' })
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large.' })
  console.error(JSON.stringify({ event: 'request_error', method: req.method, type: error.name }))
  return res.status(500).json({ error: 'An unexpected error occurred.' })
}

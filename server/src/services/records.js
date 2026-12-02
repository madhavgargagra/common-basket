import { z } from 'zod'
import { HttpError, id } from '../http.js'

export const pagination = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25)
})

export async function list(model, query, filter = {}, map = item => item) {
  const { page: current, limit } = pagination.parse(query)
  const [items, total] = await Promise.all([
    model.find(filter).sort({ _id: -1 }).skip((current - 1) * limit).limit(limit),
    model.countDocuments(filter)
  ])
  return { items: items.map(map), total, page: current, limit }
}

export function findRecord(model, rawId, filter = {}) {
  return model.findOne({ ...filter, _id: id.parse(rawId) }).orFail(() => new HttpError(404, 'Record not found.'))
}

export function mutation(schema, body) {
  const changes = schema.partial().parse(body)
  if (!Object.keys(changes).length) throw new HttpError(400, 'Provide at least one field to update.')
  return changes
}

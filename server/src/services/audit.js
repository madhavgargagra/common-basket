import { Audit } from '../models/index.js'

export async function audit(actorId, action, targetId, session) {
  await new Audit({ actorId, action, targetId }).save({ session })
}

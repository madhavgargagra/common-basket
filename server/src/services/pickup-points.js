import { HttpError } from '../http.js'
import { PickupPoint, Warehouse } from '../models/index.js'

export async function match(pincodeValue) {
  const point = await PickupPoint.findOne({ pincodes: pincodeValue, active: true })
  if (!point || !await Warehouse.exists({ _id: point.warehouseId, active: true })) return null
  return point
}

export async function customerWarehouse(user) {
  const point = user.address && await match(user.address.pincode)
  if (!point) throw new HttpError(422, 'Save an address in a served area first.')
  return point
}

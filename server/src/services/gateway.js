import { createHmac, timingSafeEqual } from 'node:crypto'
import { HttpError } from '../http.js'

export function verifyWebhook(secret, payload, signature) {
  if (!secret || !Buffer.isBuffer(payload) || !/^[a-f0-9]{64}$/i.test(signature ?? '')) return false
  const expected = createHmac('sha256', secret).update(payload).digest()
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'))
}

export function paymentGateway(config) {
  async function request(path, { body, headers } = {}) {
    if (!config.RAZORPAY_KEY_ID?.startsWith('rzp_test_') || !config.RAZORPAY_KEY_SECRET || !config.RAZORPAY_WEBHOOK_SECRET) {
      throw new HttpError(503, 'Razorpay test credentials are required.')
    }
    const authorization = Buffer.from(config.RAZORPAY_KEY_ID + ':' + config.RAZORPAY_KEY_SECRET).toString('base64')
    let response
    try {
      response = await fetch('https://api.razorpay.com/v1' + path, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: 'Basic ' + authorization, 'Content-Type': 'application/json', ...headers },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(12_000)
      })
      if (response.ok) return await response.json()
      await response.body?.cancel()
    } catch {
      throw new HttpError(503, 'The payment gateway is temporarily unavailable.')
    }
    throw new HttpError(502, 'The payment gateway rejected the request.')
  }

  return {
    async createOrder(order) {
      const receipt = order.id
      const findExisting = async () => {
        const { items } = await request('/orders?' + new URLSearchParams({ receipt }))
        return items.find(item => item.receipt === receipt)
      }
      const existing = await findExisting()
      if (existing) return existing
      try {
        return await request('/orders', { body: { amount: order.gatewayPaise, currency: 'INR', receipt } })
      } catch (error) {
        const recovered = await findExisting()
        if (recovered) return recovered
        throw error
      }
    },
    refund(refund) {
      return request('/payments/' + encodeURIComponent(refund.paymentId) + '/refund', {
        body: { amount: refund.amountPaise, receipt: refund.key },
        headers: { 'X-Refund-Idempotency': refund.key }
      })
    }
  }
}

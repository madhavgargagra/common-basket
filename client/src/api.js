export const apiOrigin = import.meta.env.VITE_API_URL?.replace(/\/$/, '') ?? ''

export async function request(path, { method = 'GET', body, token, signal, timeoutMs = 25_000 } = {}) {
  const controller = new AbortController()
  const cancel = () => controller.abort(signal.reason)
  if (signal?.aborted) cancel()
  else signal?.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(() => controller.abort(new DOMException('Request timed out.', 'TimeoutError')), timeoutMs)
  const multipart = body instanceof FormData
  try {
    const response = await fetch(apiOrigin + '/api' + path, {
      method, credentials: 'include', signal: controller.signal,
      headers: {
        ...(token && { Authorization: 'Bearer ' + token }),
        ...(body !== undefined && !multipart && { 'Content-Type': 'application/json' })
      },
      body: body === undefined || multipart ? body : JSON.stringify(body)
    })
    if (response.status === 204) return null
    const result = await response.json().catch(error => {
      if (controller.signal.aborted || !(error instanceof SyntaxError)) throw error
      return null
    })
    if (!response.ok || !result) {
      const fields = Array.isArray(result?.fields) ? result.fields : []
      const details = fields.map(field => field.message).join(' ')
      const error = new Error(details || result?.error || 'Common Basket could not reach the service. Try again in a moment.')
      error.status = result ? response.status : 503
      error.fields = fields
      throw error
    }
    return result
  } catch (error) {
    if (signal?.aborted) throw error
    const timedOut = controller.signal.reason?.name === 'TimeoutError'
    if (!timedOut && !(error instanceof TypeError)) throw error
    const message = timedOut
      ? method === 'GET' || path === '/auth/refresh'
        ? 'The service took too long to respond. Try again in a moment.'
        : 'The service took too long to respond. Check whether your action went through before retrying.'
      : 'Common Basket could not reach the service. Try again in a moment.'
    throw Object.assign(new Error(message), { status: 503 })
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
}

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })
export const money = paise => rupees.format((paise ?? 0) / 100)
export const label = value => value ? value.toLowerCase().replaceAll('_', ' ').replace(/^./, match => match.toUpperCase()) : ''
export const dateTime = value => value ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : ''

let checkoutScript
export function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve(window.Razorpay)
  checkoutScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://checkout.razorpay.com/v1/checkout.js'
    script.onload = () => resolve(window.Razorpay)
    script.onerror = () => {
      script.remove()
      checkoutScript = undefined
      reject(new Error('Could not load Razorpay. Try opening checkout again.'))
    }
    document.head.append(script)
  })
  return checkoutScript
}

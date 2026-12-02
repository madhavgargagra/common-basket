export const apiOrigin = import.meta.env.VITE_API_URL?.replace(/\/$/, '') ?? ''

export async function request(path, { method = 'GET', body, token, signal } = {}) {
  const multipart = body instanceof FormData
  const response = await fetch(apiOrigin + '/api' + path, {
    method, credentials: 'include', signal,
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body !== undefined && !multipart && { 'Content-Type': 'application/json' })
    },
    body: body === undefined || multipart ? body : JSON.stringify(body)
  })
  if (response.status === 204) return null
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) {
    const fields = Array.isArray(result?.fields) ? result.fields : []
    const details = fields.map(field => field.message).join(' ')
    const error = new Error(details || result?.error || 'The server did not return a usable response. Try again.')
    error.status = response.status
    error.fields = fields
    throw error
  }
  return result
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

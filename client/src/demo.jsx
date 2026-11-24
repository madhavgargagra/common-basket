import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { io } from 'socket.io-client'
import './demo.css'

const base = import.meta.env.VITE_API_URL ?? ''
let checkoutScript

function loadCheckout() {
  if (!checkoutScript) {
    checkoutScript = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://checkout.razorpay.com/v1/checkout.js'
      script.onload = resolve
      script.onerror = () => {
        script.remove()
        checkoutScript = undefined
        reject(new Error('Could not load the Razorpay checkout.'))
      }
      document.head.append(script)
    })
  }
  return checkoutScript
}

async function api(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(base + '/api' + path, {
    method, credentials: 'include',
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body && { 'Content-Type': 'application/json' })
    },
    body: body && JSON.stringify(body)
  })
  if (response.status === 204) return null
  const result = await response.json().catch(() => null)
  if (!response.ok) {
    const details = result?.fields?.map(field => field.path + ' — ' + field.message).join(', ')
    const message = response.status >= 500
      ? 'The server did not respond. Try again in a moment.'
      : 'Request failed (HTTP ' + response.status + ').'
    throw new Error(details || result?.error || message)
  }
  if (result === null) throw new Error('The server returned an empty or invalid response. Try again.')
  return result
}

function Form({ title, fields, label, onSubmit, disabled }) {
  return <form onSubmit={event => {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    onSubmit(fields)
  }}>
    <h2>{title}</h2>
    {fields.map(([key, caption, options]) => (
      <label key={key}>{caption}<input name={key} required {...options} /></label>
    ))}
    <button disabled={disabled}>{label}</button>
  </form>
}

function App() {
  const [session, setSession] = useState(null)
  const [smsEnabled, setSmsEnabled] = useState(false)
  const [smsChallenge, setSmsChallenge] = useState(null)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [method, setMethod] = useState('GET')
  const [path, setPath] = useState('/admin/warehouses')
  const [payload, setPayload] = useState('{}')
  const [stock, setStock] = useState([])
  const [order, setOrder] = useState(null)
  const [batch, setBatch] = useState(null)
  const [liveOrder, setLiveOrder] = useState(null)
  const token = session?.accessToken
  const pickupId = session?.user.pickupPointId

  useEffect(() => {
    let active = true
    api('/auth/options').then(options => {
      if (active) setSmsEnabled(options.smsDemo)
    }).catch(() => {})
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!token) return
    const socket = io(base || window.location.origin, { auth: { token }, transports: ['websocket'] })
    socket.on('batch:updated', setBatch)
    socket.on('order:updated', setLiveOrder)
    return () => socket.disconnect()
  }, [token, pickupId])

  async function run(action) {
    setBusy(true)
    setError('')
    setResult(null)
    try {
      setResult(await action())
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }

  function showSession(next) {
    setSession(next)
    setSmsChallenge(null)
    return next.user
  }

  return <main>
    <h1>Bulk Delivery API Demo</h1>
    <Form title="Check pickup availability" label="Check pincode" disabled={busy}
      fields={[[ 'pincode', 'Pincode', { pattern: '[0-9]{6}', inputMode: 'numeric' } ]]}
      onSubmit={({ pincode }) => run(() => api('/pickup-points/match?pincode=' + pincode))} />
    {!session && <>
      <Form title="Sign in" label="Sign in" disabled={busy}
        fields={[
          ['phone', 'Phone number', { type: 'tel', autoComplete: 'username' }],
          ['password', 'Password', { type: 'password', autoComplete: 'current-password' }]
        ]}
        onSubmit={body => run(async () => showSession(await api('/auth/login', { method: 'POST', body })))} />
      {smsEnabled && <>
        <Form title="SMS sign-in for demo customers" label={smsChallenge ? 'Request another code' : 'Send sign-in code'} disabled={busy}
          fields={[[ 'phone', 'Phone number', { type: 'tel', autoComplete: 'tel' } ]]}
          onSubmit={body => run(async () => {
            const challenge = await api('/auth/sms/request', { method: 'POST', body })
            setSmsChallenge(challenge.challengeId)
            return { message: 'Code requested. Check your text messages.' }
          })} />
        {smsChallenge && <Form key={smsChallenge} title="Enter SMS code" label="Verify and sign in" disabled={busy}
          fields={[[ 'code', 'Six-digit code', { pattern: '[0-9]{6}', inputMode: 'numeric', autoComplete: 'one-time-code' } ]]}
          onSubmit={({ code }) => run(async () => showSession(await api('/auth/sms/verify', {
            method: 'POST', body: { challengeId: smsChallenge, code }
          })))} />}
      </>}
      <Form title="New customer" label="Create account" disabled={busy}
        fields={[
          ['phone', 'Phone number', { type: 'tel', autoComplete: 'username' }],
          ['password', 'Password (at least 12 characters)', { type: 'password', autoComplete: 'new-password', minLength: 12 }]
        ]}
        onSubmit={body => run(() => api('/auth/register', { method: 'POST', body }))} />
      <button disabled={busy} onClick={() => run(async () => showSession(await api('/auth/refresh', { method: 'POST' })))}>
        Resume session
      </button>
    </>}
    {session && <section>
      <h2>Signed in as {session.user.role}</h2>
      <div className="actions">
        <button disabled={busy} onClick={() => run(() => api('/users/me', { token }))}>View profile</button>
        <button disabled={busy} onClick={() => run(async () => {
          await api('/auth/logout', { method: 'POST' })
          setSession(null)
          setStock([])
          setOrder(null)
          setBatch(null)
          setLiveOrder(null)
          return { message: 'Signed out.' }
        })}>Sign out</button>
      </div>
    </section>}
    {session?.user.role === 'CUSTOMER' && <Form title="Save delivery address" label="Save and match pickup point" disabled={busy}
      fields={[
        ['name', 'Name', { defaultValue: session.user.name }],
        ['line', 'Address line', { defaultValue: session.user.address?.line }],
        ['area', 'Area', { defaultValue: session.user.address?.area }],
        ['city', 'City', { defaultValue: session.user.address?.city }],
        ['pincode', 'Pincode', { defaultValue: session.user.address?.pincode, pattern: '[0-9]{6}', inputMode: 'numeric' }]
      ]}
      onSubmit={({ name, ...address }) => run(async () => {
        const data = await api('/users/me/address', { method: 'PATCH', token, body: { name, address } })
        setSession({ ...session, user: data.user })
        return data
      })} />}
    {session?.user.role === 'CUSTOMER' && <section>
      <h2>Warehouse catalogue</h2>
      <div className="actions">
        <button disabled={busy} onClick={() => run(async () => {
          const data = await api('/products', { token })
          setStock(data.items)
          return data
        })}>View products</button>
        <button disabled={busy} onClick={() => run(() => api('/orders/my', { token }))}>Order history</button>
        <button disabled={busy} onClick={() => run(() => api('/batches/current', { token }))}>Current batch</button>
      </div>
      {stock.length > 0 && <form onSubmit={event => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const items = stock.map(item => ({ productId: item.id, quantity: Number(data.get(item.id)) }))
          .filter(item => item.quantity > 0)
        run(async () => {
          const created = await api('/orders', { token, method: 'POST', body: { checkoutKey: crypto.randomUUID(), items } })
          setOrder(created)
          return created
        })
      }}>
        <h2>Reserve a cart</h2>
        {stock.map(item => <label key={item.id}>
          {item.name} · ₹{(item.pricePaise / 100).toFixed(2)} · {item.available} available
          <input name={item.id} type="number" min="0" max={Math.min(100, item.available)} defaultValue="0" required />
        </label>)}
        <button disabled={busy}>Reserve stock</button>
      </form>}
      {order && <div className="actions">
        <button disabled={busy} onClick={() => run(async () => {
          const data = await api('/payments/create', { token, method: 'POST', body: { orderId: order._id } })
          if (data.checkout) {
            await loadCheckout()
            new window.Razorpay({ ...data.checkout, name: 'Community Bulk Delivery' }).open()
          }
          return data.order
        })}>Open test checkout</button>
        <button disabled={busy} onClick={() => run(() => api('/payments/' + order._id, { token }))}>Check payment status</button>
      </div>}
      {batch && <p role="status">Live batch update · {batch.status} · {batch.orderCount} order(s), {batch.customerCount} customer(s)</p>}
      {liveOrder && <p role="status">Order {liveOrder.id} · {liveOrder.paymentStatus} · {liveOrder.fulfilmentStatus}</p>}
    </section>}
    {session?.user.role === 'ADMIN' && <form onSubmit={event => {
      event.preventDefault()
      run(() => {
        if (!/^\/(?:admin\/|inventory(?:\/|$)|batches(?:\/|$))/.test(path)) throw new Error('Use an admin, inventory, or batch API path.')
        return api(path, { method, token, body: method === 'GET' ? undefined : JSON.parse(payload) })
      })
    }}>
      <h2>Admin API</h2>
      <label>Method <select value={method} onChange={event => setMethod(event.target.value)}>
        <option>GET</option><option>POST</option><option>PATCH</option>
      </select></label>
      <label>Path <input value={path} onChange={event => setPath(event.target.value)} required /></label>
      {method !== 'GET' && <label>JSON body <textarea rows="8" value={payload} onChange={event => setPayload(event.target.value)} /></label>}
      <button disabled={busy}>Send request</button>
    </form>}
    {busy && <p role="status">Working…</p>}
    {error && <p role="alert">{error}</p>}
    {result && <section aria-live="polite"><h2>API response</h2><pre>{JSON.stringify(result, null, 2)}</pre></section>}
  </main>
}

createRoot(document.getElementById('root')).render(<App />)

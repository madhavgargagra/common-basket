import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, NavLink, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router'
import { request } from './api'
import { CartProvider, useCart, Shop, ProductDetail, Address, PickupAddressFields, Cart, OrderList, OrderDetail, Wallet, Notifications, NotificationPopup } from './customer'
import { SignedInOnly, SessionProvider, useSession } from './session'
import { Account } from './account'
import { Operations } from './operations'
import './style.css'

function Brand() {
  return <Link to="/" className="brand"><img src="/brand/baskit.svg" width="134" height="38" alt="Baskit" /></Link>
}

const navIcons = {
  shop: 'M4 8h16l-1 13H5L4 8Zm4 1V7a4 4 0 0 1 8 0v2',
  orders: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6m-6 4h6',
  wallet: 'M19 8V5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14v-4m0-9H5a2 2 0 0 1-2-2m13 5h5v6h-5a3 3 0 0 1 0-6Zm0 3h.01',
  trips: 'M3 5h12v13H3V5Zm12 5h3l3 4v4h-6M6 18a2 2 0 1 0 4 0m6 0a2 2 0 1 0 4 0',
  operations: 'M4 4h6v6H4zm10 0h6v6h-6zm0 10h6v6h-6zM4 14h6v6H4z',
  alerts: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0',
  account: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-12 14v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2'
}

function NavigationLink({ to, icon, children }) {
  return <NavLink to={to} aria-label={children}>
    <svg className="nav-icon" aria-hidden="true" width="22" height="22" viewBox="0 0 24 24">
      <path d={navIcons[icon]} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
    <span>{children}</span>
  </NavLink>
}

function Shell() {
  const { session } = useSession()
  const scope = session?.user.role === 'CUSTOMER' ? session.user.id + ':' + (session.user.pickupPointId ?? '') : ''
  return <CartProvider key={scope} scope={scope}><Layout /></CartProvider>
}

function Layout() {
  const { session } = useSession()
  const { entries } = useCart()
  const location = useLocation()
  const howPage = location.pathname === '/' && location.hash === '#how-it-works'
  const entryPage = location.pathname === '/' && !location.hash
  const standalone = entryPage || /^\/(sign-in|otp-sign-in|register)\/?$/i.test(location.pathname)
  const customer = session?.user.role === 'CUSTOMER'
  const driver = session?.user.role === 'DELIVERY'
  const count = entries.reduce((total, entry) => total + entry.quantity, 0)
  const showBasket = customer && count > 0 && /^\/shop(?:\/|$)/.test(location.pathname)
  const navigation = session && <nav aria-label="Main navigation" className="main-nav">
    {customer && <NavigationLink to="/shop" icon="shop">Shop</NavigationLink>}
    {customer ? <NavigationLink to="/orders" icon="orders">Orders</NavigationLink>
      : <NavigationLink to="/operations" icon={driver ? 'trips' : 'operations'}>{driver ? 'Trips' : 'Operations'}</NavigationLink>}
    {customer && <NavigationLink to="/wallet" icon="wallet">Wallet</NavigationLink>}
    <NavigationLink to="/notifications" icon="alerts">Alerts</NavigationLink>
    <NavigationLink to="/account" icon="account">Account</NavigationLink>
  </nav>

  useEffect(() => {
    if (location.hash && !howPage) document.getElementById(location.hash.slice(1))?.scrollIntoView()
    else window.scrollTo(0, 0)
  }, [location.pathname, location.hash, howPage])

  if (howPage) return <>
    <header className="page how-header">
      <Link className="button button-dark" to="/">Sign in</Link>
    </header>
    <main className="page"><HowItWorks /></main>
  </>

  return <>
    <a className="skip" href="#main-content">Skip to content</a>
    {!standalone && <header className={session ? 'site-header signed-in-header' : 'site-header'}>
      <div className="header-inner">
        <Brand />
        {navigation}
        {(!session || customer) && <div className="header-actions">
          {customer && <Link className="location-link" to="/address"><span className="pin" aria-hidden="true" />{session.user.address?.pincode || 'Set pickup'}</Link>}
          {!session && <Link to="/sign-in" className="sign-in-link">Sign in</Link>}
          {customer && <Link to="/cart" className="button cart-link" aria-label={`Cart, ${count} ${count === 1 ? 'item' : 'items'}`}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M2 3h3l2.7 12.4a1 1 0 0 0 1 .8h9.4a1 1 0 0 0 1-.8L21 7H6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="9" cy="20" r="1.5" fill="currentColor" />
              <circle cx="18" cy="20" r="1.5" fill="currentColor" />
            </svg>
            {count > 0 && <span className="cart-count" aria-hidden="true">{count}</span>}
          </Link>}
        </div>}
      </div>
    </header>}
    <main id="main-content" className={showBasket ? 'with-basket-dock' : undefined} tabIndex="-1">
      <Outlet />
    </main>
    {!standalone && <footer className="site-footer">
      <div className="page footer-inner">
        <span>Everyday essentials for the neighborhood.</span>
        <Link to="/#how-it-works">How it works</Link>
      </div>
    </footer>}
    <NotificationPopup />
    {showBasket && <div className="basket-dock">
      <Link className="button button-dark basket-dock-link" to="/cart">
        <span><span className="bag-icon" aria-hidden="true" /> {count} {count === 1 ? 'item' : 'items'}</span>
        <strong>View basket <span aria-hidden="true">→</span></strong>
      </Link>
    </div>}
  </>
}

function Home() {
  const { session } = useSession()
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return <div className="page home">
    <section className="hero" aria-labelledby="hero-title">
      <img className="hero-image" src="/images/everyday-essentials.jpg" alt="A bag of snacks, toiletries, household supplies, and groceries" fetchPriority="high" />
      <div className="hero-copy">
        <span className="hero-kicker"><span aria-hidden="true" /> NEIGHBORHOOD PICKUP</span>
        <h1 id="hero-title">Everyday essentials.<br /><em>Shared pickup.</em></h1>
        <p>Shop for snacks, personal care, household supplies, and groceries. We group nearby orders for pickup close to home.</p>
        <Link className="button button-warm" to={session?.user.pickupPointId ? '/shop' : '/#pickup'}>{session?.user.pickupPointId ? 'Shop essentials' : 'Find my pickup point'}</Link>
      </div>
    </section>
    <section className="pickup-strip" id="pickup" aria-labelledby="pickup-heading">
      <span className="icon-tile"><span className="pin" aria-hidden="true" /></span>
      <div className="pickup-copy"><h2 id="pickup-heading">Find your local pickup</h2><p>Check if we serve your pincode.</p></div>
      <form onSubmit={async event => {
        event.preventDefault()
        const pincode = new FormData(event.currentTarget).get('pincode')
        setBusy(true); setError(''); setResult(null)
        try { setResult(await request('/pickup-points/match?pincode=' + encodeURIComponent(pincode))) }
        catch (failure) { setError(failure.message) }
        finally { setBusy(false) }
      }}>
        <label className="visually-hidden" htmlFor="public-pincode">Pincode</label>
        <input id="public-pincode" name="pincode" pattern="[0-9]{6}" inputMode="numeric" maxLength={6} placeholder="Enter 6-digit pincode" required />
        <button className="button button-dark" disabled={busy}>{busy ? 'Checking…' : 'Check availability'}</button>
      </form>
      {error && <p className="pickup-result" role="alert">{error}</p>}
      {result && <div className="pickup-result" aria-live="polite">{result.served
        ? <><strong>{result.pickupPoint.name}</strong> · {result.pickupPoint.address} <Link to={session ? '/address' : '/register'}>Set up pickup</Link></>
        : 'We don’t serve this pincode yet.'}</div>}
    </section>
    <HowItWorks />
  </div>
}

function HowItWorks() {
  return <section className="how" id="how-it-works" aria-labelledby="how-heading">
      <h1 id="how-heading">How it works</h1>
      <div className="how-grid">
        <article><span className="icon-tile"><span className="pin" aria-hidden="true" /></span><h3>Find your pickup point</h3><p>Enter your pincode to see where you’ll collect your order.</p></article>
        <article><span className="icon-tile"><span className="bag-icon" aria-hidden="true" /></span><h3>Build your basket</h3><p>Shop from your local warehouse and place your order online.</p></article>
        <article><span className="icon-tile" aria-hidden="true">✓</span><h3>Collect when it’s ready</h3><p>Track your order and show your pickup code when it arrives.</p></article>
      </div>
  </section>
}

function BaskitLogo({ className }) {
  return <img className={className} src="/brand/baskit.svg" alt="Baskit" width="170" height="48" />
}

function signInDestination(user, from = '/shop') {
  return user.role === 'CUSTOMER' || ['/account', '/notifications'].includes(from) || from.startsWith('/operations/')
    ? from
    : '/operations'
}

function Landing() {
  const { hash } = useLocation()
  return hash ? <Home /> : <MobileSignIn />
}

function MobileSignIn() {
  const { smsDemo } = useSession()
  const { state } = useLocation()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function sendOtp(event) {
    event.preventDefault()
    const { phone: mobile } = Object.fromEntries(new FormData(event.currentTarget))
    if (!smsDemo) {
      setError('SMS sign-in is unavailable right now. Sign in with your password instead.')
      return
    }
    setError('')
    setBusy(true)
    try {
      const { challengeId } = await request('/auth/sms/request', { method: 'POST', body: { phone: '+91' + mobile } })
      navigate('/otp-sign-in', { state: { challengeId, mobile, from: state?.from } })
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }

  return <div className="page baskit-entry baskit-landing-page">
    <div className="baskit-entry-welcome">
      <BaskitLogo className="baskit-entry-logo" />
      <h1>Multiple orders,<br />one ride.</h1>
      <div className="baskit-entry-courier" role="img" aria-label="Courier carrying several parcels on a scooter" />
    </div>
    <section className="account-panel" aria-label="Sign in by mobile number">
      <form className="stack" onSubmit={sendOtp}>
        <label className="baskit-phone">
          <span id="baskit-country-code">+91</span>
          <input name="phone" type="tel" inputMode="numeric" autoComplete="tel-national"
            aria-label="Mobile number" aria-describedby="baskit-country-code" placeholder="Enter mobile number" defaultValue={state?.mobile}
            pattern="[0-9]{10}" maxLength={10} title="Enter your 10-digit mobile number" required />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button button-dark" disabled={busy}>{busy ? 'Sending…' : 'Send OTP'}</button>
      </form>
      <Link className="text-button auth-switch" to="/sign-in" state={{ from: state?.from }}>Sign in with password instead</Link>
      <p className="account-switch"><Link className="baskit-entry-about" to="/#how-it-works">How it works</Link></p>
    </section>
  </div>
}

function OtpSignIn() {
  const { save } = useSession()
  const { state } = useLocation()
  const navigate = useNavigate()
  const { challengeId, mobile, from } = state ?? {}
  const [otpDigits, setOtpDigits] = useState(() => Array(6).fill(''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!challengeId || !mobile) return <Navigate to="/" replace />

  async function verify(event) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const next = await request('/auth/sms/verify', { method: 'POST', body: { challengeId, code: otpDigits.join('') } })
      save(next)
      navigate(signInDestination(next.user, from), { replace: true })
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }

  async function resend() {
    setError('')
    setBusy(true)
    try {
      const next = await request('/auth/sms/request', { method: 'POST', body: { phone: '+91' + mobile } })
      setOtpDigits(Array(6).fill(''))
      navigate('/otp-sign-in', { replace: true, state: { challengeId: next.challengeId, mobile, from } })
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }

  return <div className="page baskit-entry baskit-entry-otp">
    <BaskitLogo className="baskit-entry-logo" />
    <section className="account-panel" aria-labelledby="otp-title">
      <h1 id="otp-title">Enter your OTP</h1>
      <p className="muted">{`Enter the six-digit code sent to +91 ••••••${mobile.slice(-4)}.`}</p>
      <form className="stack" key={challengeId} onSubmit={verify}>
        <input type="hidden" name="code" value={otpDigits.join('')} />
        <div className="baskit-otp-slots" role="group" aria-label="Six-digit verification code">
          {otpDigits.map((digit, index) => {
            const focusDigit = (input, position) => input.form.elements.namedItem(`otp-digit-${position}`)?.focus()
            const enterDigits = (input, value) => {
              const digits = value.replace(/\D/g, '').slice(0, 6)
              if (!digits && value) return
              const start = digits.length === 6 ? 0 : index
              const entered = digits.slice(0, 6 - start)
              setOtpDigits(previous => previous.map((existing, position) =>
                position >= start && position < start + (entered.length || 1) ? entered[position - start] ?? '' : existing))
              if (entered) focusDigit(input, Math.min(start + entered.length, 5))
            }
            return <input key={index} id={`otp-digit-${index}`} inputMode="numeric"
              autoComplete={index === 0 ? 'one-time-code' : 'off'} aria-label={`Digit ${index + 1} of 6`}
              pattern="[0-9]" value={digit} required autoFocus={index === 0}
              onFocus={event => event.currentTarget.select()}
              onClick={event => event.currentTarget.select()}
              onChange={event => enterDigits(event.currentTarget, event.currentTarget.value)}
              onPaste={event => {
                event.preventDefault()
                enterDigits(event.currentTarget, event.clipboardData.getData('text'))
              }}
              onKeyDown={event => {
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || (event.key === 'Backspace' && !digit && index > 0)) {
                  event.preventDefault()
                  focusDigit(event.currentTarget, index + (event.key === 'ArrowRight' ? 1 : -1))
                }
              }} />
          })}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button button-dark" disabled={busy}>{busy ? 'Please wait…' : 'Verify OTP'}</button>
      </form>
      <div className="baskit-otp-actions">
        <button type="button" className="text-button" disabled={busy}
          onClick={() => navigate('/', { state: { from, mobile } })}>Change number</button>
        <button type="button" className="text-button" disabled={busy} onClick={resend}>Resend OTP</button>
      </div>
    </section>
  </div>
}

function AuthPage({ register = false }) {
  const { save } = useSession()
  const { state } = useLocation()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    setError('')
    setBusy(true)
    try {
      if (register) await request('/auth/register', { method: 'POST', body })
      const next = await request('/auth/login', { method: 'POST', body })
      save(next)
      navigate(signInDestination(next.user, state?.from), { replace: true })
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }

  return <div className="page baskit-entry baskit-entry-otp">
    <Link className="baskit-entry-home" to="/" state={{ from: state?.from }}><BaskitLogo className="baskit-entry-logo" /></Link>
    <section className="account-panel">
      <h1>{register ? 'Create an account' : 'Sign in with password'}</h1>
      {!register && state?.passwordChanged && <p className="notice" role="status">Password changed. Sign in with your new password.</p>}
      <form className="stack" onSubmit={submit}>
        <label>Phone number<input name="phone" type="tel" autoComplete="tel" placeholder="+91" required /></label>
        <label>Password<input name="password" type="password" minLength={12} maxLength={72}
          autoComplete={register ? 'new-password' : 'current-password'} required /></label>
        {register && <p className="muted field-note">Use at least 12 characters.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button button-dark" disabled={busy}>{busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'}</button>
      </form>
      {register ? <p className="account-switch">Already have an account? <Link to="/sign-in" state={state}>Sign in</Link></p> : <>
        <p className="account-switch">New to Baskit? <Link to="/register" state={state}>Create an account</Link></p>
        <Link className="text-button" to="/" state={{ from: state?.from }}>Sign in with OTP instead</Link>
      </>}
    </section>
  </div>
}

function ProfileName() {
  const { session, api, updateUser } = useSession()
  const { state } = useLocation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (session.user.name?.trim()) return <Navigate to={state?.from ?? '/shop'} replace />

  async function submit(event) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const { name, ...address } = Object.fromEntries(Array.from(fields, ([field, value]) => [field, value.trim()]))
    if (!name) {
      setError('Enter your name to continue.')
      return
    }
    if (!address.line || !address.area || !address.city) {
      setError('Enter your address, area, and city to continue.')
      return
    }
    setError('')
    setBusy(true)
    try {
      const { user } = await api('/users/me/address', { method: 'PATCH', body: { name, address } })
      updateUser(user)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  return <div className="page inner-page baskit-address baskit-profile">
    <div className="baskit-address-art">
      <BaskitLogo className="baskit-entry-logo" />
      <img src="/images/baskit-profile.png" alt="" />
    </div>
    <section className="panel baskit-address-panel" aria-labelledby="profile-title">
      <h1 id="profile-title">Set up your profile</h1>
      <p className="muted">Your address helps us find your neighborhood pickup point.</p>
      <form className="stack" onSubmit={submit}>
        <label>Profile name
          <input name="name" autoComplete="name" maxLength={120} placeholder="Enter your name" required />
        </label>
        <PickupAddressFields address={session.user.address} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button button-dark" disabled={busy}>{busy ? 'Saving…' : 'Complete profile'}</button>
      </form>
    </section>
  </div>
}

createRoot(document.getElementById('root')).render(<BrowserRouter><SessionProvider><Routes>
  <Route element={<Shell />}>
    <Route index element={<Landing />} />
    <Route path="otp-sign-in" element={<OtpSignIn />} />
    <Route path="sign-in" element={<AuthPage key="sign-in" />} />
    <Route path="register" element={<AuthPage key="register" register />} />
    <Route path="operations/:section?" element={<Operations />} />
    <Route element={<SignedInOnly />}>
      <Route path="account" element={<Account />} />
      <Route path="notifications" element={<Notifications />} />
    </Route>
    <Route element={<SignedInOnly customerOnly />}>
      <Route path="profile" element={<ProfileName />} />
      <Route path="shop" element={<Shop />} />
      <Route path="shop/products/:productId" element={<ProductDetail />} />
      <Route path="address" element={<Address />} />
      <Route path="cart" element={<Cart />} />
      <Route path="orders" element={<OrderList />} />
      <Route path="orders/:orderId" element={<OrderDetail />} />
      <Route path="wallet" element={<Wallet />} />
    </Route>
    <Route path="*" element={<div className="page inner-page"><h1>Page not found</h1><Link to="/">Back to Baskit</Link></div>} />
  </Route>
</Routes></SessionProvider></BrowserRouter>)

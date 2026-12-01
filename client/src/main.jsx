import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, NavLink, Navigate, Outlet, Route, Routes, useLocation } from 'react-router'
import { request } from './api'
import { CartProvider, useCart, Shop, ProductDetail, Address, Cart, OrderList, OrderDetail, Wallet, Notifications, NotificationPopup } from './customer'
import { SignedInOnly, SessionProvider, useSession } from './session'
import { Account } from './account'
import { Operations } from './operations'
import './style.css'

function Brand() {
  return <Link to="/" className="brand"><span className="brand-mark" aria-hidden="true"><span /></span>Common Basket<span className="brand-period">.</span></Link>
}

function Shell() {
  const { session } = useSession()
  const scope = session?.user.role === 'CUSTOMER' ? session.user.id + ':' + (session.user.pickupPointId ?? '') : ''
  return <CartProvider key={scope} scope={scope}><Layout /></CartProvider>
}

function Layout() {
  const { session } = useSession()
  const { entries } = useCart()
  const [signOutError, setSignOutError] = useState('')
  const [signingOut, setSigningOut] = useState(false)
  const location = useLocation()
  const customer = session?.user.role === 'CUSTOMER'
  const count = entries.reduce((total, entry) => total + entry.quantity, 0)
  const showBasket = customer && count > 0 && /^\/shop(?:\/|$)/.test(location.pathname)

  useEffect(() => {
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView()
    else window.scrollTo(0, 0)
    setSignOutError('')
  }, [location.pathname, location.hash])

  return <>
    <a className="skip" href="#main-content">Skip to content</a>
    <header className="site-header">
      <div className="header-inner">
        <Brand />
        <nav aria-label="Main navigation" className="main-nav">
          {(!session || customer) && <NavLink to="/shop">Shop</NavLink>}
          {customer ? <NavLink to="/orders">My orders</NavLink> : session ? <NavLink to="/operations">Operations</NavLink> : <Link to="/#how-it-works">How it works</Link>}
          {customer && <NavLink to="/wallet">Wallet</NavLink>}
          {session && <NavLink to="/notifications">Notifications</NavLink>}
          {session && <NavLink to="/account">Account</NavLink>}
        </nav>
        <div className="header-actions">
          {customer && <Link className="location-link" to="/address"><span className="pin" aria-hidden="true" />{session.user.address?.pincode || 'Set pickup'}</Link>}
          {session ? <button className="text-button signout" disabled={signingOut} onClick={async () => {
            setSigningOut(true)
            setSignOutError('')
            try {
              await request('/auth/logout', { method: 'POST' })
              window.location.replace('/')
            } catch (error) { setSignOutError(error.message) }
            finally { setSigningOut(false) }
          }}>{signingOut ? 'Signing out…' : 'Sign out'}</button> : <Link to="/sign-in" className="sign-in-link">Sign in</Link>}
          {(!session || customer) && <Link to="/cart" className="button button-dark cart-link" aria-label={`Basket, ${count} ${count === 1 ? 'item' : 'items'}`}><span className="bag-icon" aria-hidden="true" />Basket <span className="count">{count}</span></Link>}
        </div>
      </div>
    </header>
    <main id="main-content" className={showBasket ? 'with-basket-dock' : undefined} tabIndex="-1">
      {signOutError && <p className="page" role="alert">{signOutError}</p>}
      <Outlet />
    </main>
    <footer className="site-footer"><div className="page footer-inner"><Brand /><span>Everyday essentials for the neighborhood.</span><Link to="/#how-it-works">How it works</Link></div></footer>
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
        <Link className="button button-lime" to={session?.user.pickupPointId ? '/shop' : '/#pickup'}>{session?.user.pickupPointId ? 'Shop essentials' : 'Find my pickup point'}</Link>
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
    <section className="how" id="how-it-works" aria-labelledby="how-heading">
      <h2 id="how-heading">How it works</h2>
      <div className="how-grid">
        <article><span className="icon-tile"><span className="pin" aria-hidden="true" /></span><h3>Find your pickup point</h3><p>Enter your pincode to see where you’ll collect your order.</p></article>
        <article><span className="icon-tile"><span className="bag-icon" aria-hidden="true" /></span><h3>Build your basket</h3><p>Shop from your local warehouse and place your order online.</p></article>
        <article><span className="icon-tile" aria-hidden="true">✓</span><h3>Collect when it’s ready</h3><p>Track your order and show your pickup code when it arrives.</p></article>
      </div>
    </section>
  </div>
}

function AuthPage({ register = false }) {
  const { session, save, smsDemo } = useSession()
  const location = useLocation()
  const [sms, setSms] = useState(false)
  const [challenge, setChallenge] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const from = location.state?.from || '/shop'
  if (session) return <Navigate to={session.user.role === 'CUSTOMER' || ['/account', '/notifications'].includes(from) || from.startsWith('/operations/') ? from : '/operations'} replace />
  const submit = async event => {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    setError(''); setBusy(true)
    try {
      if (sms && !challenge) {
        setChallenge(await request('/auth/sms/request', { method: 'POST', body }))
        return
      }
      if (register) await request('/auth/register', { method: 'POST', body })
      const next = await request(sms ? '/auth/sms/verify' : '/auth/login', {
        method: 'POST', body: sms ? { ...body, challengeId: challenge.challengeId } : body
      })
      save(next)
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }
  return <div className="page account-layout">
    <div className="account-image"><img src="/images/everyday-essentials.jpg" alt="" /></div>
    <section className="account-panel">
      <h1>{register ? 'Create an account' : sms ? 'Sign in with SMS' : 'Welcome back'}</h1>
      {!register && location.state?.passwordChanged && <p className="notice" role="status">Password changed. Sign in with your new password.</p>}
      <p className="muted">{register ? 'Create your account to shop and track neighborhood pickup orders.' : sms ? 'SMS sign-in is available for approved demo numbers.' : 'Sign in with your phone number and password.'}</p>
      <form className="stack" onSubmit={submit} key={sms ? challenge?.challengeId ?? 'sms' : 'password'}>
        {challenge && sms
          ? <label>Six-digit code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus /></label>
          : <label>Phone number<input name="phone" type="tel" autoComplete="tel" placeholder="+91" required /></label>}
        {!sms && <label>Password<input name="password" type="password" minLength={12} maxLength={72}
          autoComplete={register ? 'new-password' : 'current-password'} required /></label>}
        {register && <p className="muted field-note">Use at least 12 characters.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button button-dark" disabled={busy}>{busy ? 'Please wait…' : register ? 'Create account' : sms ? challenge ? 'Verify code' : 'Send SMS code' : 'Sign in'}</button>
      </form>
      {sms && challenge && <button className="text-button" onClick={() => { setChallenge(null); setError('') }}>Use a different number or request another code</button>}
      {!register && smsDemo && <button className="text-button auth-switch" disabled={busy} onClick={() => { setSms(!sms); setChallenge(null); setError('') }}>{sms ? 'Use password instead' : 'Sign in with an SMS code'}</button>}
      <p className="account-switch">{register ? 'Already have an account?' : 'New to Common Basket?'} <Link to={register ? '/sign-in' : '/register'} state={location.state}>{register ? 'Sign in' : 'Create an account'}</Link></p>
    </section>
  </div>
}

createRoot(document.getElementById('root')).render(<BrowserRouter><SessionProvider><Routes>
  <Route element={<Shell />}>
    <Route index element={<Home />} />
    <Route path="sign-in" element={<AuthPage key="sign-in" />} />
    <Route path="register" element={<AuthPage key="register" register />} />
    <Route path="operations/:section?" element={<Operations />} />
    <Route element={<SignedInOnly />}>
      <Route path="account" element={<Account />} />
      <Route path="notifications" element={<Notifications />} />
    </Route>
    <Route element={<SignedInOnly customerOnly />}>
      <Route path="shop" element={<Shop />} />
      <Route path="shop/products/:productId" element={<ProductDetail />} />
      <Route path="address" element={<Address />} />
      <Route path="cart" element={<Cart />} />
      <Route path="orders" element={<OrderList />} />
      <Route path="orders/:orderId" element={<OrderDetail />} />
      <Route path="wallet" element={<Wallet />} />
    </Route>
    <Route path="*" element={<div className="page inner-page"><h1>Page not found</h1><Link to="/">Back to Common Basket</Link></div>} />
  </Route>
</Routes></SessionProvider></BrowserRouter>)

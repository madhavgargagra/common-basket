import React, { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { label, request } from './api'
import { HeartIcon, NavIcon } from './icons'
import { SessionCheck, useSession } from './session'

function useSignOut() {
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState('')

  async function signOut() {
    setSigningOut(true)
    setSignOutError('')
    try {
      await request('/auth/logout', { method: 'POST' })
      window.location.replace('/')
    } catch (failure) { setSignOutError(failure.message) }
    finally { setSigningOut(false) }
  }
  return { signOut, signingOut, signOutError }
}

export function Account() {
  const { session } = useSession()
  if (session === undefined) return <SessionCheck />
  if (session) return <SignedInAccount />

  return <div className="page inner-page account-page account-page-guest">
    <div className="account-identity">
      <span className="account-avatar"><NavIcon icon="account" /></span>
      <h1>Account</h1>
    </div>
    <section className="account-guest panel">
      <Link className="button button-dark" to="/sign-in" state={{ from: '/account' }}>Sign in</Link>
      <Link className="button button-outline" to="/register" state={{ from: '/account' }}>Create an account</Link>
    </section>
  </div>
}

function AccountShortcut({ to, children, icon }) {
  return <Link className="account-shortcut" to={to}>
    <span className="account-action-icon">{icon}</span>
    <span>{children}</span>
  </Link>
}

function AccountRow({ to, state, icon, children, detail }) {
  return <Link className="account-row" to={to} state={state}>
    <span className="account-action-icon"><NavIcon icon={icon} /></span>
    <span>{children}{detail && <small>{detail}</small>}</span>
    <span className="account-chevron" aria-hidden="true" />
  </Link>
}

function SignedInAccount() {
  const { api, clearSession, session } = useSession()
  const { name, phone, role, address } = session.user
  const customer = role === 'CUSTOMER'
  const driver = role === 'DELIVERY'
  const pickupArea = address ? [address.area, address.city, address.pincode].filter(Boolean).join(' · ') : 'Add an address'
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { signOut, signingOut, signOutError } = useSignOut()

  async function changePassword(event) {
    event.preventDefault()
    if (busy || signingOut) return
    const { currentPassword, newPassword, confirmation } = Object.fromEntries(new FormData(event.currentTarget))
    setError('')
    if (newPassword !== confirmation) { setError('The new passwords do not match.'); return }
    if (new TextEncoder().encode(newPassword).length > 72) { setError('The new password must fit within 72 UTF-8 bytes.'); return }
    setBusy(true)
    try {
      await api('/auth/password', { method: 'POST', body: { currentPassword, newPassword } })
      navigate('/sign-in', { replace: true, state: { passwordChanged: true } })
      clearSession()
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }

  return <div className="page inner-page account-page">
    <div className="account-identity">
      <span className="account-avatar"><NavIcon icon="account" /></span>
      <div>
        <h1>Account</h1>
        <p>{[name, !customer && label(role)].filter(Boolean).join(' · ') || phone}</p>
        {(name || !customer) && <p className="account-phone">{phone}</p>}
      </div>
    </div>
    <nav className="account-shortcuts" aria-label={customer ? 'Shopping shortcuts' : 'Work shortcut'}>
      {customer ? <>
        <AccountShortcut to="/orders" icon={<NavIcon icon="orders" />}>Orders</AccountShortcut>
        <AccountShortcut to="/wallet" icon={<NavIcon icon="wallet" />}>Wallet</AccountShortcut>
        <AccountShortcut to="/wishlist" icon={<HeartIcon />}>Wishlist</AccountShortcut>
      </> : <AccountShortcut to="/operations" icon={<NavIcon icon={driver ? 'trips' : 'operations'} />}>
        {driver ? 'Trips' : 'Operations'}
      </AccountShortcut>}
    </nav>
    <section className="account-settings" aria-labelledby="account-settings-heading">
      <h2 id="account-settings-heading">Settings</h2>
      {customer && <AccountRow to="/address" state={{ returnToAccount: true }} icon="pin" detail={pickupArea}>Pickup address</AccountRow>}
      <AccountRow to="/notifications" icon="notifications">Notifications</AccountRow>
      <details className="account-password">
        <summary className="account-row">
          <span className="account-action-icon"><NavIcon icon="lock" /></span>
          <span>Change password</span>
          <span className="account-chevron" aria-hidden="true" />
        </summary>
        <form className="stack" onSubmit={changePassword} aria-label="Change password">
          <label>Current password<input name="currentPassword" type="password" autoComplete="current-password" required /></label>
          <label>New password<input name="newPassword" type="password" autoComplete="new-password" minLength={12} maxLength={72} aria-describedby="password-length" required /></label>
          <p id="password-length" className="muted field-note">Use at least 12 characters.</p>
          <label>Confirm new password<input name="confirmation" type="password" autoComplete="new-password" minLength={12} maxLength={72} required /></label>
          {error && <p role="alert" className="error">{error}</p>}
          <button className="button button-dark" disabled={busy || signingOut}>{busy ? 'Changing password…' : 'Change password'}</button>
        </form>
      </details>
    </section>
    <div className="account-signout">
      <button type="button" className="account-row" onClick={signOut} disabled={busy || signingOut}>
        <span className="account-action-icon"><NavIcon icon="logout" /></span>
        <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
      </button>
      {signOutError && <p role="alert" className="error">{signOutError}</p>}
    </div>
  </div>
}

import React, { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { request } from './api'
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

  return <div className="page inner-page form-page">
    <h1>Account</h1>
    <section className="panel">
      <Link className="button button-dark" to="/sign-in" state={{ from: '/account' }}>Sign in</Link>
    </section>
  </div>
}

function SignedInAccount() {
  const { api, clearSession, session } = useSession()
  const { name, phone } = session.user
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

  return <div className="page inner-page form-page">
    <h1><span className="large-screen-only">Profile</span><span className="small-screen-only">Account</span></h1>
    <section className="panel large-screen-only" aria-labelledby="profile-details-heading">
      <h2 id="profile-details-heading">Account details</h2>
      <dl className="profile-details">
        {name && <div><dt>Full name</dt><dd>{name}</dd></div>}
        <div><dt>Phone number</dt><dd>{phone}</dd></div>
      </dl>
    </section>
    <section className="panel" aria-labelledby="password-heading">
      <h2 id="password-heading">Change password</h2>
      <p className="muted">After changing your password, sign in again with the new one.</p>
      <form className="stack" onSubmit={changePassword}>
        <label>Current password<input name="currentPassword" type="password" autoComplete="current-password" required /></label>
        <label>New password<input name="newPassword" type="password" autoComplete="new-password" minLength={12} maxLength={72} aria-describedby="password-length" required /></label>
        <p id="password-length" className="muted field-note">Use at least 12 characters.</p>
        <label>Confirm new password<input name="confirmation" type="password" autoComplete="new-password" minLength={12} maxLength={72} required /></label>
        {error && <p role="alert" className="error">{error}</p>}
        <button className="button button-dark" disabled={busy || signingOut}>{busy ? 'Changing password…' : 'Change password'}</button>
      </form>
    </section>
    {session.user.role === 'CUSTOMER' && <section className="panel small-screen-only" aria-labelledby="account-address-heading">
      <h2 id="account-address-heading">Pickup address</h2>
      <Link className="button button-outline" to="/address" state={{ returnToAccount: true }}>
        {session.user.address ? 'Change address' : 'Add address'}
      </Link>
    </section>}
    <section className="panel">
      {signOutError && <p role="alert" className="error">{signOutError}</p>}
      <button type="button" className="button button-outline" onClick={signOut} disabled={busy || signingOut}>
        {signingOut ? 'Signing out…' : 'Sign out'}
      </button>
    </section>
  </div>
}

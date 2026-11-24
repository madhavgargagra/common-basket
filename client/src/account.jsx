import React, { useState } from 'react'
import { useNavigate } from 'react-router'
import { useSession } from './session'

export function Account() {
  const { api, clearSession } = useSession()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function changePassword(event) {
    event.preventDefault()
    if (busy) return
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
    <h1>Account</h1>
    <section className="panel" aria-labelledby="password-heading">
      <h2 id="password-heading">Change password</h2>
      <p className="muted">After changing your password, sign in again with the new one.</p>
      <form className="stack" onSubmit={changePassword}>
        <label>Current password<input name="currentPassword" type="password" autoComplete="current-password" required /></label>
        <label>New password<input name="newPassword" type="password" autoComplete="new-password" minLength={12} maxLength={72} aria-describedby="password-length" required /></label>
        <p id="password-length" className="muted field-note">Use at least 12 characters.</p>
        <label>Confirm new password<input name="confirmation" type="password" autoComplete="new-password" minLength={12} maxLength={72} required /></label>
        {error && <p role="alert" className="error">{error}</p>}
        <button className="button button-dark" disabled={busy}>{busy ? 'Changing password…' : 'Change password'}</button>
      </form>
    </section>
  </div>
}

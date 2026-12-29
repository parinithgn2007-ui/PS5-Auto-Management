import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/useAuth'
import { validateEmail } from '../auth/auth-validation'
import { ConfigurationState } from '../components/common/StateViews'

export function ForgotPasswordPage() {
  const { configurationError, resetPassword, authError, clearAuthError } = useAuth()
  const [email, setEmail] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  if (configurationError) return <ConfigurationState message={configurationError} />

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLocalError(null)
    setSentTo(null)
    clearAuthError()

    const validation = validateEmail(email)
    if (validation) {
      setLocalError(validation)
      return
    }

    setSubmitting(true)
    try {
      const normalized = email.trim().toLowerCase()
      const res = await resetPassword(normalized)
      if (!res.ok) {
        setLocalError(res.error || 'Unable to send recovery email.')
        return
      }
      setSentTo(normalized)
    } finally {
      setSubmitting(false)
    }
  }

  const displayedError = localError || authError

  return (
    <main className="state-page">
      <form className="login-card" onSubmit={handleSubmit} noValidate>
        <div className="brand-mark">PS</div>
        <p className="eyebrow">PS-5 Account Recovery</p>
        <h1>Forgot password</h1>
        <p className="page-description">Enter your registered email address and we will send a secure Supabase password recovery link.</p>

        {displayedError && <p className="auth-error" role="alert">{displayedError}</p>}
        {sentTo && (
          <p className="auth-success" role="status">
            If an account exists for <strong>{sentTo}</strong>, a recovery email has been sent. Open the link on this device to reset your password.
          </p>
        )}

        <label>
          Email
          <input
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => { setEmail(event.target.value); setLocalError(null) }}
            placeholder="name@example.com"
          />
        </label>

        <button className="login-submit" disabled={submitting}>
          {submitting ? 'Sending link…' : 'Send recovery link'}
        </button>

        <div className="auth-links-row">
          <Link className="auth-text-link" to="/login" onClick={clearAuthError}>Back to sign in</Link>
          <Link className="auth-text-link" to="/register" onClick={clearAuthError}>Create account</Link>
        </div>
      </form>
    </main>
  )
}

import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../auth/useAuth'
import { validateEmail } from '../auth/auth-validation'
import { ConfigurationState, IdentityState, LoadingState } from '../components/common/StateViews'

export function LoginPage() {
  const { user, role, loading, passwordRecovery, configurationError, identityIssue, identityError, refreshIdentity, signOut, signIn, authError, clearAuthError } = useAuth()
  const location = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  if (loading) return <LoadingState />
  if (configurationError) return <ConfigurationState message={configurationError} />
  if (user && passwordRecovery) return <Navigate to="/reset-password" replace />
  if (user && role) {
    const requestedPath = (location.state as { from?: unknown } | null)?.from
    const roleHome = `/${role}`
    const destination = typeof requestedPath === 'string'
      && (requestedPath === roleHome || requestedPath.startsWith(`${roleHome}/`))
      ? requestedPath
      : roleHome
    return <Navigate to={destination} replace />
  }
  if (user && identityIssue) return <IdentityState issue={identityIssue} message={identityError} onRetry={() => void refreshIdentity()} onSignOut={() => void signOut()} />
  if (!user && identityIssue === 'data_unavailable') return <IdentityState issue={identityIssue} message={identityError} onRetry={() => void refreshIdentity()} onSignOut={() => void signOut()} />
  if (user) return <IdentityState issue="missing_role" message={null} onRetry={() => void refreshIdentity()} onSignOut={() => void signOut()} />

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLocalError(null)
    clearAuthError()
    const emailValidation = validateEmail(email)
    if (emailValidation) { setLocalError(emailValidation); return }
    if (!password) { setLocalError('Password is required.'); return }
    setSubmitting(true)
    try { await signIn(email, password) }
    finally { setSubmitting(false) }
  }

  const displayedError = localError || authError

  return (
    <main className="state-page">
      <form className="login-card" onSubmit={handleSubmit} noValidate>
        <div className="brand-mark">PS</div>
        <p className="eyebrow">PS-5 Auto Management System · Shivamogga</p>
        <h1>Sign in</h1>
        <p className="page-description">Use your authorized Passenger, Driver, Traffic Police, or Administrator account.</p>
        {displayedError && <p className="auth-error" role="alert">{displayedError}</p>}
        <label>
          Email
          <input
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(event) => { setEmail(event.target.value); setLocalError(null) }}
            placeholder="name@example.com"
          />
        </label>
        <label>
          Password
          <div className="auth-password-wrap">
            <input
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => { setPassword(event.target.value); setLocalError(null) }}
            />
            <button
              type="button"
              className="auth-toggle-visibility"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
        </label>
        <div className="auth-links-row">
          <Link className="auth-text-link" to="/forgot-password" onClick={clearAuthError}>Forgot password?</Link>
          <Link className="auth-text-link" to="/register" onClick={clearAuthError}>Create account</Link>
        </div>
        <button className="login-submit" disabled={submitting}>{submitting ? 'Signing in…' : 'Sign in'}</button>
        <p className="state-note">
          Public signup is available for Passengers and Auto Drivers. Admin and Traffic Police accounts are provisioned only through authorised administrative workflows.
        </p>
      </form>
    </main>
  )
}

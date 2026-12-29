import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/useAuth'
import { validatePasswordConfirmation, validateStrongPassword } from '../auth/auth-validation'
import { ConfigurationState, LoadingState } from '../components/common/StateViews'

export function ResetPasswordPage() {
  const { user, role, loading, configurationError, updatePassword, authError, clearAuthError } = useAuth()
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const [updated, setUpdated] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  if (loading) return <LoadingState label="Verifying recovery session…" />
  if (configurationError) return <ConfigurationState message={configurationError} />

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLocalError(null)
    clearAuthError()

    const passError = validateStrongPassword(password)
    if (passError) { setLocalError(passError); return }
    const confirmError = validatePasswordConfirmation(password, confirmPassword)
    if (confirmError) { setLocalError(confirmError); return }

    setSubmitting(true)
    try {
      const res = await updatePassword(password)
      if (!res.ok) {
        setLocalError(res.error || 'Could not update password.')
        return
      }
      setUpdated(true)
      setPassword('')
      setConfirmPassword('')
    } finally {
      setSubmitting(false)
    }
  }

  if (!user && !updated) {
    return (
      <main className="state-page">
        <section className="login-card" role="alert">
          <div className="brand-mark">PS</div>
          <p className="eyebrow">PS-5 Account Recovery</p>
          <h1>Recovery link required</h1>
          <p className="page-description">
            No active password-recovery session was found. Your reset link may have expired or already been used.
          </p>
          <div className="auth-links-row">
            <Link className="auth-text-link" to="/forgot-password">Request a new recovery link</Link>
            <Link className="auth-text-link" to="/login">Back to sign in</Link>
          </div>
        </section>
      </main>
    )
  }

  const displayedError = localError || authError

  return (
    <main className="state-page">
      <form className="login-card" onSubmit={handleSubmit} noValidate>
        <div className="brand-mark">PS</div>
        <p className="eyebrow">PS-5 Account Recovery</p>
        <h1>Set a new password</h1>
        <p className="page-description">Choose a strong new password for {user?.email || 'your account'}.</p>

        {displayedError && <p className="auth-error" role="alert">{displayedError}</p>}
        {updated && (
          <div className="auth-success" role="status">
            <p>Your password has been updated.</p>
            <button
              type="button"
              className="login-submit"
              onClick={() => navigate(role ? `/${role}` : '/login', { replace: true })}
            >
              {role ? 'Continue to dashboard' : 'Go to sign in'}
            </button>
          </div>
        )}

        {!updated && (
          <>
            <label>
              New password
              <div className="auth-password-wrap">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Min 8 chars, upper, lower, number, symbol"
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
            <label>
              Confirm new password
              <div className="auth-password-wrap">
                <input
                  type={showConfirm ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                />
                <button
                  type="button"
                  className="auth-toggle-visibility"
                  aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                  aria-pressed={showConfirm}
                  onClick={() => setShowConfirm((prev) => !prev)}
                >
                  {showConfirm ? 'Hide' : 'Show'}
                </button>
              </div>
            </label>
            <button className="login-submit" disabled={submitting}>
              {submitting ? 'Updating password…' : 'Update password'}
            </button>
          </>
        )}

        <div className="auth-links-row">
          <Link className="auth-text-link" to="/login">Back to sign in</Link>
        </div>
      </form>
    </main>
  )
}

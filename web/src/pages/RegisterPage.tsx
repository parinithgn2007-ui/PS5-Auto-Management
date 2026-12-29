import { useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/useAuth'
import { type PublicRegistrationRole, validateRegistrationInput } from '../auth/auth-validation'
import { ConfigurationState, LoadingState } from '../components/common/StateViews'

export function RegisterPage() {
  const { user, role: activeRole, loading, configurationError, signUp, authError, clearAuthError } = useAuth()
  const navigate = useNavigate()

  const [accountType, setAccountType] = useState<PublicRegistrationRole>('passenger')
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [acceptedTerms, setAcceptedTerms] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  if (loading) return <LoadingState />
  if (configurationError) return <ConfigurationState message={configurationError} />
  if (user && activeRole && !successMessage) {
    return <Navigate to={activeRole === 'driver' ? '/driver/profile' : `/${activeRole}`} replace />
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLocalError(null)
    setSuccessMessage(null)
    clearAuthError()

    const validation = validateRegistrationInput({
      fullName,
      email,
      phone,
      password,
      confirmPassword,
      role: accountType,
      acceptedTerms,
    })
    if (validation.error || !validation.normalizedPhone) {
      setLocalError(validation.error ?? 'Check your registration details.')
      return
    }

    setSubmitting(true)
    try {
      const result = await signUp({
        fullName,
        email,
        phone: validation.normalizedPhone,
        password,
        role: accountType,
        acceptedTerms,
      })
      if (!result.ok) {
        setLocalError(result.error || 'Registration could not be completed.')
        return
      }
      if (result.requiresEmailVerification) {
        setSuccessMessage(
          `Your ${accountType} account has been created. Please verify your email address (${email.trim().toLowerCase()}), then sign in to continue.`,
        )
        return
      }
      navigate(accountType === 'driver' ? '/driver/profile' : '/passenger', { replace: true })
    } finally {
      setSubmitting(false)
    }
  }

  const displayedError = localError || authError

  return (
    <main className="state-page">
      <form className="login-card login-card-wide" onSubmit={handleSubmit} noValidate>
        <div className="brand-mark">PS</div>
        <p className="eyebrow">PS-5 Auto Management System · Shivamogga</p>
        <h1>Create an account</h1>
        <p className="page-description">Register as a Citizen / Passenger or an Auto Driver. Staff accounts require administrative provisioning.</p>

        <div className="auth-role-tabs" role="radiogroup" aria-label="Account type">
          <button
            type="button"
            role="radio"
            aria-checked={accountType === 'passenger'}
            className={accountType === 'passenger' ? 'auth-role-tab active' : 'auth-role-tab'}
            onClick={() => setAccountType('passenger')}
          >
            <strong>Passenger</strong>
            <span>Book rides & track trips</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={accountType === 'driver'}
            className={accountType === 'driver' ? 'auth-role-tab active' : 'auth-role-tab'}
            onClick={() => setAccountType('driver')}
          >
            <strong>Auto Driver</strong>
            <span>Onboard & verify vehicle</span>
          </button>
        </div>

        {displayedError && <p className="auth-error" role="alert">{displayedError}</p>}
        {successMessage && <p className="auth-success" role="status">{successMessage}</p>}

        <label>
          Full name
          <input
            type="text"
            autoComplete="name"
            required
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            placeholder="e.g. Rajesh Kumar"
          />
        </label>
        <label>
          Email
          <input
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@example.com"
          />
        </label>
        <label>
          Phone number
          <input
            type="tel"
            autoComplete="tel"
            required
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder="10-digit mobile or +919876543210"
          />
        </label>
        <label>
          Password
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
          Confirm password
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

        <label className="auth-checkbox">
          <input
            type="checkbox"
            checked={acceptedTerms}
            onChange={(event) => setAcceptedTerms(event.target.checked)}
          />
          <span>I accept the PS-5 Shivamogga Terms of Service and Privacy Policy.</span>
        </label>

        <button className="login-submit" disabled={submitting}>
          {submitting ? 'Creating account…' : `Register as ${accountType === 'driver' ? 'Auto Driver' : 'Passenger'}`}
        </button>

        <div className="auth-links-row">
          <span>Already have an account?</span>
          <Link className="auth-text-link" to="/login" onClick={clearAuthError}>Sign in</Link>
        </div>
        <p className="state-note">
          {accountType === 'driver'
            ? 'New driver registrations start in pending status until Police document review and Administrator verification are completed.'
            : 'Public signup assigns only the canonical driver or passenger role via trusted backend provisioning.'}
        </p>
      </form>
    </main>
  )
}

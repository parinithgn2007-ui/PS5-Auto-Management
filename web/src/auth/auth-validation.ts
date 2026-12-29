export type PublicRegistrationRole = 'driver' | 'passenger'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const PHONE_PATTERN = /^\+?[1-9]\d{7,14}$/

export function validateEmail(email: string): string | null {
  const trimmed = email.trim().toLowerCase()
  if (!trimmed) return 'Email address is required.'
  if (trimmed.length > 254 || !EMAIL_PATTERN.test(trimmed)) return 'Enter a valid email address.'
  return null
}

export function normalizeAndValidatePhone(phone: string): { value: string | null; error: string | null } {
  const compact = phone.trim().replace(/[\s()-]+/g, '')
  if (!compact) return { value: null, error: 'Phone number is required.' }
  const normalized = /^\d{10}$/.test(compact) ? `+91${compact}` : compact
  if (!PHONE_PATTERN.test(normalized)) {
    return { value: null, error: 'Enter a valid phone number (e.g. 10-digit mobile or +91 format).' }
  }
  return { value: normalized, error: null }
}

export function validateStrongPassword(password: string): string | null {
  if (!password) return 'Password is required.'
  if (password.length < 8 || password.length > 128) return 'Password must be between 8 and 128 characters.'
  if (!/[a-z]/.test(password)) return 'Password must contain at least one lowercase letter.'
  if (!/[A-Z]/.test(password)) return 'Password must contain at least one uppercase letter.'
  if (!/\d/.test(password)) return 'Password must contain at least one number.'
  if (!/[^A-Za-z0-9]/.test(password)) return 'Password must contain at least one special character.'
  return null
}

export function validatePasswordConfirmation(password: string, confirmPassword: string): string | null {
  if (!confirmPassword) return 'Please confirm your password.'
  if (password !== confirmPassword) return 'Passwords do not match.'
  return null
}

export function validateRegistrationInput(input: {
  fullName: string
  email: string
  phone: string
  password: string
  confirmPassword: string
  role: string
  acceptedTerms: boolean
}): { error: string | null; normalizedPhone: string | null } {
  const trimmedName = input.fullName.trim()
  if (trimmedName.length < 2 || trimmedName.length > 120) {
    return { error: 'Full name must be between 2 and 120 characters.', normalizedPhone: null }
  }
  const emailError = validateEmail(input.email)
  if (emailError) return { error: emailError, normalizedPhone: null }

  const phoneResult = normalizeAndValidatePhone(input.phone)
  if (phoneResult.error || !phoneResult.value) {
    return { error: phoneResult.error ?? 'Phone number is invalid.', normalizedPhone: null }
  }

  const passwordError = validateStrongPassword(input.password)
  if (passwordError) return { error: passwordError, normalizedPhone: null }

  const confirmError = validatePasswordConfirmation(input.password, input.confirmPassword)
  if (confirmError) return { error: confirmError, normalizedPhone: null }

  if (input.role !== 'driver' && input.role !== 'passenger') {
    return { error: 'Public registration is permitted only for Driver or Passenger accounts.', normalizedPhone: null }
  }
  if (!input.acceptedTerms) {
    return { error: 'You must accept the terms and privacy policy before creating an account.', normalizedPhone: null }
  }
  return { error: null, normalizedPhone: phoneResult.value }
}

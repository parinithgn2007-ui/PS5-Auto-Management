import { createContext } from 'react'
import type { AuthState } from '../types/auth'
import type { PublicRegistrationRole } from './auth-validation'

export interface SignUpInput {
  fullName: string
  email: string
  phone: string
  password: string
  role: PublicRegistrationRole
  acceptedTerms: boolean
}

export interface AuthActionResult {
  ok: boolean
  error?: string
  requiresEmailVerification?: boolean
  role?: PublicRegistrationRole
}

export interface AuthContextValue extends AuthState {
  signIn: (email: string, password: string) => Promise<void>
  signUp: (input: SignUpInput) => Promise<AuthActionResult>
  resendSignupConfirmation: (email: string) => Promise<AuthActionResult>
  resetPassword: (email: string) => Promise<AuthActionResult>
  updatePassword: (newPassword: string) => Promise<AuthActionResult>
  signOut: () => Promise<void>
  refreshIdentity: () => Promise<void>
  clearAuthError: () => void
  authError: string | null
}

export const AuthContext = createContext<AuthContextValue | null>(null)

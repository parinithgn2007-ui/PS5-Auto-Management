import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import {
  AUTH_STEP_TIMEOUT_MS,
  extractEdgeFunctionError,
  isSessionExpiredErrorText,
  isSessionTokenExpiringSoon,
  refreshAccessTokenDeduped,
  RequestTimeoutError,
  SESSION_EXPIRED_MESSAGE,
  setSessionExpiredHandler,
  withTimeout,
} from '../components/common/edge-function-utils'
import { supabase, supabaseConfigurationError } from '../lib/supabase'
import { roleNames, type RoleKey } from '../types/navigation'
import type { AuthState, Profile } from '../types/auth'
import { AuthContext, type AuthActionResult, type SignUpInput } from './auth-context'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    role: null,
    profile: null,
    loading: Boolean(supabase),
    passwordRecovery: false,
    configurationError: supabaseConfigurationError,
    identityIssue: null,
    identityError: null,
  })
  const [authError, setAuthError] = useState<string | null>(null)
  const identityVersion = useRef(0)
  const handlingExpiryRef = useRef(false)

  const handleExpiredSession = useCallback(async (reason = SESSION_EXPIRED_MESSAGE) => {
    if (handlingExpiryRef.current) return
    handlingExpiryRef.current = true
    ++identityVersion.current
    try {
      await supabase?.auth.signOut({ scope: 'local' }).catch(() => undefined)
    } finally {
      setState({
        user: null,
        role: null,
        profile: null,
        loading: false,
        passwordRecovery: false,
        configurationError: supabaseConfigurationError,
        identityIssue: null,
        identityError: null,
      })
      setAuthError(reason)
    }
  }, [])

  const loadIdentity = useCallback(async (session: Session | null, version?: number, recoveryOverride?: boolean) => {
    const requestVersion = version ?? ++identityVersion.current
    if (requestVersion !== identityVersion.current) return
    if (!session || !supabase) {
      setState({
        user: session?.user ?? null,
        role: null,
        profile: null,
        loading: false,
        passwordRecovery: false,
        configurationError: supabaseConfigurationError,
        identityIssue: null,
        identityError: null,
      })
      return
    }
    handlingExpiryRef.current = false
    setState((current) => {
      const sameActiveUser = current.user?.id === session.user.id && current.role !== null && !current.identityIssue
      if (sameActiveUser) {
        return {
          ...current,
          user: session.user,
          loading: false,
          passwordRecovery: recoveryOverride ?? current.passwordRecovery,
        }
      }
      return {
        user: session.user,
        role: null,
        profile: null,
        loading: true,
        passwordRecovery: recoveryOverride ?? current.passwordRecovery,
        configurationError: null,
        identityIssue: null,
        identityError: null,
      }
    })
    try {
      const [profileResult, roleResult] = await withTimeout(
        Promise.all([
          supabase.from('profiles')
            .select('id, display_name, account_status')
            .eq('id', session.user.id)
            .maybeSingle(),
          // M1 RLS exposes only this user's active role. revoked_at is not granted
          // as a selectable column to authenticated clients, so do not filter it here.
          supabase.from('user_roles')
            .select('role')
            .eq('user_id', session.user.id)
            .maybeSingle(),
        ]),
        AUTH_STEP_TIMEOUT_MS,
        'Loading your profile and role timed out. Check your connection and retry.',
      )
      if (requestVersion !== identityVersion.current) return
      if (profileResult.error || roleResult.error) {
        console.error('PS-5 identity lookup failed', {
          profileCode: profileResult.error?.code ?? null,
          roleCode: roleResult.error?.code ?? null,
        })
        setState((current) => ({
          user: session.user,
          role: null,
          profile: null,
          loading: false,
          passwordRecovery: recoveryOverride ?? current.passwordRecovery,
          configurationError: null,
          identityIssue: 'data_unavailable',
          identityError: 'The profile or role data could not be read. Confirm Migration 1 is applied and its authenticated read policies are available, then retry.',
        }))
        return
      }
      const profile = profileResult.data as Profile | null
      const roleValue = roleResult.data?.role
      const role = roleNames.includes(roleValue as RoleKey) ? roleValue as RoleKey : null
      let identityIssue: AuthState['identityIssue'] = null
      if (!profile) identityIssue = 'missing_profile'
      else if (profile.account_status !== 'active') identityIssue = 'inactive_account'
      else if (!role) identityIssue = 'missing_role'
      setState((current) => ({
        user: session.user,
        role: identityIssue ? null : role,
        profile,
        loading: false,
        passwordRecovery: recoveryOverride ?? current.passwordRecovery,
        configurationError: null,
        identityIssue,
        identityError: null,
      }))
    } catch (error) {
      if (requestVersion !== identityVersion.current) return
      console.error('PS-5 identity request failed', error)
      const isTimeout = error instanceof RequestTimeoutError
      setState((current) => ({
        user: session.user,
        role: null,
        profile: null,
        loading: false,
        passwordRecovery: recoveryOverride ?? current.passwordRecovery,
        configurationError: null,
        identityIssue: 'data_unavailable',
        identityError: isTimeout
          ? error.message
          : 'Supabase could not be reached while loading your profile and role. Check the connection and retry.',
      }))
    }
  }, [])

  useEffect(() => {
    setSessionExpiredHandler(handleExpiredSession)
    return () => { setSessionExpiredHandler(null) }
  }, [handleExpiredSession])

  useEffect(() => {
    if (!supabase) {
      return
    }
    const client = supabase
    let active = true
    let restoringInitialSession = true
    const initialVersion = ++identityVersion.current

    const restoreSession = async () => {
      try {
        const { data, error } = await withTimeout(
          client.auth.getSession(),
          AUTH_STEP_TIMEOUT_MS,
          'Checking your saved Supabase session timed out. Please retry or sign in again.',
        )
        if (!active || initialVersion !== identityVersion.current) return
        if (error) {
          if (isSessionExpiredErrorText(error.message)) {
            await handleExpiredSession(SESSION_EXPIRED_MESSAGE)
            return
          }
          setState((current) => ({
            ...current,
            loading: false,
            identityIssue: 'data_unavailable',
            identityError: 'The saved Supabase session could not be restored. Sign in again or retry.',
          }))
          return
        }

        let activeSession = data.session
        if (activeSession && isSessionTokenExpiringSoon(activeSession)) {
          const freshToken = await refreshAccessTokenDeduped(client)
          if (!active || initialVersion !== identityVersion.current) return
          if (!freshToken) {
            await handleExpiredSession(SESSION_EXPIRED_MESSAGE)
            return
          }
          const refreshed = await withTimeout(
            client.auth.getSession(),
            AUTH_STEP_TIMEOUT_MS,
            'Session restoration timed out.',
          )
          activeSession = refreshed.data.session
        }

        if (activeSession) {
          const { error: userError } = await withTimeout(
            client.auth.getUser(),
            AUTH_STEP_TIMEOUT_MS,
            'Session verification timed out. Check your connection and retry.',
          )
          if (!active || initialVersion !== identityVersion.current) return
          if (userError && (userError.status === 401 || userError.status === 403 || isSessionExpiredErrorText(userError.message))) {
            const freshToken = await refreshAccessTokenDeduped(client)
            if (!active || initialVersion !== identityVersion.current) return
            if (!freshToken) {
              await handleExpiredSession(SESSION_EXPIRED_MESSAGE)
              return
            }
            const refreshed = await withTimeout(
              client.auth.getSession(),
              AUTH_STEP_TIMEOUT_MS,
              'Session restoration timed out.',
            )
            activeSession = refreshed.data.session
          }
        }

        if (active && initialVersion === identityVersion.current) {
          await loadIdentity(activeSession, initialVersion)
        }
      } catch (error: unknown) {
        if (!active || initialVersion !== identityVersion.current) return
        console.error('PS-5 session restoration failed', error)
        setState((current) => ({
          ...current,
          loading: false,
          identityIssue: 'data_unavailable',
          identityError: error instanceof RequestTimeoutError
            ? error.message
            : 'The saved Supabase session could not be restored. Check the connection and retry.',
        }))
      } finally {
        restoringInitialSession = false
      }
    }

    void restoreSession()

    const pendingAuthTimers = new Set<number>()
    const { data: listener } = client.auth.onAuthStateChange((event, session) => {
      if (event === 'INITIAL_SESSION' && restoringInitialSession) {
        return
      }
      const recovery = event === 'PASSWORD_RECOVERY' ? true : event === 'SIGNED_OUT' ? false : undefined
      // Leave Supabase's auth callback before querying tables to avoid re-entering its auth lock.
      const timerId = window.setTimeout(() => {
        pendingAuthTimers.delete(timerId)
        if (!active) return
        const version = ++identityVersion.current
        if (event === 'SIGNED_OUT') {
          void loadIdentity(null, version, false)
          return
        }
        void loadIdentity(session, version, recovery)
      }, 0)
      pendingAuthTimers.add(timerId)
    })

    const onStorageSync = (event: StorageEvent) => {
      if (!active || !event.key || !event.key.includes('-auth-token')) return
      if (event.newValue === null) {
        void handleExpiredSession('You were signed out in another tab. Sign in again to continue.')
        return
      }
      const version = ++identityVersion.current
      void withTimeout(client.auth.getSession(), AUTH_STEP_TIMEOUT_MS, 'Cross-tab session check timed out.')
        .then(({ data }) => {
          if (active && version === identityVersion.current) {
            void loadIdentity(data.session, version)
          }
        })
        .catch(() => undefined)
    }
    window.addEventListener('storage', onStorageSync)

    return () => {
      active = false
      for (const timerId of pendingAuthTimers) window.clearTimeout(timerId)
      pendingAuthTimers.clear()
      listener.subscription.unsubscribe()
      window.removeEventListener('storage', onStorageSync)
    }
  }, [handleExpiredSession, loadIdentity])

  const clearAuthError = useCallback(() => setAuthError(null), [])

  const signIn = useCallback(async (email: string, password: string) => {
    setAuthError(null)
    if (!supabase) { setAuthError(supabaseConfigurationError); return }
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password })
      if (error) { setAuthError(error.message); return }
      if (!data.session) { setAuthError('Supabase did not return an authenticated session. Try signing in again.'); return }
      await loadIdentity(data.session, undefined, false)
    } catch {
      setAuthError('Supabase could not complete sign-in. Check the connection and try again.')
    }
  }, [loadIdentity])

  const resendSignupConfirmation = useCallback(async (email: string): Promise<AuthActionResult> => {
    setAuthError(null)
    if (!supabase) {
      const msg = supabaseConfigurationError ?? 'Supabase configuration is missing.'
      setAuthError(msg)
      return { ok: false, error: msg }
    }
    const normalizedEmail = email.trim().toLowerCase()
    if (!normalizedEmail) {
      const msg = 'Enter your registered email address first.'
      setAuthError(msg)
      return { ok: false, error: msg }
    }
    try {
      const { error } = await supabase.auth.resend({ type: 'signup', email: normalizedEmail })
      if (error) {
        setAuthError(error.message)
        return { ok: false, error: error.message }
      }
      return { ok: true }
    } catch {
      const msg = 'Could not resend the confirmation email. Wait a minute and try again.'
      setAuthError(msg)
      return { ok: false, error: msg }
    }
  }, [])

  const signUp = useCallback(async (input: SignUpInput): Promise<AuthActionResult> => {
    setAuthError(null)
    if (!supabase) {
      const msg = supabaseConfigurationError ?? 'Supabase configuration is missing.'
      setAuthError(msg)
      return { ok: false, error: msg }
    }
    try {
      const { data, error } = await supabase.functions.invoke('register-account', {
        body: {
          fullName: input.fullName.trim(),
          email: input.email.trim().toLowerCase(),
          phone: input.phone.trim(),
          password: input.password,
          role: input.role,
          acceptedTerms: input.acceptedTerms,
        },
      })
      if (error) {
        const msg = await extractEdgeFunctionError(error)
        setAuthError(msg)
        return { ok: false, error: msg }
      }
      const payload = (data ?? {}) as { requiresEmailVerification?: unknown; role?: unknown }
      const requiresEmailVerification = payload.requiresEmailVerification === true
      if (!requiresEmailVerification) {
        const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
          email: input.email.trim().toLowerCase(),
          password: input.password,
        })
        if (signInError || !signInData.session) {
          const msg = signInError?.message || 'Account created. Sign in with your new credentials.'
          return { ok: true, requiresEmailVerification: true, role: input.role, error: msg }
        }
        await loadIdentity(signInData.session, undefined, false)
      }
      return { ok: true, requiresEmailVerification, role: input.role }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Registration could not be completed.'
      setAuthError(msg)
      return { ok: false, error: msg }
    }
  }, [loadIdentity])

  const resetPassword = useCallback(async (email: string): Promise<AuthActionResult> => {
    setAuthError(null)
    if (!supabase) {
      const msg = supabaseConfigurationError ?? 'Supabase configuration is missing.'
      setAuthError(msg)
      return { ok: false, error: msg }
    }
    try {
      const redirectTo = `${window.location.origin}/reset-password`
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo })
      if (error) {
        setAuthError(error.message)
        return { ok: false, error: error.message }
      }
      return { ok: true }
    } catch {
      const msg = 'Could not send the password recovery email. Check your connection and try again.'
      setAuthError(msg)
      return { ok: false, error: msg }
    }
  }, [])

  const updatePassword = useCallback(async (newPassword: string): Promise<AuthActionResult> => {
    setAuthError(null)
    if (!supabase) {
      const msg = supabaseConfigurationError ?? 'Supabase configuration is missing.'
      setAuthError(msg)
      return { ok: false, error: msg }
    }
    try {
      const { data, error } = await supabase.auth.updateUser({ password: newPassword })
      if (error) {
        setAuthError(error.message)
        return { ok: false, error: error.message }
      }
      setState((current) => ({ ...current, passwordRecovery: false }))
      if (data.user) {
        const { data: sessionData } = await supabase.auth.getSession()
        if (sessionData.session) await loadIdentity(sessionData.session, undefined, false)
      }
      return { ok: true }
    } catch {
      const msg = 'Could not update your password. Request a new recovery link and try again.'
      setAuthError(msg)
      return { ok: false, error: msg }
    }
  }, [loadIdentity])

  const signOut = useCallback(async () => {
    setAuthError(null)
    if (!supabase) return
    try {
      const { error } = await supabase.auth.signOut()
      if (error) {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
      }
      await loadIdentity(null, undefined, false)
    } catch {
      await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
      await loadIdentity(null, undefined, false)
    }
  }, [loadIdentity])

  const refreshIdentity = useCallback(async () => {
    setAuthError(null)
    if (!supabase) return
    try {
      const { data, error } = await supabase.auth.getSession()
      if (error) {
        if (isSessionExpiredErrorText(error.message)) {
          await handleExpiredSession(SESSION_EXPIRED_MESSAGE)
          return
        }
        throw error
      }
      let activeSession = data.session
      if (activeSession && isSessionTokenExpiringSoon(activeSession)) {
        const freshToken = await refreshAccessTokenDeduped(supabase)
        if (!freshToken) {
          await handleExpiredSession(SESSION_EXPIRED_MESSAGE)
          return
        }
        activeSession = (await supabase.auth.getSession()).data.session
      }
      await loadIdentity(activeSession)
    } catch {
      setState((current) => ({
        ...current,
        loading: false,
        identityIssue: 'data_unavailable',
        identityError: 'Supabase could not refresh your account access. Check the connection and retry.',
      }))
    }
  }, [handleExpiredSession, loadIdentity])

  const value = useMemo(
    () => ({ ...state, signIn, signUp, resendSignupConfirmation, resetPassword, updatePassword, signOut, refreshIdentity, clearAuthError, authError }),
    [state, signIn, signUp, resendSignupConfirmation, resetPassword, updatePassword, signOut, refreshIdentity, clearAuthError, authError],
  )
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

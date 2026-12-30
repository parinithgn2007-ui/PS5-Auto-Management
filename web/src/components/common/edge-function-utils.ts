export const SESSION_EXPIRED_MESSAGE = 'Your Supabase session has expired. Please sign in again.'
export const DEFAULT_EDGE_FUNCTION_TIMEOUT_MS = 20_000
export const AUTH_STEP_TIMEOUT_MS = 10_000

const TOKEN_EXPIRY_BUFFER_MS = 30_000
const SESSION_INVALID_PATTERN = /supabase session is invalid or expired|valid bearer session is required|invalid jwt|jwt expired|session_not_found|refresh_token_not_found|invalid_grant/i

export class RequestTimeoutError extends Error {
  constructor(message = 'The request timed out. Please check your connection and try again.') {
    super(message)
    this.name = 'RequestTimeoutError'
  }
}

export async function withTimeout<T>(
  operation: PromiseLike<T>,
  timeoutMs: number,
  timeoutMessage = 'The request timed out. Please check your connection and try again.',
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return await operation
  }
  let timerId: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve(operation),
      new Promise<never>((_, reject) => {
        timerId = setTimeout(() => reject(new RequestTimeoutError(timeoutMessage)), timeoutMs)
      }),
    ])
  } finally {
    if (timerId !== undefined) clearTimeout(timerId)
  }
}

export interface AuthSessionLike {
  access_token?: string | null
  refresh_token?: string | null
  expires_at?: number | null
}

export interface EdgeFunctionClient {
  auth: {
    getSession: () => Promise<{ data: { session: AuthSessionLike | null }; error: unknown }>
    refreshSession: () => Promise<{ data: { session: AuthSessionLike | null }; error: unknown }>
  }
  functions: {
    invoke: (
      functionName: string,
      options: { body: Record<string, unknown>; headers?: Record<string, string> },
    ) => Promise<{ data: unknown; error: unknown }>
  }
}

let sessionExpiredHandler: ((reason?: string) => void | Promise<void>) | null = null
let inFlightRefreshPromise: Promise<string | null> | null = null

export function setSessionExpiredHandler(handler: ((reason?: string) => void | Promise<void>) | null): void {
  sessionExpiredHandler = handler
}

export function isSessionExpiredErrorText(message: string | null | undefined): boolean {
  return Boolean(message && SESSION_INVALID_PATTERN.test(message))
}

function decodeJwtExpirySeconds(accessToken: string): number | null {
  try {
    const parts = accessToken.split('.')
    if (parts.length !== 3) return null
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const jsonText = typeof atob === 'function' ? atob(padded) : ''
    if (!jsonText) return null
    const payload: unknown = JSON.parse(jsonText)
    if (isRecord(payload) && typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp
    }
  } catch {
    // Ignore malformed JWT segments; server remains authoritative.
  }
  return null
}

export function isSessionTokenExpiringSoon(
  session: AuthSessionLike | null | undefined,
  nowMs = Date.now(),
  bufferMs = TOKEN_EXPIRY_BUFFER_MS,
): boolean {
  if (!session?.access_token) return true
  const expiresAtSec = typeof session.expires_at === 'number' && Number.isFinite(session.expires_at)
    ? session.expires_at
    : decodeJwtExpirySeconds(session.access_token)
  if (expiresAtSec === null) return false
  return expiresAtSec * 1000 <= nowMs + bufferMs
}

export async function refreshAccessTokenDeduped(
  client: EdgeFunctionClient,
  timeoutMs = AUTH_STEP_TIMEOUT_MS,
): Promise<string | null> {
  if (!inFlightRefreshPromise) {
    inFlightRefreshPromise = withTimeout(
      client.auth.refreshSession(),
      timeoutMs,
      'Supabase session refresh timed out. Please try again.',
    )
      .then(({ data, error }) => {
        if (error || !data.session?.access_token) return null
        return data.session.access_token
      })
      .catch(() => null)
      .finally(() => {
        inFlightRefreshPromise = null
      })
  }
  return await inFlightRefreshPromise
}

async function getValidAccessToken(
  client: EdgeFunctionClient,
  forceRefresh = false,
  authTimeoutMs = AUTH_STEP_TIMEOUT_MS,
): Promise<string | null> {
  if (!forceRefresh) {
    try {
      const { data, error } = await withTimeout(
        client.auth.getSession(),
        authTimeoutMs,
        'Supabase session check timed out.',
      )
      if (!error && data.session?.access_token && !isSessionTokenExpiringSoon(data.session)) {
        return data.session.access_token
      }
    } catch {
      // Fall through to deduped refresh attempt.
    }
  }
  return await refreshAccessTokenDeduped(client, authTimeoutMs)
}

function getHttpErrorStatus(error: unknown): number | null {
  if (!isRecord(error) || !('context' in error)) return null
  const context = error.context
  if (isRecord(context) && typeof context.status === 'number') return context.status
  return null
}

export async function invokeAuthenticatedEdgeFunction(
  client: EdgeFunctionClient,
  functionName: string,
  body: Record<string, unknown>,
  options?: { timeoutMs?: number; authTimeoutMs?: number },
): Promise<{
  data: unknown
  error: unknown
  errorMessage: string | null
  sessionExpired: boolean
  httpStatus: number | null
  timedOut?: boolean
}> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_EDGE_FUNCTION_TIMEOUT_MS
  const authTimeoutMs = options?.authTimeoutMs ?? AUTH_STEP_TIMEOUT_MS
  const token = await getValidAccessToken(client, false, authTimeoutMs)
  if (!token) {
    await sessionExpiredHandler?.(SESSION_EXPIRED_MESSAGE)
    return { data: null, error: new Error(SESSION_EXPIRED_MESSAGE), errorMessage: SESSION_EXPIRED_MESSAGE, sessionExpired: true, httpStatus: 401 }
  }

  let first: { data: unknown; error: unknown }
  try {
    first = await withTimeout(
      client.functions.invoke(functionName, {
        body,
        headers: { Authorization: `Bearer ${token}` },
      }),
      timeoutMs,
      'The server took too long to respond. Please check your connection and retry.',
    )
  } catch (err) {
    const timedOut = err instanceof RequestTimeoutError
    const errorMessage = err instanceof Error && err.message ? err.message : 'Edge Function request failed'
    return { data: null, error: err, errorMessage, sessionExpired: false, httpStatus: timedOut ? 408 : null, timedOut }
  }
  if (!first.error) {
    return { data: first.data, error: null, errorMessage: null, sessionExpired: false, httpStatus: 200 }
  }

  const firstMessage = await extractEdgeFunctionError(first.error)
  const firstStatus = getHttpErrorStatus(first.error)
  if (firstStatus !== 401 && !isSessionExpiredErrorText(firstMessage)) {
    return { data: null, error: first.error, errorMessage: firstMessage, sessionExpired: false, httpStatus: firstStatus }
  }

  // Retry once after forcing a single deduplicated refresh-token exchange.
  const refreshedToken = await getValidAccessToken(client, true, authTimeoutMs)
  if (!refreshedToken) {
    await sessionExpiredHandler?.(SESSION_EXPIRED_MESSAGE)
    return { data: null, error: new Error(SESSION_EXPIRED_MESSAGE), errorMessage: SESSION_EXPIRED_MESSAGE, sessionExpired: true, httpStatus: 401 }
  }

  let retry: { data: unknown; error: unknown }
  try {
    retry = await withTimeout(
      client.functions.invoke(functionName, {
        body,
        headers: { Authorization: `Bearer ${refreshedToken}` },
      }),
      timeoutMs,
      'The server took too long to respond. Please check your connection and retry.',
    )
  } catch (err) {
    const timedOut = err instanceof RequestTimeoutError
    const errorMessage = err instanceof Error && err.message ? err.message : 'Edge Function request failed'
    return { data: null, error: err, errorMessage, sessionExpired: false, httpStatus: timedOut ? 408 : null, timedOut }
  }
  if (!retry.error) {
    return { data: retry.data, error: null, errorMessage: null, sessionExpired: false, httpStatus: 200 }
  }

  const retryMessage = await extractEdgeFunctionError(retry.error)
  const retryStatus = getHttpErrorStatus(retry.error)
  if (retryStatus === 401 || isSessionExpiredErrorText(retryMessage)) {
    await sessionExpiredHandler?.(SESSION_EXPIRED_MESSAGE)
    return { data: null, error: new Error(SESSION_EXPIRED_MESSAGE), errorMessage: SESSION_EXPIRED_MESSAGE, sessionExpired: true, httpStatus: 401 }
  }
  return { data: null, error: retry.error, errorMessage: retryMessage, sessionExpired: false, httpStatus: retryStatus }
}

export function createClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  throw new Error('Secure UUID generation is unavailable in this browser.')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export async function extractEdgeFunctionError(error: unknown): Promise<string> {
  if (isRecord(error) && 'context' in error) {
    const context = error.context
    if (context instanceof Response) {
      try {
        const cloned = context.clone()
        const payload: unknown = await cloned.json()
        if (isRecord(payload) && typeof payload.error === 'string' && payload.error.trim()) {
          return typeof payload.code === 'string' && payload.code.trim()
            ? `${payload.error.trim()} (${payload.code.trim()})`
            : payload.error.trim()
        }
      } catch {
        // Fall back to standard Error message when response body is not JSON.
      }
    }
  }
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  return 'Edge Function unavailable'
}

export function summarizeActionResponse(data: unknown): string {
  if (!isRecord(data)) return 'Request completed. Refresh the records to check the resulting state.'
  if (typeof data.pickupOtp === 'string') {
    return `Pickup OTP: ${data.pickupOtp}. Expires in ${String(data.expiresInSeconds ?? 300)} seconds; share it only with your confirmed driver at pickup.`
  }
  if (typeof data.token === 'string') {
    return `Opaque QR credential issued (${String(data.credentialId ?? 'active')}): ${data.token}. Treat this token as private; no QR image is rendered here.`
  }
  if (typeof data.verified === 'boolean') {
    return data.verified ? 'Pickup OTP verified by the trusted backend. Ride started.' : 'Pickup OTP did not match.'
  }
  if (typeof data.grantId === 'string' && typeof data.expiresAt === 'string') {
    return `Inspection document access granted (${data.grantId}) until ${new Date(data.expiresAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}.`
  }
  if (typeof data.grantId === 'string' && typeof data.revokedAt === 'string') {
    return `Document access grant ${data.grantId} revoked.`
  }
  if (typeof data.bookingId === 'string') {
    return `Booking request completed. Reference: ${data.bookingId}. Status: ${String(data.status ?? 'returned by backend')}.`
  }
  if (typeof data.reference_number === 'string') {
    return `Submitted with reference ${data.reference_number}. Status: ${String(data.status ?? 'recorded')}.`
  }
  if (typeof data.disputeId === 'string') {
    return `Cash dispute recorded (${data.disputeId}). Status: ${String(data.status ?? 'submitted')}.`
  }
  if (typeof data.paymentId === 'string') {
    return `Payment ${data.paymentId} updated to status: ${String(data.status ?? 'updated')}.`
  }
  if (isRecord(data.permit) && typeof data.permit.id === 'string') {
    return `Night permit ${data.permit.id} status: ${String(data.permit.status ?? 'updated')}.`
  }
  if (isRecord(data.result) && data.result.submitted === true) {
    return 'Documents and driver photograph submitted for Police review and Admin verification.'
  }
  if (isRecord(data.result) && 'isDemo' in data.result && typeof data.result.online === 'boolean') {
    return data.result.online
      ? `DEMO ONLINE active at ${String(data.result.locationLabel ?? 'Shivamogga Bus Stand, Karnataka')} (${String(data.result.latitude ?? 13.92899)}, ${String(data.result.longitude ?? 75.56807)}).`
      : 'DEMO ONLINE switched off. Returned to normal GPS controls.'
  }
  if (isRecord(data.emailDelivery)) {
    const emailStatus = data.emailDelivery.status
    const emailStatusText = emailStatus === 'sent' || emailStatus === 'delivered'
      ? 'Email sent successfully.'
      : emailStatus === 'pending'
        ? 'Email pending.'
        : 'Email delivery failed.'
    const errCode = typeof data.emailDelivery.lastErrorCode === 'string' && data.emailDelivery.lastErrorCode.trim()
      ? ` (${data.emailDelivery.lastErrorCode.trim()})`
      : ''
    const hasApprovalEntity = isRecord(data.result)
    return hasApprovalEntity
      ? `Approval successful. ${emailStatusText}${errCode}`
      : `${emailStatusText}${errCode}`
  }
  if (typeof data.dispatchStatus === 'string') {
    return data.dispatchStatus === 'no_driver_available'
      ? 'Driver offer declined. No additional eligible driver is currently available.'
      : 'Driver offer declined. Searching for the next eligible driver.'
  }
  if (typeof data.result === 'string') {
    if (data.result === 'booking_cancelled') {
      return 'BOOKING CANCELLED. Booking history is preserved and you can book another ride.'
    }
    if (isRecord(data.details)) {
      const overall = typeof data.details.overallStatus === 'string' ? ` · Overall: ${data.details.overallStatus.replaceAll('_', ' ')}` : ''
      const reg = typeof data.details.registrationNumber === 'string' ? ` · Vehicle: ${data.details.registrationNumber}` : ''
      const npStatus = typeof data.details.nightPermitStatus === 'string'
        ? data.details.nightPermitStatus.replaceAll('_', ' ')
        : typeof data.details.permitStatus === 'string'
          ? data.details.permitStatus
          : ''
      const permit = npStatus ? ` · Night Permit: ${npStatus}` : ''
      return `Verification result: ${data.result}${overall}${reg}${permit}.`
    }
    return `Backend result: ${data.result}.`
  }
  if (isRecord(data.fareRule) && typeof data.fareRule.policy_version !== 'undefined') {
    return `Fare policy v${String(data.fareRule.policy_version)} status: ${String(data.fareRule.status ?? 'updated')}.`
  }
  if (isRecord(data.stand) && typeof data.stand.code === 'string') {
    return `Auto stand ${data.stand.code} (${String(data.stand.name ?? '')}) status: ${String(data.stand.status ?? 'saved')}.`
  }
  if (isRecord(data.inspection) && typeof data.inspection.id === 'string') {
    return `Inspection ${data.inspection.id} recorded (${String(data.inspection.outcome ?? 'saved')}).`
  }
  if (isRecord(data.violation) && typeof data.violation.id === 'string') {
    return `Violation ${data.violation.id} recorded.`
  }
  if (isRecord(data.enforcementAction) && typeof data.enforcementAction.id === 'string') {
    return `Enforcement action ${data.enforcementAction.id} recorded (${String(data.enforcementAction.action_type ?? 'active')}).`
  }
  if (isRecord(data.feedback) && typeof data.feedback.id === 'string') {
    return `Ride feedback submitted (${String(data.feedback.rating ?? '')}/5).`
  }
  if (isRecord(data.profile) && typeof data.profile.id === 'string') {
    return `Profile updated (${String(data.profile.display_name ?? data.profile.account_status ?? 'saved')}).`
  }
  if (isRecord(data.grievance) && typeof data.grievance.reference_number === 'string') {
    return `Complaint ${data.grievance.reference_number} status: ${String(data.grievance.status ?? 'updated')}.`
  }
  if (isRecord(data.emergency) && typeof data.emergency.reference_number === 'string') {
    return `Emergency ${data.emergency.reference_number} status: ${String(data.emergency.status ?? 'updated')}.`
  }
  if (typeof data.status === 'string') return `Backend status: ${data.status}.`
  return 'Request completed. Refresh the records to check the resulting state.'
}

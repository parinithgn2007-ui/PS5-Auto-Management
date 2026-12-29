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
  if (typeof data.result === 'string') {
    if (isRecord(data.details)) {
      const reg = typeof data.details.registrationNumber === 'string' ? ` · Vehicle: ${data.details.registrationNumber}` : ''
      const permit = typeof data.details.permitStatus === 'string' ? ` · Permit: ${data.details.permitStatus}` : ''
      return `Verification result: ${data.result}${reg}${permit}.`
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

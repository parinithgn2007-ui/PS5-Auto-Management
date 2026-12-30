import { authenticateRequest, requireRole } from '../_shared/supabase.ts'
import { AuthError, jsonResponse, readJson, requiredString, requiredUuid, safeRpcError, serve } from '../_shared/http.ts'
import { enforceRateLimit } from '../_shared/rate-limit.ts'
import { randomOpaqueToken, sha256Bytea } from '../_shared/crypto.ts'
import { normalizeRpcQrPayload, parsePermitTimestamp } from '../_shared/qr-verification.ts'

interface Body {
  action?: unknown
  permitId?: unknown
  vehicleId?: unknown
  validFrom?: unknown
  validUntil?: unknown
  purpose?: unknown
  decision?: unknown
  remarks?: unknown
  token?: unknown
}

serve(async (request) => {
  const context = await authenticateRequest(request)
  const body = await readJson<Body>(request)
  const action = requiredString(body.action, 'action', 20)

  if (action === 'request_permit') {
    requireRole(context, ['driver'])
    await enforceRateLimit(context, 'permit_request')
    const validFromText = requiredString(body.validFrom, 'validFrom', 64)
    const validUntilText = requiredString(body.validUntil, 'validUntil', 64)
    const validFrom = parsePermitTimestamp(validFromText, 'start')
    const validUntil = parsePermitTimestamp(validUntilText, 'end')
    if (!validFrom.ok || !validUntil.ok) {
      throw new AuthError('Permit validity timestamps are invalid. Select a valid date and time in Asia/Kolkata (e.g. 2026-12-30T22:00:00+05:30).', 400)
    }
    if (validUntil.ms <= validFrom.ms) {
      throw new AuthError('Permit valid-until timestamp must be after valid-from timestamp', 400)
    }
    const { data, error } = await context.db.rpc('submit_driver_night_permit_request', {
      p_driver_user_id: context.user.id,
      p_vehicle_id: requiredUuid(body.vehicleId, 'vehicleId'),
      p_valid_from: validFrom.iso,
      p_valid_until: validUntil.iso,
      p_purpose: requiredString(body.purpose, 'purpose', 1000),
    })
    if (error) safeRpcError(error, 'submit_driver_night_permit_request')
    return jsonResponse(request, 201, { ok: true, permit: data })
  }

  if (action === 'decide_permit') {
    requireRole(context, ['police'])
    await enforceRateLimit(context, 'permit_decision')
    const decision = requiredString(body.decision, 'decision', 16)
    if (!['approved', 'rejected', 'revoked'].includes(decision)) throw new AuthError('Permit decision is invalid', 400)
    const { data, error } = await context.db.rpc('decide_night_permit', {
      p_permit_id: requiredUuid(body.permitId, 'permitId'),
      p_officer_user_id: context.user.id,
      p_action: decision,
      p_remarks: typeof body.remarks === 'string' ? body.remarks.slice(0, 1000) : null,
    })
    if (error) safeRpcError(error, 'decide_night_permit')
    return jsonResponse(request, 200, { ok: true, permit: data })
  }

  if (action === 'issue_qr') {
    const configuredRoles = Deno.env.get('PS5_QR_ISSUER_ROLES')?.split(',').map((value) => value.trim()) ?? []
    if (!configuredRoles.length || configuredRoles.some((role) => !['admin', 'police', 'driver'].includes(role))) {
      throw new AuthError('QR issuer role policy is pending and not configured', 503)
    }
    if (!configuredRoles.includes(context.role)) throw new AuthError('This role cannot issue QR credentials', 403)
    await enforceRateLimit(context, 'qr_issue')
    const permitId = requiredUuid(body.permitId, 'permitId')
    const { data: permit, error: permitError } = await context.db.from('night_permits')
      .select('id,driver_id,vehicle_id,status,valid_from,valid_until')
      .eq('id', permitId).maybeSingle()
    if (permitError || !permit || permit.status !== 'approved') throw new AuthError('An approved permit is required', 409)
    if (context.role === 'driver') {
      const { data: driver } = await context.db.from('drivers').select('user_id').eq('id', permit.driver_id).maybeSingle()
      if (driver?.user_id !== context.user.id) throw new AuthError('Permit is not owned by this driver', 403)
    }
    const expiry = new Date(permit.valid_until)
    if (!Number.isFinite(expiry.getTime()) || expiry.getTime() <= Date.now()) throw new AuthError('Permit is not currently valid', 409)
    const token = randomOpaqueToken()
    const tokenHash = await sha256Bytea(token)
    const { data, error } = await context.db.rpc('regenerate_driver_qr', {
      p_permit_id: permitId,
      p_token_hash: tokenHash,
      p_expires_at: expiry.toISOString(),
      p_created_by: context.user.id,
    })
    if (error) safeRpcError(error, 'regenerate_driver_qr')
    const row = Array.isArray(data) ? data[0] : data
    return jsonResponse(request, 201, { ok: true, credentialId: row?.id, token })
  }

  if (action === 'verify_qr') {
    requireRole(context, ['police'])
    await enforceRateLimit(context, 'qr_verify')
    if (body.token !== undefined && (typeof body.token !== 'string' || body.token.length > 128)) {
      throw new AuthError('QR token is invalid', 400)
    }
    const tokenHash = body.token ? await sha256Bytea(body.token) : null
    const { data, error } = await context.db.rpc('verify_driver_qr_details', {
      p_token_hash: tokenHash,
      p_officer_user_id: context.user.id,
    })
    if (error) safeRpcError(error, 'verify_driver_qr_details')
    const details = normalizeRpcQrPayload(data)
    return jsonResponse(request, 200, { ok: true, result: details.result ?? 'invalid', details })
  }

  if (action === 'verify_passenger_qr') {
    requireRole(context, ['passenger'])
    await enforceRateLimit(context, 'qr_verify')
    const bookingId = requiredUuid((body as Body & { bookingId?: unknown }).bookingId, 'bookingId')
    if (body.token !== undefined && (typeof body.token !== 'string' || body.token.length > 128)) {
      throw new AuthError('QR token is invalid', 400)
    }
    const tokenHash = body.token ? await sha256Bytea(body.token) : null
    const { data, error } = await context.db.rpc('verify_passenger_driver_qr', {
      p_token_hash: tokenHash,
      p_passenger_user_id: context.user.id,
      p_booking_id: bookingId,
    })
    if (error) safeRpcError(error, 'verify_passenger_driver_qr')
    const details = normalizeRpcQrPayload(data)
    return jsonResponse(request, 200, { ok: true, result: details.result ?? 'invalid', details })
  }

  return jsonResponse(request, 400, { error: 'Unsupported operation' })
})

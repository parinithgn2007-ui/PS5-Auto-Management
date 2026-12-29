import { authenticateRequest, requireRole, AuthError } from '../_shared/supabase.ts'
import { jsonResponse, readJson, requiredString, requiredUuid, safeRpcError, serve } from '../_shared/http.ts'
import { enforceRateLimit } from '../_shared/rate-limit.ts'

interface Body {
  action?: unknown
  driverId?: unknown
  vehicleId?: unknown
  documentId?: unknown
  decision?: unknown
  remarks?: unknown
  reason?: unknown
  online?: unknown
  latitude?: unknown
  longitude?: unknown
  licenseNumber?: unknown
  licenseState?: unknown
  registrationNumber?: unknown
  vehicleType?: unknown
  makeModel?: unknown
  capacity?: unknown
  targetKind?: unknown
  storagePath?: unknown
  documentType?: unknown
  last4?: unknown
  expiresOn?: unknown
}

function optionalText(value: unknown, max = 1000): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.length > max) throw new AuthError('Text field is invalid', 400)
  return value.trim()
}

function coordinate(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new AuthError('Coordinate is invalid', 400)
  }
  return value
}

serve(async (request) => {
  const context = await authenticateRequest(request)
  const body = await readJson<Body>(request)
  const action = requiredString(body.action, 'action', 50)
  const id = context.user.id
  let result: { data: unknown; error: unknown }

  switch (action) {
    case 'police_review_driver':
      requireRole(context, ['police'])
      await enforceRateLimit(context, 'driver_review')
      result = await context.db.rpc('police_record_driver_review', {
        p_officer_user_id: id, p_driver_id: requiredUuid(body.driverId, 'driverId'),
        p_remarks: optionalText(body.remarks),
      })
      break
    case 'police_review_vehicle':
      requireRole(context, ['police'])
      await enforceRateLimit(context, 'vehicle_review')
      result = await context.db.rpc('police_record_vehicle_review', {
        p_officer_user_id: id, p_vehicle_id: requiredUuid(body.vehicleId, 'vehicleId'),
        p_remarks: optionalText(body.remarks),
      })
      break
    case 'admin_verify_driver':
      requireRole(context, ['admin'])
      await enforceRateLimit(context, 'admin_verification')
      result = await context.db.rpc('admin_review_driver', {
        p_admin_user_id: id, p_driver_id: requiredUuid(body.driverId, 'driverId'),
        p_decision: requiredString(body.decision, 'decision', 16), p_remarks: optionalText(body.remarks),
      })
      break
    case 'admin_verify_vehicle':
      requireRole(context, ['admin'])
      await enforceRateLimit(context, 'admin_verification')
      result = await context.db.rpc('admin_review_vehicle', {
        p_admin_user_id: id, p_vehicle_id: requiredUuid(body.vehicleId, 'vehicleId'),
        p_decision: requiredString(body.decision, 'decision', 16), p_remarks: optionalText(body.remarks),
      })
      break
    case 'police_review_driver_document':
      requireRole(context, ['police'])
      await enforceRateLimit(context, 'document_review')
      result = await context.db.rpc('police_review_driver_document', {
        p_officer_user_id: id, p_document_id: requiredUuid(body.documentId, 'documentId'),
        p_decision: requiredString(body.decision, 'decision', 16), p_reason: optionalText(body.reason),
      })
      break
    case 'police_review_vehicle_document':
      requireRole(context, ['police'])
      await enforceRateLimit(context, 'document_review')
      result = await context.db.rpc('police_review_vehicle_document', {
        p_officer_user_id: id, p_document_id: requiredUuid(body.documentId, 'documentId'),
        p_decision: requiredString(body.decision, 'decision', 16), p_reason: optionalText(body.reason),
      })
      break
    case 'admin_assign_vehicle':
      requireRole(context, ['admin'])
      await enforceRateLimit(context, 'vehicle_assignment')
      result = await context.db.rpc('admin_assign_vehicle', {
        p_admin_user_id: id, p_driver_id: requiredUuid(body.driverId, 'driverId'),
        p_vehicle_id: requiredUuid(body.vehicleId, 'vehicleId'),
      })
      break
    case 'driver_presence':
      requireRole(context, ['driver'])
      await enforceRateLimit(context, 'driver_presence')
      if (typeof body.online !== 'boolean') throw new AuthError('online must be a boolean', 400)
      result = await context.db.rpc('set_driver_presence', {
        p_driver_user_id: id,
        p_is_online: body.online,
        p_latitude: body.online ? coordinate(body.latitude, -90, 90) : null,
        p_longitude: body.online ? coordinate(body.longitude, -180, 180) : null,
      })
      break
    case 'driver_register_profile':
      requireRole(context, ['driver'])
      await enforceRateLimit(context, 'driver_review')
      result = await context.db.rpc('driver_upsert_profile', {
        p_driver_user_id: id,
        p_license_number: requiredString(body.licenseNumber, 'licenseNumber', 64),
        p_license_state: optionalText(body.licenseState, 64),
      })
      break
    case 'driver_register_vehicle':
      requireRole(context, ['driver'])
      await enforceRateLimit(context, 'vehicle_review')
      result = await context.db.rpc('driver_register_vehicle', {
        p_driver_user_id: id,
        p_registration_number: requiredString(body.registrationNumber, 'registrationNumber', 32),
        p_vehicle_type: optionalText(body.vehicleType, 40) ?? 'auto_rickshaw',
        p_make_model: optionalText(body.makeModel, 100),
        p_capacity: typeof body.capacity === 'number' && Number.isSafeInteger(body.capacity) && body.capacity > 0 ? body.capacity : 3,
      })
      break
    case 'driver_record_document':
      requireRole(context, ['driver'])
      await enforceRateLimit(context, 'document_review')
      result = await context.db.rpc('driver_record_document_metadata', {
        p_driver_user_id: id,
        p_target_kind: requiredString(body.targetKind, 'targetKind', 16),
        p_vehicle_id: body.vehicleId === undefined || body.vehicleId === null || body.vehicleId === '' ? null : requiredUuid(body.vehicleId, 'vehicleId'),
        p_storage_path: requiredString(body.storagePath, 'storagePath', 300),
        p_document_type: requiredString(body.documentType, 'documentType', 32),
        p_last4: optionalText(body.last4, 4),
        p_expires_on: optionalText(body.expiresOn, 20),
      })
      break
    case 'driver_remove_pending_photograph':
      requireRole(context, ['driver'])
      await enforceRateLimit(context, 'document_review')
      result = await context.db.rpc('driver_remove_pending_photograph', {
        p_driver_user_id: id,
      })
      break
    case 'driver_submit_verification':
      requireRole(context, ['driver'])
      await enforceRateLimit(context, 'driver_review')
      result = await context.db.rpc('driver_submit_for_verification', {
        p_driver_user_id: id,
      })
      break
    default:
      return jsonResponse(request, 400, { error: 'Unsupported operation' })
  }
  if (result.error) safeRpcError(result.error, action)
  return jsonResponse(request, 200, { ok: true, result: result.data })
})

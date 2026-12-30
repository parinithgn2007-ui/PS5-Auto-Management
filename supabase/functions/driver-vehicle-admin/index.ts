import { authenticateRequest, requireRole, AuthError } from '../_shared/supabase.ts'
import { jsonResponse, readJson, requiredString, requiredUuid, safeRpcError, serve } from '../_shared/http.ts'
import {
  dispatchVerificationApprovalNotifications,
  listVerificationEmailDeliveries,
  retryVerificationEmailNotification,
  type VerificationEmailDeliverySummary,
} from '../_shared/notifications.ts'
import { enforceRateLimit } from '../_shared/rate-limit.ts'

const ALLOWED_DEMO_PRESENCE_HOST = 'litpowfnuuxvriwcculs.supabase.co'

function assertDemoPresenceTestEnvironment(): void {
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') ?? '').trim()
  try {
    const parsed = new URL(supabaseUrl)
    const host = parsed.hostname.toLowerCase()
    if (host === ALLOWED_DEMO_PRESENCE_HOST || host === 'localhost' || host === '127.0.0.1') {
      return
    }
  } catch {
    // Reject invalid/unverified URLs fail-closed below.
  }
  throw new AuthError('DEMO ONLINE mode is disabled outside the dedicated test project', 403)
}

interface Body {
  action?: unknown
  driverId?: unknown
  vehicleId?: unknown
  documentId?: unknown
  notificationId?: unknown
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
  let emailDelivery: VerificationEmailDeliverySummary | null = null

  switch (action) {
    case 'admin_list_verification_emails': {
      requireRole(context, ['admin'])
      await enforceRateLimit(context, 'admin_verification')
      const deliveries = await listVerificationEmailDeliveries(context.db)
      return jsonResponse(request, 200, { ok: true, deliveries })
    }
    case 'admin_retry_verification_email': {
      requireRole(context, ['admin'])
      await enforceRateLimit(context, 'admin_verification')
      const notificationId = requiredUuid(body.notificationId, 'notificationId')
      let delivery: VerificationEmailDeliverySummary
      try {
        delivery = await retryVerificationEmailNotification(context.db, notificationId)
      } catch (error) {
        throw new AuthError(error instanceof Error ? error.message : 'Unable to retry verification email', 400)
      }
      return jsonResponse(request, 200, { ok: true, emailDelivery: delivery })
    }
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
    case 'admin_verify_driver': {
      requireRole(context, ['admin'])
      await enforceRateLimit(context, 'admin_verification')
      const decision = requiredString(body.decision, 'decision', 16)
      const driverId = requiredUuid(body.driverId, 'driverId')
      result = await context.db.rpc('admin_review_driver', {
        p_admin_user_id: id, p_driver_id: driverId,
        p_decision: decision, p_remarks: optionalText(body.remarks),
      })
      if (result.error) safeRpcError(result.error, action)
      const driverRow = result.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : null
      if (decision === 'approve' && driverRow?.status === 'active') {
        try {
          emailDelivery = await dispatchVerificationApprovalNotifications(context.db, {
            kind: 'driver',
            driverId: typeof driverRow.id === 'string' ? driverRow.id : driverId,
            driverUserId: typeof driverRow.user_id === 'string' ? driverRow.user_id : null,
            status: 'active',
          })
        } catch (error) {
          console.error('PS-5 driver approval notification error', {
            driverId,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          })
          emailDelivery = {
            notificationId: '',
            kind: 'driver',
            entityType: 'drivers',
            entityId: typeof driverRow.id === 'string' ? driverRow.id : driverId,
            status: 'failed',
            alreadySent: false,
            attemptCount: 0,
            providerName: null,
            providerReference: null,
            lastErrorCode: 'notification_dispatch_error',
            recipientName: 'Driver',
            recipientEmailMasked: null,
            vehicleRegistrationNumber: null,
            attemptedAt: null,
            deliveredAt: null,
            nextAttemptAt: null,
            createdAt: null,
          }
        }
      }
      break
    }
    case 'admin_verify_vehicle': {
      requireRole(context, ['admin'])
      await enforceRateLimit(context, 'admin_verification')
      const decision = requiredString(body.decision, 'decision', 16)
      const vehicleId = requiredUuid(body.vehicleId, 'vehicleId')
      result = await context.db.rpc('admin_review_vehicle', {
        p_admin_user_id: id, p_vehicle_id: vehicleId,
        p_decision: decision, p_remarks: optionalText(body.remarks),
      })
      if (result.error) safeRpcError(result.error, action)
      const vehicleRow = result.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : null
      if (decision === 'approve' && vehicleRow?.status === 'active') {
        try {
          emailDelivery = await dispatchVerificationApprovalNotifications(context.db, {
            kind: 'vehicle',
            vehicleId: typeof vehicleRow.id === 'string' ? vehicleRow.id : vehicleId,
            submittedByUserId: typeof vehicleRow.submitted_by === 'string' ? vehicleRow.submitted_by : null,
            registrationNumber: typeof vehicleRow.registration_number === 'string' ? vehicleRow.registration_number : null,
            status: 'active',
          })
        } catch (error) {
          console.error('PS-5 vehicle approval notification error', {
            vehicleId,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          })
          emailDelivery = {
            notificationId: '',
            kind: 'vehicle',
            entityType: 'vehicles',
            entityId: typeof vehicleRow.id === 'string' ? vehicleRow.id : vehicleId,
            status: 'failed',
            alreadySent: false,
            attemptCount: 0,
            providerName: null,
            providerReference: null,
            lastErrorCode: 'notification_dispatch_error',
            recipientName: 'Driver',
            recipientEmailMasked: null,
            vehicleRegistrationNumber: typeof vehicleRow.registration_number === 'string' ? vehicleRow.registration_number : null,
            attemptedAt: null,
            deliveredAt: null,
            nextAttemptAt: null,
            createdAt: null,
          }
        }
      }
      break
    }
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
    case 'driver_demo_presence':
      requireRole(context, ['driver'])
      assertDemoPresenceTestEnvironment()
      await enforceRateLimit(context, 'driver_presence')
      if (typeof body.online !== 'boolean') throw new AuthError('online must be a boolean', 400)
      result = await context.db.rpc('set_driver_demo_presence', {
        p_driver_user_id: id,
        p_is_online: body.online,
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
  return jsonResponse(request, 200, {
    ok: true,
    result: result.data,
    ...(emailDelivery ? { emailDelivery } : {}),
  })
})

import { authenticateRequest, requireRole, AuthError } from '../_shared/supabase.ts'
import { extractRpcErrorDetails, jsonResponse, readJson, requiredString, requiredUuid, safeRpcError, serve } from '../_shared/http.ts'
import { enforceRateLimit } from '../_shared/rate-limit.ts'

interface Body {
  action?: unknown
  targetUserId?: unknown
  displayName?: unknown
  role?: unknown
  accountStatus?: unknown
  limit?: unknown
  offset?: unknown
  fareRuleId?: unknown
  baseFare?: unknown
  includedDistanceKm?: unknown
  nightSurchargePercent?: unknown
  maxRouteDistanceKm?: unknown
  effectiveFrom?: unknown
  authorityApprovalReference?: unknown
  standId?: unknown
  name?: unknown
  code?: unknown
  address?: unknown
  latitude?: unknown
  longitude?: unknown
  status?: unknown
  grievanceId?: unknown
  assignedTo?: unknown
  note?: unknown
  emergencyId?: unknown
  assignedResponderId?: unknown
}

function optionalText(value: unknown, max = 1000): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.length > max) throw new AuthError('Text field is invalid', 400)
  return value.trim()
}

function optionalUuid(value: unknown, name: string): string | null {
  if (value === undefined || value === null || value === '') return null
  return requiredUuid(value, name)
}

function optionalCoordinate(value: unknown, min: number, max: number): number | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new AuthError('Coordinate is invalid', 400)
  }
  return value
}

serve(async (request) => {
  const context = await authenticateRequest(request)
  requireRole(context, ['admin'])
  const body = await readJson<Body>(request)
  const action = requiredString(body.action, 'action', 40)
  const adminId = context.user.id
  let result: { data: unknown; error: unknown }

  switch (action) {
    case 'list_users':
      await enforceRateLimit(context, 'admin_verification')
      result = await context.db.rpc('admin_list_users', {
        p_admin_user_id: adminId,
        p_limit: typeof body.limit === 'number' && Number.isSafeInteger(body.limit) ? body.limit : 25,
        p_offset: typeof body.offset === 'number' && Number.isSafeInteger(body.offset) ? body.offset : 0,
      })
      if (result.error) safeRpcError(result.error, 'admin_list_users')
      return jsonResponse(request, 200, { ok: true, users: result.data ?? [] })

    case 'provision_user_profile':
      await enforceRateLimit(context, 'admin_verification')
      result = await context.db.rpc('admin_provision_user_profile', {
        p_admin_user_id: adminId,
        p_target_user_id: requiredUuid(body.targetUserId, 'targetUserId'),
        p_display_name: optionalText(body.displayName, 120),
      })
      if (result.error) {
        const rpcInfo = extractRpcErrorDetails(result.error)
        console.error('PS-5 admin provision_user_profile RPC failed', {
          action: 'provision_user_profile',
          stage: 'admin_provision_user_profile',
          sqlstate: rpcInfo.code,
          hasMessage: Boolean(rpcInfo.message),
        })
        safeRpcError(result.error, 'admin_provision_user_profile')
      }
      return jsonResponse(request, 200, { ok: true, profile: result.data })

    case 'set_user_role':
      await enforceRateLimit(context, 'admin_verification')
      result = await context.db.rpc('admin_set_user_role', {
        p_admin_user_id: adminId,
        p_target_user_id: requiredUuid(body.targetUserId, 'targetUserId'),
        p_new_role: requiredString(body.role, 'role', 20),
      })
      if (result.error) {
        const rpcInfo = extractRpcErrorDetails(result.error)
        console.error('PS-5 admin set_user_role RPC failed', {
          action: 'set_user_role',
          stage: 'admin_set_user_role',
          sqlstate: rpcInfo.code,
          hasMessage: Boolean(rpcInfo.message),
        })
        safeRpcError(result.error, 'admin_set_user_role')
      }
      return jsonResponse(request, 200, { ok: true, result: result.data })

    case 'set_account_status':
      await enforceRateLimit(context, 'admin_verification')
      result = await context.db.rpc('admin_set_account_status', {
        p_admin_user_id: adminId,
        p_target_user_id: requiredUuid(body.targetUserId, 'targetUserId'),
        p_status: requiredString(body.accountStatus, 'accountStatus', 20),
      })
      if (result.error) safeRpcError(result.error, 'admin_set_account_status')
      return jsonResponse(request, 200, { ok: true, profile: result.data })

    case 'propose_fare_rule': {
      await enforceRateLimit(context, 'admin_verification')
      if (typeof body.baseFare !== 'number' || typeof body.includedDistanceKm !== 'number'
        || typeof body.nightSurchargePercent !== 'number' || typeof body.maxRouteDistanceKm !== 'number') {
        throw new AuthError('Numeric fare policy parameters are required', 400)
      }
      const effectiveFromText = optionalText(body.effectiveFrom, 40)
      const effectiveFrom = effectiveFromText ? new Date(effectiveFromText) : new Date()
      if (!Number.isFinite(effectiveFrom.getTime())) throw new AuthError('effectiveFrom timestamp is invalid', 400)
      result = await context.db.rpc('admin_propose_fare_rule', {
        p_admin_user_id: adminId,
        p_base_fare: body.baseFare,
        p_included_distance_km: body.includedDistanceKm,
        p_night_surcharge_percent: body.nightSurchargePercent,
        p_max_route_distance_km: body.maxRouteDistanceKm,
        p_effective_from: effectiveFrom.toISOString(),
      })
      if (result.error) safeRpcError(result.error, 'admin_propose_fare_rule')
      return jsonResponse(request, 201, { ok: true, fareRule: result.data })
    }

    case 'activate_fare_rule':
      await enforceRateLimit(context, 'admin_verification')
      result = await context.db.rpc('admin_activate_fare_rule', {
        p_admin_user_id: adminId,
        p_fare_rule_id: requiredUuid(body.fareRuleId, 'fareRuleId'),
        p_authority_approval_reference: requiredString(body.authorityApprovalReference, 'authorityApprovalReference', 120),
      })
      if (result.error) safeRpcError(result.error, 'admin_activate_fare_rule')
      return jsonResponse(request, 200, { ok: true, fareRule: result.data })

    case 'upsert_auto_stand': {
      await enforceRateLimit(context, 'admin_verification')
      const latitude = optionalCoordinate(body.latitude, -90, 90)
      const longitude = optionalCoordinate(body.longitude, -180, 180)
      if ((latitude === null) !== (longitude === null)) {
        throw new AuthError('Both latitude and longitude must be provided together', 400)
      }
      result = await context.db.rpc('admin_upsert_auto_stand', {
        p_admin_user_id: adminId,
        p_stand_id: optionalUuid(body.standId, 'standId'),
        p_name: requiredString(body.name, 'name', 120),
        p_code: requiredString(body.code, 'code', 32),
        p_address: optionalText(body.address, 300),
        p_latitude: latitude,
        p_longitude: longitude,
        p_status: optionalText(body.status, 16) ?? 'active',
      })
      if (result.error) safeRpcError(result.error, 'admin_upsert_auto_stand')
      return jsonResponse(request, 200, { ok: true, stand: result.data })
    }

    case 'update_grievance':
      await enforceRateLimit(context, 'admin_verification')
      result = await context.db.rpc('admin_update_grievance', {
        p_admin_user_id: adminId,
        p_grievance_id: requiredUuid(body.grievanceId, 'grievanceId'),
        p_status: requiredString(body.status, 'status', 32),
        p_assigned_to: optionalUuid(body.assignedTo, 'assignedTo'),
        p_note: optionalText(body.note, 2000),
      })
      if (result.error) safeRpcError(result.error, 'admin_update_grievance')
      return jsonResponse(request, 200, { ok: true, grievance: result.data })

    case 'update_emergency':
      await enforceRateLimit(context, 'admin_verification')
      result = await context.db.rpc('admin_update_emergency', {
        p_admin_user_id: adminId,
        p_emergency_id: requiredUuid(body.emergencyId, 'emergencyId'),
        p_status: requiredString(body.status, 'status', 32),
        p_assigned_responder_id: optionalUuid(body.assignedResponderId, 'assignedResponderId'),
      })
      if (result.error) safeRpcError(result.error, 'admin_update_emergency')
      return jsonResponse(request, 200, { ok: true, emergency: result.data })

    case 'operational_summary':
      await enforceRateLimit(context, 'admin_verification')
      result = await context.db.rpc('admin_operational_summary', { p_admin_user_id: adminId })
      if (result.error) safeRpcError(result.error, 'admin_operational_summary')
      return jsonResponse(request, 200, { ok: true, summary: result.data })

    case 'list_rides_and_payments':
      await enforceRateLimit(context, 'admin_verification')
      result = await context.db.rpc('admin_list_rides_and_payments', {
        p_admin_user_id: adminId,
        p_limit: typeof body.limit === 'number' && Number.isSafeInteger(body.limit) ? body.limit : 25,
      })
      if (result.error) safeRpcError(result.error, 'admin_list_rides_and_payments')
      return jsonResponse(request, 200, { ok: true, oversight: result.data })

    default:
      return jsonResponse(request, 400, { error: 'Unsupported operation' })
  }
})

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

    case 'list_case_assignees': {
      await enforceRateLimit(context, 'admin_verification')
      const { data: roleRows, error: rolesError } = await context.db
        .from('user_roles')
        .select('user_id, role')
        .in('role', ['police', 'admin'])
        .is('revoked_at', null)
      if (rolesError) throw new AuthError('Unable to load authorised assignees', 503)
      const userIds = Array.from(new Set((roleRows ?? []).map((row) => String(row.user_id))))
      const { data: profileRows, error: profilesError } = userIds.length
        ? await context.db
          .from('profiles')
          .select('id, display_name, email, account_status')
          .in('id', userIds)
          .eq('account_status', 'active')
        : { data: [], error: null }
      if (profilesError) throw new AuthError('Unable to load assignee profiles', 503)
      const profileMap = new Map((profileRows ?? []).map((p) => [String(p.id), p]))
      const assignees = (roleRows ?? [])
        .map((row) => {
          const p = profileMap.get(String(row.user_id))
          if (!p) return null
          return {
            id: String(p.id),
            display_name: typeof p.display_name === 'string' && p.display_name.trim() ? p.display_name.trim() : 'Staff Officer',
            email: typeof p.email === 'string' ? p.email : null,
            role: row.role,
          }
        })
        .filter((entry): entry is { id: string; display_name: string; email: string | null; role: string } => Boolean(entry))
        .sort((a, b) => a.display_name.localeCompare(b.display_name))
      return jsonResponse(request, 200, { ok: true, assignees })
    }

    case 'list_emergency_notes': {
      await enforceRateLimit(context, 'admin_verification')
      const emergencyId = optionalUuid(body.emergencyId, 'emergencyId')
      let query = context.db
        .from('audit_logs')
        .select('id, actor_user_id, actor_role, action, entity_id, after_data, created_at')
        .eq('entity_type', 'emergency_reports')
        .in('action', ['emergency.updated', 'emergency.response_note'])
        .order('created_at', { ascending: false })
        .limit(50)
      if (emergencyId) query = query.eq('entity_id', emergencyId)
      const { data: noteRows, error: notesError } = await query
      if (notesError) throw new AuthError('Unable to load emergency notes', 503)
      return jsonResponse(request, 200, { ok: true, notes: noteRows ?? [] })
    }

    case 'update_grievance': {
      await enforceRateLimit(context, 'admin_verification')
      const grievanceId = requiredUuid(body.grievanceId, 'grievanceId')
      const nextStatus = requiredString(body.status, 'status', 32)
      const assignedTo = optionalUuid(body.assignedTo, 'assignedTo')
      const noteText = optionalText(body.note, 2000)

      const { data: existingGrievance } = await context.db
        .from('grievances')
        .select('assigned_to, status')
        .eq('id', grievanceId)
        .maybeSingle()

      result = await context.db.rpc('admin_update_grievance', {
        p_admin_user_id: adminId,
        p_grievance_id: grievanceId,
        p_status: nextStatus,
        p_assigned_to: assignedTo,
        p_note: noteText,
      })
      if (result.error) safeRpcError(result.error, 'admin_update_grievance')

      let updatedGrievance = result.data
      const isReassigned = Boolean(assignedTo && existingGrievance?.assigned_to && existingGrievance.assigned_to !== assignedTo)
      if (isReassigned) {
        const { data: refreshed } = await context.db
          .from('grievances')
          .update({ assigned_at: new Date().toISOString() })
          .eq('id', grievanceId)
          .select('*')
          .maybeSingle()
        if (refreshed) updatedGrievance = refreshed
      }
      await context.db.from('audit_logs').insert({
        actor_user_id: adminId,
        actor_role: 'admin',
        action: isReassigned ? 'grievance.reassigned' : 'grievance.updated',
        entity_type: 'grievances',
        entity_id: grievanceId,
        before_data: existingGrievance ?? null,
        after_data: { status: nextStatus, assigned_to: assignedTo ?? existingGrievance?.assigned_to ?? null },
      })
      return jsonResponse(request, 200, { ok: true, grievance: updatedGrievance })
    }

    case 'update_emergency': {
      await enforceRateLimit(context, 'admin_verification')
      const emergencyId = requiredUuid(body.emergencyId, 'emergencyId')
      const nextStatus = requiredString(body.status, 'status', 32)
      const assignedResponderId = optionalUuid(body.assignedResponderId, 'assignedResponderId')
      const noteText = optionalText(body.note, 2000)

      const { data: existingEmergency } = await context.db
        .from('emergency_reports')
        .select('assigned_responder_id, status')
        .eq('id', emergencyId)
        .maybeSingle()

      result = await context.db.rpc('admin_update_emergency', {
        p_admin_user_id: adminId,
        p_emergency_id: emergencyId,
        p_status: nextStatus,
        p_assigned_responder_id: assignedResponderId,
      })
      if (result.error) safeRpcError(result.error, 'admin_update_emergency')

      await context.db.from('audit_logs').insert({
        actor_user_id: adminId,
        actor_role: 'admin',
        action: noteText ? 'emergency.response_note' : 'emergency.updated',
        entity_type: 'emergency_reports',
        entity_id: emergencyId,
        before_data: existingEmergency ?? null,
        after_data: {
          status: nextStatus,
          assigned_responder_id: assignedResponderId ?? existingEmergency?.assigned_responder_id ?? null,
          ...(noteText ? { note: noteText } : {}),
        },
      })
      return jsonResponse(request, 200, { ok: true, emergency: result.data })
    }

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

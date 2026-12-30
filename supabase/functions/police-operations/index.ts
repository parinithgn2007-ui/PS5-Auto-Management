import { authenticateRequest, requireRole, AuthError } from '../_shared/supabase.ts'
import { jsonResponse, readJson, requiredString, requiredUuid, safeRpcError, serve } from '../_shared/http.ts'
import { enforceRateLimit } from '../_shared/rate-limit.ts'

interface Body {
  action?: unknown
  driverId?: unknown
  vehicleId?: unknown
  rideBookingId?: unknown
  inspectionType?: unknown
  outcome?: unknown
  notes?: unknown
  inspectionId?: unknown
  violationId?: unknown
  category?: unknown
  description?: unknown
  actionType?: unknown
  reason?: unknown
  endsAt?: unknown
  grievanceId?: unknown
  emergencyId?: unknown
  status?: unknown
  note?: unknown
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

serve(async (request) => {
  const context = await authenticateRequest(request)
  requireRole(context, ['police'])
  const body = await readJson<Body>(request)
  const action = requiredString(body.action, 'action', 40)
  const officerId = context.user.id
  let result: { data: unknown; error: unknown }

  switch (action) {
    case 'create_inspection':
      await enforceRateLimit(context, 'driver_review')
      result = await context.db.rpc('police_create_inspection', {
        p_officer_user_id: officerId,
        p_driver_id: optionalUuid(body.driverId, 'driverId'),
        p_vehicle_id: optionalUuid(body.vehicleId, 'vehicleId'),
        p_ride_booking_id: optionalUuid(body.rideBookingId, 'rideBookingId'),
        p_inspection_type: requiredString(body.inspectionType, 'inspectionType', 80),
        p_outcome: requiredString(body.outcome, 'outcome', 32),
        p_notes: optionalText(body.notes, 2000),
      })
      if (result.error) safeRpcError(result.error, 'police_create_inspection')
      return jsonResponse(request, 201, { ok: true, inspection: result.data })

    case 'record_violation':
      await enforceRateLimit(context, 'vehicle_review')
      result = await context.db.rpc('police_record_violation', {
        p_officer_user_id: officerId,
        p_inspection_id: requiredUuid(body.inspectionId, 'inspectionId'),
        p_category: requiredString(body.category, 'category', 80),
        p_description: requiredString(body.description, 'description', 2000),
      })
      if (result.error) safeRpcError(result.error, 'police_record_violation')
      return jsonResponse(request, 201, { ok: true, violation: result.data })

    case 'apply_enforcement_action': {
      await enforceRateLimit(context, 'vehicle_review')
      const endsAtText = optionalText(body.endsAt, 40)
      const endsAt = endsAtText ? new Date(endsAtText) : null
      if (endsAt && !Number.isFinite(endsAt.getTime())) throw new AuthError('endsAt timestamp is invalid', 400)
      result = await context.db.rpc('police_apply_enforcement_action', {
        p_officer_user_id: officerId,
        p_inspection_id: optionalUuid(body.inspectionId, 'inspectionId'),
        p_violation_id: optionalUuid(body.violationId, 'violationId'),
        p_driver_id: optionalUuid(body.driverId, 'driverId'),
        p_vehicle_id: optionalUuid(body.vehicleId, 'vehicleId'),
        p_action_type: requiredString(body.actionType, 'actionType', 40),
        p_reason: requiredString(body.reason, 'reason', 2000),
        p_ends_at: endsAt ? endsAt.toISOString() : null,
      })
      if (result.error) safeRpcError(result.error, 'police_apply_enforcement_action')
      return jsonResponse(request, 201, { ok: true, enforcementAction: result.data })
    }

    case 'update_assigned_grievance':
      await enforceRateLimit(context, 'driver_review')
      result = await context.db.rpc('police_update_assigned_grievance', {
        p_officer_user_id: officerId,
        p_grievance_id: requiredUuid(body.grievanceId, 'grievanceId'),
        p_status: requiredString(body.status, 'status', 32),
        p_note: optionalText(body.note, 2000),
      })
      if (result.error) safeRpcError(result.error, 'police_update_assigned_grievance')
      return jsonResponse(request, 200, { ok: true, grievance: result.data })

    case 'list_assigned_emergency_notes': {
      await enforceRateLimit(context, 'driver_review')
      const { data: assignedReports, error: assignedError } = await context.db
        .from('emergency_reports')
        .select('id')
        .eq('assigned_responder_id', officerId)
      if (assignedError) throw new AuthError('Unable to check assigned emergencies', 503)
      const assignedIds = (assignedReports ?? []).map((r) => String(r.id))
      if (!assignedIds.length) {
        return jsonResponse(request, 200, { ok: true, notes: [] })
      }
      const { data: noteRows, error: notesError } = await context.db
        .from('audit_logs')
        .select('id, actor_user_id, actor_role, action, entity_id, after_data, created_at')
        .eq('entity_type', 'emergency_reports')
        .in('entity_id', assignedIds)
        .in('action', ['emergency.updated', 'emergency.response_note'])
        .order('created_at', { ascending: false })
        .limit(50)
      if (notesError) throw new AuthError('Unable to load emergency notes', 503)
      return jsonResponse(request, 200, { ok: true, notes: noteRows ?? [] })
    }

    case 'update_assigned_emergency': {
      await enforceRateLimit(context, 'driver_review')
      const emergencyId = requiredUuid(body.emergencyId, 'emergencyId')
      const nextStatus = requiredString(body.status, 'status', 32)
      const noteText = optionalText(body.note, 2000)
      result = await context.db.rpc('police_update_assigned_emergency', {
        p_officer_user_id: officerId,
        p_emergency_id: emergencyId,
        p_status: nextStatus,
      })
      if (result.error) safeRpcError(result.error, 'police_update_assigned_emergency')
      if (noteText) {
        await context.db.from('audit_logs').insert({
          actor_user_id: officerId,
          actor_role: 'police',
          action: 'emergency.response_note',
          entity_type: 'emergency_reports',
          entity_id: emergencyId,
          after_data: { status: nextStatus, assigned_responder_id: officerId, note: noteText },
        })
      }
      return jsonResponse(request, 200, { ok: true, emergency: result.data })
    }

    default:
      return jsonResponse(request, 400, { error: 'Unsupported operation' })
  }
})

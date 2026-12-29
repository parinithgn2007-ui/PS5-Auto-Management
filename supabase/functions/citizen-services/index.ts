import { authenticateRequest, requireRole } from '../_shared/supabase.ts'
import { AuthError, jsonResponse, readJson, requiredString, requiredUuid, serve } from '../_shared/http.ts'
import { enforceRateLimit } from '../_shared/rate-limit.ts'

interface Body {
  action?: unknown
  category?: unknown
  subject?: unknown
  description?: unknown
  bookingId?: unknown
  fareRecordId?: unknown
  reportType?: unknown
  latitude?: unknown
  longitude?: unknown
  displayName?: unknown
  phone?: unknown
  notificationId?: unknown
  rating?: unknown
  comment?: unknown
  grievanceId?: unknown
  storagePath?: unknown
  mediaType?: unknown
  byteSize?: unknown
}

function optionalCoordinate(value: unknown, min: number, max: number, name: string): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new AuthError(`${name} is invalid`, 400)
  }
  return value
}

serve(async (request) => {
  const context = await authenticateRequest(request)
  const body = await readJson<Body>(request)
  const action = requiredString(body.action, 'action', 32)

  if (action === 'submit_grievance') {
    requireRole(context, ['passenger'])
    await enforceRateLimit(context, 'grievance_submit')
    const category = requiredString(body.category, 'category', 40)
    if (!['driver_behaviour', 'overcharging', 'unsafe_driving', 'refusal', 'permit_qr_issue', 'other'].includes(category)) {
      throw new AuthError('category is unsupported', 400)
    }
    const subject = requiredString(body.subject, 'subject', 200)
    const description = requiredString(body.description, 'description', 5000)
    const bookingId = body.bookingId === undefined ? null : requiredUuid(body.bookingId, 'bookingId')
    const fareRecordId = body.fareRecordId === undefined ? null : requiredUuid(body.fareRecordId, 'fareRecordId')

    if (bookingId) {
      const { data, error } = await context.db.from('ride_bookings').select('id,driver_id')
        .eq('id', bookingId).eq('passenger_user_id', context.user.id).maybeSingle()
      if (error || !data) throw new AuthError('Related booking is not available to this passenger', 404)
    }
    if (fareRecordId) {
      const { data, error } = await context.db.from('fare_records').select('id,ride_booking_id')
        .eq('id', fareRecordId).eq('passenger_user_id', context.user.id).maybeSingle()
      if (error || !data || (bookingId && data.ride_booking_id !== bookingId)) {
        throw new AuthError('Related fare record is not available to this passenger', 404)
      }
    }
    const { data, error } = await context.db.from('grievances').insert({
      submitter_user_id: context.user.id,
      category,
      subject,
      description,
      ride_booking_id: bookingId,
      fare_record_id: fareRecordId,
    }).select('id,reference_number,status').single()
    if (error || !data) throw new AuthError('Grievance could not be recorded', 409)
    return jsonResponse(request, 201, { ok: true, ...data })
  }

  if (action === 'report_emergency') {
    requireRole(context, ['passenger', 'driver'])
    await enforceRateLimit(context, 'emergency_report')
    const reportType = requiredString(body.reportType, 'reportType', 80)
    const description = body.description === undefined ? null : requiredString(body.description, 'description', 3000)
    const bookingId = body.bookingId === undefined ? null : requiredUuid(body.bookingId, 'bookingId')
    const latitude = optionalCoordinate(body.latitude, -90, 90, 'latitude')
    const longitude = optionalCoordinate(body.longitude, -180, 180, 'longitude')
    if ((latitude === null) !== (longitude === null)) throw new AuthError('Both coordinates must be provided together', 400)

    if (bookingId) {
      let query = context.db.from('ride_bookings').select('id,passenger_user_id,driver_id')
        .eq('id', bookingId)
      if (context.role === 'passenger') query = query.eq('passenger_user_id', context.user.id)
      const { data, error } = await query.maybeSingle()
      if (error || !data) throw new AuthError('Related booking is not available to this account', 404)
      if (context.role === 'driver') {
        const { data: driver } = await context.db.from('drivers').select('id').eq('user_id', context.user.id).maybeSingle()
        if (!driver || driver.id !== data.driver_id) throw new AuthError('Related booking is not available to this driver', 404)
      }
    }
    const { data, error } = await context.db.from('emergency_reports').insert({
      reporter_user_id: context.user.id,
      ride_booking_id: bookingId,
      report_type: reportType,
      description,
      latitude,
      longitude,
    }).select('id,reference_number,status,created_at').single()
    if (error || !data) throw new AuthError('Emergency report could not be recorded', 409)
    return jsonResponse(request, 201, { ok: true, ...data, responseGuarantee: 'none_configured' })
  }

  if (action === 'update_profile') {
    await enforceRateLimit(context, 'grievance_submit')
    const displayName = requiredString(body.displayName, 'displayName', 120)
    const phone = body.phone === undefined || body.phone === null || body.phone === '' ? null : requiredString(body.phone, 'phone', 32)
    const { data, error } = await context.db.from('profiles')
      .update({ display_name: displayName, phone })
      .eq('id', context.user.id)
      .select('id,display_name,phone,account_status')
      .single()
    if (error || !data) throw new AuthError('Profile could not be updated', 409)
    return jsonResponse(request, 200, { ok: true, profile: data })
  }

  if (action === 'mark_notification_read') {
    const notificationId = requiredUuid(body.notificationId, 'notificationId')
    const { data, error } = await context.db.from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', notificationId)
      .eq('user_id', context.user.id)
      .is('read_at', null)
      .select('id,read_at')
      .maybeSingle()
    if (error) throw new AuthError('Notification could not be updated', 409)
    return jsonResponse(request, 200, { ok: true, notification: data })
  }

  if (action === 'submit_ride_feedback') {
    requireRole(context, ['passenger'])
    await enforceRateLimit(context, 'grievance_submit')
    const bookingId = requiredUuid(body.bookingId, 'bookingId')
    const rating = typeof body.rating === 'number' && Number.isSafeInteger(body.rating) && body.rating >= 1 && body.rating <= 5
      ? body.rating : null
    if (!rating) throw new AuthError('Rating must be an integer between 1 and 5', 400)
    const comment = body.comment === undefined || body.comment === null || body.comment === ''
      ? null : requiredString(body.comment, 'comment', 2000)
    const { data: booking, error: bookingError } = await context.db.from('ride_bookings')
      .select('id,status,driver_id')
      .eq('id', bookingId)
      .eq('passenger_user_id', context.user.id)
      .eq('status', 'completed')
      .maybeSingle()
    if (bookingError || !booking) {
      throw new AuthError('Feedback can only be submitted for your completed rides', 409)
    }
    const { data, error } = await context.db.from('ride_feedback').insert({
      ride_booking_id: booking.id,
      passenger_user_id: context.user.id,
      driver_id: booking.driver_id,
      rating,
      comment,
    }).select('id,ride_booking_id,rating,created_at').single()
    if (error || !data) throw new AuthError('Ride feedback could not be recorded (or already submitted)', 409)
    return jsonResponse(request, 201, { ok: true, feedback: data })
  }

  if (action === 'record_grievance_evidence') {
    requireRole(context, ['passenger'])
    await enforceRateLimit(context, 'grievance_submit')
    const grievanceId = requiredUuid(body.grievanceId, 'grievanceId')
    const storagePath = requiredString(body.storagePath, 'storagePath', 300)
    const mediaType = body.mediaType === undefined || body.mediaType === null ? null : requiredString(body.mediaType, 'mediaType', 100)
    const byteSize = typeof body.byteSize === 'number' && Number.isSafeInteger(body.byteSize) && body.byteSize > 0 ? body.byteSize : null
    const { data: grievance, error: lookupError } = await context.db.from('grievances')
      .select('id').eq('id', grievanceId).eq('submitter_user_id', context.user.id).maybeSingle()
    if (lookupError || !grievance) throw new AuthError('Grievance not found for this passenger', 404)
    const { data, error } = await context.db.from('grievance_evidence').insert({
      grievance_id: grievance.id,
      submitted_by: context.user.id,
      storage_bucket: 'complaint-evidence',
      storage_path: storagePath,
      media_type: mediaType,
      byte_size: byteSize,
    }).select('id,grievance_id,storage_path,created_at').single()
    if (error || !data) throw new AuthError('Complaint evidence metadata could not be saved', 409)
    return jsonResponse(request, 201, { ok: true, evidence: data })
  }

  return jsonResponse(request, 400, { error: 'Unsupported operation' })
})

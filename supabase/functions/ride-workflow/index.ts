import { authenticateRequest, requireRole } from '../_shared/supabase.ts'
import { AuthError, jsonResponse, readJson, requiredString, requiredUuid, safeRpcError, serve } from '../_shared/http.ts'
import { enforceRateLimit } from '../_shared/rate-limit.ts'
import { hashPickupOtp, secureSixDigitOtp } from '../_shared/crypto.ts'
import { dispatchNext } from '../_shared/dispatch.ts'
import { enqueueInAppNotification } from '../_shared/notifications.ts'

interface Body { action?: unknown; bookingId?: unknown; offerId?: unknown; reason?: unknown; otp?: unknown; accept?: unknown }

serve(async (request) => {
  const context = await authenticateRequest(request)
  const body = await readJson<Body>(request)
  const action = requiredString(body.action, 'action', 32)
  const bookingId = body.bookingId === undefined ? null : requiredUuid(body.bookingId, 'bookingId')

  if (action === 'respond_offer') {
    requireRole(context, ['driver'])
    await enforceRateLimit(context, 'offer_response')
    if (typeof body.offerId !== 'string' || typeof body.accept !== 'boolean') {
      throw new AuthError('offerId and accept are required', 400)
    }
    const offerId = requiredUuid(body.offerId, 'offerId')
    const { data, error } = await context.db.rpc('respond_to_ride_offer', {
      p_offer_id: offerId, p_driver_user_id: context.user.id, p_accept: body.accept,
    })
    if (error) safeRpcError(error)
    const { data: offer } = await context.db.from('ride_offers').select('booking_id').eq('id', offerId).maybeSingle()
    if (offer?.booking_id && data !== 'accepted') await dispatchNext(context.db, offer.booking_id)
    if (data === 'accepted' && offer?.booking_id) {
      const { data: booking } = await context.db.from('ride_bookings').select('passenger_user_id').eq('id', offer.booking_id).maybeSingle()
      if (booking?.passenger_user_id) await enqueueInAppNotification(context.db, {
        userId: booking.passenger_user_id, dedupeKey: `passenger-confirm:${offerId}`,
        type: 'ride_confirmation', title: 'A driver accepted your ride request',
        entityType: 'ride_booking', entityId: offer.booking_id,
      })
    }
    return jsonResponse(request, 200, { ok: true, result: data })
  }

  if (action === 'reject_offer') {
    requireRole(context, ['passenger'])
    await enforceRateLimit(context, 'offer_response')
    if (!bookingId) throw new AuthError('bookingId is required', 400)
    const offerId = requiredUuid(body.offerId, 'offerId')
    const { data, error } = await context.db.rpc('passenger_reject_ride_offer', {
      p_booking_id: bookingId, p_offer_id: offerId, p_passenger_user_id: context.user.id,
    })
    if (error) safeRpcError(error)
    const dispatch = await dispatchNext(context.db, bookingId)
    return jsonResponse(request, 200, { ok: true, result: data, dispatchStatus: dispatch.status })
  }

  if (action === 'confirm_offer') {
    requireRole(context, ['passenger'])
    await enforceRateLimit(context, 'offer_response')
    if (!bookingId) throw new AuthError('bookingId is required', 400)
    const offerId = requiredUuid(body.offerId, 'offerId')
    const { data, error } = await context.db.rpc('confirm_ride_offer', {
      p_booking_id: bookingId, p_offer_id: offerId, p_passenger_user_id: context.user.id,
    })
    if (error) safeRpcError(error)
    if (data?.driver_id) {
      const { data: driver } = await context.db.from('drivers').select('user_id').eq('id', data.driver_id).maybeSingle()
      if (driver?.user_id) await enqueueInAppNotification(context.db, {
        userId: driver.user_id, dedupeKey: `ride-confirmed:${bookingId}`, type: 'ride_confirmation',
        title: 'The passenger confirmed the ride', entityType: 'ride_booking', entityId: bookingId,
      })
    }
    return jsonResponse(request, 200, { ok: true, bookingId, status: 'confirmed' })
  }

  if (action === 'cancel') {
    if (!bookingId) throw new AuthError('bookingId is required', 400)
    requireRole(context, ['passenger', 'driver'])
    await enforceRateLimit(context, 'ride_cancel')
    const reason = requiredString(body.reason, 'reason', 1000)
    const { data, error } = await context.db.rpc('cancel_ps5_booking', {
      p_booking_id: bookingId, p_actor_user_id: context.user.id, p_reason: reason,
    })
    if (error) safeRpcError(error)
    if (data === 'offer_cancelled') await dispatchNext(context.db, bookingId)
    return jsonResponse(request, 200, { ok: true, result: data })
  }

  if (action === 'issue_pickup_otp') {
    requireRole(context, ['passenger'])
    await enforceRateLimit(context, 'pickup_otp_issue')
    if (!bookingId) throw new AuthError('bookingId is required', 400)
    const { data: booking, error: bookingError } = await context.db.from('ride_bookings')
      .select('id,status,passenger_user_id').eq('id', bookingId).maybeSingle()
    if (bookingError || !booking || booking.passenger_user_id !== context.user.id || booking.status !== 'confirmed') {
      throw new AuthError('Pickup OTP is available only to the passenger of a confirmed ride', 409)
    }
    const secret = Deno.env.get('PS5_OTP_HMAC_SECRET')
    if (!secret || secret.length < 32) throw new AuthError('OTP hashing is not configured; issuance is disabled', 503)
    const otp = secureSixDigitOtp()
    const hash = await hashPickupOtp(bookingId, otp, secret)
    const { error } = await context.db.rpc('issue_pickup_otp', { p_booking_id: bookingId, p_otp_hash: hash })
    if (error) safeRpcError(error)
    return jsonResponse(request, 201, { ok: true, pickupOtp: otp, expiresInSeconds: 300 })
  }

  if (action === 'verify_pickup_otp') {
    requireRole(context, ['driver'])
    await enforceRateLimit(context, 'pickup_otp_verify')
    if (!bookingId || typeof body.otp !== 'string' || !/^\d{6}$/.test(body.otp)) {
      throw new AuthError('A six-digit pickup OTP and bookingId are required', 400)
    }
    const secret = Deno.env.get('PS5_OTP_HMAC_SECRET')
    if (!secret || secret.length < 32) throw new AuthError('OTP hashing is not configured; verification is disabled', 503)
    const candidateHash = await hashPickupOtp(bookingId, body.otp, secret)
    const { data, error } = await context.db.rpc('verify_pickup_otp', {
      p_booking_id: bookingId, p_driver_user_id: context.user.id, p_candidate_hash: candidateHash,
    })
    if (error) safeRpcError(error)
    if (data === true) {
      const { data: booking } = await context.db.from('ride_bookings').select('passenger_user_id').eq('id', bookingId).maybeSingle()
      if (booking?.passenger_user_id) await enqueueInAppNotification(context.db, {
        userId: booking.passenger_user_id, dedupeKey: `ride-started:${bookingId}`, type: 'ride_state',
        title: 'Your ride has started', entityType: 'ride_booking', entityId: bookingId,
      })
    }
    return jsonResponse(request, 200, { ok: true, verified: data === true })
  }

  if (action === 'get_assigned_driver_location') {
    requireRole(context, ['passenger'])
    await enforceRateLimit(context, 'offer_response')
    if (!bookingId) throw new AuthError('bookingId is required', 400)
    const { data: booking, error: bookingError } = await context.db.from('ride_bookings')
      .select('id,status,driver_id')
      .eq('id', bookingId)
      .eq('passenger_user_id', context.user.id)
      .in('status', ['confirmed', 'in_progress'])
      .maybeSingle()
    if (bookingError || !booking || !booking.driver_id) {
      throw new AuthError('Active confirmed or in-progress ride with an assigned driver was not found', 404)
    }
    const { data: presence, error: presenceError } = await context.db.from('driver_presence')
      .select('driver_id,latitude,longitude,observed_at')
      .eq('driver_id', booking.driver_id)
      .maybeSingle()
    if (presenceError) throw new AuthError('Driver location could not be retrieved', 503)
    return jsonResponse(request, 200, {
      ok: true,
      location: presence ? {
        driverId: presence.driver_id,
        latitude: Number(presence.latitude),
        longitude: Number(presence.longitude),
        observedAt: presence.observed_at,
      } : null,
    })
  }

  if (action === 'complete_ride') {
    requireRole(context, ['driver', 'passenger'])
    return jsonResponse(request, 409, {
      error: 'Ride completion is disabled until the completion authority and passenger acknowledgement rule are approved',
      code: 'ride_completion_policy_pending',
    })
  }

  return jsonResponse(request, 400, { error: 'Unsupported operation' })
})

import { authenticateRequest, requireRole } from '../_shared/supabase.ts'
import { AuthError, jsonResponse, readJson, requiredString, requiredUuid, safeRpcError, serve } from '../_shared/http.ts'
import { enforceRateLimit } from '../_shared/rate-limit.ts'
import { hashPickupOtp, secureSixDigitOtp } from '../_shared/crypto.ts'
import { dispatchNext } from '../_shared/dispatch.ts'
import { enqueueInAppNotification } from '../_shared/notifications.ts'
import { evaluatePassengerRideVerification, isIstNightWindow } from '../_shared/qr-verification.ts'

interface Body { action?: unknown; bookingId?: unknown; offerId?: unknown; reason?: unknown; otp?: unknown; accept?: unknown }

serve(async (request) => {
  const context = await authenticateRequest(request)
  const body = await readJson<Body>(request)
  const action = requiredString(body.action, 'action', 48)
  const bookingId = body.bookingId === undefined || body.bookingId === null || body.bookingId === ''
    ? null
    : requiredUuid(body.bookingId, 'bookingId')

  if (action === 'get_passenger_booking_assignment') {
    requireRole(context, ['passenger'])
    await enforceRateLimit(context, 'offer_response')

    let bookingQuery = context.db.from('ride_bookings')
      .select('id,status,passenger_count,pickup_label,dropoff_label,route_distance_km,requested_at,passenger_confirmed_at,ride_started_at,cancellation_reason,fare_policy_version,fare_snapshot,base_amount,surcharge_amount,final_fare,night_surcharge_applied')
      .eq('passenger_user_id', context.user.id)

    if (bookingId) {
      bookingQuery = bookingQuery.eq('id', bookingId)
    } else {
      bookingQuery = bookingQuery
        .in('status', ['awaiting_passenger_confirmation', 'offering', 'requested', 'confirmed', 'in_progress'])
        .order('requested_at', { ascending: false })
        .limit(1)
    }

    let { data: booking, error: bookingError } = await bookingQuery.maybeSingle()
    if (!booking && !bookingId && !bookingError) {
      const latest = await context.db.from('ride_bookings')
        .select('id,status,passenger_count,pickup_label,dropoff_label,route_distance_km,requested_at,passenger_confirmed_at,ride_started_at,cancellation_reason,fare_policy_version,fare_snapshot,base_amount,surcharge_amount,final_fare,night_surcharge_applied')
        .eq('passenger_user_id', context.user.id)
        .order('requested_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      booking = latest.data
      bookingError = latest.error
    }
    if (bookingError) throw new AuthError('Booking assignment details could not be loaded', 503)
    if (!booking) return jsonResponse(request, 200, { ok: true, booking: null, assignment: null })

    let { data: offer, error: offerError } = await context.db.from('ride_offers')
      .select('id,driver_id,vehicle_id,assignment_id,status,offered_at,response_deadline_at,passenger_confirmation_deadline_at,passenger_confirmed_at')
      .eq('booking_id', booking.id)
      .in('status', ['offered', 'awaiting_passenger_confirmation', 'confirmed'])
      .order('offered_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (offerError) throw new AuthError('Driver offer details could not be loaded', 503)

    // If an active offer's deadline has expired while the booking is still pre-ride,
    // advance expiry and sequential driver matching automatically on the trusted backend.
    const nowEpochMs = Date.now()
    const offerExpiredAwaiting = Boolean(
      offer
      && offer.status === 'awaiting_passenger_confirmation'
      && offer.passenger_confirmation_deadline_at
      && Number.isFinite(Date.parse(offer.passenger_confirmation_deadline_at))
      && Date.parse(offer.passenger_confirmation_deadline_at) <= nowEpochMs,
    )
    const offerExpiredDriverWindow = Boolean(
      offer
      && offer.status === 'offered'
      && offer.response_deadline_at
      && Number.isFinite(Date.parse(offer.response_deadline_at))
      && Date.parse(offer.response_deadline_at) <= nowEpochMs,
    )
    if (offer && (offerExpiredAwaiting || offerExpiredDriverWindow)
      && ['requested', 'offering', 'awaiting_passenger_confirmation'].includes(booking.status)) {
      const { data: expiredBookingId } = await context.db.rpc('expire_ride_offer', { p_offer_id: offer.id })
      if (typeof expiredBookingId === 'string') {
        await dispatchNext(context.db, expiredBookingId)
        const [refreshedBookingRes, refreshedOfferRes] = await Promise.all([
          context.db.from('ride_bookings')
            .select('id,status,passenger_count,pickup_label,dropoff_label,route_distance_km,requested_at,passenger_confirmed_at,ride_started_at,cancellation_reason,fare_policy_version,fare_snapshot,base_amount,surcharge_amount,final_fare,night_surcharge_applied')
            .eq('id', booking.id)
            .maybeSingle(),
          context.db.from('ride_offers')
            .select('id,driver_id,vehicle_id,assignment_id,status,offered_at,response_deadline_at,passenger_confirmation_deadline_at,passenger_confirmed_at')
            .eq('booking_id', booking.id)
            .in('status', ['awaiting_passenger_confirmation', 'confirmed'])
            .order('offered_at', { ascending: false })
            .limit(1)
            .maybeSingle(),
        ])
        if (refreshedBookingRes.data) booking = refreshedBookingRes.data
        offer = refreshedOfferRes.data ?? null
      }
    }
    if (offer && offer.status === 'offered') {
      offer = null
    }

    const round2 = (v: number) => Math.round(v * 100) / 100
    const snap = (booking.fare_snapshot && typeof booking.fare_snapshot === 'object' ? booking.fare_snapshot : {}) as Record<string, unknown>
    const distKm = Number(booking.route_distance_km ?? snap.route_distance_km ?? 0)
    const snapBaseFare = Number(snap.base_fare_inr ?? 40)
    const snapIncludedKm = Number(snap.included_distance_km ?? 1.5)
    const snapSurchargePct = Number(snap.night_surcharge_percent ?? 25)
    const passengerCount = Number(booking.passenger_count ?? snap.passenger_count ?? 1)
    const distanceFare = Number.isFinite(distKm) && Number.isFinite(snapBaseFare) && Number.isFinite(snapIncludedKm) && snapIncludedKm > 0
      ? (distKm * snapBaseFare) / snapIncludedKm : null
    const estDayBase = distanceFare === null ? null : round2(Math.max(25, distanceFare) + (distanceFare < 25 && passengerCount === 3 ? 15 : 0))
    const nowIso = new Date().toISOString()
    const currentNightWindow = isIstNightWindow(booking.ride_started_at || nowIso)
    const isAuthoritativeFare = booking.final_fare !== null && booking.final_fare !== undefined
    const fareSummary = {
      isAuthoritative: isAuthoritativeFare,
      label: isAuthoritativeFare ? 'Authoritative ride-start fare' : 'Provisional day estimate (locked at ride start)',
      amountInr: isAuthoritativeFare ? Number(booking.final_fare) : estDayBase,
      baseAmountInr: booking.base_amount !== null && booking.base_amount !== undefined ? round2(Number(booking.base_amount)) : estDayBase,
      nightSurchargeApplied: isAuthoritativeFare ? Boolean(booking.night_surcharge_applied) : currentNightWindow,
      surchargePercent: snapSurchargePct,
      surchargeAmountInr: booking.surcharge_amount !== null && booking.surcharge_amount !== undefined
        ? round2(Number(booking.surcharge_amount))
        : (estDayBase !== null && currentNightWindow ? round2((estDayBase * snapSurchargePct) / 100) : 0),
      policyVersion: booking.fare_policy_version ?? null,
      currency: 'INR',
      note: isAuthoritativeFare
        ? 'Calculated and locked at server-recorded ride start in Asia/Kolkata.'
        : 'Base estimate from district fare snapshot. Authoritative final fare and any 25% night surcharge (9 PM – 6 AM IST) lock only at server ride start.',
    }

    let assignment: Record<string, unknown> | null = null
    if (offer) {
      const [driverRes, vehicleRes, assignmentRes, photoDocRes, driverDocsRes, vehicleDocsRes, permitRes, presenceRes] = await Promise.all([
        context.db.from('drivers').select('id,user_id,status').eq('id', offer.driver_id).maybeSingle(),
        context.db.from('vehicles').select('registration_number,vehicle_type,make_model,status').eq('id', offer.vehicle_id).maybeSingle(),
        context.db.from('vehicle_driver_assignments').select('id,unassigned_at').eq('id', offer.assignment_id).maybeSingle(),
        context.db.from('driver_documents')
          .select('storage_bucket,storage_path,status')
          .eq('driver_id', offer.driver_id)
          .eq('document_type', 'photograph')
          .eq('status', 'approved')
          .order('reviewed_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        context.db.from('driver_documents')
          .select('status,expires_on')
          .eq('driver_id', offer.driver_id),
        context.db.from('vehicle_documents')
          .select('status,expires_on')
          .eq('vehicle_id', offer.vehicle_id),
        context.db.from('night_permits')
          .select('id,status,valid_from,valid_until,created_at')
          .eq('driver_id', offer.driver_id)
          .eq('vehicle_id', offer.vehicle_id)
          .order('created_at', { ascending: false })
          .limit(5),
        context.db.from('driver_presence').select('is_demo,location_label').eq('driver_id', offer.driver_id).maybeSingle(),
      ])

      const driver = driverRes.data
      const vehicle = vehicleRes.data
      const presence = presenceRes.data
      const profileRes = driver?.user_id
        ? await context.db.from('profiles').select('display_name,account_status').eq('id', driver.user_id).maybeSingle()
        : { data: null, error: driverRes.error }

      const driverDocs = driverDocsRes.data ?? []
      const photoDoc = photoDocRes.data

      let photoUrl: string | null = null
      if (photoDoc?.status === 'approved' && photoDoc.storage_bucket && photoDoc.storage_path) {
        const { data: signed } = await context.db.storage
          .from(photoDoc.storage_bucket)
          .createSignedUrl(photoDoc.storage_path, 300)
        photoUrl = signed?.signedUrl ?? null
      }

      const permitRows = permitRes.data ?? []
      const chosenPermit = permitRows.find((p) => p.status === 'approved') ?? permitRows[0] ?? null
      const verification = evaluatePassengerRideVerification({
        driver: driver
          ? {
              id: String(driver.id),
              status: typeof driver.status === 'string' ? driver.status : null,
              accountStatus: typeof profileRes.data?.account_status === 'string' ? profileRes.data.account_status : null,
              docs: driverDocs.map((d) => ({ status: d.status, expires_on: d.expires_on })),
              lookupOk: !driverRes.error && !profileRes.error && !driverDocsRes.error,
            }
          : null,
        vehicle: vehicle
          ? {
              registrationNumber: vehicle.registration_number,
              vehicleType: vehicle.vehicle_type,
              makeModel: vehicle.make_model || null,
              status: typeof vehicle.status === 'string' ? vehicle.status : null,
              assignmentActive: Boolean(assignmentRes.data && assignmentRes.data.unassigned_at === null),
              docs: (vehicleDocsRes.data ?? []).map((d) => ({ status: d.status, expires_on: d.expires_on })),
              lookupOk: !vehicleRes.error && !assignmentRes.error && !vehicleDocsRes.error,
            }
          : null,
        permit: chosenPermit
          ? {
              id: String(chosenPermit.id),
              status: typeof chosenPermit.status === 'string' ? chosenPermit.status : null,
              validFrom: chosenPermit.valid_from,
              validUntil: chosenPermit.valid_until,
            }
          : null,
        permitLookupOk: !permitRes.error,
        rideStartedAt: booking.ride_started_at,
        nowIso,
      })

      assignment = {
        offerId: offer.id,
        offerStatus: offer.status,
        confirmationDeadlineAt: offer.passenger_confirmation_deadline_at,
        confirmedAt: offer.passenger_confirmed_at,
        driver: {
          displayName: profileRes.data?.display_name || 'Assigned PS-5 Driver',
          registrationReference: verification.driverRegistrationReference,
          verificationStatus: verification.driverStatus,
          photoUrl,
          isDemo: Boolean(presence?.is_demo),
          locationLabel: typeof presence?.location_label === 'string' ? presence.location_label : null,
        },
        vehicle: vehicle ? {
          registrationNumber: vehicle.registration_number,
          vehicleType: vehicle.vehicle_type,
          makeModel: vehicle.make_model || null,
          verificationStatus: verification.vehicleStatus,
        } : null,
        nightPermit: verification.nightPermit,
        verification: {
          confirmationBlocked: verification.confirmationBlocked,
          blockReason: verification.blockReason,
          unavailable: verification.unavailable,
          timezone: verification.timezone,
        },
      }
    }

    return jsonResponse(request, 200, {
      ok: true,
      booking: {
        id: booking.id,
        referenceNumber: `BK-${String(booking.id).slice(0, 8).toUpperCase()}`,
        status: booking.status,
        pickupLabel: booking.pickup_label,
        dropoffLabel: booking.dropoff_label,
        routeDistanceKm: booking.route_distance_km,
        passengerCount: booking.passenger_count ?? 1,
        requestedAt: booking.requested_at,
        passengerConfirmedAt: booking.passenger_confirmed_at,
        rideStartedAt: booking.ride_started_at,
        cancellationReason: booking.cancellation_reason,
        fare: fareSummary,
      },
      assignment,
    })
  }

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
    if (error) safeRpcError(error, 'respond_to_ride_offer')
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
    const suppliedOfferId = body.offerId === undefined || body.offerId === null || body.offerId === ''
      ? null
      : requiredUuid(body.offerId, 'offerId')

    let targetBookingId = bookingId
    if (!targetBookingId) {
      const { data: activeBooking } = await context.db.from('ride_bookings')
        .select('id')
        .eq('passenger_user_id', context.user.id)
        .in('status', ['awaiting_passenger_confirmation', 'offering'])
        .order('requested_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      targetBookingId = activeBooking?.id ?? null
    }
    if (!targetBookingId) throw new AuthError('No active booking awaiting your confirmation was found', 409)

    const { data: ownedBooking } = await context.db.from('ride_bookings')
      .select('id')
      .eq('id', targetBookingId)
      .eq('passenger_user_id', context.user.id)
      .maybeSingle()
    if (!ownedBooking) throw new AuthError('Passenger booking not found', 409)

    const { data: activeOffer } = await context.db.from('ride_offers')
      .select('id')
      .eq('booking_id', targetBookingId)
      .eq('status', 'awaiting_passenger_confirmation')
      .order('offered_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (!activeOffer) throw new AuthError('Offer is not awaiting passenger decision', 409)
    if (suppliedOfferId && suppliedOfferId !== activeOffer.id) {
      throw new AuthError('Offer does not match the active driver assignment', 409)
    }

    const { data, error } = await context.db.rpc('passenger_reject_ride_offer', {
      p_booking_id: targetBookingId, p_offer_id: activeOffer.id, p_passenger_user_id: context.user.id,
    })
    if (error) safeRpcError(error, 'reject_offer')
    const dispatch = await dispatchNext(context.db, targetBookingId)
    return jsonResponse(request, 200, { ok: true, result: data, dispatchStatus: dispatch.status })
  }

  if (action === 'confirm_offer') {
    requireRole(context, ['passenger'])
    await enforceRateLimit(context, 'offer_response')
    const suppliedOfferId = body.offerId === undefined || body.offerId === null || body.offerId === ''
      ? null
      : requiredUuid(body.offerId, 'offerId')

    let targetBookingId = bookingId
    if (!targetBookingId) {
      const { data: activeBooking } = await context.db.from('ride_bookings')
        .select('id')
        .eq('passenger_user_id', context.user.id)
        .in('status', ['awaiting_passenger_confirmation', 'offering'])
        .order('requested_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      targetBookingId = activeBooking?.id ?? null
    }
    if (!targetBookingId) throw new AuthError('No active booking awaiting your confirmation was found', 409)

    const { data: ownedBooking } = await context.db.from('ride_bookings')
      .select('id')
      .eq('id', targetBookingId)
      .eq('passenger_user_id', context.user.id)
      .maybeSingle()
    if (!ownedBooking) throw new AuthError('Passenger booking not found', 409)

    const { data: activeOffer } = await context.db.from('ride_offers')
      .select('id')
      .eq('booking_id', targetBookingId)
      .eq('status', 'awaiting_passenger_confirmation')
      .order('offered_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (!activeOffer) throw new AuthError('Offer is not awaiting confirmation', 409)
    if (suppliedOfferId && suppliedOfferId !== activeOffer.id) {
      throw new AuthError('Offer does not match the active driver assignment', 409)
    }

    const { data, error } = await context.db.rpc('confirm_ride_offer', {
      p_booking_id: targetBookingId, p_offer_id: activeOffer.id, p_passenger_user_id: context.user.id,
    })
    if (error) safeRpcError(error, 'confirm_offer')
    if (data?.driver_id) {
      const { data: driver } = await context.db.from('drivers').select('user_id').eq('id', data.driver_id).maybeSingle()
      if (driver?.user_id) await enqueueInAppNotification(context.db, {
        userId: driver.user_id, dedupeKey: `ride-confirmed:${targetBookingId}`, type: 'ride_confirmation',
        title: 'The passenger confirmed the ride', entityType: 'ride_booking', entityId: targetBookingId,
      })
    }
    return jsonResponse(request, 200, { ok: true, bookingId: targetBookingId, status: 'confirmed' })
  }

  if (action === 'cancel') {
    if (!bookingId) throw new AuthError('bookingId is required', 400)
    requireRole(context, ['passenger', 'driver'])
    await enforceRateLimit(context, 'ride_cancel')
    const reason = requiredString(body.reason, 'reason', 1000)

    const { data: openOffers } = context.role === 'passenger'
      ? await context.db.from('ride_offers').select('driver_id').eq('booking_id', bookingId).in('status', ['offered', 'awaiting_passenger_confirmation'])
      : { data: [] as Array<{ driver_id: string }> }

    const { data, error } = await context.db.rpc('cancel_ps5_booking', {
      p_booking_id: bookingId, p_actor_user_id: context.user.id, p_reason: reason,
    })
    if (error) safeRpcError(error, 'cancel_ps5_booking')
    if (data === 'booking_cancelled' && openOffers?.length) {
      const driverIds = Array.from(new Set(openOffers.map((row) => String(row.driver_id))))
      const { data: driverRows } = await context.db.from('drivers').select('user_id').in('id', driverIds)
      for (const driverRow of driverRows ?? []) {
        if (driverRow.user_id) {
          await enqueueInAppNotification(context.db, {
            userId: String(driverRow.user_id),
            dedupeKey: `booking-cancelled:${bookingId}:${String(driverRow.user_id)}`,
            type: 'ride_cancellation',
            title: 'Passenger cancelled the ride request',
            entityType: 'ride_booking',
            entityId: bookingId,
          })
        }
      }
    }
    if (data === 'offer_cancelled') await dispatchNext(context.db, bookingId)
    return jsonResponse(request, 200, { ok: true, result: data, status: data === 'booking_cancelled' ? 'cancelled' : 'offering' })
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
    if (error) safeRpcError(error, 'issue_pickup_otp')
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
    if (error) safeRpcError(error, 'verify_pickup_otp')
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
      .select('driver_id,latitude,longitude,observed_at,is_demo,location_label')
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
        isDemo: Boolean(presence.is_demo),
        locationLabel: typeof presence.location_label === 'string' ? presence.location_label : null,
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

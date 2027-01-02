import { authenticateRequest, requireRole } from '../_shared/supabase.ts'
import { AuthError, extractRpcErrorDetails, jsonResponse, readJson, safeRpcError, serve } from '../_shared/http.ts'
import { enforceRateLimit } from '../_shared/rate-limit.ts'
import { getTrustedRoadRoute } from '../_shared/routing.ts'
import { dispatchNext } from '../_shared/dispatch.ts'

interface Point { latitude?: unknown; longitude?: unknown; label?: unknown }
interface Body { pickup?: Point; dropoff?: Point; idempotencyKey?: unknown; passengerCount?: unknown }

function coordinate(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new AuthError('Pickup or drop-off coordinate is invalid', 400)
  }
  return value
}

function label(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.length > 200) throw new AuthError('Location label is invalid', 400)
  return value.trim()
}

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new AuthError('idempotencyKey must be a UUID', 400)
  }
  return value
}

serve(async (request) => {
  const context = await authenticateRequest(request)
  requireRole(context, ['passenger'])
  await enforceRateLimit(context, 'ride_booking')
  const body = await readJson<Body>(request)
  if (!body.pickup || !body.dropoff) throw new AuthError('Pickup and drop-off are required', 400)
  const pickup = {
    latitude: coordinate(body.pickup.latitude, -90, 90),
    longitude: coordinate(body.pickup.longitude, -180, 180),
  }
  const dropoff = {
    latitude: coordinate(body.dropoff.latitude, -90, 90),
    longitude: coordinate(body.dropoff.longitude, -180, 180),
  }
  const idempotencyKey = uuid(body.idempotencyKey)
  const passengerCount = body.passengerCount === undefined ? 1 : body.passengerCount
  if (typeof passengerCount !== 'number' || !Number.isInteger(passengerCount) || passengerCount < 1 || passengerCount > 3) {
    throw new AuthError('Passenger count must be between 1 and 3', 400)
  }
  const route = await getTrustedRoadRoute(pickup, dropoff)
  if (Number(route.distanceKm) < 0.5) throw new AuthError('Ride booking distance must be at least 500 metres', 400)
  const { data: booking, error } = await context.db.rpc('create_ride_booking', {
    p_passenger_user_id: context.user.id,
    p_pickup_label: label(body.pickup.label),
    p_pickup_latitude: pickup.latitude,
    p_pickup_longitude: pickup.longitude,
    p_dropoff_label: label(body.dropoff.label),
    p_dropoff_latitude: dropoff.latitude,
    p_dropoff_longitude: dropoff.longitude,
    p_actual_road_distance_km: route.distanceKm,
    p_route_provider: route.provider,
    p_route_provider_reference: route.reference,
    p_idempotency_key: idempotencyKey,
    p_passenger_count: passengerCount,
  })
  if (error) {
    const rpcInfo = extractRpcErrorDetails(error)
    console.error('PS-5 ride-booking RPC failed', {
      stage: 'create_ride_booking',
      sqlstate: rpcInfo.code,
      hasMessage: Boolean(rpcInfo.message),
      noActiveFarePolicy: /no active approved/i.test(rpcInfo.message),
    })
    safeRpcError(error, 'create_ride_booking')
  }
  const bookingId = (booking as { id?: string } | null)?.id
  if (!bookingId) throw new AuthError('Booking record could not be created', 500)

  let dispatch: { offerId: string | null; status: string }
  try {
    dispatch = await dispatchNext(context.db, bookingId)
  } catch (dispatchErr) {
    const errInfo = extractRpcErrorDetails(dispatchErr)
    console.error('PS-5 ride-booking dispatch failed', {
      stage: 'dispatch_next',
      sqlstate: errInfo.code,
      errorName: dispatchErr instanceof Error ? dispatchErr.name : 'UnknownError',
    })
    throw dispatchErr
  }
  return jsonResponse(request, 201, { ok: true, bookingId, status: dispatch.status })
})

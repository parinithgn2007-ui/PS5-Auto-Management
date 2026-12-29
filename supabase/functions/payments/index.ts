import { authenticateRequest, requireRole } from '../_shared/supabase.ts'
import { AuthError, jsonResponse, readJson, requiredString, requiredUuid, safeRpcError, serve } from '../_shared/http.ts'
import { enforceRateLimit } from '../_shared/rate-limit.ts'

interface Body { action?: unknown; paymentId?: unknown; description?: unknown }

serve(async (request) => {
  const context = await authenticateRequest(request)
  const body = await readJson<Body>(request)
  const action = requiredString(body.action, 'action', 32)

  if (action === 'create_upi_order') {
    requireRole(context, ['passenger'])
    return jsonResponse(request, 409, {
      error: 'UPI order creation is blocked pending approval of the pre-confirmation amount versus actual ride-start fare policy',
      code: 'upi_fare_timing_policy_pending',
    })
  }

  if (action === 'collect_cash') {
    requireRole(context, ['driver'])
    await enforceRateLimit(context, 'cash_collection')
    const paymentId = requiredUuid(body.paymentId, 'paymentId')
    const { data: payment, error: lookupError } = await context.db.from('ride_payments')
      .select('id,ride_booking_id,amount,method,status').eq('id', paymentId).maybeSingle()
    if (lookupError || !payment || payment.method !== 'cash' || payment.status !== 'cash_due') {
      throw new AuthError('Cash due payment was not found', 404)
    }
    const { data, error } = await context.db.rpc('record_cash_collection', {
      p_payment_id: paymentId,
      p_driver_user_id: context.user.id,
      p_amount: payment.amount,
    })
    if (error) safeRpcError(error, 'record_cash_collection')
    const { data: booking } = await context.db.from('ride_bookings')
      .select('passenger_user_id').eq('id', payment.ride_booking_id).maybeSingle()
    if (booking?.passenger_user_id) {
      const { enqueueInAppNotification } = await import('../_shared/notifications.ts')
      await enqueueInAppNotification(context.db, {
        userId: booking.passenger_user_id,
        dedupeKey: `cash-collected:${paymentId}`,
        type: 'payment',
        title: 'Cash collection was recorded',
        entityType: 'ride_booking',
        entityId: payment.ride_booking_id,
      })
    }
    return jsonResponse(request, 200, { ok: true, paymentId: data.id, status: data.status })
  }

  if (action === 'dispute_cash_collection') {
    requireRole(context, ['passenger'])
    await enforceRateLimit(context, 'payment_dispute')
    const paymentId = requiredUuid(body.paymentId, 'paymentId')
    const description = requiredString(body.description, 'description', 2000)
    const { data: payment, error: lookupError } = await context.db.from('ride_payments')
      .select('id,payer_user_id,method,status').eq('id', paymentId).maybeSingle()
    if (lookupError || !payment || payment.payer_user_id !== context.user.id
      || payment.method !== 'cash' || payment.status !== 'cash_collected') {
      throw new AuthError('Collected cash payment was not found for this passenger', 404)
    }
    const { data, error } = await context.db.from('payment_disputes').insert({
      payment_id: payment.id,
      passenger_user_id: context.user.id,
      description,
    }).select('id,status').single()
    if (error || !data) throw new AuthError('Payment dispute could not be recorded', 409)
    return jsonResponse(request, 201, { ok: true, disputeId: data.id, status: data.status })
  }

  return jsonResponse(request, 400, { error: 'Unsupported operation' })
})

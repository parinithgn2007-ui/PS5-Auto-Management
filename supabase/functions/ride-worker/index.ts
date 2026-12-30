import { getServiceClient } from '../_shared/supabase.ts'
import { constantTimeSecretEqual } from '../_shared/crypto.ts'
import { dispatchNext } from '../_shared/dispatch.ts'
import { processDueVerificationEmailRetries } from '../_shared/notifications.ts'

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return response(405, { error: 'Method not allowed' })
  const configuredSecret = Deno.env.get('PS5_WORKER_SECRET') ?? ''
  const suppliedSecret = request.headers.get('x-ps5-worker-secret') ?? ''
  if (!configuredSecret || !await constantTimeSecretEqual(configuredSecret, suppliedSecret)) {
    return response(401, { error: 'Worker authentication failed' })
  }
  const batchSize = Number(Deno.env.get('PS5_WORKER_BATCH_SIZE') ?? '')
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    return response(503, { error: 'Worker batch size is not configured' })
  }

  try {
    const db = getServiceClient()
    const now = new Date().toISOString()
    const { data: expired, error: expiredError } = await db.from('ride_offers').select('id')
      .or(`and(status.eq.offered,response_deadline_at.lte.${now}),and(status.eq.awaiting_passenger_confirmation,passenger_confirmation_deadline_at.lte.${now})`)
      .order('response_deadline_at', { ascending: true }).limit(batchSize)
    if (expiredError) throw new Error('Expired offer query failed')

    const advanced: Array<{ bookingId: string; status: string }> = []
    for (const row of expired ?? []) {
      const { data: bookingId, error } = await db.rpc('expire_ride_offer', { p_offer_id: row.id })
      if (error) throw new Error('Offer expiry transition failed')
      if (typeof bookingId === 'string') {
        const next = await dispatchNext(db, bookingId)
        advanced.push({ bookingId, status: next.status })
      }
    }

    const { data: queued, error: queuedError } = await db.from('ride_bookings').select('id')
      .in('status', ['requested', 'offering']).order('requested_at', { ascending: true }).limit(batchSize)
    if (queuedError) throw new Error('Queued booking query failed')
    for (const booking of queued ?? []) {
      const next = await dispatchNext(db, booking.id)
      advanced.push({ bookingId: booking.id, status: next.status })
    }
    let emailRetries: Array<{ notificationId: string; status: string }> = []
    try {
      emailRetries = await processDueVerificationEmailRetries(db, batchSize)
    } catch (retryError) {
      console.error('PS-5 verification email retry batch warning', {
        error: retryError instanceof Error ? retryError.message.slice(0, 100) : 'unknown',
      })
    }
    return response(200, {
      ok: true,
      expiredOffers: expired?.length ?? 0,
      processedBookings: advanced.length,
      verificationEmailRetries: emailRetries.length,
    })
  } catch (error) {
    console.error('PS-5 ride worker failed', { error: error instanceof Error ? error.message.slice(0, 100) : 'unknown' })
    return response(503, { error: 'Worker batch could not be completed' })
  }
})

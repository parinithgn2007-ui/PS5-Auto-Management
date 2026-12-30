import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import {
  buildDriverApprovalEmail,
  buildVehicleApprovalEmail,
  maskEmailAddress,
  sendTransactionalEmail,
  type EmailProviderConfig,
  type EmailSendResult,
  type SmtpTransportFactory,
} from './email.ts'

export const VERIFICATION_EMAIL_NOTIFICATION_TYPES = [
  'driver_registration_approved',
  'vehicle_registration_approved',
] as const

export const MAX_VERIFICATION_EMAIL_ATTEMPTS = 5
const RETRY_BASE_DELAY_MS = 5 * 60_000

export type VerificationNotificationKind = 'driver' | 'vehicle'

export interface VerificationEmailDeliverySummary {
  notificationId: string
  kind: VerificationNotificationKind
  entityType: 'drivers' | 'vehicles'
  entityId: string
  status: 'sent' | 'delivered' | 'pending' | 'failed'
  alreadySent: boolean
  attemptCount: number
  providerName: string | null
  providerReference: string | null
  lastErrorCode: string | null
  recipientName: string
  recipientEmailMasked: string | null
  vehicleRegistrationNumber: string | null
  attemptedAt: string | null
  deliveredAt: string | null
  nextAttemptAt: string | null
  createdAt: string | null
}

export type ApprovalDispatchInput =
  | {
    kind: 'driver'
    driverId: string
    driverUserId?: string | null
    status?: string | null
  }
  | {
    kind: 'vehicle'
    vehicleId: string
    submittedByUserId?: string | null
    registrationNumber?: string | null
    status?: string | null
  }

export interface EmailSendOptions {
  config?: EmailProviderConfig
  createTransport?: SmtpTransportFactory
  now?: () => Date
  sendEmail?: typeof sendTransactionalEmail
}

export async function enqueueInAppNotification(
  db: SupabaseClient,
  input: { userId: string; dedupeKey: string; type: string; title: string; body?: string; entityType?: string; entityId?: string },
): Promise<void> {
  const { data, error } = await db.from('notifications').upsert({
    user_id: input.userId,
    deduplication_key: input.dedupeKey,
    notification_type: input.type,
    title: input.title,
    body: input.body ?? null,
    entity_type: input.entityType ?? null,
    entity_id: input.entityId ?? null,
  }, { onConflict: 'user_id,deduplication_key', ignoreDuplicates: true }).select('id').maybeSingle()
  if (error) throw new Error('Notification persistence failed')
  if (data?.id) {
    const now = new Date().toISOString()
    const { error: deliveryError } = await db.from('notification_deliveries').upsert({
      notification_id: data.id,
      channel: 'in_app',
      status: 'delivered',
      attempt_count: 1,
      attempted_at: now,
      delivered_at: now,
    }, { onConflict: 'notification_id,channel', ignoreDuplicates: true })
    if (deliveryError) throw new Error('In-app delivery record could not be saved')
  }
}

interface ResolvedRecipient {
  active: boolean
  userId: string
  displayName: string
  email: string | null
  entityType: 'drivers' | 'vehicles'
  entityId: string
  kind: VerificationNotificationKind
  vehicleRegistrationNumber: string | null
}

async function fetchProfileAndAuthRecipient(
  db: SupabaseClient,
  userId: string,
): Promise<{ displayName: string; email: string | null }> {
  const { data: profile } = await db
    .from('profiles')
    .select('display_name, email')
    .eq('id', userId)
    .maybeSingle()

  let displayName = typeof profile?.display_name === 'string' ? profile.display_name.trim() : ''
  let email = typeof profile?.email === 'string' && profile.email.trim() ? profile.email.trim() : null

  if (!email || !displayName) {
    try {
      const authResult = await db.auth.admin.getUserById(userId)
      const authUser = authResult?.data?.user
      if (!email && typeof authUser?.email === 'string' && authUser.email.trim()) {
        email = authUser.email.trim()
      }
      if (!displayName && authUser?.user_metadata && typeof authUser.user_metadata === 'object') {
        const meta = authUser.user_metadata as Record<string, unknown>
        const candidate = meta.full_name ?? meta.display_name ?? meta.name
        if (typeof candidate === 'string' && candidate.trim()) displayName = candidate.trim()
      }
    } catch {
      // Auth admin lookup is a fallback only; email validation will handle missing addresses safely.
    }
  }

  return {
    displayName: displayName || 'Driver',
    email,
  }
}

async function resolveDriverRecipient(
  db: SupabaseClient,
  driverId: string,
): Promise<ResolvedRecipient | null> {
  const { data: driver, error } = await db
    .from('drivers')
    .select('id, user_id, status')
    .eq('id', driverId)
    .maybeSingle()
  if (error || !driver?.user_id) return null
  const person = await fetchProfileAndAuthRecipient(db, String(driver.user_id))
  return {
    active: driver.status === 'active',
    userId: String(driver.user_id),
    displayName: person.displayName,
    email: person.email,
    entityType: 'drivers',
    entityId: String(driver.id),
    kind: 'driver',
    vehicleRegistrationNumber: null,
  }
}

async function resolveVehicleRecipient(
  db: SupabaseClient,
  vehicleId: string,
): Promise<ResolvedRecipient | null> {
  const { data: vehicle, error } = await db
    .from('vehicles')
    .select('id, submitted_by, registration_number, status')
    .eq('id', vehicleId)
    .maybeSingle()
  if (error || !vehicle) return null

  let userId = typeof vehicle.submitted_by === 'string' ? vehicle.submitted_by : ''
  const { data: assignment } = await db
    .from('vehicle_driver_assignments')
    .select('driver_id')
    .eq('vehicle_id', vehicleId)
    .is('unassigned_at', null)
    .maybeSingle()
  if (assignment?.driver_id) {
    const { data: assignedDriver } = await db
      .from('drivers')
      .select('user_id')
      .eq('id', assignment.driver_id)
      .maybeSingle()
    if (typeof assignedDriver?.user_id === 'string' && assignedDriver.user_id) {
      userId = assignedDriver.user_id
    }
  }
  if (!userId) return null

  const person = await fetchProfileAndAuthRecipient(db, userId)
  return {
    active: vehicle.status === 'active',
    userId,
    displayName: person.displayName,
    email: person.email,
    entityType: 'vehicles',
    entityId: String(vehicle.id),
    kind: 'vehicle',
    vehicleRegistrationNumber: typeof vehicle.registration_number === 'string'
      ? vehicle.registration_number.trim()
      : null,
  }
}

async function ensureApprovalNotificationRow(
  db: SupabaseClient,
  params: {
    userId: string
    dedupeKey: string
    notificationType: string
    title: string
    body: string
    entityType: 'drivers' | 'vehicles'
    entityId: string
    nowIso: string
  },
): Promise<{ id: string; created_at: string | null }> {
  const { data: inserted, error: insertError } = await db
    .from('notifications')
    .upsert({
      user_id: params.userId,
      deduplication_key: params.dedupeKey,
      notification_type: params.notificationType,
      title: params.title,
      body: params.body,
      entity_type: params.entityType,
      entity_id: params.entityId,
    }, { onConflict: 'user_id,deduplication_key', ignoreDuplicates: true })
    .select('id, created_at')
    .maybeSingle()

  if (insertError) throw new Error('Verification notification could not be saved')

  let row = inserted
  if (!row?.id) {
    const { data: existing, error: fetchError } = await db
      .from('notifications')
      .select('id, created_at')
      .eq('user_id', params.userId)
      .eq('deduplication_key', params.dedupeKey)
      .maybeSingle()
    if (fetchError || !existing?.id) throw new Error('Verification notification lookup failed')
    row = existing
  }

  await db.from('notification_deliveries').upsert({
    notification_id: row.id,
    channel: 'in_app',
    status: 'delivered',
    attempt_count: 1,
    attempted_at: params.nowIso,
    delivered_at: params.nowIso,
  }, { onConflict: 'notification_id,channel', ignoreDuplicates: true })

  return {
    id: String(row.id),
    created_at: typeof row.created_at === 'string' ? row.created_at : params.nowIso,
  }
}

async function attemptEmailForNotification(
  db: SupabaseClient,
  params: {
    notificationId: string
    notificationCreatedAt: string | null
    recipient: ResolvedRecipient
    dedupeKey: string
  },
  options?: EmailSendOptions,
): Promise<VerificationEmailDeliverySummary> {
  const nowDate = options?.now ? options.now() : new Date()
  const nowIso = nowDate.toISOString()
  const { data: existingDelivery, error: deliveryLookupError } = await db
    .from('notification_deliveries')
    .select('id, status, attempt_count, provider_name, provider_reference, last_error_code, attempted_at, delivered_at, next_attempt_at')
    .eq('notification_id', params.notificationId)
    .eq('channel', 'email')
    .maybeSingle()

  if (deliveryLookupError) {
    throw new Error('Notification delivery lookup failed')
  }

  const maskedEmail = maskEmailAddress(params.recipient.email)

  if (existingDelivery && (existingDelivery.status === 'sent' || existingDelivery.status === 'delivered')) {
    return {
      notificationId: params.notificationId,
      kind: params.recipient.kind,
      entityType: params.recipient.entityType,
      entityId: params.recipient.entityId,
      status: existingDelivery.status,
      alreadySent: true,
      attemptCount: Number(existingDelivery.attempt_count ?? 1),
      providerName: typeof existingDelivery.provider_name === 'string' ? existingDelivery.provider_name : null,
      providerReference: typeof existingDelivery.provider_reference === 'string' ? existingDelivery.provider_reference : null,
      lastErrorCode: null,
      recipientName: params.recipient.displayName,
      recipientEmailMasked: maskedEmail,
      vehicleRegistrationNumber: params.recipient.vehicleRegistrationNumber,
      attemptedAt: typeof existingDelivery.attempted_at === 'string' ? existingDelivery.attempted_at : null,
      deliveredAt: typeof existingDelivery.delivered_at === 'string' ? existingDelivery.delivered_at : null,
      nextAttemptAt: null,
      createdAt: params.notificationCreatedAt,
    }
  }

  const emailContent = params.recipient.kind === 'driver'
    ? buildDriverApprovalEmail(params.recipient.displayName)
    : buildVehicleApprovalEmail(params.recipient.displayName, params.recipient.vehicleRegistrationNumber)

  const priorAttempts = Number(existingDelivery?.attempt_count ?? 0)
  const idempotencyKey = `${params.dedupeKey}:attempt-${priorAttempts + 1}`
  const sender = options?.sendEmail ?? sendTransactionalEmail
  const sendResult: EmailSendResult = await sender({
    to: params.recipient.email,
    subject: emailContent.subject,
    text: emailContent.text,
    html: emailContent.html,
    idempotencyKey,
  }, {
    config: options?.config,
    createTransport: options?.createTransport,
  })

  const nextAttemptCount = sendResult.attempted ? priorAttempts + 1 : priorAttempts
  const nextRetryAllowed = sendResult.status === 'pending'
    || (sendResult.status === 'failed'
      && sendResult.errorCode !== 'recipient_email_invalid'
      && nextAttemptCount < MAX_VERIFICATION_EMAIL_ATTEMPTS)
  const nextAttemptAt = sendResult.status === 'sent'
    ? null
    : nextRetryAllowed
      ? new Date(nowDate.getTime() + RETRY_BASE_DELAY_MS * Math.max(1, nextAttemptCount)).toISOString()
      : null
  const deliveredAt = sendResult.status === 'sent' ? nowIso : null
  const attemptedAt = sendResult.attempted ? nowIso : (typeof existingDelivery?.attempted_at === 'string' ? existingDelivery.attempted_at : null)

  const deliveryRecord = {
    notification_id: params.notificationId,
    channel: 'email',
    status: sendResult.status,
    attempt_count: nextAttemptCount,
    provider_name: sendResult.providerName,
    provider_reference: sendResult.providerReference,
    last_error_code: sendResult.errorCode,
    attempted_at: attemptedAt,
    delivered_at: deliveredAt,
    next_attempt_at: nextAttemptAt,
  }

  const { error: upsertDeliveryError } = await db
    .from('notification_deliveries')
    .upsert(deliveryRecord, { onConflict: 'notification_id,channel' })
  if (upsertDeliveryError) {
    throw new Error('Email delivery tracking record could not be updated')
  }

  return {
    notificationId: params.notificationId,
    kind: params.recipient.kind,
    entityType: params.recipient.entityType,
    entityId: params.recipient.entityId,
    status: sendResult.status,
    alreadySent: false,
    attemptCount: nextAttemptCount,
    providerName: sendResult.providerName,
    providerReference: sendResult.providerReference,
    lastErrorCode: sendResult.errorCode,
    recipientName: params.recipient.displayName,
    recipientEmailMasked: maskedEmail,
    vehicleRegistrationNumber: params.recipient.vehicleRegistrationNumber,
    attemptedAt,
    deliveredAt,
    nextAttemptAt,
    createdAt: params.notificationCreatedAt,
  }
}

export async function dispatchVerificationApprovalNotifications(
  db: SupabaseClient,
  input: ApprovalDispatchInput,
  options?: EmailSendOptions,
): Promise<VerificationEmailDeliverySummary | null> {
  if (input.status && input.status !== 'active') return null

  const recipient = input.kind === 'driver'
    ? await resolveDriverRecipient(db, input.driverId)
    : await resolveVehicleRecipient(db, input.vehicleId)

  if (!recipient || !recipient.active) return null

  const nowIso = (options?.now ? options.now() : new Date()).toISOString()
  const notificationType = recipient.kind === 'driver'
    ? 'driver_registration_approved'
    : 'vehicle_registration_approved'
  const dedupeKey = `${notificationType}:${recipient.entityId}`
  const emailContent = recipient.kind === 'driver'
    ? buildDriverApprovalEmail(recipient.displayName)
    : buildVehicleApprovalEmail(recipient.displayName, recipient.vehicleRegistrationNumber)

  const notification = await ensureApprovalNotificationRow(db, {
    userId: recipient.userId,
    dedupeKey,
    notificationType,
    title: emailContent.subject,
    body: emailContent.text,
    entityType: recipient.entityType,
    entityId: recipient.entityId,
    nowIso,
  })

  return await attemptEmailForNotification(db, {
    notificationId: notification.id,
    notificationCreatedAt: notification.created_at,
    recipient,
    dedupeKey,
  }, options)
}

export async function retryVerificationEmailNotification(
  db: SupabaseClient,
  notificationId: string,
  options?: EmailSendOptions,
): Promise<VerificationEmailDeliverySummary> {
  const { data: notification, error } = await db
    .from('notifications')
    .select('id, user_id, deduplication_key, notification_type, entity_type, entity_id, created_at')
    .eq('id', notificationId)
    .maybeSingle()

  if (error || !notification) {
    throw new Error('Verification notification record was not found')
  }
  if (notification.notification_type !== 'driver_registration_approved'
    && notification.notification_type !== 'vehicle_registration_approved') {
    throw new Error('Only driver or vehicle approval notifications can be retried here')
  }
  if (!notification.entity_id) {
    throw new Error('Verification notification target entity is missing')
  }

  const recipient = notification.notification_type === 'driver_registration_approved'
    ? await resolveDriverRecipient(db, String(notification.entity_id))
    : await resolveVehicleRecipient(db, String(notification.entity_id))

  if (!recipient || !recipient.active) {
    throw new Error('Approval email cannot be sent because verification status is not approved')
  }

  return await attemptEmailForNotification(db, {
    notificationId: String(notification.id),
    notificationCreatedAt: typeof notification.created_at === 'string' ? notification.created_at : null,
    recipient,
    dedupeKey: String(notification.deduplication_key),
  }, options)
}

export async function processDueVerificationEmailRetries(
  db: SupabaseClient,
  batchSize = 10,
  options?: EmailSendOptions,
): Promise<Array<{ notificationId: string; status: string }>> {
  const nowIso = (options?.now ? options.now() : new Date()).toISOString()
  const { data: dueRows, error } = await db
    .from('notification_deliveries')
    .select('notification_id, attempt_count')
    .eq('channel', 'email')
    .in('status', ['pending', 'failed'])
    .lte('next_attempt_at', nowIso)
    .lt('attempt_count', MAX_VERIFICATION_EMAIL_ATTEMPTS)
    .order('next_attempt_at', { ascending: true })
    .limit(batchSize)

  if (error || !dueRows?.length) return []

  const results: Array<{ notificationId: string; status: string }> = []
  for (const row of dueRows) {
    const notificationId = typeof row.notification_id === 'string' ? row.notification_id : ''
    if (!notificationId) continue
    try {
      const summary = await retryVerificationEmailNotification(db, notificationId, options)
      results.push({ notificationId, status: summary.status })
    } catch {
      // Skip non-verification notifications or inactive targets without interrupting scheduled retries.
    }
  }
  return results
}

export async function listVerificationEmailDeliveries(
  db: SupabaseClient,
  limit = 30,
): Promise<VerificationEmailDeliverySummary[]> {
  const { data: notificationRows, error } = await db
    .from('notifications')
    .select('id, user_id, notification_type, entity_type, entity_id, created_at')
    .in('notification_type', [...VERIFICATION_EMAIL_NOTIFICATION_TYPES])
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw new Error('Verification email delivery list is unavailable')
  if (!notificationRows?.length) return []

  const notificationIds = notificationRows.map((row) => String(row.id))
  const userIds = Array.from(new Set(notificationRows.map((row) => String(row.user_id))))
  const vehicleIds = Array.from(new Set(
    notificationRows
      .filter((row) => row.notification_type === 'vehicle_registration_approved' && row.entity_id)
      .map((row) => String(row.entity_id)),
  ))

  const [{ data: deliveries }, { data: profiles }, { data: vehicles }] = await Promise.all([
    db.from('notification_deliveries')
      .select('notification_id, status, attempt_count, provider_name, provider_reference, last_error_code, attempted_at, delivered_at, next_attempt_at')
      .eq('channel', 'email')
      .in('notification_id', notificationIds),
    db.from('profiles')
      .select('id, display_name, email')
      .in('id', userIds),
    vehicleIds.length
      ? db.from('vehicles').select('id, registration_number').in('id', vehicleIds)
      : Promise.resolve({ data: [] as Array<{ id: string; registration_number: string }> }),
  ])

  const deliveryByNotification = new Map((deliveries ?? []).map((row) => [String(row.notification_id), row]))
  const profileById = new Map((profiles ?? []).map((row) => [String(row.id), row]))
  const vehicleById = new Map((vehicles ?? []).map((row) => [String(row.id), row]))

  return notificationRows.map((row) => {
    const nid = String(row.id)
    const delivery = deliveryByNotification.get(nid)
    const profile = profileById.get(String(row.user_id))
    const kind: VerificationNotificationKind = row.notification_type === 'vehicle_registration_approved' ? 'vehicle' : 'driver'
    const entityId = row.entity_id ? String(row.entity_id) : ''
    const vehicle = kind === 'vehicle' ? vehicleById.get(entityId) : undefined
    const rawStatus = delivery?.status
    const status: VerificationEmailDeliverySummary['status'] = rawStatus === 'sent'
      || rawStatus === 'delivered'
      || rawStatus === 'failed'
      || rawStatus === 'pending'
      ? rawStatus
      : 'pending'

    return {
      notificationId: nid,
      kind,
      entityType: kind === 'vehicle' ? 'vehicles' : 'drivers',
      entityId,
      status,
      alreadySent: status === 'sent' || status === 'delivered',
      attemptCount: Number(delivery?.attempt_count ?? 0),
      providerName: typeof delivery?.provider_name === 'string' ? delivery.provider_name : null,
      providerReference: typeof delivery?.provider_reference === 'string' ? delivery.provider_reference : null,
      lastErrorCode: typeof delivery?.last_error_code === 'string' ? delivery.last_error_code : null,
      recipientName: typeof profile?.display_name === 'string' && profile.display_name.trim() ? profile.display_name.trim() : 'Driver',
      recipientEmailMasked: maskEmailAddress(typeof profile?.email === 'string' ? profile.email : null),
      vehicleRegistrationNumber: typeof vehicle?.registration_number === 'string' ? vehicle.registration_number : null,
      attemptedAt: typeof delivery?.attempted_at === 'string' ? delivery.attempted_at : null,
      deliveredAt: typeof delivery?.delivered_at === 'string' ? delivery.delivered_at : null,
      nextAttemptAt: typeof delivery?.next_attempt_at === 'string' ? delivery.next_attempt_at : null,
      createdAt: typeof row.created_at === 'string' ? row.created_at : null,
    }
  })
}

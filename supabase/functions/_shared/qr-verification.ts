export type NightPermitVerificationStatus = 'APPROVED' | 'NOT_APPROVED' | 'PENDING' | 'EXPIRED' | 'REVOKED'
export type OverallQrVerificationStatus = 'verified' | 'partially_verified' | 'not_verified'

const ISO_WITH_TZ_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,6})?)?(Z|[+-]\d{2}(?::?\d{2})?)$/i
const NAIVE_YMD_HMS_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,6})?)?)?$/
const DMY_HUMAN_RE =
  /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?$/i
const YMD_12H_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const check = new Date(Date.UTC(year, month - 1, day))
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
}

function buildIstIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms = 0,
): { ok: true; iso: string; ms: number } | { ok: false } {
  if (!isValidCalendarDate(year, month, day)) return { ok: false }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return { ok: false }
  const pad2 = (n: number) => String(n).padStart(2, '0')
  const pad3 = (n: number) => String(n).padStart(3, '0')
  const isoStr = `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}.${pad3(ms)}+05:30`
  const parsedMs = Date.parse(isoStr)
  if (!Number.isFinite(parsedMs)) return { ok: false }
  return { ok: true, iso: new Date(parsedMs).toISOString(), ms: parsedMs }
}

/**
 * Parses PostgreSQL DATE, TIMESTAMP, TIMESTAMPTZ, HTML datetime-local, ISO-8601,
 * or DD-MM-YYYY / DD/MM/YYYY inputs consistently in Asia/Kolkata (+05:30).
 * Never fabricates or substitutes missing/invalid dates with the current time.
 */
export function parsePermitTimestamp(
  raw: unknown,
  boundary: 'start' | 'end' = 'start',
): { ok: true; iso: string; ms: number } | { ok: false } {
  if (typeof raw !== 'string') return { ok: false }
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 64) return { ok: false }

  const tzMatch = ISO_WITH_TZ_RE.exec(trimmed)
  if (tzMatch) {
    const [, yStr, mStr, dStr, hhStr, mmStr, ssStr, fracStr, tzRaw] = tzMatch
    const y = Number(yStr)
    const m = Number(mStr)
    const d = Number(dStr)
    const hh = Number(hhStr)
    const mm = Number(mmStr)
    const ss = ssStr ? Number(ssStr) : 0
    if (!isValidCalendarDate(y, m, d) || hh > 23 || mm > 59 || ss > 59) return { ok: false }
    let tz = tzRaw.toUpperCase()
    if (/^[+-]\d{2}$/.test(tz)) tz = `${tz}:00`
    else if (/^[+-]\d{4}$/.test(tz)) tz = `${tz.slice(0, 3)}:${tz.slice(3)}`
    const secFrac = fracStr ? `.${fracStr.slice(1, 4).padEnd(3, '0')}` : ''
    const canonical = `${yStr}-${mStr}-${dStr}T${hhStr}:${mmStr}:${ssStr ?? '00'}${secFrac}${tz}`
    const ms = Date.parse(canonical)
    if (!Number.isFinite(ms)) return { ok: false }
    return { ok: true, iso: new Date(ms).toISOString(), ms }
  }

  const naiveYmd = NAIVE_YMD_HMS_RE.exec(trimmed)
  if (naiveYmd) {
    const [, yStr, mStr, dStr, hhStr, mmStr, ssStr, fracStr] = naiveYmd
    const dateOnly = hhStr === undefined
    const hour = dateOnly ? (boundary === 'end' ? 23 : 0) : Number(hhStr)
    const minute = dateOnly ? (boundary === 'end' ? 59 : 0) : Number(mmStr)
    const second = dateOnly ? (boundary === 'end' ? 59 : 0) : (ssStr ? Number(ssStr) : 0)
    const msPart = dateOnly ? (boundary === 'end' ? 999 : 0) : (fracStr ? Number(fracStr.slice(1, 4).padEnd(3, '0')) : 0)
    return buildIstIso(Number(yStr), Number(mStr), Number(dStr), hour, minute, second, msPart)
  }

  const ymd12 = YMD_12H_RE.exec(trimmed)
  if (ymd12) {
    const [, yStr, mStr, dStr, hhStr, mmStr, ssStr, ampm] = ymd12
    const rawHour = Number(hhStr)
    if (rawHour < 1 || rawHour > 12) return { ok: false }
    const hour = ampm.toUpperCase() === 'PM' ? (rawHour === 12 ? 12 : rawHour + 12) : (rawHour === 12 ? 0 : rawHour)
    return buildIstIso(Number(yStr), Number(mStr), Number(dStr), hour, Number(mmStr), ssStr ? Number(ssStr) : 0)
  }

  const dmy = DMY_HUMAN_RE.exec(trimmed)
  if (dmy) {
    const [, dStr, mStr, yStr, hhStr, mmStr, ssStr, ampm] = dmy
    const dateOnly = hhStr === undefined
    let hour = dateOnly ? (boundary === 'end' ? 23 : 0) : Number(hhStr)
    if (ampm) {
      if (hour < 1 || hour > 12) return { ok: false }
      hour = ampm.toUpperCase() === 'PM' ? (hour === 12 ? 12 : hour + 12) : (hour === 12 ? 0 : hour)
    }
    const minute = dateOnly ? (boundary === 'end' ? 59 : 0) : Number(mmStr)
    const second = dateOnly ? (boundary === 'end' ? 59 : 0) : (ssStr ? Number(ssStr) : 0)
    const msPart = dateOnly && boundary === 'end' ? 999 : 0
    return buildIstIso(Number(yStr), Number(mStr), Number(dStr), hour, minute, second, msPart)
  }

  return { ok: false }
}

export interface QrEvaluationInput {
  tokenPresent: boolean
  credential: {
    status: 'active' | 'revoked' | 'expired'
    expiresAt: string | null | undefined
  } | null
  passengerExpectedMatch?: boolean
  driver: {
    displayName: string
    verificationStatus: string
    accountStatus: string
  } | null
  vehicle: {
    registrationNumber: string
    vehicleType: string
    makeModel: string | null
    verificationStatus: string
    assigned: boolean
  } | null
  permit: {
    id: string
    status: string
    validFrom: string | null | undefined
    validUntil: string | null | undefined
  } | null
  documents?: {
    driverApproved: number
    driverPending: number
    driverExpired: number
    driverRejected: number
    vehicleApproved: number
    vehiclePending: number
    vehicleExpired: number
    vehicleRejected: number
  }
  nowIso?: string
}

export interface QrNormalizedResult {
  result: 'valid' | 'missing' | 'expired' | 'revoked' | 'rejected' | 'mismatch' | 'invalid'
  qrValid: boolean
  overallStatus: OverallQrVerificationStatus
  nightPermitStatus: NightPermitVerificationStatus
  nightPermitReason: string
  statusReason: string
  checkedAt: string
  timezone: 'Asia/Kolkata'
  driver: {
    displayName: string
    verificationStatus: string
    accountStatus: string
    accountActive: boolean
    verified: boolean
  } | null
  vehicle: {
    registrationNumber: string | null
    vehicleType: string | null
    makeModel: string | null
    verificationStatus: string | null
    assigned: boolean
    verified: boolean
    documentValidity: string
  } | null
  nightPermit: {
    status: NightPermitVerificationStatus
    rawStatus: string | null
    referenceNumber: string | null
    validFrom: string | null
    validUntil: string | null
    reason: string
  }
}

export function evaluateQrVerificationSnapshot(input: QrEvaluationInput): QrNormalizedResult {
  const checkedAt = input.nowIso ?? new Date().toISOString()
  const parsedNow = parsePermitTimestamp(checkedAt)
  const nowMs = parsedNow.ok ? parsedNow.ms : Date.now()

  if (!input.tokenPresent) {
    return {
      result: 'missing',
      qrValid: false,
      overallStatus: 'not_verified',
      nightPermitStatus: 'NOT_APPROVED',
      nightPermitReason: 'No QR credential token was supplied.',
      statusReason: 'No QR credential token was supplied.',
      checkedAt,
      timezone: 'Asia/Kolkata',
      driver: null,
      vehicle: null,
      nightPermit: {
        status: 'NOT_APPROVED',
        rawStatus: null,
        referenceNumber: null,
        validFrom: null,
        validUntil: null,
        reason: 'No QR credential token was supplied.',
      },
    }
  }

  if (!input.credential) {
    return {
      result: 'invalid',
      qrValid: false,
      overallStatus: 'not_verified',
      nightPermitStatus: 'NOT_APPROVED',
      nightPermitReason: 'No matching night permit was verified for this QR.',
      statusReason: 'QR credential was not recognized or does not match an active issued token.',
      checkedAt,
      timezone: 'Asia/Kolkata',
      driver: null,
      vehicle: null,
      nightPermit: {
        status: 'NOT_APPROVED',
        rawStatus: null,
        referenceNumber: null,
        validFrom: null,
        validUntil: null,
        reason: 'No matching night permit was verified for this QR.',
      },
    }
  }

  if (input.passengerExpectedMatch === false) {
    return {
      result: 'mismatch',
      qrValid: false,
      overallStatus: 'not_verified',
      nightPermitStatus: 'NOT_APPROVED',
      nightPermitReason: 'This QR belongs to a different driver or vehicle than your assigned ride.',
      statusReason: 'Mismatch: scanned QR credential does not match your assigned driver and vehicle.',
      checkedAt,
      timezone: 'Asia/Kolkata',
      driver: null,
      vehicle: null,
      nightPermit: {
        status: 'NOT_APPROVED',
        rawStatus: null,
        referenceNumber: null,
        validFrom: null,
        validUntil: null,
        reason: 'This QR belongs to a different driver or vehicle than your assigned ride.',
      },
    }
  }

  const parsedCredExpires = parsePermitTimestamp(input.credential.expiresAt, 'end')
  const credExpiresMs = parsedCredExpires.ok ? parsedCredExpires.ms : Number.NaN
  const qrActive = input.credential.status === 'active' && Number.isFinite(credExpiresMs) && credExpiresMs > nowMs

  const docs = input.documents ?? {
    driverApproved: 1,
    driverPending: 0,
    driverExpired: 0,
    driverRejected: 0,
    vehicleApproved: 1,
    vehiclePending: 0,
    vehicleExpired: 0,
    vehicleRejected: 0,
  }
  const docsHealthy = docs.driverExpired === 0 && docs.driverRejected === 0 && docs.vehicleExpired === 0 && docs.vehicleRejected === 0
  const documentValidity = !docsHealthy
    ? 'expired_or_rejected'
    : (docs.driverApproved === 0 && docs.driverPending === 0) || (docs.vehicleApproved === 0 && docs.vehiclePending === 0)
      ? 'missing'
      : docs.driverPending > 0 || docs.vehiclePending > 0 || docs.driverApproved === 0 || docs.vehicleApproved === 0
        ? 'pending'
        : 'valid'

  const driverVerified = Boolean(input.driver && input.driver.verificationStatus === 'active' && input.driver.accountStatus === 'active')
  const vehicleVerified = Boolean(input.vehicle && input.vehicle.verificationStatus === 'active' && input.vehicle.assigned)

  let nightPermitStatus: NightPermitVerificationStatus = 'NOT_APPROVED'
  let nightPermitReason = 'No matching night permit record exists.'
  const permitRef = input.permit ? `NP-${input.permit.id.slice(0, 8).toUpperCase()}` : null
  const parsedFrom = input.permit ? parsePermitTimestamp(input.permit.validFrom, 'start') : { ok: false as const }
  const parsedUntil = input.permit ? parsePermitTimestamp(input.permit.validUntil, 'end') : { ok: false as const }

  if (input.permit) {
    if (input.permit.status === 'revoked') {
      nightPermitStatus = 'REVOKED'
      nightPermitReason = 'Night permit was revoked by traffic police.'
    } else if (input.permit.status === 'pending') {
      nightPermitStatus = 'PENDING'
      nightPermitReason = 'Night permit application is pending traffic police review.'
    } else if (input.permit.status === 'rejected') {
      nightPermitStatus = 'NOT_APPROVED'
      nightPermitReason = 'Night permit application was rejected by traffic police.'
    } else if (input.permit.status === 'expired') {
      nightPermitStatus = 'EXPIRED'
      nightPermitReason = 'Night permit validity period has expired (Asia/Kolkata).'
    } else if (!parsedFrom.ok || !parsedUntil.ok || parsedUntil.ms <= parsedFrom.ms) {
      nightPermitStatus = 'NOT_APPROVED'
      nightPermitReason = 'Night permit validity dates are missing or invalid.'
    } else if (parsedUntil.ms <= nowMs) {
      nightPermitStatus = 'EXPIRED'
      nightPermitReason = 'Night permit validity period has expired (Asia/Kolkata).'
    } else if (input.permit.status === 'approved' && parsedFrom.ms > nowMs) {
      nightPermitStatus = 'NOT_APPROVED'
      nightPermitReason = 'Night permit is approved for a future schedule and is not yet active (Asia/Kolkata).'
    } else if (input.permit.status === 'approved') {
      nightPermitStatus = 'APPROVED'
      nightPermitReason = 'Night permit is approved and currently valid in Asia/Kolkata.'
    }
  }

  let result: QrNormalizedResult['result'] = 'invalid'
  let statusReason = 'QR verification failed.'
  let overallStatus: OverallQrVerificationStatus = 'not_verified'

  if (input.credential.status === 'revoked') {
    result = 'revoked'
    statusReason = 'This QR credential was revoked or replaced by a newly regenerated QR.'
    if (nightPermitStatus === 'APPROVED') {
      nightPermitStatus = 'REVOKED'
      nightPermitReason = 'The presented QR credential was revoked or regenerated; scan the driver\'s latest QR.'
    }
  } else if (input.credential.status === 'expired' || !Number.isFinite(credExpiresMs) || credExpiresMs <= nowMs) {
    result = 'expired'
    statusReason = Number.isFinite(credExpiresMs)
      ? 'This QR credential has expired.'
      : 'QR credential expiry timestamp is missing or invalid.'
    if (nightPermitStatus === 'APPROVED') {
      nightPermitStatus = 'EXPIRED'
      nightPermitReason = 'The presented QR credential has expired.'
    }
  } else if (nightPermitStatus === 'REVOKED') {
    result = 'revoked'
  } else if (input.permit?.status === 'rejected') {
    result = 'rejected'
  } else if (nightPermitStatus === 'EXPIRED') {
    result = 'expired'
  } else if (nightPermitStatus === 'APPROVED' && driverVerified && vehicleVerified && docsHealthy) {
    result = 'valid'
  }

  if (!qrActive || !driverVerified || !vehicleVerified || !docsHealthy) {
    overallStatus = 'not_verified'
    if (qrActive) {
      statusReason = !driverVerified
        ? 'Driver verification is inactive or not approved.'
        : !vehicleVerified
          ? 'Vehicle verification or active driver-vehicle assignment failed.'
          : 'One or more mandatory driver or vehicle documents are expired or rejected.'
    }
  } else if (nightPermitStatus === 'APPROVED') {
    overallStatus = 'verified'
    statusReason = 'Driver, vehicle, documents, and night permit are currently verified.'
  } else {
    overallStatus = 'partially_verified'
    statusReason = `Driver and vehicle are verified, but the night permit is ${nightPermitStatus.replace('_', ' ')}.`
  }

  return {
    result,
    qrValid: qrActive && result === 'valid',
    overallStatus,
    nightPermitStatus,
    nightPermitReason,
    statusReason,
    checkedAt,
    timezone: 'Asia/Kolkata',
    driver: input.driver
      ? {
          displayName: input.driver.displayName,
          verificationStatus: input.driver.verificationStatus,
          accountStatus: input.driver.accountStatus,
          accountActive: input.driver.accountStatus === 'active',
          verified: driverVerified,
        }
      : null,
    vehicle: input.vehicle
      ? {
          registrationNumber: input.vehicle.registrationNumber,
          vehicleType: input.vehicle.vehicleType,
          makeModel: input.vehicle.makeModel,
          verificationStatus: input.vehicle.verificationStatus,
          assigned: input.vehicle.assigned,
          verified: vehicleVerified,
          documentValidity,
        }
      : null,
    nightPermit: {
      status: nightPermitStatus,
      rawStatus: input.permit?.status ?? null,
      referenceNumber: permitRef,
      validFrom: parsedFrom.ok ? parsedFrom.iso : null,
      validUntil: parsedUntil.ok ? parsedUntil.iso : null,
      reason: nightPermitReason,
    },
  }
}

export function normalizeRpcQrPayload(raw: unknown): Record<string, unknown> {
  const details = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    ...details,
    result: typeof details.result === 'string' ? details.result : 'invalid',
    qrValid: details.qrValid === true,
    overallStatus: typeof details.overallStatus === 'string' ? details.overallStatus : 'not_verified',
    nightPermitStatus: typeof details.nightPermitStatus === 'string' ? details.nightPermitStatus : 'NOT_APPROVED',
    timezone: typeof details.timezone === 'string' ? details.timezone : 'Asia/Kolkata',
  }
}

export type EntityVerificationStatus = 'APPROVED' | 'PENDING' | 'REJECTED' | 'EXPIRED' | 'UNAVAILABLE'
export type PassengerNightPermitStatus = 'APPROVED' | 'PENDING' | 'EXPIRED' | 'REVOKED' | 'NOT_REQUIRED' | 'UNAVAILABLE'

export function isIstNightWindow(isoTimestamp: string): boolean {
  const ms = Date.parse(isoTimestamp)
  if (!Number.isFinite(ms)) return false
  const hourStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    hour12: false,
  }).format(new Date(ms))
  const hour = Number(hourStr) % 24
  return hour >= 22 || hour < 6
}

export interface PassengerVerificationInput {
  driver: {
    id: string
    status: string | null
    accountStatus: string | null
    docs: Array<{ status: string | null; expires_on?: string | null }>
    lookupOk: boolean
  } | null
  vehicle: {
    registrationNumber: string
    vehicleType: string
    makeModel: string | null
    status: string | null
    assignmentActive: boolean
    docs: Array<{ status: string | null; expires_on?: string | null }>
    lookupOk: boolean
  } | null
  permit: {
    id: string
    status: string | null
    validFrom: string | null | undefined
    validUntil: string | null | undefined
  } | null
  permitLookupOk: boolean
  rideStartedAt?: string | null
  nowIso?: string
}

export interface PassengerVerificationResult {
  driverStatus: EntityVerificationStatus
  driverRegistrationReference: string | null
  vehicleStatus: EntityVerificationStatus
  nightPermit: {
    status: PassengerNightPermitStatus
    validFrom: string | null
    validUntil: string | null
    required: boolean
    missing: boolean
    referenceNumber: string | null
    reason: string
  }
  confirmationBlocked: boolean
  blockReason: string | null
  unavailable: boolean
  timezone: 'Asia/Kolkata'
  evaluatedAt: string
}

function evaluateDocsStatus(
  docs: Array<{ status: string | null; expires_on?: string | null }>,
  nowMs: number,
): 'ok' | 'expired' | 'rejected' {
  for (const doc of docs) {
    if (doc.status === 'rejected') return 'rejected'
    if (doc.status === 'expired') return 'expired'
    if (doc.expires_on) {
      const parsed = parsePermitTimestamp(doc.expires_on, 'end')
      if (parsed.ok && parsed.ms <= nowMs) return 'expired'
    }
  }
  return 'ok'
}

export function evaluatePassengerRideVerification(input: PassengerVerificationInput): PassengerVerificationResult {
  const nowIso = input.nowIso ?? new Date().toISOString()
  const parsedNow = parsePermitTimestamp(nowIso)
  const nowMs = parsedNow.ok ? parsedNow.ms : Date.now()
  const referenceIso = input.rideStartedAt || nowIso
  const parsedRef = parsePermitTimestamp(referenceIso)
  const refMs = parsedRef.ok ? parsedRef.ms : nowMs
  const nightWindowRequired = isIstNightWindow(parsedRef.ok ? parsedRef.iso : nowIso)

  let driverStatus: EntityVerificationStatus = 'UNAVAILABLE'
  let driverRegistrationReference: string | null = null
  if (input.driver && input.driver.lookupOk) {
    driverRegistrationReference = `PS5-DRV-${input.driver.id.slice(0, 8).toUpperCase()}`
    const docHealth = evaluateDocsStatus(input.driver.docs, nowMs)
    if (
      input.driver.status === 'rejected'
      || input.driver.status === 'suspended'
      || input.driver.status === 'inactive'
      || input.driver.accountStatus !== 'active'
      || docHealth === 'rejected'
    ) {
      driverStatus = 'REJECTED'
    } else if (docHealth === 'expired') {
      driverStatus = 'EXPIRED'
    } else if (input.driver.status === 'active') {
      driverStatus = 'APPROVED'
    } else {
      driverStatus = 'PENDING'
    }
  }

  let vehicleStatus: EntityVerificationStatus = 'UNAVAILABLE'
  if (input.vehicle && input.vehicle.lookupOk) {
    const docHealth = evaluateDocsStatus(input.vehicle.docs, nowMs)
    if (
      input.vehicle.status === 'rejected'
      || input.vehicle.status === 'suspended'
      || input.vehicle.status === 'retired'
      || !input.vehicle.assignmentActive
      || docHealth === 'rejected'
    ) {
      vehicleStatus = 'REJECTED'
    } else if (docHealth === 'expired') {
      vehicleStatus = 'EXPIRED'
    } else if (input.vehicle.status === 'active') {
      vehicleStatus = 'APPROVED'
    } else {
      vehicleStatus = 'PENDING'
    }
  }

  let permitStatus: PassengerNightPermitStatus = 'UNAVAILABLE'
  let permitReason = 'Verification information unavailable — night permit status could not be loaded.'
  let validFrom: string | null = null
  let validUntil: string | null = null
  let missing = false
  const referenceNumber = input.permit ? `NP-${input.permit.id.slice(0, 8).toUpperCase()}` : null

  if (input.permitLookupOk) {
    if (input.permit) {
      const parsedFrom = parsePermitTimestamp(input.permit.validFrom, 'start')
      const parsedUntil = parsePermitTimestamp(input.permit.validUntil, 'end')
      validFrom = parsedFrom.ok ? parsedFrom.iso : null
      validUntil = parsedUntil.ok ? parsedUntil.iso : null

      if (input.permit.status === 'revoked') {
        permitStatus = 'REVOKED'
        permitReason = nightWindowRequired
          ? 'Night permit was revoked by traffic police and cannot be used for night rides (10:00 PM – 6:00 AM IST).'
          : 'Night permit was revoked by traffic police (not required for daytime 6:00 AM – 10:00 PM IST rides).'
      } else if (input.permit.status === 'pending') {
        permitStatus = 'PENDING'
        permitReason = nightWindowRequired
          ? 'Night permit is pending traffic police review and cannot be approved yet (10:00 PM – 6:00 AM IST).'
          : 'Night permit application is pending review (not required for daytime 6:00 AM – 10:00 PM IST rides).'
      } else if (input.permit.status === 'expired' || (parsedUntil.ok && parsedUntil.ms <= refMs)) {
        permitStatus = 'EXPIRED'
        permitReason = nightWindowRequired
          ? 'Night permit has expired in Asia/Kolkata and cannot be used between 10:00 PM and 6:00 AM IST.'
          : 'Previous night permit has expired (not required for daytime 6:00 AM – 10:00 PM IST rides).'
      } else if (input.permit.status === 'rejected' || !parsedFrom.ok || !parsedUntil.ok || parsedUntil.ms <= parsedFrom.ms) {
        if (nightWindowRequired) {
          permitStatus = 'EXPIRED'
          missing = true
          permitReason = input.permit.status === 'rejected'
            ? 'Night permit application was rejected by traffic police for 10:00 PM – 6:00 AM IST operation.'
            : 'Night permit validity dates are missing or invalid for 10:00 PM – 6:00 AM IST operation.'
        } else {
          permitStatus = 'NOT_REQUIRED'
          permitReason = 'Daytime hours (6:00 AM – 10:00 PM IST): night permit is not required.'
        }
      } else if (input.permit.status === 'approved' && parsedFrom.ms > refMs) {
        if (nightWindowRequired) {
          permitStatus = 'PENDING'
          permitReason = 'Night permit validity window has not started yet in Asia/Kolkata.'
        } else {
          permitStatus = 'NOT_REQUIRED'
          permitReason = 'Night permit starts later tonight; daytime rides (6:00 AM – 10:00 PM IST) do not require an active night permit.'
        }
      } else if (input.permit.status === 'approved') {
        permitStatus = 'APPROVED'
        permitReason = 'Approved night permit is active and valid in Asia/Kolkata.'
      }
    } else if (nightWindowRequired) {
      permitStatus = 'EXPIRED'
      missing = true
      permitReason = 'Night permit missing — an approved night permit is mandatory between 10:00 PM and 6:00 AM IST.'
    } else {
      permitStatus = 'NOT_REQUIRED'
      permitReason = 'Daytime hours (6:00 AM – 10:00 PM IST): night permit is not required at this start time.'
    }
  }

  const unavailable = driverStatus === 'UNAVAILABLE' || vehicleStatus === 'UNAVAILABLE' || permitStatus === 'UNAVAILABLE'
  let confirmationBlocked = false
  let blockReason: string | null = null

  if (unavailable) {
    confirmationBlocked = true
    blockReason = 'Verification information unavailable — confirmation is blocked until driver, vehicle, and permit statuses load from the trusted backend.'
  } else if (driverStatus !== 'APPROVED') {
    confirmationBlocked = true
    blockReason = `Driver verification status is ${driverStatus} — confirmation is blocked.`
  } else if (vehicleStatus !== 'APPROVED') {
    confirmationBlocked = true
    blockReason = `Vehicle verification status is ${vehicleStatus} — confirmation is blocked.`
  } else if (nightWindowRequired && permitStatus !== 'APPROVED') {
    confirmationBlocked = true
    blockReason = `Night permit status is ${permitStatus} during night hours (10:00 PM – 6:00 AM IST) — confirmation is blocked.`
  }

  return {
    driverStatus,
    driverRegistrationReference,
    vehicleStatus,
    nightPermit: {
      status: permitStatus,
      validFrom,
      validUntil,
      required: nightWindowRequired,
      missing,
      referenceNumber,
      reason: permitReason,
    },
    confirmationBlocked,
    blockReason,
    unavailable,
    timezone: 'Asia/Kolkata',
    evaluatedAt: parsedRef.ok ? parsedRef.iso : nowIso,
  }
}

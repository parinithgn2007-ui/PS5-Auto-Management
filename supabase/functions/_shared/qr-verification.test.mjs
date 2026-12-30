import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'

const qrModPath = path.join(import.meta.dirname, 'qr-verification.ts')

async function loadQrModule() {
  const js = stripTypeScriptTypes(fs.readFileSync(qrModPath, 'utf8'), { mode: 'strip', sourceUrl: 'qr-verification.ts' })
  return await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
}

const NOW_ISO = '2026-12-30T23:30:00+05:30'
const FUTURE_ISO = '2026-12-31T06:00:00+05:30'
const PAST_ISO = '2026-12-30T21:00:00+05:30'
const VALID_START_ISO = '2026-12-30T22:00:00+05:30'

function baseValidSnapshot(overrides = {}) {
  return {
    tokenPresent: true,
    credential: { status: 'active', expiresAt: FUTURE_ISO },
    driver: { displayName: 'Ramesh Gowda', verificationStatus: 'active', accountStatus: 'active' },
    vehicle: { registrationNumber: 'KA14AB1234', vehicleType: 'auto_rickshaw', makeModel: 'Bajaj RE', verificationStatus: 'active', assigned: true },
    permit: { id: '12345678-1111-4111-8111-111111111111', status: 'approved', validFrom: VALID_START_ISO, validUntil: FUTURE_ISO },
    nowIso: NOW_ISO,
    ...overrides,
  }
}

test('QR verification evaluates approved, pending, missing, expired, revoked, invalid, regenerated, and mismatch states', async () => {
  const { evaluateQrVerificationSnapshot } = await loadQrModule()

  // 1. Approved & verified end-to-end
  const approved = evaluateQrVerificationSnapshot(baseValidSnapshot())
  assert.equal(approved.qrValid, true)
  assert.equal(approved.overallStatus, 'verified')
  assert.equal(approved.nightPermitStatus, 'APPROVED')
  assert.equal(approved.nightPermit.referenceNumber, 'NP-12345678')
  assert.equal(approved.driver.displayName, 'Ramesh Gowda')
  assert.equal(approved.driver.accountActive, true)
  assert.equal(approved.vehicle.registrationNumber, 'KA14AB1234')

  // 2. Pending permit -> NEVER APPROVED, overallStatus is partially_verified
  const pending = evaluateQrVerificationSnapshot(baseValidSnapshot({
    permit: { id: '12345678-1111-4111-8111-111111111111', status: 'pending', validFrom: VALID_START_ISO, validUntil: FUTURE_ISO },
  }))
  assert.equal(pending.nightPermitStatus, 'PENDING')
  assert.equal(pending.overallStatus, 'partially_verified')
  assert.equal(pending.qrValid, false)

  // 3. Missing permit -> NOT_APPROVED
  const missingPermit = evaluateQrVerificationSnapshot(baseValidSnapshot({ permit: null }))
  assert.equal(missingPermit.nightPermitStatus, 'NOT_APPROVED')
  assert.equal(missingPermit.overallStatus, 'partially_verified')

  // 4. Expired permit (by Asia/Kolkata validUntil <= now even if DB row still says approved)
  const expiredPermit = evaluateQrVerificationSnapshot(baseValidSnapshot({
    permit: { id: '12345678-1111-4111-8111-111111111111', status: 'approved', validFrom: '2026-12-29T22:00:00+05:30', validUntil: PAST_ISO },
  }))
  assert.equal(expiredPermit.nightPermitStatus, 'EXPIRED')
  assert.equal(expiredPermit.overallStatus, 'partially_verified')
  assert.equal(expiredPermit.qrValid, false)

  // 5. Revoked permit (status changed after QR generation without regenerating QR)
  const revokedPermit = evaluateQrVerificationSnapshot(baseValidSnapshot({
    permit: { id: '12345678-1111-4111-8111-111111111111', status: 'revoked', validFrom: VALID_START_ISO, validUntil: FUTURE_ISO },
  }))
  assert.equal(revokedPermit.nightPermitStatus, 'REVOKED')
  assert.equal(revokedPermit.overallStatus, 'partially_verified')
  assert.equal(revokedPermit.qrValid, false)

  // 6. Rejected permit -> NOT_APPROVED
  const rejectedPermit = evaluateQrVerificationSnapshot(baseValidSnapshot({
    permit: { id: '12345678-1111-4111-8111-111111111111', status: 'rejected', validFrom: VALID_START_ISO, validUntil: FUTURE_ISO },
  }))
  assert.equal(rejectedPermit.nightPermitStatus, 'NOT_APPROVED')
  assert.equal(rejectedPermit.overallStatus, 'partially_verified')

  // 7. Invalid QR credential -> no driver/vehicle info returned
  const invalidQr = evaluateQrVerificationSnapshot(baseValidSnapshot({ credential: null }))
  assert.equal(invalidQr.result, 'invalid')
  assert.equal(invalidQr.qrValid, false)
  assert.equal(invalidQr.overallStatus, 'not_verified')
  assert.equal(invalidQr.nightPermitStatus, 'NOT_APPROVED')
  assert.equal(invalidQr.driver, null)
  assert.equal(invalidQr.vehicle, null)

  // 8. Regenerated / revoked QR credential -> rejected
  const regeneratedQr = evaluateQrVerificationSnapshot(baseValidSnapshot({
    credential: { status: 'revoked', expiresAt: FUTURE_ISO },
  }))
  assert.equal(regeneratedQr.result, 'revoked')
  assert.equal(regeneratedQr.qrValid, false)
  assert.equal(regeneratedQr.overallStatus, 'not_verified')
  assert.equal(regeneratedQr.nightPermitStatus, 'REVOKED')

  // 9. Expired QR credential -> rejected
  const expiredQr = evaluateQrVerificationSnapshot(baseValidSnapshot({
    credential: { status: 'active', expiresAt: PAST_ISO },
  }))
  assert.equal(expiredQr.result, 'expired')
  assert.equal(expiredQr.qrValid, false)
  assert.equal(expiredQr.overallStatus, 'not_verified')
  assert.equal(expiredQr.nightPermitStatus, 'EXPIRED')

  // 10. Driver not verified -> overall NEVER VERIFIED (not_verified)
  const unverifiedDriver = evaluateQrVerificationSnapshot(baseValidSnapshot({
    driver: { displayName: 'Ramesh Gowda', verificationStatus: 'suspended', accountStatus: 'active' },
  }))
  assert.equal(unverifiedDriver.overallStatus, 'not_verified')
  assert.equal(unverifiedDriver.qrValid, false)

  // 11. Vehicle not verified or unassigned -> overall NEVER VERIFIED (not_verified)
  const unverifiedVehicle = evaluateQrVerificationSnapshot(baseValidSnapshot({
    vehicle: { registrationNumber: 'KA14AB1234', vehicleType: 'auto_rickshaw', makeModel: null, verificationStatus: 'pending', assigned: true },
  }))
  assert.equal(unverifiedVehicle.overallStatus, 'not_verified')
  const unassignedVehicle = evaluateQrVerificationSnapshot(baseValidSnapshot({
    vehicle: { registrationNumber: 'KA14AB1234', vehicleType: 'auto_rickshaw', makeModel: null, verificationStatus: 'active', assigned: false },
  }))
  assert.equal(unassignedVehicle.overallStatus, 'not_verified')

  // 12. Passenger QR mismatch -> rejected cleanly with zero unrelated driver leakage
  const mismatch = evaluateQrVerificationSnapshot(baseValidSnapshot({ passengerExpectedMatch: false }))
  assert.equal(mismatch.result, 'mismatch')
  assert.equal(mismatch.qrValid, false)
  assert.equal(mismatch.overallStatus, 'not_verified')
  assert.equal(mismatch.driver, null)
  assert.equal(mismatch.vehicle, null)
})

test('parsePermitTimestamp & QR evaluation handle PostgreSQL DATE/TIMESTAMP/TIMESTAMPTZ, IST boundaries, nulls, and malformed dates safely', async () => {
  const { parsePermitTimestamp, evaluateQrVerificationSnapshot } = await loadQrModule()

  // PostgreSQL TIMESTAMPTZ (+00, +0530), naive TIMESTAMP (defaults to Asia/Kolkata +05:30), datetime-local, DATE, DD-MM-YYYY
  assert.equal(parsePermitTimestamp('2026-12-30 16:30:00+00').iso, '2026-12-30T16:30:00.000Z')
  assert.equal(parsePermitTimestamp('2026-12-30 22:00:00+0530').iso, '2026-12-30T16:30:00.000Z')
  assert.equal(parsePermitTimestamp('2026-12-30 22:00:00').iso, '2026-12-30T16:30:00.000Z')
  assert.equal(parsePermitTimestamp('2026-12-30T22:00').iso, '2026-12-30T16:30:00.000Z')
  assert.equal(parsePermitTimestamp('2026-12-30', 'start').iso, '2026-12-29T18:30:00.000Z')
  assert.equal(parsePermitTimestamp('2026-12-30', 'end').iso, '2026-12-30T18:29:59.999Z')
  assert.equal(parsePermitTimestamp('30-12-2026 22:00').iso, '2026-12-30T16:30:00.000Z')
  assert.equal(parsePermitTimestamp('30/12/2026 10:00 PM').iso, '2026-12-30T16:30:00.000Z')

  // Null, empty, malformed, and impossible calendar dates must fail safely without substituting Date.now()
  for (const bad of [null, undefined, '', '   ', 'not-a-date', '2026-02-30T22:00:00+05:30', '2026-13-01 10:00', '31/04/2026 10:00 AM']) {
    assert.equal(parsePermitTimestamp(bad).ok, false, `Expected parse failure for ${String(bad)}`)
  }

  // Missing or malformed validity dates on an approved permit must NEVER show APPROVED or EXPIRED
  const nullDates = evaluateQrVerificationSnapshot(baseValidSnapshot({
    permit: { id: '12345678-1111-4111-8111-111111111111', status: 'approved', validFrom: null, validUntil: null },
  }))
  assert.equal(nullDates.nightPermitStatus, 'NOT_APPROVED')
  assert.equal(nullDates.overallStatus, 'partially_verified')
  assert.equal(nullDates.qrValid, false)

  const malformedDates = evaluateQrVerificationSnapshot(baseValidSnapshot({
    permit: { id: '12345678-1111-4111-8111-111111111111', status: 'approved', validFrom: '2026-02-30', validUntil: 'bad-ts' },
  }))
  assert.equal(malformedDates.nightPermitStatus, 'NOT_APPROVED')
  assert.equal(malformedDates.nightPermit.validFrom, null)
  assert.equal(malformedDates.nightPermit.validUntil, null)

  // Inverted validUntil <= validFrom
  const invertedDates = evaluateQrVerificationSnapshot(baseValidSnapshot({
    permit: { id: '12345678-1111-4111-8111-111111111111', status: 'approved', validFrom: FUTURE_ISO, validUntil: VALID_START_ISO },
  }))
  assert.equal(invertedDates.nightPermitStatus, 'NOT_APPROVED')

  // Asia/Kolkata boundary precision (Postgres TIMESTAMP naive values interpreted as IST)
  const beforeStart = evaluateQrVerificationSnapshot(baseValidSnapshot({
    permit: { id: '12345678-1111-4111-8111-111111111111', status: 'approved', validFrom: '2026-12-30 22:00:00', validUntil: '2026-12-31 06:00:00' },
    nowIso: '2026-12-30T21:59:59+05:30',
  }))
  assert.equal(beforeStart.nightPermitStatus, 'NOT_APPROVED')

  const atExactStart = evaluateQrVerificationSnapshot(baseValidSnapshot({
    permit: { id: '12345678-1111-4111-8111-111111111111', status: 'approved', validFrom: '2026-12-30 22:00:00', validUntil: '2026-12-31 06:00:00' },
    nowIso: '2026-12-30T22:00:00+05:30',
  }))
  assert.equal(atExactStart.nightPermitStatus, 'APPROVED')
  assert.equal(atExactStart.overallStatus, 'verified')

  const atExactEnd = evaluateQrVerificationSnapshot(baseValidSnapshot({
    permit: { id: '12345678-1111-4111-8111-111111111111', status: 'approved', validFrom: '2026-12-30 22:00:00', validUntil: '2026-12-31 06:00:00' },
    nowIso: '2026-12-31T06:00:00+05:30',
  }))
  assert.equal(atExactEnd.nightPermitStatus, 'EXPIRED')
})

test('evaluatePassengerRideVerification evaluates approved, pending, expired, revoked, daytime not-required, and unavailable statuses in Asia/Kolkata', async () => {
  const { evaluatePassengerRideVerification, isIstNightWindow } = await loadQrModule()

  assert.equal(isIstNightWindow('2026-12-30T22:00:00+05:30'), true)
  assert.equal(isIstNightWindow('2026-12-31T05:59:59+05:30'), true)
  assert.equal(isIstNightWindow('2026-12-31T06:00:00+05:30'), false)
  assert.equal(isIstNightWindow('2026-12-30T21:59:59+05:30'), false)

  const baseDriver = { id: 'aaaaaaaa-1111-4111-8111-111111111111', status: 'active', accountStatus: 'active', docs: [{ status: 'approved', expires_on: '2028-01-01' }], lookupOk: true }
  const baseVehicle = { registrationNumber: 'KA14AB1234', vehicleType: 'auto_rickshaw', makeModel: 'Bajaj RE', status: 'active', assignmentActive: true, docs: [{ status: 'approved', expires_on: '2028-01-01' }], lookupOk: true }
  const validPermit = { id: 'bbbbbbbb-2222-4222-8222-222222222222', status: 'approved', validFrom: '2026-12-30T22:00:00+05:30', validUntil: '2026-12-31T06:00:00+05:30' }

  // 1. Night ride with approved active permit -> APPROVED & confirmation allowed
  const nightApproved = evaluatePassengerRideVerification({
    driver: baseDriver, vehicle: baseVehicle, permit: validPermit, permitLookupOk: true, nowIso: '2026-12-30T23:30:00+05:30',
  })
  assert.equal(nightApproved.driverStatus, 'APPROVED')
  assert.equal(nightApproved.driverRegistrationReference, 'PS5-DRV-AAAAAAAA')
  assert.equal(nightApproved.vehicleStatus, 'APPROVED')
  assert.equal(nightApproved.nightPermit.status, 'APPROVED')
  assert.equal(nightApproved.nightPermit.required, true)
  assert.equal(nightApproved.confirmationBlocked, false)

  // 2. Night ride with pending permit -> PENDING & confirmation BLOCKED
  const nightPending = evaluatePassengerRideVerification({
    driver: baseDriver, vehicle: baseVehicle, permit: { ...validPermit, status: 'pending' }, permitLookupOk: true, nowIso: '2026-12-30T23:30:00+05:30',
  })
  assert.equal(nightPending.nightPermit.status, 'PENDING')
  assert.equal(nightPending.confirmationBlocked, true)

  // 3. Night ride with expired or missing permit -> EXPIRED & confirmation BLOCKED
  const nightExpired = evaluatePassengerRideVerification({
    driver: baseDriver, vehicle: baseVehicle, permit: { ...validPermit, validUntil: '2026-12-30T22:30:00+05:30' }, permitLookupOk: true, nowIso: '2026-12-30T23:30:00+05:30',
  })
  assert.equal(nightExpired.nightPermit.status, 'EXPIRED')
  assert.equal(nightExpired.confirmationBlocked, true)

  const nightMissing = evaluatePassengerRideVerification({
    driver: baseDriver, vehicle: baseVehicle, permit: null, permitLookupOk: true, nowIso: '2026-12-30T23:30:00+05:30',
  })
  assert.equal(nightMissing.nightPermit.status, 'EXPIRED')
  assert.equal(nightMissing.nightPermit.missing, true)
  assert.equal(nightMissing.confirmationBlocked, true)

  // 4. Daytime ride without permit -> NOT_REQUIRED & allowed; with revoked/unverified driver -> blocked
  const dayNoPermit = evaluatePassengerRideVerification({
    driver: baseDriver, vehicle: baseVehicle, permit: null, permitLookupOk: true, nowIso: '2026-12-30T14:00:00+05:30',
  })
  assert.equal(dayNoPermit.nightPermit.status, 'NOT_REQUIRED')
  assert.equal(dayNoPermit.nightPermit.required, false)
  assert.equal(dayNoPermit.confirmationBlocked, false)

  // 5. Lookup failure / unavailable permit -> UNAVAILABLE & confirmation BLOCKED
  const unavailable = evaluatePassengerRideVerification({
    driver: baseDriver, vehicle: baseVehicle, permit: null, permitLookupOk: false, nowIso: '2026-12-30T14:00:00+05:30',
  })
  assert.equal(unavailable.nightPermit.status, 'UNAVAILABLE')
  assert.equal(unavailable.unavailable, true)
  assert.equal(unavailable.confirmationBlocked, true)

  // 6. Expired driver document or pending vehicle blocks confirmation
  const expiredDoc = evaluatePassengerRideVerification({
    driver: { ...baseDriver, docs: [{ status: 'approved', expires_on: '2026-12-01' }] },
    vehicle: baseVehicle,
    permit: validPermit,
    permitLookupOk: true,
    nowIso: '2026-12-30T14:00:00+05:30',
  })
  assert.equal(expiredDoc.driverStatus, 'EXPIRED')
  assert.equal(expiredDoc.confirmationBlocked, true)
})

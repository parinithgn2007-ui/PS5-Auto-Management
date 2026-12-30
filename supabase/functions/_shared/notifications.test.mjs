import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'

const sharedDir = import.meta.dirname

async function loadModules() {
  const emailRaw = fs.readFileSync(path.join(sharedDir, 'email.ts'), 'utf8')
    .replace("import nodemailer from 'npm:nodemailer@6.9.16'", 'const nodemailer = { createTransport() { throw new Error("Inject createTransport in unit tests") } }')
  const emailCode = stripTypeScriptTypes(
    emailRaw,
    { mode: 'strip', sourceUrl: 'email.ts' },
  )
  const emailUrl = `data:text/javascript;base64,${Buffer.from(emailCode).toString('base64')}`

  const notifRaw = fs.readFileSync(path.join(sharedDir, 'notifications.ts'), 'utf8')
    .replace("from './email.ts'", `from '${emailUrl}'`)
  const notifCode = stripTypeScriptTypes(notifRaw, { mode: 'strip', sourceUrl: 'notifications.ts' })
  const notifUrl = `data:text/javascript;base64,${Buffer.from(notifCode).toString('base64')}`

  const [emailMod, notifMod] = await Promise.all([import(emailUrl), import(notifUrl)])
  return { ...emailMod, ...notifMod }
}

function createFakeDb(seed = {}) {
  const tables = {
    drivers: (seed.drivers ?? []).map((r) => ({ ...r })),
    vehicles: (seed.vehicles ?? []).map((r) => ({ ...r })),
    vehicle_driver_assignments: (seed.vehicle_driver_assignments ?? []).map((r) => ({ ...r })),
    profiles: (seed.profiles ?? []).map((r) => ({ ...r })),
    notifications: (seed.notifications ?? []).map((r) => ({ ...r })),
    notification_deliveries: (seed.notification_deliveries ?? []).map((r) => ({ ...r })),
  }
  const authUsers = new Map(Object.entries(seed.authUsers ?? {}))
  let seq = 1

  function matchRows(tableName, filters) {
    return (tables[tableName] ?? []).filter((row) => filters.every((fn) => fn(row)))
  }

  class QueryBuilder {
    constructor(tableName) {
      this.tableName = tableName
      this.filters = []
      this.mode = 'select'
      this.payload = null
      this.upsertOpts = null
      this.orderSpec = null
      this.maxRows = null
    }

    select() { return this }
    eq(col, val) { this.filters.push((r) => r[col] === val); return this }
    in(col, vals) { this.filters.push((r) => vals.includes(r[col])); return this }
    is(col, val) { this.filters.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val)); return this }
    lte(col, val) { this.filters.push((r) => r[col] !== null && r[col] !== undefined && String(r[col]) <= String(val)); return this }
    lt(col, val) { this.filters.push((r) => Number(r[col] ?? 0) < Number(val)); return this }
    order(col, { ascending = true } = {}) { this.orderSpec = { col, ascending }; return this }
    limit(n) { this.maxRows = n; return this }

    upsert(row, opts = {}) {
      this.mode = 'upsert'
      this.payload = { ...row }
      this.upsertOpts = opts
      return this
    }

    _execute() {
      const list = tables[this.tableName]
      if (!list) return { data: null, error: { message: `Unknown table ${this.tableName}` } }

      if (this.mode === 'upsert') {
        const conflictCols = String(this.upsertOpts?.onConflict ?? '').split(',').map((s) => s.trim()).filter(Boolean)
        const existingIdx = list.findIndex((item) => conflictCols.length > 0 && conflictCols.every((c) => item[c] === this.payload[c]))
        if (existingIdx >= 0) {
          if (this.upsertOpts?.ignoreDuplicates) {
            return { data: [], error: null }
          }
          const updated = { ...list[existingIdx], ...this.payload, updated_at: new Date().toISOString() }
          list[existingIdx] = updated
          return { data: [{ ...updated }], error: null }
        }
        const inserted = {
          id: this.payload.id ?? `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`,
          created_at: this.payload.created_at ?? new Date().toISOString(),
          ...this.payload,
        }
        list.push(inserted)
        return { data: [{ ...inserted }], error: null }
      }

      let rows = matchRows(this.tableName, this.filters).map((r) => ({ ...r }))
      if (this.orderSpec) {
        const { col, ascending } = this.orderSpec
        rows.sort((a, b) => (String(a[col] ?? '') < String(b[col] ?? '') ? (ascending ? -1 : 1) : String(a[col] ?? '') > String(b[col] ?? '') ? (ascending ? 1 : -1) : 0))
      }
      if (typeof this.maxRows === 'number') rows = rows.slice(0, this.maxRows)
      return { data: rows, error: null }
    }

    maybeSingle() {
      const res = this._execute()
      if (res.error) return Promise.resolve({ data: null, error: res.error })
      const row = Array.isArray(res.data) ? (res.data[0] ?? null) : res.data
      return Promise.resolve({ data: row, error: null })
    }

    then(resolve, reject) {
      return Promise.resolve(this._execute()).then(resolve, reject)
    }
  }

  return {
    tables,
    from(tableName) {
      return new QueryBuilder(tableName)
    },
    auth: {
      admin: {
        async getUserById(userId) {
          return { data: { user: authUsers.get(userId) ?? null }, error: null }
        },
      },
    },
  }
}

const VALID_CONFIG = {
  configured: true,
  providerName: 'gmail_smtp',
  host: 'smtp.gmail.com',
  port: 587,
  username: 'ps5.alerts.test@gmail.com',
  password: 'app-password-placeholder',
  fromEmail: 'PS-5 Administration <ps5.alerts.test@gmail.com>',
  reasonCode: null,
}

test('Gmail SMTP config validates env vars, enforces STARTTLS on port 587, and keeps secrets safe', async () => {
  const { getEmailProviderConfig, sendTransactionalEmail } = await loadModules()

  const valid = getEmailProviderConfig((name) => ({
    PS5_SMTP_HOST: 'smtp.gmail.com',
    PS5_SMTP_PORT: '587',
    PS5_SMTP_USERNAME: 'ps5.alerts.test@gmail.com',
    PS5_SMTP_PASSWORD: 'test-app-password-16ch',
    PS5_EMAIL_FROM: 'PS-5 Administration <ps5.alerts.test@gmail.com>',
  }[name]))
  assert.equal(valid.configured, true)
  assert.equal(valid.providerName, 'gmail_smtp')
  assert.equal(valid.host, 'smtp.gmail.com')
  assert.equal(valid.port, 587)

  const insecurePort = getEmailProviderConfig((name) => ({
    PS5_SMTP_HOST: 'smtp.gmail.com',
    PS5_SMTP_PORT: '25',
    PS5_SMTP_USERNAME: 'ps5.alerts.test@gmail.com',
    PS5_SMTP_PASSWORD: 'test-app-password-16ch',
    PS5_EMAIL_FROM: 'ps5.alerts.test@gmail.com',
  }[name]))
  assert.equal(insecurePort.configured, false)
  assert.equal(insecurePort.reasonCode, 'email_smtp_insecure_port')

  const capturedTransports = []
  let closedCount = 0
  const sendRes = await sendTransactionalEmail({
    to: 'controlled-driver-test@example.com',
    subject: 'Your PS-5 Driver Registration Is Successful!',
    text: 'Test body',
    html: '<p>Test body</p>',
    idempotencyKey: 'driver_registration_approved:controlled:attempt-1',
  }, {
    config: valid,
    createTransport(opts) {
      capturedTransports.push(opts)
      return {
        async sendMail(message) {
          assert.equal(message.from, 'PS-5 Administration <ps5.alerts.test@gmail.com>')
          assert.equal(message.to, 'controlled-driver-test@example.com')
          return { messageId: '<gmail-msg-1@smtp.gmail.com>', accepted: [message.to], rejected: [] }
        },
        close() { closedCount += 1 },
      }
    },
  })

  assert.equal(sendRes.status, 'sent')
  assert.equal(sendRes.providerName, 'gmail_smtp')
  assert.equal(sendRes.providerReference, '<gmail-msg-1@smtp.gmail.com>')
  assert.equal(capturedTransports[0].secure, false)
  assert.equal(capturedTransports[0].requireTLS, true)
  assert.equal(capturedTransports[0].tls.rejectUnauthorized, true)
  assert.equal(capturedTransports[0].tls.minVersion, 'TLSv1.2')
  assert.equal(closedCount, 1)

  const authFail = await sendTransactionalEmail({
    to: 'controlled-driver-test@example.com',
    subject: 'Test',
    text: 'Test',
    html: '<p>Test</p>',
  }, {
    config: valid,
    createTransport() {
      return {
        async sendMail() {
          const err = new Error('535-5.7.8 Username and Password not accepted')
          err.code = 'EAUTH'
          err.responseCode = 535
          throw err
        },
        close() {},
      }
    },
  })
  assert.equal(authFail.status, 'failed')
  assert.equal(authFail.errorCode, 'email_smtp_auth_failed')
  assert.doesNotMatch(JSON.stringify(authFail), /test-app-password/)
})

test('approval email builders match exact required PS-5 templates and mask recipients', async () => {
  const { buildDriverApprovalEmail, buildVehicleApprovalEmail, maskEmailAddress } = await loadModules()

  const driverMail = buildDriverApprovalEmail('Ramesh Gowda')
  assert.equal(driverMail.subject, 'Your PS-5 Driver Registration Is Successful!')
  assert.equal(driverMail.text, [
    'Dear Ramesh Gowda,',
    'Congratulations!',
    'Your driver registration on the PS-5 Auto-Rickshaw & Traffic Police Management System has been successfully verified and approved.',
    'You can now access the driver services available to your approved account.',
    'Thank you for joining PS-5.',
    'Regards,\nPS-5 Administration Team.',
  ].join('\n\n'))

  const vehicleMail = buildVehicleApprovalEmail('Ramesh Gowda', 'KA14AB1234')
  assert.equal(vehicleMail.subject, 'Your PS-5 Vehicle Registration Is Successful!')
  assert.equal(vehicleMail.text, [
    'Dear Ramesh Gowda,',
    'Congratulations!',
    'Your vehicle registration has been successfully verified and approved on the PS-5 platform.',
    'Vehicle Registration Number: KA14AB1234',
    'Your vehicle is now marked as verified in the PS-5 system.',
    'Thank you for using PS-5.',
    'Regards,\nPS-5 Administration Team.',
  ].join('\n\n'))

  assert.equal(maskEmailAddress('ramesh.driver@example.com'), 'ra*****@example.com')
})

test('driver approval and vehicle approval are sent separately, prevent duplicates, and ignore rejections', async () => {
  const { dispatchVerificationApprovalNotifications } = await loadModules()

  const driverId = '11111111-1111-4111-8111-111111111111'
  const driverUserId = '22222222-2222-4222-8222-222222222222'
  const vehicleId = '33333333-3333-4333-8333-333333333333'
  const rejectedDriverId = '44444444-4444-4444-8444-444444444444'
  const rejectedUserId = '55555555-5555-4555-8555-555555555555'

  const db = createFakeDb({
    drivers: [
      { id: driverId, user_id: driverUserId, status: 'active' },
      { id: rejectedDriverId, user_id: rejectedUserId, status: 'rejected' },
    ],
    vehicles: [
      { id: vehicleId, submitted_by: driverUserId, registration_number: 'KA14AB1234', status: 'pending' },
    ],
    profiles: [
      { id: driverUserId, display_name: 'Suresh Shetty', email: 'suresh.auto@example.com' },
      { id: rejectedUserId, display_name: 'Rejected Applicant', email: 'rejected@example.com' },
    ],
  })

  const sentRequests = []
  const fakeTransport = (transportOpts) => {
    assert.equal(transportOpts.host, 'smtp.gmail.com')
    assert.equal(transportOpts.port, 587)
    assert.equal(transportOpts.secure, false)
    assert.equal(transportOpts.requireTLS, true)
    return {
      async sendMail(mail) {
        sentRequests.push(mail)
        return { messageId: `<msg_${sentRequests.length}@smtp.gmail.com>`, accepted: [mail.to], rejected: [] }
      },
      close() {},
    }
  }

  // 1. Driver approved while vehicle is still pending -> ONLY driver approval email
  const driverDelivery = await dispatchVerificationApprovalNotifications(db, {
    kind: 'driver',
    driverId,
    driverUserId,
    status: 'active',
  }, { config: VALID_CONFIG, createTransport: fakeTransport })

  assert.equal(driverDelivery.status, 'sent')
  assert.equal(driverDelivery.kind, 'driver')
  assert.equal(driverDelivery.attemptCount, 1)
  assert.equal(sentRequests.length, 1)
  assert.equal(sentRequests[0].to, 'suresh.auto@example.com')
  assert.equal(sentRequests[0].subject, 'Your PS-5 Driver Registration Is Successful!')

  // 2. Repeated dispatch for already-approved driver -> NO duplicate email
  const repeatDriverDelivery = await dispatchVerificationApprovalNotifications(db, {
    kind: 'driver',
    driverId,
    driverUserId,
    status: 'active',
  }, { config: VALID_CONFIG, createTransport: fakeTransport })
  assert.equal(repeatDriverDelivery.alreadySent, true)
  assert.equal(sentRequests.length, 1)

  // 3. Rejected driver -> NO email or approval notification
  const rejectedResult = await dispatchVerificationApprovalNotifications(db, {
    kind: 'driver',
    driverId: rejectedDriverId,
    driverUserId: rejectedUserId,
    status: 'rejected',
  }, { config: VALID_CONFIG, createTransport: fakeTransport })
  assert.equal(rejectedResult, null)
  assert.equal(sentRequests.length, 1)

  // 4. Vehicle approved separately -> sends Vehicle approval email with registration number
  db.tables.vehicles[0].status = 'active'
  const vehicleDelivery = await dispatchVerificationApprovalNotifications(db, {
    kind: 'vehicle',
    vehicleId,
    submittedByUserId: driverUserId,
    registrationNumber: 'KA14AB1234',
    status: 'active',
  }, { config: VALID_CONFIG, createTransport: fakeTransport })

  assert.equal(vehicleDelivery.status, 'sent')
  assert.equal(vehicleDelivery.kind, 'vehicle')
  assert.equal(vehicleDelivery.vehicleRegistrationNumber, 'KA14AB1234')
  assert.equal(sentRequests.length, 2)
  assert.equal(sentRequests[1].subject, 'Your PS-5 Vehicle Registration Is Successful!')
  assert.match(sentRequests[1].text, /Vehicle Registration Number: KA14AB1234/)
})

test('vehicle approved while driver remains pending sends only vehicle email; provider failure and retry work cleanly', async () => {
  const {
    dispatchVerificationApprovalNotifications,
    retryVerificationEmailNotification,
    processDueVerificationEmailRetries,
    getEmailProviderConfig,
  } = await loadModules()

  const driverId = '66666666-6666-4666-8666-666666666666'
  const driverUserId = '77777777-7777-4777-8777-777777777777'
  const vehicleId = '88888888-8888-4888-8888-888888888888'

  const db = createFakeDb({
    drivers: [{ id: driverId, user_id: driverUserId, status: 'pending' }],
    vehicles: [{ id: vehicleId, submitted_by: driverUserId, registration_number: 'KA14CD9876', status: 'active' }],
    profiles: [{ id: driverUserId, display_name: 'Mahesh Naik', email: null }],
    authUsers: {
      [driverUserId]: { id: driverUserId, email: 'mahesh.auth@example.com' },
    },
  })

  // Unconfigured provider -> pending, zero fake success
  const unconfigured = getEmailProviderConfig(() => undefined)
  assert.equal(unconfigured.configured, false)
  const pendingResult = await dispatchVerificationApprovalNotifications(db, {
    kind: 'vehicle',
    vehicleId,
    status: 'active',
  }, { config: unconfigured, now: () => new Date('2026-12-30T04:00:00Z') })
  assert.equal(pendingResult.status, 'pending')
  assert.equal(pendingResult.lastErrorCode, 'email_provider_not_configured')
  assert.equal(pendingResult.recipientEmailMasked, 'ma*****@example.com')

  // Provider SMTP error -> failed status with retry schedule, notification stays persisted
  let failSmtp = true
  const flakyTransport = () => ({
    async sendMail(mail) {
      assert.equal(mail.to, 'mahesh.auth@example.com')
      if (failSmtp) {
        const err = new Error('Temporary SMTP 421 failure')
        err.responseCode = 421
        throw err
      }
      return { messageId: '<msg_recovered_1@smtp.gmail.com>', accepted: [mail.to], rejected: [] }
    },
    close() {},
  })

  const failedRetry = await retryVerificationEmailNotification(db, pendingResult.notificationId, {
    config: VALID_CONFIG,
    createTransport: flakyTransport,
    now: () => new Date('2026-12-30T04:06:00Z'),
  })
  assert.equal(failedRetry.status, 'failed')
  assert.equal(failedRetry.attemptCount, 1)
  assert.equal(failedRetry.lastErrorCode, 'email_smtp_421')
  assert.ok(failedRetry.nextAttemptAt)

  // Recover on scheduled retry pass
  failSmtp = false
  const dueResults = await processDueVerificationEmailRetries(db, 10, {
    config: VALID_CONFIG,
    createTransport: flakyTransport,
    now: () => new Date('2026-12-30T04:20:00Z'),
  })
  assert.deepEqual(dueResults, [{ notificationId: pendingResult.notificationId, status: 'sent' }])

  // Calling manual retry after recovery is idempotent (alreadySent: true)
  const postSuccessRetry = await retryVerificationEmailNotification(db, pendingResult.notificationId, {
    config: VALID_CONFIG,
    createTransport: () => { throw new Error('Should not re-send delivered email') },
  })
  assert.equal(postSuccessRetry.alreadySent, true)
  assert.equal(postSuccessRetry.status, 'sent')
})

test('invalid recipient email fails gracefully without throwing or rolling back approval', async () => {
  const { dispatchVerificationApprovalNotifications } = await loadModules()

  const driverId = '99999999-9999-4999-8999-999999999999'
  const driverUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const db = createFakeDb({
    drivers: [{ id: driverId, user_id: driverUserId, status: 'active' }],
    profiles: [{ id: driverUserId, display_name: 'Bad Email Driver', email: 'not-an-email' }],
  })

  const delivery = await dispatchVerificationApprovalNotifications(db, {
    kind: 'driver',
    driverId,
    driverUserId,
    status: 'active',
  }, {
    config: VALID_CONFIG,
    createTransport: () => { throw new Error('Should not open SMTP socket for invalid email') },
  })

  assert.equal(delivery.status, 'failed')
  assert.equal(delivery.lastErrorCode, 'recipient_email_invalid')
  assert.equal(delivery.nextAttemptAt, null)
})

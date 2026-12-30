import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(import.meta.dirname, '../..')
const webRoot = path.join(projectRoot, 'web')
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const PREVIEW_PORT = 4179
const DEV_STRICT_PORT = 4180
const CDP_PORT = 9229
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}`
const DEV_BASE_URL = `http://127.0.0.1:${DEV_STRICT_PORT}`

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForHttp(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // retry
    }
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${url}`)
}

class CdpClient {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    this.consoleErrors = []
    this.pageErrors = []
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message))
        else resolve(msg.result)
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
        this.consoleErrors.push(text)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const desc = msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'Uncaught exception'
        this.pageErrors.push(desc)
      }
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation failed')
    }
    return res.result?.value
  }

  async goto(url) {
    await this.send('Page.navigate', { url })
    await sleep(450)
    await this.eval(`new Promise((r) => { if (document.readyState === 'complete') setTimeout(r, 120); else window.addEventListener('load', () => setTimeout(r, 120), { once: true }); })`)
  }
}

async function main() {
  assert.ok(fs.existsSync(chromePath), `Chrome executable required at ${chromePath}`)
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'ps5-e2e-'))
  const previewProc = spawn('cmd.exe', ['/c', 'npx', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'], {
    cwd: webRoot,
    stdio: 'pipe',
  })
  const devProc = spawn('cmd.exe', ['/c', 'npx', 'vite', '--bypass-lock', '--host', '127.0.0.1', '--port', String(DEV_STRICT_PORT), '--strictPort'], {
    cwd: webRoot,
    env: {
      ...process.env,
      VITE_SUPABASE_URL: 'https://e2e-mock.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'sb_publishable_e2e_mock_only',
    },
    stdio: 'pipe',
  })
  let devLogs = ''
  devProc.stdout?.on('data', (chunk) => { devLogs += String(chunk) })
  devProc.stderr?.on('data', (chunk) => { devLogs += String(chunk) })
  let chromeProc = null
  let ws = null

  try {
    await waitForHttp(`${BASE_URL}/login`, 15_000)
    await waitForHttp(`${DEV_BASE_URL}/login`, 25_000).catch((err) => {
      throw new Error(`${err.message}\nVite dev logs:\n${devLogs}`)
    })

    chromeProc = spawn(chromePath, [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${tmpProfile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      'about:blank',
    ], { stdio: 'pipe' })

    let targets = null
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)
        if (res.ok) {
          targets = await res.json()
          if (Array.isArray(targets) && targets.some((t) => t.type === 'page')) break
        }
      } catch {
        // retry
      }
      await sleep(250)
    }
    const pageTarget = targets?.find((t) => t.type === 'page')
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Headless Chrome CDP page target did not start')

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', reject, { once: true })
    })
    const cdp = new CdpClient(ws)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })

    // 1. Login, Register, Forgot Password, Reset Password UI & validation checks
    await cdp.goto(`${BASE_URL}/login`)
    const loginHeading = await cdp.eval(`document.querySelector('h1')?.textContent?.trim() || ''`)
    assert.ok(loginHeading.length > 0, 'Login or configuration card must render')
    const hasLoginControls = await cdp.eval(`Boolean(document.querySelector('a[href="/register"]') && document.querySelector('a[href="/forgot-password"]') && document.querySelector('.auth-toggle-visibility'))`)
    if (hasLoginControls) {
      await cdp.eval(`document.querySelector('.auth-toggle-visibility').click()`)
      const pwType = await cdp.eval(`document.querySelector('input[autocomplete="current-password"]').type`)
      assert.equal(pwType, 'text', 'Show/hide password toggle must reveal password')
    }

    for (const authRoute of ['/register', '/forgot-password', '/reset-password']) {
      await cdp.goto(`${BASE_URL}${authRoute}`)
      const authCheck = await cdp.eval(`({ h1: document.querySelector('h1')?.textContent?.trim() || '', overflow: document.documentElement.scrollWidth - window.innerWidth })`)
      assert.ok(authCheck.h1.length > 0, `${authRoute} must render heading`)
      assert.ok(authCheck.overflow <= 1, `${authRoute} has horizontal overflow at 1280px`)
    }

    // Verify /register only allows Passenger & Auto Driver and validates bad inputs
    await cdp.goto(`${BASE_URL}/register`)
    const registerRolesText = await cdp.eval(`Array.from(document.querySelectorAll('.auth-role-tab strong')).map((el) => el.textContent.trim())`)
    if (registerRolesText.length > 0) {
      assert.deepEqual(registerRolesText, ['Passenger', 'Auto Driver'])
      await cdp.eval(`(() => {
        const inputs = Array.from(document.querySelectorAll('.login-card input'));
        const setVal = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal(inputs[0], 'Test User');
        setVal(inputs[1], 'invalid-email');
        setVal(inputs[2], '9876543210');
        setVal(inputs[3], 'Strong@Pass1');
        setVal(inputs[4], 'Mismatch@Pass2');
        document.querySelector('.login-submit').click();
      })()`)
      await sleep(100)
      const regError = await cdp.eval(`document.querySelector('.auth-error')?.textContent || ''`)
      assert.match(regError, /valid email address/i)
    }

    // Verify /reset-password without recovery session shows safe recovery prompt
    await cdp.goto(`${BASE_URL}/reset-password`)
    const resetText = await cdp.eval(`document.body.textContent || ''`)
    assert.match(resetText, /Recovery link required|Connect the Supabase project/i)

    // 2. Protected route redirect check (unauthenticated -> /login)
    for (const role of ['admin', 'police', 'driver', 'passenger']) {
      await cdp.goto(`${BASE_URL}/${role}`)
      const currentPath = await cdp.eval(`window.location.pathname`)
      assert.equal(currentPath, '/login', `Unauthenticated /${role} must redirect to /login`)
    }

    // 3. All 29 preview routes at Desktop (1280x800) with zero horizontal overflow
    const previewRoutes = [
      '/preview/admin', '/preview/admin/users', '/preview/admin/verification', '/preview/admin/fares',
      '/preview/admin/stands', '/preview/admin/rides', '/preview/admin/cases', '/preview/admin/reports', '/preview/admin/audit-logs',
      '/preview/police', '/preview/police/drivers', '/preview/police/vehicles', '/preview/police/night-permits',
      '/preview/police/qr-verification', '/preview/police/inspections', '/preview/police/complaints',
      '/preview/driver', '/preview/driver/profile', '/preview/driver/documents', '/preview/driver/availability',
      '/preview/driver/ride-requests', '/preview/driver/rides', '/preview/driver/night-permit',
      '/preview/passenger', '/preview/passenger/book', '/preview/passenger/bookings', '/preview/passenger/history',
      '/preview/passenger/complaints', '/preview/passenger/profile',
    ]

    for (const route of previewRoutes) {
      await cdp.goto(`${BASE_URL}${route}`)
      const metrics = await cdp.eval(`({
        h1: document.querySelector('h1')?.textContent?.trim() || '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        banner: document.querySelector('.preview-banner')?.textContent || ''
      })`)
      assert.ok(metrics.h1.length > 0, `${route} missing h1`)
      assert.match(metrics.banner, /Development preview/, `${route} missing preview banner`)
      assert.ok(metrics.overflow <= 1, `${route} has horizontal overflow (${metrics.overflow}px) at 1280px`)
    }

    // 4. Mobile responsive check (375x812) across key routes
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })
    for (const route of ['/login', '/register', '/forgot-password', '/preview/admin/verification', '/preview/police/qr-verification', '/preview/driver/rides', '/preview/passenger/book']) {
      await cdp.goto(`${BASE_URL}${route}`)
      const overflow = await cdp.eval(`document.documentElement.scrollWidth - window.innerWidth`)
      assert.ok(overflow <= 1, `${route} has mobile horizontal overflow (${overflow}px) at 375px`)
    }
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })

    // 5. Interactive Cross-Role Demo E2E: Passenger book -> Driver accept -> Passenger confirm + OTP -> Driver OTP verify
    await cdp.goto(`${BASE_URL}/preview/passenger/book`)
    await cdp.eval(`(() => {
      const inputs = Array.from(document.querySelectorAll('.demo-workbench form input'));
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(inputs[0], 'Shivamogga Bus Stand');
      setVal(inputs[1], 'Shivamogga Railway Station');
      document.querySelector('.demo-workbench form button[type="submit"]').click();
    })()`)
    await sleep(200)
    const bookingCreatedText = await cdp.eval(`document.querySelector('.demo-workbench')?.textContent || ''`)
    assert.match(bookingCreatedText, /Shivamogga Bus Stand to Shivamogga Railway Station/)

    await cdp.goto(`${BASE_URL}/preview/driver/ride-requests`)
    await cdp.eval(`Array.from(document.querySelectorAll('.demo-workbench button')).find((b) => b.textContent.includes('Simulate driver acceptance')).click()`)
    await sleep(200)

    await cdp.goto(`${BASE_URL}/preview/passenger/bookings`)
    await cdp.eval(`Array.from(document.querySelectorAll('.demo-workbench button')).find((b) => b.textContent.includes('Simulate passenger confirmation')).click()`)
    await sleep(200)
    await cdp.eval(`Array.from(document.querySelectorAll('.demo-workbench button')).find((b) => b.textContent.includes('Create demo-only pickup code')).click()`)
    await sleep(200)
    const otpCode = await cdp.eval(`document.querySelector('.desk-demo-step strong')?.textContent?.trim() || ''`)
    assert.match(otpCode, /^\d{6}$/, `Expected 6-digit demo OTP, got: ${otpCode}`)

    await cdp.goto(`${BASE_URL}/preview/driver/rides`)
    await cdp.eval(`((code) => {
      const input = document.querySelector('.desk-demo-step input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, code);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      Array.from(document.querySelectorAll('.desk-demo-step button')).find((b) => b.textContent.includes('Check demo code')).click();
    })('${otpCode}')`)
    await sleep(200)
    const finalRideState = await cdp.eval(`document.querySelector('.desk-demo-ride')?.textContent || ''`)
    assert.match(finalRideState, /in progress/i)

    // 6. Police QR demo simulation check
    await cdp.goto(`${BASE_URL}/preview/police/qr-verification`)
    await cdp.eval(`(() => {
      const input = document.querySelector('.desk-demo-step input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'sample-opaque-qr');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      Array.from(document.querySelectorAll('.desk-demo-step button')).find((b) => b.textContent.includes('Simulate QR verification')).click();
    })()`)
    await sleep(150)
    const qrSimText = await cdp.eval(`document.querySelector('.desk-demo-step')?.textContent || ''`)
    assert.match(qrSimText, /simulated response only; no QR token was sent or verified/)

    assert.deepEqual(cdp.consoleErrors, [], `Browser console errors detected: ${cdp.consoleErrors.join(' | ')}`)
    assert.deepEqual(cdp.pageErrors, [], `Uncaught browser page errors detected: ${cdp.pageErrors.join(' | ')}`)

    // 7. StrictMode Live-Mocked 4-Role Authenticated Dashboard, Navigation, Duplicate-Section, Error & Single-Flight Checks
    let currentMockRole = 'driver'
    let failDriverDocsOnce = false
    let rideBookingCalls = 0
    let interceptedSupabaseCalls = 0
    let mockPassengerBooking = null
    let mockPassengerCancelCalls = 0
    const mockCancelledBookingIds = []
    let mockConfirmedPassengerBooking = false
    let mockAwaitingOfferPassengerBooking = false
    let mockAwaitingPermitScenario = 'approved'
    let mockPassengerRejectCalls = 0
    let mockPassengerConfirmCalls = 0
    let failAssignmentLoadsRemaining = 0
    const mockUsers = {
      driver: { id: '11111111-1111-4111-8111-111111111111', email: 'driver@ps5.test', name: 'Test Auto Driver' },
      passenger: { id: '22222222-2222-4222-8222-222222222222', email: 'passenger@ps5.test', name: 'Test Passenger' },
      police: { id: '33333333-3333-4333-8333-333333333333', email: 'police@ps5.test', name: 'Traffic Inspector' },
      admin: { id: '44444444-4444-4444-8444-444444444444', email: 'admin@ps5.test', name: 'District Admin' },
    }
    const secondPoliceId = '33333333-3333-4333-8333-333333333334'
    const caseState = {
      assignees: [
        { id: mockUsers.police.id, display_name: 'Traffic Inspector Kiran', email: 'police@ps5.test', role: 'police' },
        { id: secondPoliceId, display_name: 'ASI Priya Patil', email: 'priya.police@ps5.test', role: 'police' },
        { id: mockUsers.admin.id, display_name: 'District Admin', email: 'admin@ps5.test', role: 'admin' },
      ],
      grievances: [
        {
          id: '99999999-9999-4999-8999-999999999901',
          reference_number: 'PS5-REAL-C001',
          category: 'overcharging',
          subject: 'Live Fare Overcharge Report',
          description: 'Driver requested extra beyond metered fare.',
          status: 'submitted',
          assigned_to: null,
          assigned_at: null,
          resolved_at: null,
          ride_booking_id: null,
          fare_record_id: null,
          related_driver_id: null,
          created_at: '2026-12-30T08:00:00Z',
        },
        {
          id: '99999999-9999-4999-8999-999999999903',
          reference_number: 'PS5-REAL-C002',
          category: 'driver_behaviour',
          subject: 'Assigned Officer Behaviour Check',
          description: 'Assigned to Inspector Kiran for investigation.',
          status: 'under_review',
          assigned_to: mockUsers.police.id,
          assigned_at: '2026-12-30T08:05:00Z',
          resolved_at: null,
          ride_booking_id: null,
          fare_record_id: null,
          related_driver_id: null,
          created_at: '2026-12-30T08:02:00Z',
        },
      ],
      grievance_updates: [],
      emergency_reports: [{
        id: '99999999-9999-4999-8999-999999999902',
        reference_number: 'PS5-REAL-E001',
        ride_booking_id: null,
        report_type: 'Accident',
        description: 'Reported junction collision requiring police check.',
        latitude: 13.9301,
        longitude: 75.5679,
        status: 'reported',
        assigned_responder_id: null,
        received_at: null,
        resolved_at: null,
        created_at: '2026-12-30T08:15:00Z',
      }],
      emergencyNotes: [],
    }
    const fakeJwt = (role) => {
      const hdr = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
      const pay = Buffer.from(JSON.stringify({
        sub: mockUsers[role].id,
        email: mockUsers[role].email,
        role: 'authenticated',
        exp: Math.floor(Date.now() / 1000) + 3600,
      })).toString('base64url')
      return `${hdr}.${pay}.e2esig`
    }

    ws.addEventListener('message', async (event) => {
      const msg = JSON.parse(String(event.data))
      if (msg.method !== 'Fetch.requestPaused') return
      const { requestId, request } = msg.params
      const u = new URL(request.url)
      const reqAllowHeaders = request.headers?.['Access-Control-Request-Headers'] || request.headers?.['access-control-request-headers']
      const corsHeaders = [
        { name: 'Access-Control-Allow-Origin', value: '*' },
        { name: 'Access-Control-Allow-Headers', value: reqAllowHeaders || 'authorization, apikey, content-type, x-client-info, x-supabase-api-version, prefer, range' },
        { name: 'Access-Control-Allow-Methods', value: 'GET, POST, PUT, PATCH, DELETE, OPTIONS' },
        { name: 'Content-Type', value: 'application/json' },
      ]
      const fulfill = async (status, bodyObj, extraHeaders = []) => {
        const body = status === 204 ? '' : Buffer.from(JSON.stringify(bodyObj)).toString('base64')
        await cdp.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: status,
          responseHeaders: [...corsHeaders, ...extraHeaders],
          ...(status === 204 ? {} : { body }),
        })
      }

      if (request.method === 'OPTIONS') {
        await fulfill(204, {})
        return
      }
      if (u.pathname === '/auth/v1/token') {
        const account = mockUsers[currentMockRole]
        await fulfill(200, {
          access_token: fakeJwt(currentMockRole),
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'e2e-refresh-token',
          user: { id: account.id, email: account.email, aud: 'authenticated', role: 'authenticated' },
        })
        return
      }
      if (u.pathname === '/auth/v1/user') {
        const account = mockUsers[currentMockRole]
        await fulfill(200, { id: account.id, email: account.email, aud: 'authenticated', role: 'authenticated' })
        return
      }
      if (u.pathname.startsWith('/rest/') || u.pathname.startsWith('/functions/')) {
        if (request.method !== 'OPTIONS') interceptedSupabaseCalls += 1
      }
      if (u.pathname.startsWith('/rest/v1/')) {
        const table = u.pathname.replace('/rest/v1/', '')
        const accept = String(request.headers?.Accept || request.headers?.accept || '')
        const isSingle = accept.includes('vnd.pgrst.object+json')
        const account = mockUsers[currentMockRole]

        if (table === 'profiles') {
          const row = { id: account.id, display_name: account.name, phone: '+919900000000', email: account.email, account_status: 'active', created_at: '2026-12-29T10:00:00Z' }
          await fulfill(200, isSingle ? row : [row])
          return
        }
        if (table === 'user_roles') {
          const row = { role: currentMockRole }
          await fulfill(200, isSingle ? row : [row])
          return
        }
        if (table === 'driver_documents' && failDriverDocsOnce) {
          failDriverDocsOnce = false
          await fulfill(500, { message: 'Simulated RLS or backend failure' })
          return
        }
        if (table === 'auto_stands') {
          await fulfill(200, [{
            id: '55555555-5555-4555-8555-555555555551',
            name: 'Shivamogga Bus Stand',
            code: 'SMG-BUS',
            address: 'City Center',
            latitude: 13.9299,
            longitude: 75.5681,
            status: 'active',
            created_at: '2026-12-29T10:00:00Z',
          }])
          return
        }
        if (table === 'ride_bookings' && currentMockRole === 'passenger') {
          const rows = mockPassengerBooking ? [mockPassengerBooking] : []
          await fulfill(200, rows, [{ name: 'Content-Range', value: rows.length ? '0-0/1' : '*/0' }])
          return
        }
        if (table === 'drivers') {
          await fulfill(200, [{
            id: '66666666-6666-4666-8666-666666666661',
            status: globalThis.__mockActiveDriver ? 'active' : 'pending',
            police_reviewed_at: globalThis.__mockActiveDriver ? '2026-12-29T11:00:00Z' : null,
            verified_at: globalThis.__mockActiveDriver ? '2026-12-29T12:00:00Z' : null,
            suspended_at: null,
            created_at: '2026-12-29T10:00:00Z',
          }], [{ name: 'Content-Range', value: '0-0/1' }])
          return
        }
        if (table === 'grievances') {
          const rows = currentMockRole === 'police'
            ? caseState.grievances.filter((g) => g.assigned_to === mockUsers.police.id)
            : caseState.grievances
          await fulfill(200, rows, [{ name: 'Content-Range', value: `0-${Math.max(0, rows.length - 1)}/${rows.length}` }])
          return
        }
        if (table === 'grievance_updates') {
          await fulfill(200, caseState.grievance_updates, [{ name: 'Content-Range', value: `0-${Math.max(0, caseState.grievance_updates.length - 1)}/${caseState.grievance_updates.length}` }])
          return
        }
        if (table === 'emergency_reports') {
          const rows = currentMockRole === 'police'
            ? caseState.emergency_reports.filter((er) => er.assigned_responder_id === mockUsers.police.id)
            : caseState.emergency_reports
          await fulfill(200, rows, [{ name: 'Content-Range', value: `0-${Math.max(0, rows.length - 1)}/${rows.length}` }])
          return
        }
        await fulfill(200, isSingle ? null : [], [{ name: 'Content-Range', value: '*/0' }])
        return
      }
      if (u.pathname === '/functions/v1/ride-booking') {
        rideBookingCalls += 1
        await sleep(80)
        const parsedBook = request.postData ? JSON.parse(request.postData) : {}
        const newId = `77777777-7777-4777-8777-77777777770${rideBookingCalls}`
        mockPassengerBooking = {
          id: newId,
          status: 'requested',
          pickup_label: parsedBook.pickupLabel || 'Bus Stand',
          dropoff_label: parsedBook.dropoffLabel || 'Railway Station',
          route_distance_km: 3.2,
          requested_at: '2026-12-30T10:00:00Z',
          passenger_confirmed_at: null,
          ride_started_at: null,
          cancellation_reason: null,
        }
        await fulfill(201, { ok: true, bookingId: newId, status: 'offering' })
        return
      }
      if (u.pathname === '/functions/v1/ride-workflow') {
        const parsedWf = request.postData ? JSON.parse(request.postData) : {}
        if (parsedWf.action === 'respond_offer') {
          if (mockPassengerBooking && !['requested', 'offering'].includes(mockPassengerBooking.status)) {
            await fulfill(409, { error: 'Booking is no longer open for driver acceptance' })
            return
          }
          await fulfill(200, { ok: true, result: 'accepted' })
          return
        }
        if (parsedWf.action === 'cancel') {
          const activeStatus = mockAwaitingOfferPassengerBooking
            ? 'awaiting_passenger_confirmation'
            : mockConfirmedPassengerBooking
              ? 'confirmed'
              : mockPassengerBooking?.status
          if (!activeStatus || activeStatus === 'completed') {
            await fulfill(409, { error: 'Completed rides cannot be cancelled' })
            return
          }
          if (['confirmed', 'in_progress'].includes(activeStatus)) {
            await fulfill(409, { error: 'Confirmed or active rides cannot be cancelled by passenger' })
            return
          }
          if (!['requested', 'offering', 'awaiting_passenger_confirmation'].includes(activeStatus)) {
            await fulfill(409, { error: 'Booking can no longer be cancelled' })
            return
          }
          mockPassengerCancelCalls += 1
          const cancelledId = mockAwaitingOfferPassengerBooking ? '77777777-7777-4777-8777-777777777772' : mockPassengerBooking.id
          mockCancelledBookingIds.push(cancelledId)
          mockAwaitingOfferPassengerBooking = false
          mockPassengerBooking = {
            ...(mockPassengerBooking || {
              id: cancelledId,
              pickup_label: 'Bus Stand',
              dropoff_label: 'Railway Station',
              route_distance_km: 3.2,
              requested_at: '2026-12-30T10:00:00Z',
              passenger_confirmed_at: null,
              ride_started_at: null,
            }),
            status: 'cancelled',
            cancellation_reason: parsedWf.reason || 'Change of plans',
          }
          await fulfill(200, { ok: true, result: 'booking_cancelled', status: 'cancelled' })
          return
        }
        if (parsedWf.action === 'confirm_offer') {
          if (!mockAwaitingOfferPassengerBooking) {
            await fulfill(409, { error: 'Offer is not awaiting confirmation' })
            return
          }
          mockPassengerConfirmCalls += 1
          mockAwaitingOfferPassengerBooking = false
          mockConfirmedPassengerBooking = true
          await fulfill(200, { ok: true, bookingId: '77777777-7777-4777-8777-777777777771', status: 'confirmed' })
          return
        }
        if (parsedWf.action === 'reject_offer') {
          if (!mockAwaitingOfferPassengerBooking) {
            await fulfill(409, { error: 'Offer is not awaiting passenger decision' })
            return
          }
          mockPassengerRejectCalls += 1
          mockAwaitingOfferPassengerBooking = false
          mockPassengerBooking = {
            id: '77777777-7777-4777-8777-777777777772',
            status: 'offering',
            pickup_label: 'Bus Stand',
            dropoff_label: 'Railway Station',
            route_distance_km: 3.2,
            requested_at: '2026-12-30T10:00:00Z',
            passenger_confirmed_at: null,
            ride_started_at: null,
            cancellation_reason: null,
          }
          await fulfill(200, { ok: true, result: mockPassengerBooking.id, dispatchStatus: 'offering' })
          return
        }
        if (parsedWf.action === 'get_passenger_booking_assignment' && failAssignmentLoadsRemaining > 0) {
          failAssignmentLoadsRemaining -= 1
          await fulfill(503, { error: 'Temporary assignment service disruption' })
          return
        }
        if (mockAwaitingOfferPassengerBooking) {
          const permitMap = {
            approved: {
              nightPermit: { status: 'APPROVED', validFrom: '2026-12-30T16:30:00Z', validUntil: '2026-12-31T00:30:00Z', required: true, missing: false, referenceNumber: 'NP-12345678', reason: 'Approved night permit is active and valid in Asia/Kolkata.' },
              verification: { confirmationBlocked: false, blockReason: null, unavailable: false, timezone: 'Asia/Kolkata' },
            },
            pending: {
              nightPermit: { status: 'PENDING', validFrom: '2026-12-30T16:30:00Z', validUntil: '2026-12-31T00:30:00Z', required: true, missing: false, referenceNumber: 'NP-12345678', reason: 'Night permit is pending traffic police review and cannot be approved yet (10:00 PM – 6:00 AM IST).' },
              verification: { confirmationBlocked: true, blockReason: 'Night permit status is PENDING during night hours (10:00 PM – 6:00 AM IST) — confirmation is blocked.', unavailable: false, timezone: 'Asia/Kolkata' },
            },
            expired: {
              nightPermit: { status: 'EXPIRED', validFrom: '2026-12-29T16:30:00Z', validUntil: '2026-12-30T00:30:00Z', required: true, missing: false, referenceNumber: 'NP-12345678', reason: 'Night permit has expired in Asia/Kolkata and cannot be used between 10:00 PM and 6:00 AM IST.' },
              verification: { confirmationBlocked: true, blockReason: 'Night permit status is EXPIRED during night hours (10:00 PM – 6:00 AM IST) — confirmation is blocked.', unavailable: false, timezone: 'Asia/Kolkata' },
            },
            expired_window: {
              nightPermit: { status: 'APPROVED', validFrom: '2026-12-30T16:30:00Z', validUntil: '2026-12-31T00:30:00Z', required: true, missing: false, referenceNumber: 'NP-12345678', reason: 'Approved night permit is active and valid in Asia/Kolkata.' },
              verification: { confirmationBlocked: false, blockReason: null, unavailable: false, timezone: 'Asia/Kolkata' },
              deadlineAt: new Date(Date.now() - 10_000).toISOString(),
            },
            unavailable: {
              nightPermit: null,
              verification: null,
            },
          }[mockAwaitingPermitScenario]
          await fulfill(200, {
            ok: true,
            booking: {
              id: '77777777-7777-4777-8777-777777777772',
              referenceNumber: 'BK-77777777',
              status: 'awaiting_passenger_confirmation',
              pickup_label: 'Bus Stand',
              dropoff_label: 'Railway Station',
              route_distance_km: 3.2,
              requested_at: '2026-12-30T10:00:00Z',
              passenger_confirmed_at: null,
              ride_started_at: null,
              cancellation_reason: null,
              fare: {
                isAuthoritative: false,
                label: 'Provisional day estimate (locked at ride start)',
                amountInr: 85.33,
                baseAmountInr: 85.33,
                nightSurchargeApplied: true,
                surchargePercent: 30,
                surchargeAmountInr: 25.6,
                policyVersion: 1,
                currency: 'INR',
                note: 'Base estimate from district fare snapshot. Authoritative final fare locks at server ride start.',
              },
            },
            assignment: {
              offerId: '88888888-8888-4888-8888-888888888882',
              offerStatus: 'awaiting_passenger_confirmation',
              confirmationDeadlineAt: permitMap.deadlineAt ?? new Date(Date.now() + 90_000).toISOString(),
              confirmedAt: null,
              driver: {
                displayName: 'Ramesh Gowda',
                registrationReference: 'PS5-DRV-11111111',
                verificationStatus: 'APPROVED',
                photoUrl: null,
                isDemo: true,
                locationLabel: 'Shivamogga Bus Stand, Karnataka',
              },
              vehicle: {
                registrationNumber: 'KA14AB1234',
                vehicleType: 'auto_rickshaw',
                makeModel: 'Bajaj RE',
                verificationStatus: 'APPROVED',
              },
              nightPermit: permitMap.nightPermit,
              verification: permitMap.verification,
            },
          })
          return
        }
        if (mockConfirmedPassengerBooking) {
          await fulfill(200, {
            ok: true,
            booking: {
              id: '77777777-7777-4777-8777-777777777771',
              referenceNumber: 'BK-77777777',
              status: 'confirmed',
              pickup_label: 'Bus Stand',
              dropoff_label: 'Railway Station',
              route_distance_km: 3.2,
              requested_at: '2026-12-30T10:00:00Z',
              passenger_confirmed_at: '2026-12-30T10:01:00Z',
              ride_started_at: null,
              cancellation_reason: null,
              fare: {
                isAuthoritative: false,
                label: 'Provisional day estimate (locked at ride start)',
                amountInr: 85.33,
                baseAmountInr: 85.33,
                nightSurchargeApplied: false,
                surchargePercent: 30,
                surchargeAmountInr: 0,
                policyVersion: 1,
                currency: 'INR',
                note: 'Final fare locks at server ride start.',
              },
            },
            assignment: {
              offerId: '88888888-8888-4888-8888-888888888881',
              offerStatus: 'confirmed',
              confirmationDeadlineAt: null,
              confirmedAt: '2026-12-30T10:01:00Z',
              driver: {
                displayName: 'Ramesh Gowda',
                registrationReference: 'PS5-DRV-11111111',
                verificationStatus: 'APPROVED',
                photoUrl: null,
                isDemo: true,
                locationLabel: 'Shivamogga Bus Stand, Karnataka',
              },
              vehicle: {
                registrationNumber: 'KA14AB1234',
                vehicleType: 'auto_rickshaw',
                makeModel: 'Bajaj RE',
                verificationStatus: 'APPROVED',
              },
              nightPermit: {
                status: 'APPROVED',
                validFrom: '2026-12-30T16:30:00Z',
                validUntil: '2026-12-31T00:30:00Z',
                required: true,
                missing: false,
                referenceNumber: 'NP-12345678',
                reason: 'Approved night permit is active and valid in Asia/Kolkata.',
              },
              verification: {
                confirmationBlocked: false,
                blockReason: null,
                unavailable: false,
                timezone: 'Asia/Kolkata',
              },
            },
          })
          return
        }
        await fulfill(200, { ok: true, booking: mockPassengerBooking, assignment: null })
        return
      }
      if (u.pathname === '/functions/v1/permit-qr') {
        const parsedBody = request.postData ? JSON.parse(request.postData) : {}
        if (parsedBody.action === 'verify_passenger_qr') {
          await fulfill(200, {
            ok: true,
            result: 'invalid',
            details: {
              result: 'invalid',
              qrValid: false,
              overallStatus: 'partially_verified',
              nightPermitStatus: 'PENDING',
              nightPermitReason: 'Night permit application is pending traffic police review.',
              statusReason: 'Driver and vehicle are verified, but the night permit is PENDING.',
              checkedAt: '2026-12-30T17:30:00Z',
              timezone: 'Asia/Kolkata',
              driver: { displayName: 'Ramesh Gowda', verificationStatus: 'active', accountStatus: 'active', accountActive: true, verified: true },
              vehicle: { registrationNumber: 'KA14AB1234', vehicleType: 'auto_rickshaw', makeModel: 'Bajaj RE', verificationStatus: 'active', assigned: true, verified: true, documentValidity: 'valid' },
              nightPermit: { status: 'PENDING', rawStatus: 'pending', referenceNumber: 'NP-12345678', validFrom: '2026-12-30T16:30:00Z', validUntil: '2026-12-31T00:30:00Z', reason: 'Night permit application is pending traffic police review.' },
            },
          })
          return
        }
        if (parsedBody.action === 'request_permit') {
          if (typeof parsedBody.validFrom !== 'string' || typeof parsedBody.validUntil !== 'string' || !parsedBody.validFrom.includes('+05:30') || !parsedBody.validUntil.includes('+05:30')) {
            await fulfill(400, { error: 'Permit validity timestamps are invalid' })
            return
          }
          await fulfill(200, {
            ok: true,
            permit: {
              id: '22222222-2222-4222-8222-222222222222',
              status: 'pending',
              valid_from: parsedBody.validFrom,
              valid_until: parsedBody.validUntil,
            },
          })
          return
        }
        if (parsedBody.action === 'verify_qr') {
          await fulfill(200, {
            ok: true,
            result: 'valid',
            details: {
              result: 'valid',
              qrValid: true,
              overallStatus: 'verified',
              nightPermitStatus: 'APPROVED',
              nightPermitReason: 'Night permit is approved and currently valid in Asia/Kolkata.',
              statusReason: 'Driver, vehicle, documents, and night permit are currently verified.',
              checkedAt: '2026-12-30T17:30:00Z',
              timezone: 'Asia/Kolkata',
              permitId: '12345678-1111-4111-8111-111111111111',
              permitPurpose: 'Evening station duty',
              driver: { displayName: 'Ramesh Gowda', verificationStatus: 'active', accountStatus: 'active', accountActive: true, verified: true },
              vehicle: { registrationNumber: 'KA14AB1234', vehicleType: 'auto_rickshaw', makeModel: 'Bajaj RE', verificationStatus: 'active', assigned: true, verified: true, documentValidity: 'valid' },
              nightPermit: { status: 'APPROVED', rawStatus: 'approved', referenceNumber: 'NP-12345678', validFrom: '2026-12-30T16:30:00Z', validUntil: '2026-12-31T00:30:00Z', reason: 'Night permit is approved and currently valid in Asia/Kolkata.' },
              documentChecklist: {
                driverDocuments: [{ documentType: 'license', status: 'approved', expiresOn: '2028-01-01' }],
                vehicleDocuments: [{ documentType: 'insurance', status: 'approved', expiresOn: '2027-06-01' }],
              },
            },
          })
          return
        }
      }
      if (u.pathname === '/functions/v1/driver-vehicle-admin') {
        const parsedBody = request.postData ? JSON.parse(request.postData) : {}
        if (parsedBody.action === 'driver_presence') {
          globalThis.__mockDriverPresenceCalls = (globalThis.__mockDriverPresenceCalls ?? 0) + 1
          await fulfill(200, { ok: true })
          return
        }
        if (parsedBody.action === 'driver_demo_presence') {
          globalThis.__mockDemoPresenceCalls = (globalThis.__mockDemoPresenceCalls ?? 0) + 1
          await fulfill(200, {
            ok: true,
            result: {
              driverId: '66666666-6666-4666-8666-666666666661',
              online: Boolean(parsedBody.online),
              isDemo: Boolean(parsedBody.online),
              latitude: parsedBody.online ? 13.92899 : null,
              longitude: parsedBody.online ? 75.56807 : null,
              locationLabel: parsedBody.online ? 'Shivamogga Bus Stand, Karnataka' : null,
            },
          })
          return
        }
        if (parsedBody.action === 'admin_list_verification_emails') {
          await fulfill(200, {
            ok: true,
            deliveries: globalThis.__mockAdminEmailDeliveries ?? [],
          })
          return
        }
        if (parsedBody.action === 'admin_verify_driver') {
          if (parsedBody.decision === 'reject') {
            await fulfill(200, { ok: true, result: { id: parsedBody.driverId, status: 'rejected' } })
            return
          }
          const failedDelivery = {
            notificationId: '33333333-3333-4333-8333-333333333331',
            kind: 'driver',
            entityType: 'drivers',
            entityId: parsedBody.driverId,
            status: 'failed',
            alreadySent: false,
            attemptCount: 1,
            providerName: 'gmail_smtp',
            providerReference: null,
            lastErrorCode: 'email_smtp_421',
            recipientName: 'Ramesh Gowda',
            recipientEmailMasked: 'ra*****@example.com',
            vehicleRegistrationNumber: null,
            attemptedAt: '2026-12-30T04:10:00Z',
            deliveredAt: null,
            nextAttemptAt: '2026-12-30T04:15:00Z',
            createdAt: '2026-12-30T04:10:00Z',
          }
          globalThis.__mockAdminEmailDeliveries = [failedDelivery]
          await fulfill(200, {
            ok: true,
            result: { id: parsedBody.driverId, user_id: mockUsers.driver.id, status: 'active' },
            emailDelivery: failedDelivery,
          })
          return
        }
        if (parsedBody.action === 'admin_retry_verification_email') {
          const sentDelivery = {
            notificationId: parsedBody.notificationId,
            kind: 'driver',
            entityType: 'drivers',
            entityId: '66666666-6666-4666-8666-666666666661',
            status: 'sent',
            alreadySent: false,
            attemptCount: 2,
            providerName: 'gmail_smtp',
            providerReference: '<msg_e2e_1@smtp.gmail.com>',
            lastErrorCode: null,
            recipientName: 'Ramesh Gowda',
            recipientEmailMasked: 'ra*****@example.com',
            vehicleRegistrationNumber: null,
            attemptedAt: '2026-12-30T04:11:00Z',
            deliveredAt: '2026-12-30T04:11:00Z',
            nextAttemptAt: null,
            createdAt: '2026-12-30T04:10:00Z',
          }
          globalThis.__mockAdminEmailDeliveries = [sentDelivery]
          await fulfill(200, { ok: true, emailDelivery: sentDelivery })
          return
        }
      }
      if (u.pathname === '/functions/v1/police-operations') {
        const parsedBody = request.postData ? JSON.parse(request.postData) : {}
        if (parsedBody.action === 'list_assigned_emergency_notes') {
          const assignedIds = new Set(caseState.emergency_reports.filter((er) => er.assigned_responder_id === mockUsers.police.id).map((er) => er.id))
          await fulfill(200, { ok: true, notes: caseState.emergencyNotes.filter((n) => assignedIds.has(n.entity_id)) })
          return
        }
        if (parsedBody.action === 'update_assigned_grievance') {
          const g = caseState.grievances.find((row) => row.id === parsedBody.grievanceId && row.assigned_to === mockUsers.police.id)
          if (!g) { await fulfill(400, { error: 'Assigned grievance not found for this officer' }); return }
          const oldStatus = g.status
          g.status = parsedBody.status
          if (parsedBody.note || oldStatus !== parsedBody.status) {
            caseState.grievance_updates.push({
              id: `upd-${caseState.grievance_updates.length + 1}`,
              grievance_id: g.id,
              author_user_id: mockUsers.police.id,
              update_type: 'status_change',
              body: parsedBody.note ?? null,
              old_status: oldStatus,
              new_status: parsedBody.status,
              visibility: 'public_to_participants',
              created_at: new Date().toISOString(),
            })
          }
          await fulfill(200, { ok: true, grievance: g })
          return
        }
        if (parsedBody.action === 'update_assigned_emergency') {
          const er = caseState.emergency_reports.find((row) => row.id === parsedBody.emergencyId && row.assigned_responder_id === mockUsers.police.id)
          if (!er) { await fulfill(400, { error: 'Assigned emergency report not found for this officer' }); return }
          er.status = parsedBody.status
          er.received_at = er.received_at ?? new Date().toISOString()
          if (parsedBody.note) {
            caseState.emergencyNotes.unshift({
              id: `enote-${caseState.emergencyNotes.length + 1}`,
              actor_user_id: mockUsers.police.id,
              actor_role: 'police',
              action: 'emergency.response_note',
              entity_id: er.id,
              after_data: { status: parsedBody.status, assigned_responder_id: mockUsers.police.id, note: parsedBody.note },
              created_at: new Date().toISOString(),
            })
          }
          await fulfill(200, { ok: true, emergency: er })
          return
        }
      }
      if (u.pathname === '/functions/v1/admin-operations') {
        const parsedBody = request.postData ? JSON.parse(request.postData) : {}
        if (parsedBody.action === 'list_case_assignees') {
          await fulfill(200, { ok: true, assignees: caseState.assignees })
          return
        }
        if (parsedBody.action === 'list_emergency_notes') {
          await fulfill(200, { ok: true, notes: caseState.emergencyNotes })
          return
        }
        if (parsedBody.action === 'update_grievance') {
          const g = caseState.grievances.find((row) => row.id === parsedBody.grievanceId)
          if (!g) { await fulfill(400, { error: 'Grievance not found' }); return }
          const oldStatus = g.status
          g.status = parsedBody.status
          if (parsedBody.assignedTo) {
            g.assigned_to = parsedBody.assignedTo
            g.assigned_at = new Date().toISOString()
          }
          caseState.grievance_updates.push({
            id: `upd-${caseState.grievance_updates.length + 1}`,
            grievance_id: g.id,
            author_user_id: mockUsers.admin.id,
            update_type: parsedBody.assignedTo && oldStatus === parsedBody.status ? 'assignment' : 'status_change',
            body: parsedBody.note ?? null,
            old_status: oldStatus,
            new_status: parsedBody.status,
            visibility: 'public_to_participants',
            created_at: new Date().toISOString(),
          })
          await fulfill(200, { ok: true, grievance: g })
          return
        }
        if (parsedBody.action === 'update_emergency') {
          const er = caseState.emergency_reports.find((row) => row.id === parsedBody.emergencyId)
          if (!er) { await fulfill(400, { error: 'Emergency report not found' }); return }
          er.status = parsedBody.status
          if (parsedBody.assignedResponderId) er.assigned_responder_id = parsedBody.assignedResponderId
          er.received_at = er.received_at ?? new Date().toISOString()
          caseState.emergencyNotes.unshift({
            id: `enote-${caseState.emergencyNotes.length + 1}`,
            actor_user_id: mockUsers.admin.id,
            actor_role: 'admin',
            action: parsedBody.note ? 'emergency.response_note' : 'emergency.updated',
            entity_id: er.id,
            after_data: { status: parsedBody.status, assigned_responder_id: er.assigned_responder_id, ...(parsedBody.note ? { note: parsedBody.note } : {}) },
            created_at: new Date().toISOString(),
          })
          await fulfill(200, { ok: true, emergency: er })
          return
        }
        await fulfill(200, { ok: true, users: [], summary: {}, oversight: { rides: [], payments: [], disputes: [] } })
        return
      }
      await fulfill(200, { ok: true })
    })

    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://e2e-mock.supabase.co/*' }] })

    const signInMockRole = async (role) => {
      currentMockRole = role
      await cdp.goto(`${DEV_BASE_URL}/login`)
      await cdp.eval(`localStorage.clear();`)
      await cdp.goto(`${DEV_BASE_URL}/login`)
      await cdp.eval(`(() => {
        const emailInput = document.querySelector('input[type="email"]');
        const pwInput = document.querySelector('input[type="password"], input[autocomplete="current-password"]');
        const setVal = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal(emailInput, '${mockUsers[role].email}');
        setVal(pwInput, 'TestPass@123');
        document.querySelector('.login-submit').click();
      })()`)
      await sleep(700)
      const pathNow = await cdp.eval(`window.location.pathname`)
      if (!pathNow.startsWith(`/${role}`)) {
        const bodyText = await cdp.eval(`document.body.innerText || ''`)
        assert.fail(`Expected redirect to /${role}, got ${pathNow}. Page text: ${bodyText.slice(0, 500)}`)
      }
    }

    // Check Driver StrictMode dashboard + repeated navigation across all sections + Documents uniqueness + Error/Retry
    await signInMockRole('driver')
    for (const navPath of ['/driver/profile', '/driver/documents', '/driver/availability', '/driver/documents', '/driver/ride-requests', '/driver/rides', '/driver/night-permit', '/driver']) {
      await cdp.eval(`document.querySelector('a[href="${navPath}"]')?.click()`)
      await sleep(450)
      const check = await cdp.eval(`(() => {
        const titles = Array.from(document.querySelectorAll('.desk-record-stack .desk-panel-head h2')).map((el) => el.textContent.trim());
        const statuses = Array.from(document.querySelectorAll('.desk-record-stack .desk-status')).map((el) => el.textContent.trim().toLowerCase());
        return { path: window.location.pathname, titles, statuses, spinner: Boolean(document.querySelector('.state-spinner')) };
      })()`)
      assert.equal(check.path, navPath)
      assert.equal(check.spinner, false, `${navPath} stuck on session spinner`)
      assert.equal(new Set(check.titles).size, check.titles.length, `Duplicate LiveRecords cards on ${navPath}: ${check.titles.join(', ')}`)
      assert.ok(!check.statuses.includes('loading'), `Stuck loading state on ${navPath}: ${check.statuses.join(', ')}`)
      if (navPath === '/driver/documents') {
        assert.deepEqual(check.titles, ['My driver documents', 'My submitted vehicles', 'My vehicle documents'])
      }
    }

    // Test Driver Documents error state & Retry recovery
    await cdp.eval(`document.querySelector('a[href="/driver/documents"]')?.click()`)
    await sleep(300)
    failDriverDocsOnce = true
    await cdp.eval(`document.querySelector('.desk-record-stack .desk-refresh')?.click()`)
    await sleep(450)
    const errConsoleAllowed = cdp.consoleErrors.filter((msg) => !msg.includes('500'))
    assert.deepEqual(errConsoleAllowed, [], `Unexpected console errors during simulated 500: ${errConsoleAllowed.join(' | ')}`)
    const docErrorState = await cdp.eval(`({
      text: document.querySelector('.desk-inline-error')?.textContent || '',
      hasRetry: Array.from(document.querySelectorAll('.desk-inline-error button')).some((b) => b.textContent.includes('Retry')),
      cardsCount: document.querySelectorAll('.desk-record-stack .desk-panel').length,
    })`)
    assert.match(docErrorState.text, /Data unavailable/)
    assert.equal(docErrorState.hasRetry, true, 'Missing Retry button on failed query')
    assert.equal(docErrorState.cardsCount, 3, 'Error state must still show exactly 3 document cards')
    await cdp.eval(`document.querySelector('.desk-inline-error button')?.click()`)
    await sleep(350)
    const recoveredCount = await cdp.eval(`document.querySelectorAll('.desk-inline-error').length`)
      assert.equal(recoveredCount, 0, 'Retry must clear error state cleanly')
    cdp.consoleErrors.length = 0

    // Test Driver DEMO ONLINE mode at Shivamogga Bus Stand:
    // 1) Unverified pending driver cannot click Go DEMO ONLINE
    globalThis.__mockDriverPresenceCalls = 0
    globalThis.__mockDemoPresenceCalls = 0
    globalThis.__mockActiveDriver = false
    await cdp.eval(`document.querySelector('a[href="/driver/availability"]')?.click()`)
    await sleep(350)
    const pendingDemoDisabled = await cdp.eval(`Boolean(Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Go DEMO ONLINE (Shivamogga Bus Stand)'))?.disabled)`)
    assert.equal(pendingDemoDisabled, true, 'Unverified pending driver must not be allowed to go DEMO ONLINE')

    // 2) Active verified driver goes DEMO ONLINE via driver_demo_presence without publishing real browser GPS
    globalThis.__mockActiveDriver = true
    await cdp.goto(`${DEV_BASE_URL}/driver/availability`)
    await sleep(450)
    await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Go DEMO ONLINE (Shivamogga Bus Stand)'));
      btn?.click();
    })()`)
    await sleep(350)
    const demoGpsOn = await cdp.eval(`({
      barText: document.querySelector('.ps5-gps-bar-demo')?.textContent || '',
      mapText: document.querySelector('[aria-label="Driver live GPS & stands map"]')?.textContent || '',
      liveBtnDisabled: Boolean(Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'GPS ON')?.disabled),
      offLabelPresent: Array.from(document.querySelectorAll('button')).some((b) => b.textContent.includes('Switch DEMO ONLINE off')),
    })`)
    assert.match(demoGpsOn.barText, /DEMO ONLINE MODE/)
    assert.match(demoGpsOn.barText, /Shivamogga Bus Stand, Karnataka/)
    assert.match(demoGpsOn.barText, /Lat 13\.92899, Lon 75\.56807/)
    assert.match(demoGpsOn.mapText, /13\.92899, 75\.56807/)
    assert.equal(demoGpsOn.liveBtnDisabled, true, 'Real GPS publishing must stay disabled while DEMO ONLINE is enabled')
    assert.equal(demoGpsOn.offLabelPresent, true, 'Must provide button to switch DEMO ONLINE off')
    assert.equal(globalThis.__mockDemoPresenceCalls, 1)

    // 3) Switch DEMO ONLINE off cleanly and confirm return to normal GPS with zero real GPS calls
    await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Switch DEMO ONLINE off'));
      btn?.click();
    })()`)
    await sleep(300)
    const demoGpsOff = await cdp.eval(`({
      demoBarCount: document.querySelectorAll('.ps5-gps-bar-demo').length,
      gpsBarText: document.querySelector('.ps5-gps-bar')?.textContent || '',
    })`)
    assert.equal(demoGpsOff.demoBarCount, 0)
    assert.match(demoGpsOff.gpsBarText, /GPS OFF/)
    assert.equal(globalThis.__mockDemoPresenceCalls, 2)
    assert.equal(globalThis.__mockDriverPresenceCalls, 0, 'DEMO ONLINE must never send real browser driver_presence updates')

    // 4) Test 30-second real GPS session timer (GPS ON, duplicate prevention, nav continuity, GPS OFF, 30s timeout, logout cleanup)
    await cdp.eval(`(() => {
      const realNow = Date.now.bind(Date);
      window.__clockOffsetMs = 0;
      Date.now = () => realNow() + window.__clockOffsetMs;
      window.__geoWatchCalls = 0;
      window.__geoClearCalls = 0;
      let nextWatchId = 100;
      const geoStub = {
        getCurrentPosition(success) {
          setTimeout(() => success({ coords: { latitude: 13.931, longitude: 75.569 } }), 10);
        },
        watchPosition(success) {
          window.__geoWatchCalls += 1;
          const id = ++nextWatchId;
          setTimeout(() => success({ coords: { latitude: 13.931, longitude: 75.569 } }), 20);
          return id;
        },
        clearWatch() {
          window.__geoClearCalls += 1;
        },
      };
      Object.defineProperty(navigator, 'geolocation', { value: geoStub, configurable: true });
    })()`)

    // Press GPS ON + repeated click (duplicate prevention)
    await cdp.eval(`(() => {
      const onBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'GPS ON');
      onBtn?.click();
      onBtn?.click();
    })()`)
    await sleep(300)
    const gpsOnState = await cdp.eval(`({
      barText: document.querySelector('.ps5-gps-bar')?.textContent || '',
      onDisabled: Boolean(Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'GPS ON')?.disabled),
      watches: window.__geoWatchCalls,
    })`)
    assert.match(gpsOnState.barText, /GPS ON \(\d+s remaining\)/)
    assert.match(gpsOnState.barText, /13\.93100, Lon 75\.56900/)
    assert.equal(gpsOnState.onDisabled, true, 'GPS ON must stay disabled while active to prevent duplicate watchers')
    assert.equal(gpsOnState.watches, 1, 'Expected single geolocation watcher on GPS ON')

    // Navigation to Rides preserves single active watcher (zero duplicate watchers)
    await cdp.eval(`document.querySelector('a[href="/driver/rides"]')?.click()`)
    await sleep(250)
    const ridesWatches = await cdp.eval(`window.__geoWatchCalls`)
    assert.equal(ridesWatches, 1)

    // Manual GPS OFF stops watcher immediately
    await cdp.eval(`(() => {
      const offBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'GPS OFF');
      offBtn?.click();
    })()`)
    await sleep(250)
    const afterOffState = await cdp.eval(`({
      barText: document.querySelector('.ps5-gps-bar')?.textContent || '',
      clears: window.__geoClearCalls,
    })`)
    assert.match(afterOffState.barText, /GPS OFF/)
    assert.equal(afterOffState.clears, 1, 'GPS OFF must immediately clear geolocation watcher')

    // Automatic 30-second timeout stops GPS, shows expiry message, and requires pressing GPS ON again
    await cdp.eval(`(() => {
      const onBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'GPS ON');
      onBtn?.click();
    })()`)
    await sleep(250)
    assert.equal(await cdp.eval(`window.__geoWatchCalls`), 2)
    await cdp.eval(`window.__clockOffsetMs += 30200`)
    await sleep(450)
    const expiredState = await cdp.eval(`({
      barText: document.querySelector('.ps5-gps-bar')?.textContent || '',
      onDisabled: Boolean(Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'GPS ON')?.disabled),
      clears: window.__geoClearCalls,
    })`)
    assert.match(expiredState.barText, /GPS OFF · GPS session expired/)
    assert.match(expiredState.barText, /GPS session expired after 30 seconds\. Press GPS ON again/)
    assert.equal(expiredState.onDisabled, false, 'GPS ON must become clickable again after 30s expiry')
    assert.equal(expiredState.clears, 2, 'Automatic 30s timeout must clear geolocation watcher')

    // Logout cleanup clears active GPS watcher cleanly, then sign driver back in for Night Permit E2E
    await cdp.eval(`(() => {
      const onBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'GPS ON');
      onBtn?.click();
    })()`)
    await sleep(250)
    assert.equal(await cdp.eval(`window.__geoWatchCalls`), 3)
    await cdp.eval(`document.querySelector('.signout-button')?.click()`)
    await sleep(350)
    assert.equal(await cdp.eval(`window.__geoClearCalls`), 3, 'Logout must clear active geolocation watcher and timers')
    await signInMockRole('driver')
    globalThis.__mockActiveDriver = false

    // Test Driver Night Permit submission using datetime-local + IST tonight helper (no invalid timestamp errors)
    await cdp.eval(`document.querySelector('a[href="/driver/night-permit"]')?.click()`)
    await sleep(350)
    await cdp.eval(`(() => {
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const inputs = Array.from(document.querySelectorAll('.desk-form-grid input'));
      setVal(inputs[0], '11111111-1111-4111-8111-111111111111');
      const fillBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Fill tonight (10 PM'));
      fillBtn?.click();
      setVal(inputs[3], 'Night station shift');
    })()`)
    await sleep(100)
    await cdp.eval(`(() => {
      const submitBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Request night permit'));
      submitBtn?.click();
    })()`)
    await sleep(450)
    const permitRespText = await cdp.eval(`document.querySelector('.desk-response')?.textContent || ''`)
    assert.doesNotMatch(permitRespText, /Permit validity timestamps are invalid/)
    assert.match(permitRespText, /22222222-2222-4222-8222-222222222222|pending/i)

    // Sign out helper & test Passenger Book Ride (double-click single-flight) + My Bookings
    await cdp.eval(`document.querySelector('.signout-button')?.click()`)
    await sleep(350)
    await signInMockRole('passenger')
    await cdp.eval(`document.querySelector('a[href="/passenger/book"]')?.click()`)
    await sleep(450)
    await cdp.eval(`(() => {
      const inputs = Array.from(document.querySelectorAll('.desk-form-grid input'));
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(inputs[0], 'Bus Stand');
      setVal(inputs[1], '13.9299');
      setVal(inputs[2], '75.5681');
      setVal(inputs[3], 'Railway Station');
      setVal(inputs[4], '13.9380');
      setVal(inputs[5], '75.5750');
      const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Request trusted route and booking'));
      btn.click();
      btn.click();
    })()`)
    await sleep(450)
    const bookText = await cdp.eval(`document.querySelector('.desk-response')?.textContent || ''`)
    assert.match(bookText, /Booking request completed/)
    assert.equal(rideBookingCalls, 1, `Expected single-flight booking request, got ${rideBookingCalls}`)
    // Verify active booking & CANCEL BOOKING button also render directly on /passenger/book without stuck Loading
    const bookHasCancel = await cdp.eval(`Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === 'CANCEL BOOKING')`)
    assert.equal(bookHasCancel, true, 'Passenger Book a Ride page should show CANCEL BOOKING for active requested booking')
    failAssignmentLoadsRemaining = 1
    await cdp.eval(`document.querySelector('a[href="/passenger/bookings"]')?.click()`)
    await sleep(500)
    // Verify CANCEL BOOKING button still renders via RLS fallback even if ride-workflow fails, loading clears, Go Back works, and Confirm Cancellation succeeds
    const cancelReadyText = await cdp.eval(`document.body.textContent || ''`)
    assert.match(cancelReadyText, /CANCEL BOOKING/)
    assert.equal(await cdp.eval(`Array.from(document.querySelectorAll('.desk-status')).some((el) => el.textContent.trim().toLowerCase() === 'loading')`), false, 'Bookings section must not stay stuck on loading')
    // Hover regression check: moving cursor over CANCEL BOOKING, UPI disabled button, and back out triggers ZERO requests and never shows wait cursor
    const hoverTargets = await cdp.eval(`(() => {
      const box = (el) => {
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), cursor: getComputedStyle(el).cursor };
      };
      const cancelBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'CANCEL BOOKING');
      const upiBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('UPI order unavailable'));
      const cancelBox = document.querySelector('.ps5-cancel-box');
      return { cancel: box(cancelBtn), upi: box(upiBtn), box: box(cancelBox) };
    })()`)
    assert.ok(hoverTargets.cancel && hoverTargets.upi && hoverTargets.box, 'Expected CANCEL BOOKING, cancel box, and UPI button coordinates')
    assert.notEqual(hoverTargets.cancel.cursor, 'wait', 'CANCEL BOOKING cursor must never show wait on hover')
    assert.equal(hoverTargets.upi.cursor, 'not-allowed', 'Permanently disabled UPI button must use not-allowed cursor instead of wait')
    const callsBeforeHover = interceptedSupabaseCalls
    for (const pt of [hoverTargets.box, hoverTargets.cancel, hoverTargets.upi, { x: 10, y: 10 }, hoverTargets.cancel]) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y })
      await sleep(180)
    }
    assert.equal(interceptedSupabaseCalls, callsBeforeHover, 'Hovering near or over CANCEL BOOKING area must emit zero network requests')
    assert.equal(await cdp.eval(`Boolean(document.querySelector('.ps5-confirm-modal'))`), false, 'Hovering over CANCEL BOOKING must not open cancellation modal')
    assert.equal(await cdp.eval(`Array.from(document.querySelectorAll('.desk-status')).some((el) => ['loading', 'refreshing', 'processing'].includes(el.textContent.trim().toLowerCase()))`), false, 'Hovering must not trigger loading or refreshing status')
    await cdp.eval(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'CANCEL BOOKING')?.click()`)
    await sleep(150)
    const cancelDialogText = await cdp.eval(`document.querySelector('.ps5-confirm-modal')?.textContent || ''`)
    assert.match(cancelDialogText, /Are you sure you want to cancel this ride\?/)
    await cdp.eval(`Array.from(document.querySelectorAll('.ps5-confirm-modal button')).find((b) => b.textContent.trim() === 'Go Back')?.click()`)
    await sleep(150)
    assert.equal(await cdp.eval(`Boolean(document.querySelector('.ps5-confirm-modal'))`), false, 'Go Back must close cancel confirmation dialog')
    assert.equal(mockPassengerCancelCalls, 0)

    await cdp.eval(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'CANCEL BOOKING')?.click()`)
    await sleep(150)
    await cdp.eval(`(() => {
      const sel = document.querySelector('.ps5-confirm-modal select');
      if (sel) {
        sel.value = 'Driver wait time is too long';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      Array.from(document.querySelectorAll('.ps5-confirm-modal button')).find((b) => b.textContent.trim() === 'Confirm Cancellation')?.click();
    })()`)
    await sleep(500)
    assert.equal(mockPassengerCancelCalls, 1)
    const afterCancelText = await cdp.eval(`document.body.textContent || ''`)
    assert.match(afterCancelText, /BOOKING CANCELLED/)
    assert.match(afterCancelText, /Driver wait time is too long/)
    assert.match(afterCancelText, /Book another ride/)
    assert.equal(await cdp.eval(`Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === 'CANCEL BOOKING')`), false)

    // Create another booking after cancellation (pending driver offer / offering state), then cancel it too
    await cdp.eval(`document.querySelector('a[href="/passenger/book"]')?.click()`)
    await sleep(400)
    await cdp.eval(`(() => {
      const inputs = Array.from(document.querySelectorAll('.desk-form-grid input'));
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(inputs[0], 'Gopi Circle');
      setVal(inputs[1], '13.9320');
      setVal(inputs[2], '75.5690');
      setVal(inputs[3], 'Kuvempu University');
      setVal(inputs[4], '13.9410');
      setVal(inputs[5], '75.5810');
      const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Request trusted route and booking'));
      btn.click();
    })()`)
    await sleep(400)
    assert.equal(rideBookingCalls, 2, 'Passenger must be able to create another booking after cancellation')
    mockPassengerBooking = { ...mockPassengerBooking, status: 'offering' }
    await cdp.eval(`document.querySelector('a[href="/passenger/bookings"]')?.click()`)
    await sleep(450)
    await cdp.eval(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'CANCEL BOOKING')?.click()`)
    await sleep(150)
    await cdp.eval(`Array.from(document.querySelectorAll('.ps5-confirm-modal button')).find((b) => b.textContent.trim() === 'Confirm Cancellation')?.click()`)
    await sleep(500)
    assert.equal(mockPassengerCancelCalls, 2, 'Cancellation must succeed when pending driver offer is active')
    assert.equal(mockCancelledBookingIds.length, 2, 'Cancelled bookings must remain distinct and preserved')

    // Completed rides must not display CANCEL BOOKING
    mockPassengerBooking = { ...mockPassengerBooking, status: 'completed', cancellation_reason: null }
    await cdp.goto(`${DEV_BASE_URL}/passenger/bookings`)
    await sleep(450)
    const completedText = await cdp.eval(`document.body.textContent || ''`)
    assert.match(completedText, /completed/)
    assert.equal(await cdp.eval(`Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === 'CANCEL BOOKING')`), false, 'Completed rides must never show CANCEL BOOKING')
    mockPassengerBooking = null

    // Verify new Driver & Ride Verification UI across approved, pending, expired, unavailable night permits, plus Confirm Driver & Reject Driver dialogs
    mockAwaitingOfferPassengerBooking = true
    for (const scenario of ['pending', 'expired', 'unavailable']) {
      mockAwaitingPermitScenario = scenario
      await cdp.goto(`${DEV_BASE_URL}/passenger/bookings`)
      await sleep(450)
      const blockedCheck = await cdp.eval(`(() => {
        const confirmBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Confirm Driver');
        const rejectBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Reject Driver');
        const body = document.querySelector('.ps5-verify-section')?.textContent || '';
        return {
          heading: document.querySelector('.ps5-verify-section h2')?.textContent || '',
          confirmDisabled: confirmBtn ? confirmBtn.disabled : null,
          rejectDisabled: rejectBtn ? rejectBtn.disabled : null,
          body,
        };
      })()`)
      assert.equal(blockedCheck.heading, 'Driver & Ride Verification')
      assert.equal(blockedCheck.confirmDisabled, true, `Confirm Driver must be blocked when night permit is ${scenario}`)
      assert.equal(blockedCheck.rejectDisabled, false, `Reject Driver must remain clickable while awaiting confirmation (${scenario})`)
      if (scenario === 'unavailable') assert.match(blockedCheck.body, /Verification information unavailable/)
      if (scenario === 'pending') assert.match(blockedCheck.body, /PENDING/)
      if (scenario === 'expired') assert.match(blockedCheck.body, /EXPIRED/)
    }

    mockAwaitingPermitScenario = 'approved'
    await cdp.goto(`${DEV_BASE_URL}/passenger/bookings`)
    await sleep(500)
    const awaitingCardState = await cdp.eval(`(() => {
      const confirmBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Confirm Driver');
      const rejectBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Reject Driver');
      const upiBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('UPI order unavailable'));
      const policyText = document.querySelector('.ps5-payment-policy-box')?.textContent || '';
      const verifyText = document.querySelector('.ps5-verify-section')?.textContent || '';
      return {
        hasConfirm: Boolean(confirmBtn),
        confirmDisabled: confirmBtn ? confirmBtn.disabled : null,
        hasReject: Boolean(rejectBtn),
        rejectDisabled: rejectBtn ? rejectBtn.disabled : null,
        upiDisabled: upiBtn ? upiBtn.disabled : null,
        policyText,
        verifyText,
      };
    })()`)
    assert.equal(awaitingCardState.hasConfirm, true)
    assert.equal(awaitingCardState.confirmDisabled, false, 'Confirm Driver must be enabled when driver, vehicle, and permit are approved')
    assert.equal(awaitingCardState.hasReject, true, 'Reject Driver must appear when offer is awaiting passenger confirmation')
    assert.equal(awaitingCardState.rejectDisabled, false, 'Reject Driver must be clickable while awaiting confirmation')
    assert.equal(awaitingCardState.upiDisabled, true, 'UPI order unavailable must remain disabled while fare-timing policy is pending')
    assert.match(awaitingCardState.policyText, /upi_fare_timing_policy_pending/)
    assert.match(awaitingCardState.policyText, /Cash booking active/)
    assert.match(awaitingCardState.verifyText, /PS5-DRV-11111111/)
    assert.match(awaitingCardState.verifyText, /BK-77777777/)

    // Confirm Driver modal -> Go Back keeps state unchanged, Confirm & Accept Driver works when verified
    await cdp.eval(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Confirm Driver')?.click()`)
    await sleep(150)
    const acceptDialogText = await cdp.eval(`document.querySelector('.ps5-confirm-modal')?.textContent || ''`)
    assert.match(acceptDialogText, /Confirm this verified driver for your ride\?/)
    assert.match(acceptDialogText, /Ramesh Gowda/)
    assert.match(acceptDialogText, /KA14AB1234/)
    await cdp.eval(`Array.from(document.querySelectorAll('.ps5-confirm-modal button')).find((b) => b.textContent.trim() === 'Go Back')?.click()`)
    await sleep(150)
    assert.equal(mockPassengerConfirmCalls, 0)

    await cdp.eval(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Reject Driver')?.click()`)
    await sleep(150)
    const rejectDialogText = await cdp.eval(`document.querySelector('.ps5-confirm-modal')?.textContent || ''`)
    assert.match(rejectDialogText, /Are you sure you want to reject this driver and request another driver\?/)
    await cdp.eval(`Array.from(document.querySelectorAll('.ps5-confirm-modal button')).find((b) => b.textContent.trim() === 'Go Back')?.click()`)
    await sleep(150)
    assert.equal(mockPassengerRejectCalls, 0)
    await cdp.eval(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Reject Driver')?.click()`)
    await sleep(150)
    await cdp.eval(`Array.from(document.querySelectorAll('.ps5-confirm-modal button')).find((b) => b.textContent.trim() === 'Confirm Rejection')?.click()`)
    await sleep(500)
    assert.equal(mockPassengerRejectCalls, 1)
    const afterRejectText = await cdp.eval(`document.body.textContent || ''`)
    assert.match(afterRejectText, /Driver offer declined/)
    assert.match(afterRejectText, /Searching for the next eligible driver/)
    assert.match(afterRejectText, /CANCEL BOOKING/)

    // Test CANCEL BOOKING in awaiting_passenger_confirmation (after driver acceptance) AND after expired 2-minute deadline
    for (const scenarioName of ['approved', 'expired_window']) {
      mockAwaitingOfferPassengerBooking = true
      mockAwaitingPermitScenario = scenarioName
      await cdp.goto(`${DEV_BASE_URL}/passenger/bookings`)
      await sleep(450)
      const cancelBtnCheck = await cdp.eval(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'CANCEL BOOKING');
        return { exists: Boolean(btn), disabled: btn ? btn.disabled : null };
      })()`)
      assert.equal(cancelBtnCheck.exists, true, `CANCEL BOOKING must stay visible in awaiting_passenger_confirmation (${scenarioName})`)
      assert.equal(cancelBtnCheck.disabled, false, `CANCEL BOOKING must remain enabled even when confirmation window is ${scenarioName}`)
    }
    mockAwaitingOfferPassengerBooking = true
    mockAwaitingPermitScenario = 'approved'
    await cdp.goto(`${DEV_BASE_URL}/passenger/bookings`)
    await sleep(450)
    await cdp.eval(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'CANCEL BOOKING')?.click()`)
    await sleep(150)
    await cdp.eval(`Array.from(document.querySelectorAll('.ps5-confirm-modal button')).find((b) => b.textContent.trim() === 'Confirm Cancellation')?.click()`)
    await sleep(500)
    assert.equal(mockPassengerCancelCalls, 3, 'Passenger must be able to cancel in awaiting_passenger_confirmation')
    assert.match(await cdp.eval(`document.body.textContent || ''`), /BOOKING CANCELLED/)
    // Verify driver respond_offer rejects a cancelled booking
    const driverRespondAfterCancelStatus = await cdp.eval(`(async () => {
      const res = await fetch('https://e2e-mock.supabase.co/functions/v1/ride-workflow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-token' },
        body: JSON.stringify({ action: 'respond_offer', offerId: '88888888-8888-4888-8888-888888888882', accept: true }),
      });
      return { status: res.status, body: await res.json() };
    })()`)
    assert.equal(driverRespondAfterCancelStatus.status, 409)
    assert.match(driverRespondAfterCancelStatus.body.error, /no longer open for driver acceptance/)

    // Verify backend rejects passenger cancel for confirmed, in_progress, and completed states
    for (const blockedStatus of ['confirmed', 'in_progress', 'completed']) {
      mockConfirmedPassengerBooking = blockedStatus === 'confirmed'
      mockPassengerBooking = { id: '77777777-7777-4777-8777-777777777771', status: blockedStatus, pickup_label: 'Bus Stand', dropoff_label: 'Railway Station', route_distance_km: 3.2, requested_at: '2026-12-30T10:00:00Z' }
      const blockedRes = await cdp.eval(`(async () => {
        const res = await fetch('https://e2e-mock.supabase.co/functions/v1/ride-workflow', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-token' },
          body: JSON.stringify({ action: 'cancel', bookingId: '77777777-7777-4777-8777-777777777771', reason: 'Too late' }),
        });
        return { status: res.status, body: await res.json() };
      })()`)
      assert.equal(blockedRes.status, 409, `Expected ${blockedStatus} booking cancel to return 409`)
    }
    mockConfirmedPassengerBooking = false
    mockPassengerBooking = null

    // Now test Confirm Driver -> Confirm & Accept Driver transitioning into confirmed state
    mockPassengerBooking = null
    mockAwaitingOfferPassengerBooking = true
    mockAwaitingPermitScenario = 'approved'
    await cdp.goto(`${DEV_BASE_URL}/passenger/bookings`)
    await sleep(450)
    await cdp.eval(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Confirm Driver')?.click()`)
    await sleep(150)
    await cdp.eval(`Array.from(document.querySelectorAll('.ps5-confirm-modal button')).find((b) => b.textContent.trim() === 'Confirm & Accept Driver')?.click()`)
    await sleep(500)
    assert.equal(mockPassengerConfirmCalls, 1)
    mockPassengerBooking = null

    // Verify Passenger QR verification popup displays Driver, Vehicle & Night Permit status (without police checklist)
    mockConfirmedPassengerBooking = true
    await cdp.goto(`${DEV_BASE_URL}/passenger/bookings`)
    await sleep(500)
    assert.equal(await cdp.eval(`Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === 'CANCEL BOOKING')`), false, 'Confirmed ride must hide CANCEL BOOKING')
    assert.equal(await cdp.eval(`Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === 'Reject Driver')`), false, 'Confirmed ride must not expose clickable Reject Driver')
    const paxDriverCardText = await cdp.eval(`document.querySelector('[aria-label="Assigned driver details"]')?.textContent || ''`)
    assert.match(paxDriverCardText, /DEMO DRIVER · Test presence/)
    assert.match(paxDriverCardText, /Shivamogga Bus Stand, Karnataka/)
    await cdp.eval(`(() => {
      const details = document.querySelector('.ps5-optional-qr');
      if (details) details.open = true;
      const input = details?.querySelector('input');
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'opaque-passenger-qr-token');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const btn = Array.from(details?.querySelectorAll('button') || []).find((b) => b.textContent.includes('Verify driver QR'));
      btn?.click();
    })()`)
    await sleep(450)
    const paxPopup = await cdp.eval(`document.querySelector('.ps5-qr-modal')?.textContent || ''`)
    assert.match(paxPopup, /Driver & Vehicle QR Verification/)
    assert.match(paxPopup, /Partially verified/)
    assert.match(paxPopup, /Ramesh Gowda/)
    assert.match(paxPopup, /KA14AB1234/)
    assert.match(paxPopup, /PENDING/)
    assert.match(paxPopup, /NP-12345678/)
    assert.doesNotMatch(paxPopup, /Authorised police document checklist/)
    await cdp.eval(`document.querySelector('.ps5-qr-modal button[aria-label="Close verification popup"]')?.click()`)
    await sleep(150)
    mockConfirmedPassengerBooking = false

    // Test Police & Admin section navigation uniqueness, settled loading, and Police QR popup
    for (const [role, paths] of [
      ['police', ['/police/drivers', '/police/vehicles', '/police/night-permits', '/police/qr-verification', '/police/inspections', '/police/complaints', '/police']],
      ['admin', ['/admin/users', '/admin/verification', '/admin/fares', '/admin/stands', '/admin/rides', '/admin/cases', '/admin/reports', '/admin/audit-logs', '/admin']],
    ]) {
      await cdp.eval(`document.querySelector('.signout-button')?.click()`)
      await sleep(300)
      await signInMockRole(role)
      for (const navPath of paths) {
        await cdp.eval(`document.querySelector('a[href="${navPath}"]')?.click()`)
        await sleep(400)
        const state = await cdp.eval(`(() => ({
          titles: Array.from(document.querySelectorAll('.desk-record-stack .desk-panel-head h2')).map((el) => el.textContent.trim()),
          stuck: Array.from(document.querySelectorAll('.desk-record-stack .desk-status')).filter((el) => el.textContent.trim().toLowerCase() === 'loading').length,
          spinner: Boolean(document.querySelector('.state-spinner')),
        }))()`)
        assert.equal(state.spinner, false, `${navPath} stuck on session spinner`)
        assert.equal(state.stuck, 0, `${navPath} has stuck loading badge`)
        assert.equal(new Set(state.titles).size, state.titles.length, `Duplicate sections on ${navPath}`)
        if (navPath === '/police/qr-verification') {
          await cdp.eval(`(() => {
            const input = document.querySelector('.desk-form-grid input');
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            setter.call(input, 'opaque-police-qr-token');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            const btn = Array.from(document.querySelectorAll('.desk-form-grid button')).find((b) => b.textContent.includes('Verify QR with backend'));
            btn?.click();
          })()`)
          await sleep(450)
          const polPopup = await cdp.eval(`document.querySelector('.ps5-qr-modal')?.textContent || ''`)
          assert.match(polPopup, /Verified/)
          assert.match(polPopup, /APPROVED/)
          assert.match(polPopup, /KA14AB1234/)
          assert.match(polPopup, /NP-12345678/)
          assert.match(polPopup, /Authorised police document checklist/)
          await cdp.eval(`document.querySelector('.ps5-qr-modal button[aria-label="Close verification popup"]')?.click()`)
          await sleep(150)
        }
        if (navPath === '/police/complaints') {
          const policeDemoCount = await cdp.eval(`document.querySelectorAll('[data-demo-case]').length`)
          assert.equal(policeDemoCount, 4, 'Expected 4 DEMO records on Police Complaints & Emergencies')
          await cdp.eval(`(() => {
            const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Open details'));
            btn?.click();
          })()`)
          await sleep(200)
          await cdp.eval(`(() => {
            const panel = Array.from(document.querySelectorAll('.desk-panel')).find((p) => p.textContent.includes('Assigned case actions'));
            const select = panel.querySelector('select');
            const inputs = panel.querySelectorAll('input');
            const setSelect = (el, val) => {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
              setter.call(el, val);
              el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            const setInput = (el, val) => {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
              setter.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
            };
            setSelect(select, 'resolved');
            setInput(inputs[1], 'Police check completed and warning issued');
            const btn = Array.from(panel.querySelectorAll('button')).find((b) => b.textContent.includes('Update assigned complaint'));
            btn?.click();
          })()`)
          await sleep(450)
          const polResp = await cdp.eval(`Array.from(document.querySelectorAll('.desk-response')).map((el) => el.textContent).join(' | ')`)
          assert.match(polResp, /PS5-REAL-C002 status: resolved/)
        }
        if (navPath === '/admin/verification') {
          await cdp.eval(`(() => {
            const inputs = Array.from(document.querySelectorAll('.desk-form-grid input'));
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            setter.call(inputs[0], '66666666-6666-4666-8666-666666666661');
            inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
            const submitBtn = Array.from(document.querySelectorAll('.desk-form-grid button')).find((b) => b.textContent.includes('Submit trusted verification'));
            submitBtn?.click();
          })()`)
          await sleep(450)
          const failedBanner = await cdp.eval(`document.querySelector('.ps5-email-callout')?.textContent || ''`)
          assert.match(failedBanner, /Approval successful\. Email delivery failed/)
          await cdp.eval(`document.querySelector('.ps5-email-callout button')?.click()`)
          await sleep(450)
          const sentBanner = await cdp.eval(`document.querySelector('.ps5-email-callout')?.textContent || ''`)
          assert.match(sentBanner, /Approval successful\. Email sent successfully/)
        }
        if (navPath === '/admin/cases') {
          // Verify all 4 labelled DEMO cases + real cases, then test assignment, reassignment, notes, filter, and refresh persistence
          const casesInit = await cdp.eval(`(() => ({
            demoCards: document.querySelectorAll('[data-demo-case]').length,
            demoPanelText: document.querySelector('.ps5-demo-cases-panel')?.textContent || '',
            workText: document.querySelector('[aria-label="Complaints and emergencies directory"]')?.textContent || '',
          }))()`)
          assert.equal(casesInit.demoCards, 4, 'Expected exactly 4 DEMO records (2 complaints + 2 emergencies)')
          assert.match(casesInit.demoPanelText, /PS5-DEMO-C001[\s\S]*Overcharging[\s\S]*₹160[\s\S]*Assigned/)
          assert.match(casesInit.demoPanelText, /PS5-DEMO-C002[\s\S]*Driver behaviour[\s\S]*Under review/)
          assert.match(casesInit.demoPanelText, /PS5-DEMO-E001[\s\S]*Accident[\s\S]*Assigned/)
          assert.match(casesInit.demoPanelText, /PS5-DEMO-E002[\s\S]*Vehicle breakdown[\s\S]*Acknowledged/)
          assert.match(casesInit.workText, /PS5-REAL-C001/)
          assert.match(casesInit.workText, /PS5-REAL-E001/)

          // Open complaint details, assign to SI Kiran with status under_review & note
          await cdp.eval(`(() => {
            const rows = Array.from(document.querySelectorAll('[aria-label="Complaints and emergencies directory"] tbody tr'));
            const cRow = rows.find((r) => r.textContent.includes('PS5-REAL-C001'));
            cRow?.querySelector('button')?.click();
          })()`)
          await sleep(200)
          await cdp.eval(`(() => {
            const panel = Array.from(document.querySelectorAll('.desk-panel')).find((p) => p.textContent.includes('Complaint & emergency assignment'));
            const selects = panel.querySelectorAll('select');
            const inputs = panel.querySelectorAll('input');
            const setInput = (el, val) => {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
              setter.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
            };
            const setSelect = (el, val) => {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
              setter.call(el, val);
              el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            setSelect(selects[0], 'under_review');
            setSelect(selects[1], '${mockUsers.police.id}');
            setInput(inputs[1], 'Assigned to SI Kiran for fare check');
            const btn = Array.from(panel.querySelectorAll('button')).find((b) => b.textContent.includes('Update & assign complaint'));
            btn?.click();
          })()`)
          await sleep(450)
          // Reassign to second police officer ASI Priya, then restore to mockUsers.police.id so Police E2E can verify it
          await cdp.eval(`(() => {
            const panel = Array.from(document.querySelectorAll('.desk-panel')).find((p) => p.textContent.includes('Complaint & emergency assignment'));
            const selects = panel.querySelectorAll('select');
            const setSelect = (el, val) => {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
              setter.call(el, val);
              el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            setSelect(selects[1], '${secondPoliceId}');
            const btn = Array.from(panel.querySelectorAll('button')).find((b) => b.textContent.includes('Update & assign complaint'));
            btn?.click();
          })()`)
          await sleep(350)
          const reassignedText = await cdp.eval(`document.querySelector('[aria-label="Complaints and emergencies directory"]')?.textContent || ''`)
          assert.match(reassignedText, /ASI Priya Patil/)

          // Open emergency details, assign to police responder SI Kiran with investigating & note
          await cdp.eval(`(() => {
            const rows = Array.from(document.querySelectorAll('[aria-label="Complaints and emergencies directory"] tbody tr'));
            const eRow = rows.find((r) => r.textContent.includes('PS5-REAL-E001'));
            eRow?.querySelector('button')?.click();
          })()`)
          await sleep(200)
          await cdp.eval(`(() => {
            const panel = Array.from(document.querySelectorAll('.desk-panel')).find((p) => p.textContent.includes('Complaint & emergency assignment'));
            const selects = panel.querySelectorAll('select');
            const inputs = panel.querySelectorAll('input');
            const setInput = (el, val) => {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
              setter.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
            };
            const setSelect = (el, val) => {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
              setter.call(el, val);
              el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            setSelect(selects[2], 'investigating');
            setSelect(selects[3], '${mockUsers.police.id}');
            setInput(inputs[3], 'Patrol unit dispatched to junction');
            const btn = Array.from(panel.querySelectorAll('button')).find((b) => b.textContent.includes('Update & assign emergency'));
            btn?.click();
          })()`)
          await sleep(450)

          // Full page reload persistence check + open details check
          await cdp.goto(`${DEV_BASE_URL}/admin/cases`)
          await sleep(500)
          await cdp.eval(`(() => {
            const rows = Array.from(document.querySelectorAll('[aria-label="Complaints and emergencies directory"] tbody tr'));
            rows.find((r) => r.textContent.includes('PS5-REAL-E001'))?.querySelector('button')?.click();
          })()`)
          await sleep(250)
          const persistedAdminText = await cdp.eval(`document.querySelector('[aria-label="Emergency details"]')?.textContent || ''`)
          assert.match(persistedAdminText, /Patrol unit dispatched to junction/)
          assert.match(persistedAdminText, /Traffic Inspector Kiran/)
        }
        if (navPath === '/admin/rides') {
          const demoReceipts = await cdp.eval(`(() => {
            const panel = document.querySelector('.ps5-demo-receipts-panel');
            const card1 = panel?.querySelector('[data-demo-receipt="PS5-DEMO-001"]')?.textContent || '';
            const card2 = panel?.querySelector('[data-demo-receipt="PS5-DEMO-002"]')?.textContent || '';
            return { hasPanel: Boolean(panel), panelText: panel?.textContent || '', card1, card2 };
          })()`)
          assert.equal(demoReceipts.hasPanel, true, 'Missing DEMO Fare Receipts panel on /admin/rides')
          assert.match(demoReceipts.panelText, /DEMO ONLY/)
          assert.match(demoReceipts.card1, /PS5-DEMO-001/)
          assert.match(demoReceipts.card1, /DEMO/)
          assert.match(demoReceipts.card1, /6 km/)
          assert.match(demoReceipts.card1, /₹160\.00/)
          assert.match(demoReceipts.card1, /₹0\.00/)
          assert.match(demoReceipts.card1, /UPI/)
          assert.match(demoReceipts.card1, /Paid/)
          assert.match(demoReceipts.card1, /Completed/)
          assert.match(demoReceipts.card2, /PS5-DEMO-002/)
          assert.match(demoReceipts.card2, /DEMO/)
          assert.match(demoReceipts.card2, /3 km/)
          assert.match(demoReceipts.card2, /₹80\.00/)
          assert.match(demoReceipts.card2, /₹24\.00/)
          assert.match(demoReceipts.card2, /30%/)
          assert.match(demoReceipts.card2, /₹104\.00/)
          assert.match(demoReceipts.card2, /Cash/)
          assert.match(demoReceipts.card2, /Paid/)
          assert.match(demoReceipts.card2, /Completed/)
        } else {
          const leakedPanelCount = await cdp.eval(`document.querySelectorAll('.ps5-demo-receipts-panel').length`)
          assert.equal(leakedPanelCount, 0, `Admin DEMO receipts panel must not appear on ${navPath}`)
        }
      }
    }

    assert.deepEqual(cdp.consoleErrors, [], `Browser console errors detected in StrictMode suite: ${cdp.consoleErrors.join(' | ')}`)
    assert.deepEqual(cdp.pageErrors, [], `Uncaught browser page errors detected in StrictMode suite: ${cdp.pageErrors.join(' | ')}`)

    console.log('Browser E2E passed: 33 preview routes + StrictMode 4-role live-mocked dashboard/navigation/error/retry/double-click checks, 0 console/page errors.')
  } finally {
    try { ws?.close() } catch { /* ignore */ }
    for (const proc of [chromeProc, previewProc, devProc]) {
      if (!proc?.pid) continue
      try {
        if (process.platform === 'win32') {
          execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
        } else {
          proc.kill('SIGKILL')
        }
      } catch { /* ignore */ }
    }
    try { fs.rmSync(tmpProfile, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

await main()

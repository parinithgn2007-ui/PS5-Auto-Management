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
    const mockUsers = {
      driver: { id: '11111111-1111-4111-8111-111111111111', email: 'driver@ps5.test', name: 'Test Auto Driver' },
      passenger: { id: '22222222-2222-4222-8222-222222222222', email: 'passenger@ps5.test', name: 'Test Passenger' },
      police: { id: '33333333-3333-4333-8333-333333333333', email: 'police@ps5.test', name: 'Traffic Inspector' },
      admin: { id: '44444444-4444-4444-8444-444444444444', email: 'admin@ps5.test', name: 'District Admin' },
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
        if (table === 'drivers') {
          await fulfill(200, [{
            id: '66666666-6666-4666-8666-666666666661',
            status: 'pending',
            police_reviewed_at: null,
            verified_at: null,
            suspended_at: null,
            created_at: '2026-12-29T10:00:00Z',
          }], [{ name: 'Content-Range', value: '0-0/1' }])
          return
        }
        await fulfill(200, isSingle ? null : [], [{ name: 'Content-Range', value: '*/0' }])
        return
      }
      if (u.pathname === '/functions/v1/ride-booking') {
        rideBookingCalls += 1
        await sleep(80)
        await fulfill(201, { ok: true, bookingId: '77777777-7777-4777-8777-777777777771', status: 'offering' })
        return
      }
      if (u.pathname === '/functions/v1/ride-workflow') {
        await fulfill(200, { ok: true, booking: null, assignment: null })
        return
      }
      if (u.pathname === '/functions/v1/admin-operations') {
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
    await cdp.eval(`document.querySelector('a[href="/passenger/bookings"]')?.click()`)
    await sleep(400)
    const bookingsStatus = await cdp.eval(`document.body.textContent || ''`)
    assert.match(bookingsStatus, /No active or recent booking/)

    // Test Police & Admin section navigation uniqueness & settled loading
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

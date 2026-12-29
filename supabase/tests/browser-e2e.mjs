import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(import.meta.dirname, '../..')
const webRoot = path.join(projectRoot, 'web')
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const PREVIEW_PORT = 4179
const CDP_PORT = 9229
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}`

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
  let chromeProc = null
  let ws = null

  try {
    await waitForHttp(`${BASE_URL}/login`, 15_000)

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

    console.log('Browser E2E passed: 33 route checks (desktop+mobile), cross-role Passenger->Driver->OTP flow, Police QR sim, 0 console/page errors.')
  } finally {
    try { ws?.close() } catch { /* ignore */ }
    for (const proc of [chromeProc, previewProc]) {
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

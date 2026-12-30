import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'

const projectRoot = path.resolve(import.meta.dirname, '../..')
const functionsRoot = path.join(projectRoot, 'supabase/functions')
const migrationPath = path.join(projectRoot, 'supabase/migrations/20261230020000_phase5_backend_workflows.sql')
const dispatchMigrationPath = path.join(projectRoot, 'supabase/migrations/20261229210000_bookings_offers_rides_otp.sql')
const identityMigrationPath = path.join(projectRoot, 'supabase/migrations/20261229170000_identity_and_roles.sql')

function listTypeScriptFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    return entry.isDirectory() ? listTypeScriptFiles(entryPath) : entryPath.endsWith('.ts') ? [entryPath] : []
  })
}

test('Edge Function TypeScript files parse and transpile without syntax errors', () => {
  const files = listTypeScriptFiles(functionsRoot)
  assert.ok(files.length > 0)
  const errors = []
  for (const fileName of files) {
    const source = fs.readFileSync(fileName, 'utf8')
    try { stripTypeScriptTypes(source, { mode: 'strip', sourceUrl: path.relative(projectRoot, fileName) }) }
    catch (error) { errors.push(`${path.relative(projectRoot, fileName)}: ${error instanceof Error ? error.message : 'parse error'}`) }
  }
  assert.deepEqual(errors, [])
})
test('Phase 5 SQL function dollar quotes are balanced', () => {
  const source = fs.readFileSync(migrationPath, 'utf8')
  const tags = [...source.matchAll(/\$[A-Za-z_]*\$/g)].map((match) => match[0])
  const counts = new Map()
  for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  for (const [tag, count] of counts) assert.equal(count % 2, 0, `Unbalanced SQL dollar quote ${tag}`)
  assert.ok(tags.length > 0)
})
test('driver dispatch candidates require the database active driver role', () => {
  const source = fs.readFileSync(dispatchMigrationPath, 'utf8')
  const match = source.match(/CREATE OR REPLACE FUNCTION public\.list_next_driver_candidates\(p_booking_id uuid\)([\s\S]*?)\$function\$;/i)
  assert.ok(match, 'list_next_driver_candidates definition must exist')
  const definition = match[0]
  assert.match(definition, /SECURITY DEFINER\s+SET search_path\s*=\s*''/i)
  assert.match(definition, /JOIN public\.user_roles\s+ur\s+ON\s+ur\.user_id\s*=\s*d\.user_id\s+AND\s+ur\.role\s*=\s*'driver'\s+AND\s+ur\.revoked_at\s+IS\s+NULL/i)
  assert.match(source, /REVOKE ALL ON FUNCTION public\.list_next_driver_candidates\(uuid\) FROM PUBLIC, anon, authenticated;/i)
  assert.match(source, /GRANT EXECUTE ON FUNCTION public\.list_next_driver_candidates\(uuid\) TO service_role;/i)
  assert.doesNotMatch(definition, /p_role|p_driver_role|role_claim/i)

  const phase5Source = fs.readFileSync(migrationPath, 'utf8')
  assert.match(phase5Source, /CREATE OR REPLACE FUNCTION public\.offer_next_driver\(p_booking_id uuid\)[\s\S]*?public\.list_next_driver_candidates\(p_booking_id\)/i)
})

test('M1 identity source provides the columns and role constraint used by dispatch', () => {
  const source = fs.readFileSync(identityMigrationPath, 'utf8')
  assert.match(source, /CREATE TABLE IF NOT EXISTS public\.profiles\s*\([\s\S]*?id uuid PRIMARY KEY REFERENCES auth\.users\s*\(id\)/i)
  assert.match(source, /CREATE TABLE IF NOT EXISTS public\.user_roles\s*\([\s\S]*?user_id uuid NOT NULL REFERENCES public\.profiles\s*\(id\)[\s\S]*?role text NOT NULL\s+CHECK \(role IN \('admin', 'police', 'driver', 'passenger'\)\)/i)
  assert.match(source, /revoked_at timestamptz/i)
  assert.match(source, /user_roles_one_active_role_per_user_idx[\s\S]*?WHERE revoked_at IS NULL/i)
})

test('M10 rejects approval of expired documents and permits unmatched webhook reconciliation', () => {
  const source = fs.readFileSync(migrationPath, 'utf8')
  assert.equal((source.match(/p_decision <> 'approve' OR expires_on IS NULL/g) ?? []).length, 2)

  const webhook = source.match(/CREATE OR REPLACE FUNCTION public\.apply_razorpay_webhook_event\([\s\S]*?\$function\$;/i)
  assert.ok(webhook, 'apply_razorpay_webhook_event definition must exist')
  assert.match(webhook[0], /v_existing_event\.processing_result <> 'unmatched'/i)
  assert.match(webhook[0], /provider_order_reference IS DISTINCT FROM p_order_reference/i)
  assert.match(webhook[0], /SET processing_result = 'processing', processed_at = NULL/i)
})

test('document approval is restricted to active police and audited as a police action', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8')
  for (const name of ['police_review_driver_document', 'police_review_vehicle_document']) {
    const match = sql.match(new RegExp('CREATE OR REPLACE FUNCTION public\\.' + name + '\\([\\s\\S]*?\\$function\\$;', 'i'))
    assert.ok(match, name + ' definition must exist')
    assert.match(match[0], /ur\.role = 'police' AND ur\.revoked_at IS NULL/i)
    assert.doesNotMatch(match[0], /ur\.role = 'admin'/i)
    assert.match(sql, new RegExp('REVOKE ALL ON FUNCTION public\\.' + name + '\\(uuid, uuid, text, text\\) FROM PUBLIC, anon, authenticated;', 'i'))
    assert.match(sql, new RegExp('GRANT EXECUTE ON FUNCTION public\\.' + name + '\\(uuid, uuid, text, text\\) TO service_role;', 'i'))
  }
  assert.match(sql, /VALUES \(NEW\.reviewed_by, 'police',/i)

  const edge = fs.readFileSync(path.join(functionsRoot, 'driver-vehicle-admin/index.ts'), 'utf8')
  assert.match(edge, /case 'police_review_driver_document':[\s\S]*?requireRole\(context, \['police'\]\)[\s\S]*?police_review_driver_document/)
  assert.match(edge, /case 'police_review_vehicle_document':[\s\S]*?requireRole\(context, \['police'\]\)[\s\S]*?police_review_vehicle_document/)
})

test('web dashboards keep four protected role routes and isolated local demo state', () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const router = fs.readFileSync(path.join(webRoot, 'app/router.tsx'), 'utf8')
  const workspace = fs.readFileSync(path.join(webRoot, 'pages/RoleWorkspacePage.tsx'), 'utf8')
  const demo = fs.readFileSync(path.join(webRoot, 'components/common/DemoWorkflow.tsx'), 'utf8')
  const store = fs.readFileSync(path.join(webRoot, 'components/common/demo-workflow-store.ts'), 'utf8')
  const liveData = fs.readFileSync(path.join(webRoot, 'components/common/LiveData.tsx'), 'utf8')

  assert.match(router, /roleNames\.map/)
  assert.match(router, /ProtectedRoute allowedRoles=\{\[role\]\}/)
  assert.match(router, /RoleWorkspacePage role=\{role as RoleKey\}/)
  assert.match(router, /path: '\/preview\/:role'/)
  assert.match(workspace, /invokeAuthenticatedEdgeFunction/)
  assert.doesNotMatch(workspace, /\.from\([^)]*\)\.(insert|update|upsert|delete)\(/i)
  assert.match(liveData, /\.select\(source\.columns\)/)
  assert.match(store, /localStorage/)
  assert.match(demo, /Simulation only/)
  assert.doesNotMatch(demo, /import\s+\{\s*supabase\s*\}|functions\.invoke|invokeAuthenticatedEdgeFunction/)
  assert.match(demo, /from '\.\/demo-workflow-store'/)
  assert.match(store, /DEMO_STORAGE_KEY = 'ps5-local-demo-workflow-v1'/)
})

test('Passenger demo booking is visible to Driver and acceptance is shared back to Passenger', async () => {
  const storePath = path.join(projectRoot, 'web/src/components/common/demo-workflow-store.ts')
  const storeSource = fs.readFileSync(storePath, 'utf8')
  const storeModule = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(storeSource, { mode: 'strip' })).toString('base64')}`)
  const listeners = new Map()
  const values = new Map()
  const previousWindow = globalThis.window
  globalThis.window = {
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name) => listeners.delete(name),
    dispatchEvent: (event) => { listeners.get(event.type)?.(event); return true },
  }
  try {
    const passengerWrite = storeModule.updateDemoState((state) => storeModule.createDemoBooking(state, 'Market Road', 'Bus Stand', 'demo-ride-1', '2026-12-29T10:00:00.000Z'))
    assert.equal(passengerWrite.persisted, true)
    assert.equal(storeModule.DEMO_STORAGE_KEY, 'ps5-local-demo-workflow-v1')

    const driverInbox = storeModule.readDemoState()
    assert.equal(driverInbox.ride?.pickup, 'Market Road')
    assert.equal(driverInbox.ride?.destination, 'Bus Stand')
    assert.equal(driverInbox.ride?.status, 'requested')

    const driverWrite = storeModule.updateDemoState((state) => storeModule.acceptDemoBooking(state, 'demo-accept-1', '2026-12-29T10:01:00.000Z'))
    assert.equal(driverWrite.persisted, true)

    const passengerView = storeModule.readDemoState()
    assert.equal(passengerView.ride?.id, 'demo-ride-1')
    assert.equal(passengerView.ride?.status, 'driver_accepted')
    assert.match(passengerView.events[0].message, /simulated locally/)

    const passengerCannotCancelAfterAcceptance = storeModule.cancelDemoPassengerBooking(passengerView, 'too-late', '2026-12-29T10:02:00.000Z')
    assert.equal(passengerCannotCancelAfterAcceptance.ride?.status, 'driver_accepted')
    const driverWithdrawal = storeModule.withdrawDemoDriverOffer(passengerView, 'demo-withdraw-1', '2026-12-29T10:03:00.000Z')
    assert.equal(driverWithdrawal.ride?.status, 'requested')
    const passengerCancellation = storeModule.cancelDemoPassengerBooking(driverWithdrawal, 'demo-cancel-1', '2026-12-29T10:04:00.000Z')
    assert.equal(passengerCancellation.ride?.status, 'cancelled')
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('all Admin sections map to distinct protected and preview workspace content', () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const navigation = fs.readFileSync(path.join(webRoot, 'types/navigation.ts'), 'utf8')
  const router = fs.readFileSync(path.join(webRoot, 'app/router.tsx'), 'utf8')
  const preview = fs.readFileSync(path.join(webRoot, 'pages/PreviewPage.tsx'), 'utf8')
  const workspace = fs.readFileSync(path.join(webRoot, 'pages/RoleWorkspacePage.tsx'), 'utf8')
  const demo = fs.readFileSync(path.join(webRoot, 'components/common/DemoWorkflow.tsx'), 'utf8')
  const sections = ['', 'users', 'verification', 'fares', 'stands', 'rides', 'cases', 'reports', 'audit-logs']

  for (const section of sections) {
    if (section) assert.match(navigation, new RegExp(`path: '${section}'`))
    const sectionPattern = section ? new RegExp(`(?:^|\\n)\\s*['"]?${section}['"]?:`, 'm') : /(?:^|\n)\s*['"]{2}:/m
    assert.match(demo, sectionPattern, `Admin demo section ${section || 'overview'} must have its own sample content`)
  }
  assert.match(router, /roleConfig\[role\]\.items\.map[\s\S]*?section=\{item\.path\}/)
  assert.match(router, /ProtectedRoute allowedRoles=\{\[role\]\}/)
  assert.match(preview, /RoleWorkspacePage role=\{role\} section=\{section\} preview/)
  assert.match(workspace, /config\.items\.find\(\(entry\) => entry\.path === section\)/)
  assert.match(workspace, /adminSectionDescriptions\[section\]/)
  assert.match(demo, /illustrative sample data · not Supabase records/)
  assert.match(demo, /Save local demo note/)
})

test('every Police section has distinct demo content and remains on protected or preview route wiring', async () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const navigation = fs.readFileSync(path.join(webRoot, 'types/navigation.ts'), 'utf8')
  const router = fs.readFileSync(path.join(webRoot, 'app/router.tsx'), 'utf8')
  const preview = fs.readFileSync(path.join(webRoot, 'pages/PreviewPage.tsx'), 'utf8')
  const workspace = fs.readFileSync(path.join(webRoot, 'pages/RoleWorkspacePage.tsx'), 'utf8')
  const demo = fs.readFileSync(path.join(webRoot, 'components/common/DemoWorkflow.tsx'), 'utf8')
  const roleData = fs.readFileSync(path.join(webRoot, 'components/common/role-data.ts'), 'utf8')
  const contentSource = fs.readFileSync(path.join(webRoot, 'components/common/police-demo-content.ts'), 'utf8')
  const policeContent = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(contentSource, { mode: 'strip' })).toString('base64')}`)
  const sections = ['', 'drivers', 'vehicles', 'night-permits', 'qr-verification', 'inspections', 'complaints']

  assert.deepEqual(Object.keys(policeContent.policeDemoSections), sections)
  const titles = sections.map((section) => policeContent.policeDemoSections[section].title)
  assert.equal(new Set(titles).size, sections.length, 'every Police route must have a distinct section title')
  for (const section of sections) {
    if (section) assert.match(navigation, new RegExp(`path: '${section}'`))
    assert.ok(policeContent.policeDemoSections[section].rows.length > 0, `Police section ${section || 'overview'} needs illustrative records`)
  }
  assert.equal(policeContent.policeDemoSections['qr-verification'].qrMode, true)
  assert.match(demo, /role === 'police' && <PoliceDemoSection section=\{section\}/)
  assert.match(demo, /simulated response only; no QR token was sent or verified/)
  assert.match(router, /ProtectedRoute allowedRoles=\{\[role\]\}/)
  assert.match(preview, /RoleWorkspacePage role=\{role\} section=\{section\} preview/)
  assert.match(workspace, /policeSectionDescriptions\[section\]/)
  for (const section of ['drivers', 'vehicles', 'night-permits', 'inspections', 'complaints']) {
    assert.match(roleData, new RegExp(`'police:${section}'`), `Police live RLS source for ${section} should remain mapped`)
  }
})

test('all four role route tables resolve every section to direct and preview URLs with active navigation', async () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const navSource = fs.readFileSync(path.join(webRoot, 'types/navigation.ts'), 'utf8')
  const navigation = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(navSource, { mode: 'strip' })).toString('base64')}`)
  const router = fs.readFileSync(path.join(webRoot, 'app/router.tsx'), 'utf8')
  const preview = fs.readFileSync(path.join(webRoot, 'pages/PreviewPage.tsx'), 'utf8')
  const sidebar = fs.readFileSync(path.join(webRoot, 'components/layout/Sidebar.tsx'), 'utf8')
  const routes = []

  for (const role of navigation.roleNames) {
    const sections = navigation.roleConfig[role].items
    assert.equal(sections[0].path, '', `${role} must have an index overview`)
    assert.equal(new Set(sections.map((item) => item.path)).size, sections.length, `${role} section paths must be unique`)
    for (const section of sections) {
      const suffix = section.path ? `/${section.path}` : ''
      routes.push(`/${role}${suffix}`, `/preview/${role}${suffix}`)
    }
  }

  assert.equal(routes.length, 58, 'all 29 sections must have protected and preview URLs')
  assert.match(router, /createBrowserRouter/)
  assert.match(router, /path: '\/' \+ role/)
  assert.match(router, /roleConfig\[role\]\.items\.map\(\(item, index\)/)
  assert.match(router, /index: index === 0/)
  assert.match(router, /path: item\.path/)
  assert.match(router, /path: '\/preview\/:role'/)
  assert.match(router, /path: '\*', element: <Navigate to='\/' replace \/>/)
  assert.match(preview, /useParams\(\)/)
  assert.match(preview, /roleConfig\[role\]\.items\.some\(\(item\) => item\.path === section\)/)
  assert.match(preview, /Navigate to=\{'\/preview\/' \+ role\}/)
  assert.match(sidebar, /<NavLink/)
  assert.match(sidebar, /end=\{index === 0\}/)
  assert.match(sidebar, /item\.path \? `\/\$\{item\.path\}` : ''/)
})

test('Driver and Passenger demos provide distinct content for every configured section', async () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const navSource = fs.readFileSync(path.join(webRoot, 'types/navigation.ts'), 'utf8')
  const navigation = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(navSource, { mode: 'strip' })).toString('base64')}`)
  const dataSource = fs.readFileSync(path.join(webRoot, 'components/common/role-demo-content.ts'), 'utf8')
  const data = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(dataSource, { mode: 'strip' })).toString('base64')}`)
  const demo = fs.readFileSync(path.join(webRoot, 'components/common/DemoWorkflow.tsx'), 'utf8')
  const roleData = fs.readFileSync(path.join(webRoot, 'components/common/role-data.ts'), 'utf8')

  for (const role of ['driver', 'passenger']) {
    const content = role === 'driver' ? data.driverDemoSections : data.passengerDemoSections
    const configuredSections = navigation.roleConfig[role].items.map((item) => item.path)
    assert.deepEqual(Object.keys(content), configuredSections)
    assert.equal(new Set(Object.values(content).map((item) => item.title)).size, configuredSections.length, `${role} sections need distinct titles`)
    for (const section of configuredSections) {
      assert.ok(content[section].rows.length > 0, `${role}/${section || 'overview'} needs section-specific illustrative content`)
    }
    assert.match(roleData, new RegExp(`'${role}:'`), `${role} needs an RLS-scoped overview source`)
  }
  assert.match(demo, /section === 'ride-requests'/)
  assert.match(demo, /section === 'bookings'/)
  assert.match(demo, /section === 'rides'/)
  assert.match(demo, /section === 'book'/)
  assert.match(demo, /role === 'driver' \|\| role === 'passenger'\) && <RoleDemoSection/)
  assert.match(demo, /DEMO MODE · illustrative sample data · not live account records/)
})

test('live action buttons use existing Edge Function contracts and do not write protected tables from React', () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const workspace = fs.readFileSync(path.join(webRoot, 'pages/RoleWorkspacePage.tsx'), 'utf8')
  const liveData = fs.readFileSync(path.join(webRoot, 'components/common/LiveData.tsx'), 'utf8')
  const functions = {
    driverAdmin: fs.readFileSync(path.join(functionsRoot, 'driver-vehicle-admin/index.ts'), 'utf8'),
    permits: fs.readFileSync(path.join(functionsRoot, 'permit-qr/index.ts'), 'utf8'),
    rides: fs.readFileSync(path.join(functionsRoot, 'ride-workflow/index.ts'), 'utf8'),
    booking: fs.readFileSync(path.join(functionsRoot, 'ride-booking/index.ts'), 'utf8'),
    citizens: fs.readFileSync(path.join(functionsRoot, 'citizen-services/index.ts'), 'utf8'),
    payments: fs.readFileSync(path.join(functionsRoot, 'payments/index.ts'), 'utf8'),
  }

  for (const action of ['admin_verify_driver', 'admin_verify_vehicle', 'police_review_driver_document', 'police_review_vehicle_document', 'driver_presence']) assert.match(workspace, new RegExp(action))
  for (const action of ['decide_permit', 'verify_qr', 'request_permit', 'issue_qr']) assert.match(functions.permits, new RegExp(`action === '${action}'`))
  for (const action of ['respond_offer', 'reject_offer', 'confirm_offer', 'cancel', 'issue_pickup_otp', 'verify_pickup_otp']) assert.match(functions.rides, new RegExp(`action === '${action}'`))
  assert.match(functions.booking, /getTrustedRoadRoute/)
  assert.match(functions.citizens, /action === 'submit_grievance'/)
  assert.match(functions.citizens, /action === 'report_emergency'/)
  assert.match(functions.payments, /action === 'collect_cash'/)
  assert.match(functions.payments, /action === 'dispute_cash_collection'/)
  assert.doesNotMatch(workspace + liveData, /\.from\([^)]*\)\.(insert|update|upsert|delete)\(/i)
  assert.match(workspace, /onCompleted\(\)/)
  assert.match(liveData, /refreshToken/)
  assert.match(liveData, /catch \(error\)/)
})

test('every section has a live read source or an explicit endpoint boundary, with responsive styles', async () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const navSource = fs.readFileSync(path.join(webRoot, 'types/navigation.ts'), 'utf8')
  const navigation = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(navSource, { mode: 'strip' })).toString('base64')}`)
  const roleDataSource = fs.readFileSync(path.join(webRoot, 'components/common/role-data.ts'), 'utf8')
  const roleData = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(roleDataSource, { mode: 'strip' })).toString('base64')}`)
  const styles = fs.readFileSync(path.join(webRoot, 'styles/role-dashboard.css'), 'utf8')
  const overviewRoles = new Set(['admin', 'police'])
  const explicitNoRead = new Set(['admin:users', 'admin:rides', 'admin:reports', 'police:qr-verification', 'driver:availability', 'passenger:book'])

  for (const role of navigation.roleNames) {
    for (const item of navigation.roleConfig[role].items) {
      const key = `${role}:${item.path}`
      if (!item.path && overviewRoles.has(role)) continue
      assert.ok(roleData.getLiveSources(role, item.path).length > 0 || explicitNoRead.has(key), `${key} needs RLS source data or an explicit unavailable boundary`)
    }
  }
  assert.match(styles, /@media\(max-width:700px\)/)
  assert.match(styles, /@media\(max-width:420px\)/)
})

test('complete live Edge Function contracts and safe column-level grants are preserved', () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const workspace = fs.readFileSync(path.join(webRoot, 'pages/RoleWorkspacePage.tsx'), 'utf8')
  const roleData = fs.readFileSync(path.join(webRoot, 'components/common/role-data.ts'), 'utf8')
  const docAccess = fs.readFileSync(path.join(functionsRoot, 'document-access/index.ts'), 'utf8')
  const driverAdmin = fs.readFileSync(path.join(functionsRoot, 'driver-vehicle-admin/index.ts'), 'utf8')

  for (const action of ['admin_assign_vehicle', 'police_review_driver', 'police_review_vehicle']) {
    assert.match(workspace, new RegExp(action))
    assert.match(driverAdmin, new RegExp(`case '${action}':`))
  }
  assert.match(workspace, /'document-access'/)
  assert.match(workspace, /action: 'grant'/)
  assert.match(workspace, /action: 'revoke'/)
  assert.match(docAccess, /if \(action === 'grant'\)/)
  assert.match(docAccess, /if \(action === 'revoke'\)/)
  assert.match(workspace, /extractEdgeFunctionError/)
  assert.match(workspace, /createClientUuid/)

  // Guard against selecting columns revoked from ordinary authenticated clients.
  assert.doesNotMatch(roleData, /table: 'drivers'[^}]*is_online/)
  assert.doesNotMatch(roleData, /table: 'fare_rules'[^}]*authority_approval_reference/)
  assert.doesNotMatch(roleData, /table: 'night_permits'[^}]*decision_note/)
})

test('demo workflow store handles decline, passenger confirm/reject, OTP issue, verify, and 5-attempt lockout', async () => {
  const storePath = path.join(projectRoot, 'web/src/components/common/demo-workflow-store.ts')
  const storeSource = fs.readFileSync(storePath, 'utf8')
  const store = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(storeSource, { mode: 'strip' })).toString('base64')}`)

  let state = store.emptyDemoState()
  state = store.createDemoBooking(state, 'Bus Stand', 'Railway Station', 'demo-2', '2026-12-29T11:00:00.000Z')
  state = store.declineDemoDriverOffer(state, 'evt-decline', '2026-12-29T11:00:10.000Z')
  assert.equal(state.ride?.status, 'requested')

  state = store.acceptDemoBooking(state, 'evt-accept', '2026-12-29T11:00:20.000Z')
  assert.equal(state.ride?.status, 'driver_accepted')

  state = store.rejectDemoDriverOffer(state, 'evt-p-reject', '2026-12-29T11:00:30.000Z')
  assert.equal(state.ride?.status, 'requested')

  state = store.acceptDemoBooking(state, 'evt-accept-2', '2026-12-29T11:00:40.000Z')
  state = store.confirmDemoOffer(state, 'evt-confirm', '2026-12-29T11:00:50.000Z')
  assert.equal(state.ride?.status, 'confirmed')

  state = store.issueDemoPickupCode(state, 'evt-otp', '482910', '2026-12-29T11:01:00.000Z')
  assert.equal(state.ride?.status, 'otp_issued')
  assert.equal(state.ride?.otp, '482910')

  const matched = store.verifyDemoPickupCode(state, '482910', 'evt-match', '2026-12-29T11:01:10.000Z')
  assert.equal(matched.ride?.status, 'in_progress')
  assert.equal(matched.ride?.otp, undefined)

  let lockedState = state
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    lockedState = store.verifyDemoPickupCode(lockedState, '000000', `evt-bad-${attempt}`, `2026-12-29T11:02:0${attempt}.000Z`)
  }
  assert.equal(lockedState.ride?.otpAttempts, 5)
  assert.equal(lockedState.ride?.otpLocked, true)
  const postLock = store.verifyDemoPickupCode(lockedState, '482910', 'evt-after-lock', '2026-12-29T11:03:00.000Z')
  assert.equal(postLock.ride?.status, 'otp_issued')
})

test('edge function utilities decode JSON errors, generate UUIDs, and summarize responses', async () => {
  const utilsPath = path.join(projectRoot, 'web/src/components/common/edge-function-utils.ts')
  const utilsSource = fs.readFileSync(utilsPath, 'utf8')
  const utils = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(utilsSource, { mode: 'strip' })).toString('base64')}`)

  assert.match(utils.createClientUuid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  const httpError = {
    message: 'Edge Function returned a non-2xx status code',
    context: new Response(JSON.stringify({ error: 'The road route exceeds the 10 km limit', code: 'route_too_long' }), { status: 422 }),
  }
  assert.equal(await utils.extractEdgeFunctionError(httpError), 'The road route exceeds the 10 km limit (route_too_long)')
  assert.equal(await utils.extractEdgeFunctionError(new Error('Network offline')), 'Network offline')
  assert.match(utils.summarizeActionResponse({ pickupOtp: '123456', expiresInSeconds: 300 }), /123456/)
  assert.match(utils.summarizeActionResponse({ grantId: 'g-1', expiresAt: '2026-12-30T10:00:00.000Z' }), /g-1/)
})

test('M11 live-portal migration has balanced dollar quotes and restricted SECURITY DEFINER RPCs', () => {
  const m11Path = path.join(projectRoot, 'supabase/migrations/20261230030000_live_portal_contracts.sql')
  const sql = fs.readFileSync(m11Path, 'utf8')
  const tags = [...sql.matchAll(/\$[A-Za-z_]*\$/g)].map((match) => match[0])
  const counts = new Map()
  for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  for (const [tag, count] of counts) assert.equal(count % 2, 0, `Unbalanced SQL dollar quote ${tag}`)

  const expectedRpcs = [
    'verify_driver_qr_details',
    'verify_passenger_driver_qr',
    'driver_upsert_profile',
    'driver_register_vehicle',
    'driver_record_document_metadata',
    'admin_list_users',
    'admin_set_user_role',
    'admin_set_account_status',
    'admin_propose_fare_rule',
    'admin_activate_fare_rule',
    'admin_upsert_auto_stand',
    'admin_update_grievance',
    'admin_update_emergency',
    'admin_operational_summary',
    'admin_list_rides_and_payments',
    'police_create_inspection',
    'police_record_violation',
    'police_apply_enforcement_action',
    'police_update_assigned_grievance',
    'police_update_assigned_emergency',
  ]
  for (const rpc of expectedRpcs) {
    assert.match(sql, new RegExp(`CREATE OR REPLACE FUNCTION public\\.${rpc}\\([\\s\\S]*?SECURITY DEFINER\\s+SET search_path = ''`, 'i'), `${rpc} must be SECURITY DEFINER with empty search_path`)
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${rpc}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`, 'i'), `${rpc} must revoke public/authenticated execute`)
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${rpc}\\([^)]*\\) TO service_role;`, 'i'), `${rpc} must grant execute to service_role`)
  }
})

test('new Edge Functions, Leaflet map, QR scanner/display, GPS publisher, and Realtime hooks are wired', () => {
  const adminOps = fs.readFileSync(path.join(functionsRoot, 'admin-operations/index.ts'), 'utf8')
  const policeOps = fs.readFileSync(path.join(functionsRoot, 'police-operations/index.ts'), 'utf8')
  const permitQr = fs.readFileSync(path.join(functionsRoot, 'permit-qr/index.ts'), 'utf8')
  const rideWorkflow = fs.readFileSync(path.join(functionsRoot, 'ride-workflow/index.ts'), 'utf8')
  const configToml = fs.readFileSync(path.join(projectRoot, 'supabase/config.toml'), 'utf8')
  const workspace = fs.readFileSync(path.join(projectRoot, 'web/src/pages/RoleWorkspacePage.tsx'), 'utf8')
  const passengerBookingPanel = fs.readFileSync(path.join(projectRoot, 'web/src/components/workspaces/PassengerBookingPanel.tsx'), 'utf8')

  assert.match(adminOps, /requireRole\(context, \['admin'\]\)/)
  assert.match(policeOps, /requireRole\(context, \['police'\]\)/)
  assert.match(permitQr, /action === 'verify_passenger_qr'/)
  assert.match(rideWorkflow, /action === 'get_assigned_driver_location'/)
  assert.match(rideWorkflow, /code: 'ride_completion_policy_pending'/)
  assert.match(configToml, /\[functions\.admin-operations\]\s*verify_jwt = true/)
  assert.match(configToml, /\[functions\.police-operations\]\s*verify_jwt = true/)

  assert.match(workspace, /LiveMapPanel/)
  assert.match(workspace, /QrCameraScanner/)
  assert.match(workspace, /QrTokenDisplay/)
  assert.match(workspace, /useDriverGpsPublisher/)
  assert.match(workspace, /useRoleRealtime/)
  assert.match(workspace + passengerBookingPanel, /verify_passenger_qr/)
  assert.match(workspace, /get_assigned_driver_location/)
  assert.match(workspace, /AdminUsersPanel/)
  assert.match(workspace, /PoliceEnforcementPanel/)
})

test('M12 public registration RPC and register-account Edge Function restrict public roles to driver and passenger', () => {
  const m12Path = path.join(projectRoot, 'supabase/migrations/20261230040000_public_registration_rpc.sql')
  const sql = fs.readFileSync(m12Path, 'utf8')
  const tags = [...sql.matchAll(/\$[A-Za-z_]*\$/g)].map((match) => match[0])
  const counts = new Map()
  for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  for (const [tag, count] of counts) assert.equal(count % 2, 0, `Unbalanced SQL dollar quote ${tag}`)

  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.provision_public_account\([\s\S]*?SECURITY DEFINER\s+SET search_path = ''/i)
  assert.match(sql, /IF p_role NOT IN \('driver', 'passenger'\)/i)
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.provision_public_account\(uuid, text, text, text, text\) FROM PUBLIC, anon, authenticated;/i)
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.provision_public_account\(uuid, text, text, text, text\) TO service_role;/i)

  const regFn = fs.readFileSync(path.join(functionsRoot, 'register-account/index.ts'), 'utf8')
  const configToml = fs.readFileSync(path.join(projectRoot, 'supabase/config.toml'), 'utf8')
  assert.match(regFn, /if \(role !== 'driver' && role !== 'passenger'\)/)
  assert.match(regFn, /provision_public_account/)
  assert.match(regFn, /deleteUser/)
  assert.match(configToml, /\[functions\.register-account\]\s*verify_jwt = false/)
})

test('auth validation enforces strong passwords, phone normalization, confirmation, terms, and public role limits', async () => {
  const valPath = path.join(projectRoot, 'web/src/auth/auth-validation.ts')
  const valSource = fs.readFileSync(valPath, 'utf8')
  const val = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(valSource, { mode: 'strip' })).toString('base64')}`)

  const validDriver = val.validateRegistrationInput({
    fullName: 'Rajesh Kumar',
    email: 'rajesh@example.com',
    phone: '9876543210',
    password: 'Strong@Password1',
    confirmPassword: 'Strong@Password1',
    role: 'driver',
    acceptedTerms: true,
  })
  assert.equal(validDriver.error, null)
  assert.equal(validDriver.normalizedPhone, '+919876543210')

  const adminAttempt = val.validateRegistrationInput({
    fullName: 'Admin Attempt',
    email: 'admin@example.com',
    phone: '+919876543210',
    password: 'Strong@Password1',
    confirmPassword: 'Strong@Password1',
    role: 'admin',
    acceptedTerms: true,
  })
  assert.match(adminAttempt.error, /Driver or Passenger/)

  const policeAttempt = val.validateRegistrationInput({
    fullName: 'Police Attempt',
    email: 'police@example.com',
    phone: '+919876543210',
    password: 'Strong@Password1',
    confirmPassword: 'Strong@Password1',
    role: 'police',
    acceptedTerms: true,
  })
  assert.match(policeAttempt.error, /Driver or Passenger/)

  const weakPass = val.validateStrongPassword('weakpass')
  assert.ok(weakPass)
  const mismatch = val.validatePasswordConfirmation('Strong@Password1', 'Strong@Password2')
  assert.equal(mismatch, 'Passwords do not match.')
  const badEmail = val.validateEmail('not-an-email')
  assert.equal(badEmail, 'Enter a valid email address.')

  const authCtx = fs.readFileSync(path.join(projectRoot, 'web/src/auth/AuthContext.tsx'), 'utf8')
  const router = fs.readFileSync(path.join(projectRoot, 'web/src/app/router.tsx'), 'utf8')
  for (const method of ['signIn', 'signUp', 'resetPassword', 'updatePassword', 'signOut', 'refreshIdentity']) {
    assert.match(authCtx, new RegExp(`\\b${method}\\b`))
  }
  for (const routePath of ['/login', '/register', '/forgot-password', '/reset-password']) {
    assert.match(router, new RegExp(`path: '${routePath}'`))
  }
})

test('M13 driver profile photograph migration enforces photograph type, mandatory submission, and admin approval gate', () => {
  const m13Path = path.join(projectRoot, 'supabase/migrations/20261230050000_driver_profile_photo.sql')
  const sql = fs.readFileSync(m13Path, 'utf8')
  const tags = [...sql.matchAll(/\$[A-Za-z_]*\$/g)].map((match) => match[0])
  const counts = new Map()
  for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  for (const [tag, count] of counts) assert.equal(count % 2, 0, `Unbalanced SQL dollar quote ${tag}`)

  assert.match(sql, /CHECK \(document_type IN \('license', 'identity', 'address', 'photograph', 'other'\)\)/i)
  assert.match(sql, /UPDATE public\.profiles SET avatar_path = p_storage_path WHERE id = p_driver_user_id/i)
  assert.match(sql, /Please upload your driver photograph before submitting for verification\./)
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.admin_review_driver\([\s\S]*?dd\.document_type = 'photograph'/i)

  for (const fn of ['driver_record_document_metadata', 'driver_remove_pending_photograph', 'driver_submit_for_verification', 'admin_review_driver']) {
    assert.match(sql, new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\([\\s\\S]*?SECURITY DEFINER\\s+SET search_path = ''`, 'i'))
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`, 'i'))
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]*\\) TO service_role;`, 'i'))
  }

  const driverAdmin = fs.readFileSync(path.join(functionsRoot, 'driver-vehicle-admin/index.ts'), 'utf8')
  assert.match(driverAdmin, /case 'driver_remove_pending_photograph':/)
  assert.match(driverAdmin, /case 'driver_submit_verification':/)
})

test('driver photograph validation accepts valid JPG/PNG/WEBP <=5MB and rejects invalid types and >5MB files', async () => {
  const storageUtilsPath = path.join(projectRoot, 'web/src/components/common/storage-utils.ts')
  const raw = fs.readFileSync(storageUtilsPath, 'utf8')
  // Strip the supabase import so pure validation helpers can run in Node without Vite env.
  const isolated = raw
    .replace(/import\s+\{\s*supabase\s*\}\s+from\s+'[^']+'/, 'const supabase = null;')
  const utils = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(isolated, { mode: 'strip' })).toString('base64')}`)

  for (const valid of [
    { name: 'driver.jpg', type: 'image/jpeg', size: 1024 },
    { name: 'driver.JPEG', type: 'image/jpeg', size: 5 * 1024 * 1024 },
    { name: 'driver.png', type: 'image/png', size: 2048 },
    { name: 'driver.webp', type: 'image/webp', size: 4096 },
  ]) {
    assert.equal(utils.validateDriverPhotoFile(valid), null, `${valid.name} should be accepted`)
  }

  assert.match(utils.validateDriverPhotoFile({ name: 'doc.pdf', type: 'application/pdf', size: 1024 }), /Unsupported photograph format/)
  assert.match(utils.validateDriverPhotoFile({ name: 'script.exe', type: 'application/octet-stream', size: 1024 }), /Unsupported photograph format/)
  assert.match(utils.validateDriverPhotoFile({ name: 'fake.png', type: 'image/jpeg', size: 1024 }), /Unsupported photograph format/)
  assert.match(utils.validateDriverPhotoFile({ name: 'huge.jpg', type: 'image/jpeg', size: 5 * 1024 * 1024 + 1 }), /5 MB or smaller/)
  assert.match(utils.validateDriverPhotoFile({ name: 'empty.jpg', type: 'image/jpeg', size: 0 }), /5 MB or smaller/)

  const panels = fs.readFileSync(path.join(projectRoot, 'web/src/components/workspaces/OnboardingAndStoragePanels.tsx'), 'utf8')
  const roleData = fs.readFileSync(path.join(projectRoot, 'web/src/components/common/role-data.ts'), 'utf8')
  const workspace = fs.readFileSync(path.join(projectRoot, 'web/src/pages/RoleWorkspacePage.tsx'), 'utf8')
  assert.match(panels, /Driver Profile Photograph/)
  assert.match(panels, /Please upload your driver photograph before submitting for verification\./)
  assert.match(panels, /Replace photograph/)
  assert.match(panels, /Remove photograph/)
  assert.match(panels, /progressbar/)
  assert.doesNotMatch(panels + workspace, /getPublicUrl/)
  assert.match(roleData, /'admin:verification':[\s\S]*?table: 'driver_documents'/)
})

test('M14 admin Auth-profile provisioning RPC prevents duplicate profiles, preserves Admin-only role assignment, and blocks client writes', () => {
  const m14Path = path.join(projectRoot, 'supabase/migrations/20261230060000_admin_provision_auth_profile.sql')
  const sql = fs.readFileSync(m14Path, 'utf8')
  const tags = [...sql.matchAll(/\$[A-Za-z_]*\$/g)].map((match) => match[0])
  const counts = new Map()
  for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  for (const [tag, count] of counts) assert.equal(count % 2, 0, `Unbalanced SQL dollar quote ${tag}`)

  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.admin_provision_user_profile\([\s\S]*?SECURITY DEFINER\s+SET search_path = ''/i)
  assert.match(sql, /SELECT 1 FROM public\.user_roles ur[\s\S]*?ur\.role = 'admin'[\s\S]*?ur\.revoked_at IS NULL/i)
  assert.match(sql, /FROM auth\.users u[\s\S]*?WHERE u\.id = p_target_user_id/i)
  assert.match(sql, /INSERT INTO public\.profiles[\s\S]*?ON CONFLICT \(id\) DO NOTHING/i)
  assert.doesNotMatch(sql, /INSERT INTO public\.user_roles/i)
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.admin_provision_user_profile\(uuid, uuid, text\) FROM PUBLIC, anon, authenticated;/i)
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.admin_provision_user_profile\(uuid, uuid, text\) TO service_role;/i)

  const adminOps = fs.readFileSync(path.join(functionsRoot, 'admin-operations/index.ts'), 'utf8')
  const adminPanels = fs.readFileSync(path.join(projectRoot, 'web/src/components/workspaces/AdminOpsPanels.tsx'), 'utf8')
  assert.match(adminOps, /case 'provision_user_profile':[\s\S]*?admin_provision_user_profile/)
  assert.match(adminPanels, /action: 'provision_user_profile'/)
  assert.doesNotMatch(adminPanels, /\.from\([^)]*(profiles|user_roles)[^)]*\)\.(insert|update|upsert|delete)\(/i)
})

test('authenticated Edge Function calls refresh stale/401 tokens, deduplicate concurrent refreshes, and sign out expired sessions', async () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const edgeUtilsPath = path.join(webRoot, 'components/common/edge-function-utils.ts')
  const mod = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(fs.readFileSync(edgeUtilsPath, 'utf8'), { mode: 'strip' })).toString('base64')}`)

  const nowSec = Math.floor(Date.now() / 1000)
  assert.equal(mod.isSessionTokenExpiringSoon(null, nowSec * 1000), true)
  assert.equal(mod.isSessionTokenExpiringSoon({ access_token: 'tok', expires_at: nowSec + 10 }, nowSec * 1000), true)
  assert.equal(mod.isSessionTokenExpiringSoon({ access_token: 'tok', expires_at: nowSec + 120 }, nowSec * 1000), false)

  // JWT payload exp fallback when expires_at is absent
  const expSoonJwt = `hdr.${Buffer.from(JSON.stringify({ exp: nowSec + 5 })).toString('base64url')}.sig`
  assert.equal(mod.isSessionTokenExpiringSoon({ access_token: expSoonJwt }, nowSec * 1000), true)

  // Case 1: Concurrent 401 triggers exactly ONE refreshSession and retries with the refreshed Bearer token
  let refreshCalls = 0
  let expiredReasons = []
  mod.setSessionExpiredHandler((reason) => { expiredReasons.push(reason) })

  let currentToken = 'stale-token-1'
  const invokedAuthHeaders = []
  const retryClient = {
    auth: {
      getSession: async () => ({ data: { session: { access_token: currentToken, expires_at: nowSec + 120 } }, error: null }),
      refreshSession: async () => {
        refreshCalls += 1
        await new Promise((r) => setTimeout(r, 10))
        currentToken = 'fresh-token-2'
        return { data: { session: { access_token: currentToken, expires_at: nowSec + 3600 } }, error: null }
      },
    },
    functions: {
      invoke: async (_fn, opts) => {
        invokedAuthHeaders.push(opts.headers?.Authorization)
        if (opts.headers?.Authorization === 'Bearer stale-token-1') {
          return {
            data: null,
            error: {
              context: new Response(JSON.stringify({ error: 'The Supabase session is invalid or expired' }), { status: 401 }),
            },
          }
        }
        return { data: { ok: true }, error: null }
      },
    },
  }

  const [r1, r2] = await Promise.all([
    mod.invokeAuthenticatedEdgeFunction(retryClient, 'driver-vehicle-admin', { action: 'driver_presence', online: true }),
    mod.invokeAuthenticatedEdgeFunction(retryClient, 'driver-vehicle-admin', { action: 'driver_presence', online: true }),
  ])
  assert.equal(r1.error, null)
  assert.equal(r2.error, null)
  assert.equal(refreshCalls, 1)
  assert.ok(invokedAuthHeaders.includes('Bearer fresh-token-2'))
  assert.equal(expiredReasons.length, 0)

  // Case 2: Expired refresh token fails closed -> triggers sessionExpiredHandler for login redirect
  const deadClient = {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'dead-token', expires_at: nowSec + 120 } }, error: null }),
      refreshSession: async () => ({ data: { session: null }, error: { message: 'refresh_token_not_found' } }),
    },
    functions: {
      invoke: async () => ({
        data: null,
        error: {
          context: new Response(JSON.stringify({ error: 'The Supabase session is invalid or expired' }), { status: 401 }),
        },
      }),
    },
  }
  const deadResult = await mod.invokeAuthenticatedEdgeFunction(deadClient, 'driver-vehicle-admin', { action: 'driver_presence', online: true })
  assert.equal(deadResult.sessionExpired, true)
  assert.equal(expiredReasons.length, 1)
  assert.match(expiredReasons[0], /session has expired/i)
  mod.setSessionExpiredHandler(null)

  // Verify client wiring & preserved strict server JWT verification
  const supabaseLib = fs.readFileSync(path.join(webRoot, 'lib/supabase.ts'), 'utf8')
  const authCtx = fs.readFileSync(path.join(webRoot, 'auth/AuthContext.tsx'), 'utf8')
  const gpsHook = fs.readFileSync(path.join(webRoot, 'hooks/useDriverGpsPublisher.ts'), 'utf8')
  const workspace = fs.readFileSync(path.join(webRoot, 'pages/RoleWorkspacePage.tsx'), 'utf8')
  const backendAuth = fs.readFileSync(path.join(functionsRoot, '_shared/supabase.ts'), 'utf8')

  assert.match(supabaseLib, /autoRefreshToken:\s*true/)
  assert.match(supabaseLib, /persistSession:\s*true/)
  assert.match(authCtx, /setSessionExpiredHandler/)
  assert.match(authCtx, /addEventListener\('storage'/)
  assert.match(gpsHook, /invokeAuthenticatedEdgeFunction/)
  assert.match(workspace, /invokeAuthenticatedEdgeFunction/)
  assert.match(backendAuth, /db\.auth\.getUser\(match\[1\]\)/)
})

test('passenger automatic driver assignment & confirmation avoids manual UUIDs/QR and protects private driver data', async () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const rideWorkflow = fs.readFileSync(path.join(functionsRoot, 'ride-workflow/index.ts'), 'utf8')
  const passengerPanel = fs.readFileSync(path.join(webRoot, 'components/workspaces/PassengerBookingPanel.tsx'), 'utf8')
  const workspace = fs.readFileSync(path.join(webRoot, 'pages/RoleWorkspacePage.tsx'), 'utf8')

  // Backend endpoint verifies passenger ownership, derives authoritative active offer, checks approved photo only, hides phone/email
  assert.match(rideWorkflow, /action === 'get_passenger_booking_assignment'/)
  assert.match(rideWorkflow, /\.eq\('passenger_user_id', context\.user\.id\)/)
  assert.match(rideWorkflow, /\.eq\('document_type', 'photograph'\)[\s\S]*?\.eq\('status', 'approved'\)/)
  assert.match(rideWorkflow, /createSignedUrl\(photoDoc\.storage_path, 300\)/)
  assert.match(rideWorkflow, /from\('profiles'\)\.select\('display_name,account_status'\)/)
  assert.doesNotMatch(rideWorkflow, /profiles'\)\.select\([^)]*(phone|email)/i)
  assert.match(rideWorkflow, /Offer does not match the active driver assignment/)

  // Frontend My Bookings panel shows Driver & Ride Verification cards, Confirm/Reject dialogs, optional QR, and zero manual UUID/QR token inputs
  assert.match(workspace, /PassengerBookingPanel/)
  assert.match(passengerPanel, /get_passenger_booking_assignment/)
  assert.match(passengerPanel, /Driver &amp; Ride Verification/)
  assert.doesNotMatch(passengerPanel, /Active ride &amp; driver confirmation/)
  assert.match(passengerPanel, /Confirm Driver/)
  assert.match(passengerPanel, /Confirm &(?:amp;)? Accept Driver/)
  assert.match(passengerPanel, /Reject Driver/)
  assert.match(passengerPanel, /Confirm Rejection/)
  assert.match(passengerPanel, /Are you sure you want to reject this driver and request another driver\?/)
  assert.match(passengerPanel, /Verification information unavailable/)
  assert.match(passengerPanel, /action: 'confirm_offer'/)
  assert.match(passengerPanel, /action: 'reject_offer'/)
  assert.match(passengerPanel, /upi_fare_timing_policy_pending/)
  assert.match(passengerPanel, /Cash booking active/)
  assert.match(passengerPanel, /<details className='ps5-optional-qr'>/)
  assert.match(rideWorkflow, /evaluatePassengerRideVerification/)
  assert.doesNotMatch(passengerPanel, /Booking UUID|Accepted offer UUID|Driver UUID|qrToken/i)
  assert.doesNotMatch(passengerPanel, /action:\s*'create_upi_order'/)
})

test('booking, driver dashboard, and session checks recover cleanly on timeout, error, and repeated clicks without infinite loading', async () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const edgeUtilsPath = path.join(webRoot, 'components/common/edge-function-utils.ts')
  const mod = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(fs.readFileSync(edgeUtilsPath, 'utf8'), { mode: 'strip' })).toString('base64')}`)
  const nowSec = Math.floor(Date.now() / 1000)

  // 1. withTimeout resolves fast work, preserves synchronous errors, and rejects hung work cleanly
  assert.equal(await mod.withTimeout(Promise.resolve('ok'), 500, 'timeout'), 'ok')
  await assert.rejects(
    () => mod.withTimeout(Promise.reject(new Error('boom')), 500, 'timeout'),
    /boom/,
  )
  await assert.rejects(
    () => mod.withTimeout(new Promise(() => {}), 25, 'Timed out cleanly'),
    (err) => err instanceof mod.RequestTimeoutError && err.message === 'Timed out cleanly',
  )

  // 2. Hung Edge Function invoke resolves with timedOut=true & status 408 instead of spinning forever
  const hungInvokeClient = {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'valid-tok', expires_at: nowSec + 3600 } }, error: null }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    },
    functions: {
      invoke: () => new Promise(() => {}),
    },
  }
  const timedOutResult = await mod.invokeAuthenticatedEdgeFunction(
    hungInvokeClient,
    'ride-booking',
    { pickup: {}, dropoff: {} },
    { timeoutMs: 25, authTimeoutMs: 25 },
  )
  assert.equal(timedOutResult.timedOut, true)
  assert.equal(timedOutResult.httpStatus, 408)
  assert.match(timedOutResult.errorMessage, /took too long to respond/i)

  // 3. Hung refreshSession unblocks inFlightRefreshPromise after timeout so subsequent requests recover
  let refreshAttempt = 0
  mod.setSessionExpiredHandler(null)
  const stuckRefreshThenRecoverClient = {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      refreshSession: async () => {
        refreshAttempt += 1
        if (refreshAttempt === 1) return await new Promise(() => {})
        return { data: { session: { access_token: 'recovered-tok', expires_at: nowSec + 3600 } }, error: null }
      },
    },
    functions: {
      invoke: async (_fn, opts) => ({ data: { ok: true, auth: opts.headers?.Authorization }, error: null }),
    },
  }
  const firstHung = await mod.invokeAuthenticatedEdgeFunction(
    stuckRefreshThenRecoverClient,
    'driver-vehicle-admin',
    { action: 'driver_presence', online: true },
    { timeoutMs: 25, authTimeoutMs: 25 },
  )
  assert.equal(firstHung.sessionExpired, true)
  const secondRecovered = await mod.invokeAuthenticatedEdgeFunction(
    stuckRefreshThenRecoverClient,
    'driver-vehicle-admin',
    { action: 'driver_presence', online: true },
    { timeoutMs: 250, authTimeoutMs: 250 },
  )
  assert.equal(secondRecovered.error, null)
  assert.equal(secondRecovered.data.auth, 'Bearer recovered-tok')

  // 4. Verify AuthContext, LiveData, PassengerBookingPanel, RoleWorkspacePage, GPS hook, and routing loop/timeout protections
  const authCtx = fs.readFileSync(path.join(webRoot, 'auth/AuthContext.tsx'), 'utf8')
  const liveData = fs.readFileSync(path.join(webRoot, 'components/common/LiveData.tsx'), 'utf8')
  const passengerPanel = fs.readFileSync(path.join(webRoot, 'components/workspaces/PassengerBookingPanel.tsx'), 'utf8')
  const workspace = fs.readFileSync(path.join(webRoot, 'pages/RoleWorkspacePage.tsx'), 'utf8')
  const gpsHook = fs.readFileSync(path.join(webRoot, 'hooks/useDriverGpsPublisher.ts'), 'utf8')
  const routing = fs.readFileSync(path.join(functionsRoot, '_shared/routing.ts'), 'utf8')

  assert.match(authCtx, /withTimeout\(/)
  assert.match(authCtx, /event === 'INITIAL_SESSION' && restoringInitialSession/)
  assert.match(liveData, /LIVE_QUERY_TIMEOUT_MS/)
  assert.match(liveData, /onRowsLoadedRef/)
  assert.doesNotMatch(liveData, /\[items,\s*refreshKey,\s*refreshToken,\s*onRowsLoaded\]/)
  assert.match(passengerPanel, /try\s*\{[\s\S]*get_passenger_booking_assignment[\s\S]*catch[\s\S]*finally/)
  assert.match(passengerPanel, /loadInFlightRef/)
  assert.match(passengerPanel, /busyInFlightRef/)
  assert.match(passengerPanel, /onBookingResolvedRef/)
  assert.match(workspace, /runGate/)
  assert.match(workspace, /activeBookingId,\s*activeBookingStatus/)
  assert.match(workspace, /key=\{`records:\$\{role\}:\$\{section\}`\}/)
  assert.match(workspace, /key=\{`actions:\$\{role\}:\$\{section\}`\}/)
  assert.match(gpsHook, /pushInFlight/)
  assert.match(routing, /clearTimeout\(routingTimer\)/)
})

test('M15 QR verification upgrade returns driver, vehicle, and Night Permit status to both Police and Passenger safely', () => {
  const m15Path = path.join(projectRoot, 'supabase/migrations/20261230070000_upgrade_qr_verification_details.sql')
  const sql = fs.readFileSync(m15Path, 'utf8')
  const tags = [...sql.matchAll(/\$[A-Za-z_]*\$/g)].map((match) => match[0])
  const counts = new Map()
  for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  for (const [tag, count] of counts) assert.equal(count % 2, 0, `Unbalanced SQL dollar quote ${tag}`)

  for (const fn of ['ps5_build_qr_verification_payload', 'verify_driver_qr_details', 'verify_passenger_driver_qr']) {
    assert.match(sql, new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}[\\s\\S]*?SECURITY DEFINER\\s+SET search_path = ''`, 'i'))
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]*\\) TO service_role;`, 'i'))
  }
  assert.match(sql, /'nightPermitStatus'/)
  assert.match(sql, /'overallStatus'/)
  assert.match(sql, /AT TIME ZONE 'Asia\/Kolkata'/)
  assert.match(sql, /CASE WHEN p_include_police_details THEN/)

  const permitQr = fs.readFileSync(path.join(functionsRoot, 'permit-qr/index.ts'), 'utf8')
  const qrTools = fs.readFileSync(path.join(projectRoot, 'web/src/components/common/QrTools.tsx'), 'utf8')
  const passengerPanel = fs.readFileSync(path.join(projectRoot, 'web/src/components/workspaces/PassengerBookingPanel.tsx'), 'utf8')
  const workspace = fs.readFileSync(path.join(projectRoot, 'web/src/pages/RoleWorkspacePage.tsx'), 'utf8')

  assert.match(permitQr, /normalizeRpcQrPayload/)
  assert.match(permitQr, /parsePermitTimestamp/)
  assert.match(qrTools, /export function QrVerificationPopup/)
  assert.match(qrTools, /Night Permit Approval Status/)
  assert.match(passengerPanel, /<QrVerificationPopup/)
  assert.match(workspace, /<QrVerificationPopup/)
  assert.match(workspace, /type='datetime-local'/)
  assert.match(workspace, /Fill tonight \(10 PM – 6 AM IST\)/)
})

test('driver and vehicle verification approval email workflow enforces role bounds, templates, deduplication, and non-rollback', () => {
  const driverAdmin = fs.readFileSync(path.join(functionsRoot, 'driver-vehicle-admin/index.ts'), 'utf8')
  const emailMod = fs.readFileSync(path.join(functionsRoot, '_shared/email.ts'), 'utf8')
  const notifMod = fs.readFileSync(path.join(functionsRoot, '_shared/notifications.ts'), 'utf8')
  const adminPanels = fs.readFileSync(path.join(projectRoot, 'web/src/components/workspaces/AdminOpsPanels.tsx'), 'utf8')
  const roleData = fs.readFileSync(path.join(projectRoot, 'web/src/components/common/role-data.ts'), 'utf8')

  assert.match(emailMod, /Your PS-5 Driver Registration Is Successful!/)
  assert.match(emailMod, /Your PS-5 Vehicle Registration Is Successful!/)
  assert.match(emailMod, /Vehicle Registration Number:/)
  assert.match(emailMod, /PS5_SMTP_HOST/)
  assert.match(emailMod, /PS5_SMTP_PORT/)
  assert.match(emailMod, /PS5_SMTP_USERNAME/)
  assert.match(emailMod, /PS5_SMTP_PASSWORD/)
  assert.match(emailMod, /PS5_EMAIL_FROM/)
  assert.match(emailMod, /requireTLS:\s*config\.port === 587/)
  assert.doesNotMatch(emailMod, /resend\.com|RESEND_API_KEY|VITE_/)
  assert.match(driverAdmin, /dispatchVerificationApprovalNotifications/)
  assert.match(driverAdmin, /decision === 'approve' && driverRow\?\.status === 'active'/)
  assert.match(driverAdmin, /decision === 'approve' && vehicleRow\?\.status === 'active'/)
  assert.match(driverAdmin, /case 'admin_list_verification_emails':/)
  assert.match(driverAdmin, /case 'admin_retry_verification_email':/)
  assert.match(notifMod, /existingDelivery\.status === 'sent' \|\| existingDelivery\.status === 'delivered'/)
  assert.match(adminPanels, /export function AdminVerificationEmailPanel/)
  assert.match(adminPanels, /Email sent successfully/)
  assert.match(adminPanels, /Email pending/)
  assert.match(adminPanels, /Email delivery failed/)
  assert.match(roleData, /'driver:profile':[\s\S]*table: 'notifications'/)
})

test('Admin Oversight Fare Receipts include PS5-DEMO-001 and PS5-DEMO-002 clearly labelled DEMO and isolated to Admin', async () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const demoReceiptsSource = fs.readFileSync(path.join(webRoot, 'components/common/demo-fare-receipts.ts'), 'utf8')
  const demoReceiptsMod = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(demoReceiptsSource, { mode: 'strip' })).toString('base64')}`)
  const adminPanels = fs.readFileSync(path.join(webRoot, 'components/workspaces/AdminOpsPanels.tsx'), 'utf8')
  const workspace = fs.readFileSync(path.join(webRoot, 'pages/RoleWorkspacePage.tsx'), 'utf8')
  const router = fs.readFileSync(path.join(webRoot, 'app/router.tsx'), 'utf8')

  const receipts = demoReceiptsMod.DEMO_ADMIN_FARE_RECEIPTS
  assert.equal(receipts.length, 2)

  assert.equal(receipts[0].receiptId, 'PS5-DEMO-001')
  assert.equal(receipts[0].demoLabel, 'DEMO')
  assert.equal(receipts[0].isDemo, true)
  assert.equal(receipts[0].distanceKm, 6)
  assert.equal(receipts[0].baseFareInr, 160)
  assert.equal(receipts[0].nightSurchargeInr, 0)
  assert.equal(receipts[0].nightSurchargePercent, 0)
  assert.equal(receipts[0].totalFareInr, 160)
  assert.equal(receipts[0].paymentMethod, 'UPI')
  assert.equal(receipts[0].paymentStatus, 'Paid')
  assert.equal(receipts[0].rideStatus, 'Completed')

  assert.equal(receipts[1].receiptId, 'PS5-DEMO-002')
  assert.equal(receipts[1].demoLabel, 'DEMO')
  assert.equal(receipts[1].isDemo, true)
  assert.equal(receipts[1].distanceKm, 3)
  assert.equal(receipts[1].baseFareInr, 80)
  assert.equal(receipts[1].nightSurchargeInr, 24)
  assert.equal(receipts[1].nightSurchargePercent, 30)
  assert.equal(receipts[1].totalFareInr, 104)
  assert.equal(receipts[1].paymentMethod, 'Cash')
  assert.equal(receipts[1].paymentStatus, 'Paid')
  assert.equal(receipts[1].rideStatus, 'Completed')

  assert.match(adminPanels, /Fare receipts \(admin oversight\) · DEMO samples/)
  assert.match(adminPanels, /DEMO ONLY · Not live DB records/)
  assert.doesNotMatch(adminPanels, /\.from\([^)]*\)\.(insert|update|upsert|delete)\(/i)
  assert.match(workspace, /\{role === 'admin' && section === 'rides' && <AdminRidesOversightPanel \/>\}/)
  assert.match(router, /element: <ProtectedRoute allowedRoles=\{\[role\]\} \/>/)
})

test('Complaints & Emergencies fixes officer assignment, reassignment, case details, notes, search/filter, and 4 DEMO cases safely', async () => {
  const webRoot = path.join(projectRoot, 'web/src')
  const demoCasesSource = fs.readFileSync(path.join(webRoot, 'components/common/demo-cases.ts'), 'utf8')
  const demoCases = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(demoCasesSource, { mode: 'strip' })).toString('base64')}`)
  const adminOpsFn = fs.readFileSync(path.join(functionsRoot, 'admin-operations/index.ts'), 'utf8')
  const policeOpsFn = fs.readFileSync(path.join(functionsRoot, 'police-operations/index.ts'), 'utf8')
  const adminPanels = fs.readFileSync(path.join(webRoot, 'components/workspaces/AdminOpsPanels.tsx'), 'utf8')
  const policePanels = fs.readFileSync(path.join(webRoot, 'components/workspaces/PoliceOpsPanels.tsx'), 'utf8')
  const roleData = fs.readFileSync(path.join(webRoot, 'components/common/role-data.ts'), 'utf8')

  // Exactly 2 demo complaints + 2 demo emergencies = 4 clearly labelled DEMO records
  assert.equal(demoCases.DEMO_COMPLAINTS.length, 2)
  assert.equal(demoCases.DEMO_EMERGENCIES.length, 2)
  assert.equal(demoCases.DEMO_COMPLAINTS[0].demoLabel, 'DEMO')
  assert.equal(demoCases.DEMO_COMPLAINTS[0].expectedFareInr, 160)
  assert.equal(demoCases.DEMO_COMPLAINTS[0].assignmentLabel, 'Assigned')
  assert.equal(demoCases.DEMO_COMPLAINTS[1].demoLabel, 'DEMO')
  assert.equal(demoCases.DEMO_COMPLAINTS[1].status, 'under_review')
  assert.equal(demoCases.DEMO_EMERGENCIES[0].demoLabel, 'DEMO')
  assert.equal(demoCases.DEMO_EMERGENCIES[0].reportType, 'Accident')
  assert.equal(demoCases.DEMO_EMERGENCIES[0].statusLabel, 'Assigned')
  assert.equal(demoCases.DEMO_EMERGENCIES[1].demoLabel, 'DEMO')
  assert.equal(demoCases.DEMO_EMERGENCIES[1].reportType, 'Vehicle breakdown')
  assert.equal(demoCases.DEMO_EMERGENCIES[1].statusLabel, 'Acknowledged')

  // Backend contracts for assignee loading, reassignment, and investigation/response notes
  assert.match(adminOpsFn, /case 'list_case_assignees':/)
  assert.match(adminOpsFn, /case 'list_emergency_notes':/)
  assert.match(adminOpsFn, /grievance\.reassigned/)
  assert.match(adminOpsFn, /emergency\.response_note/)
  assert.match(policeOpsFn, /case 'list_assigned_emergency_notes':/)
  assert.match(policeOpsFn, /emergency\.response_note/)

  // RLS read sources include full case description, updates body, and assignee columns
  assert.match(roleData, /'admin:cases':[\s\S]*description[\s\S]*assigned_to[\s\S]*assigned_responder_id/)
  assert.match(roleData, /'police:complaints':[\s\S]*table: 'grievance_updates'[\s\S]*assigned_responder_id/)

  // Admin & Police panels include officer dropdowns, detail views, search/filter, and no client-side direct DB writes
  assert.match(adminPanels, /list_case_assignees/)
  assert.match(adminPanels, /Assign \/ Reassign police officer/)
  assert.match(adminPanels, /Assign \/ Reassign police responder/)
  assert.match(adminPanels, /Open details/)
  assert.match(adminPanels, /<CaseDemoSection \/>/)
  assert.match(policePanels, /list_assigned_emergency_notes/)
  assert.match(policePanels, /<CaseDemoSection \/>/)
  assert.doesNotMatch(adminPanels + policePanels, /\.from\([^)]*\)\.(insert|update|upsert|delete)\(/i)
})

test('Driver DEMO ONLINE mode enforces test project litpowfnuuxvriwcculs, verification/vehicle gates, and distinct DEMO marking', async () => {
  const gpsHook = fs.readFileSync(path.join(projectRoot, 'web/src/hooks/useDriverGpsPublisher.ts'), 'utf8')
  const workspace = fs.readFileSync(path.join(projectRoot, 'web/src/pages/RoleWorkspacePage.tsx'), 'utf8')
  const passengerPanel = fs.readFileSync(path.join(projectRoot, 'web/src/components/workspaces/PassengerBookingPanel.tsx'), 'utf8')
  const driverAdmin = fs.readFileSync(path.join(functionsRoot, 'driver-vehicle-admin/index.ts'), 'utf8')
  const rideWorkflow = fs.readFileSync(path.join(functionsRoot, 'ride-workflow/index.ts'), 'utf8')
  const m16Sql = fs.readFileSync(path.join(projectRoot, 'supabase/migrations/20261230080000_driver_demo_presence_test_only.sql'), 'utf8')

  const tags = [...m16Sql.matchAll(/\$[A-Za-z_]*\$/g)].map((match) => match[0])
  const counts = new Map()
  for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  for (const [tag, count] of counts) assert.equal(count % 2, 0, `Unbalanced SQL dollar quote ${tag}`)

  // Test environment host allowlist rejects original production project eclvjeovqqjpgizwnjhz
  const hookStripped = stripTypeScriptTypes(gpsHook, { mode: 'strip', sourceUrl: 'useDriverGpsPublisher.ts' })
    .replace(/import .*from .*\n/g, '')
    .replace(/import\.meta\.env\.VITE_SUPABASE_URL/g, 'undefined')
  const hookMod = await import(`data:text/javascript;base64,${Buffer.from(hookStripped).toString('base64')}`)
  assert.equal(hookMod.isDemoOnlineEnvironmentAllowed('https://litpowfnuuxvriwcculs.supabase.co'), true)
  assert.equal(hookMod.isDemoOnlineEnvironmentAllowed('https://eclvjeovqqjpgizwnjhz.supabase.co'), false)
  assert.equal(hookMod.isDemoOnlineEnvironmentAllowed('https://other-project.supabase.co'), false)
  assert.equal(hookMod.isDemoOnlineEnvironmentAllowed(undefined), false)

  assert.match(gpsHook, /Shivamogga Bus Stand, Karnataka/)
  assert.match(gpsHook, /latitude:\s*13\.92899/)
  assert.match(gpsHook, /longitude:\s*75\.56807/)
  assert.match(gpsHook, /if \(!enabled \|\| demoMode\) return/)
  assert.match(gpsHook, /if \(demoMode\)\s*\{[\s\S]*status:\s*'demo'[\s\S]*isDemo:\s*true/)

  assert.match(driverAdmin, /ALLOWED_DEMO_ONLINE_HOST|ALLOWED_DEMO_PRESENCE_HOST = 'litpowfnuuxvriwcculs\.supabase\.co'/)
  assert.match(driverAdmin, /case 'driver_demo_presence':[\s\S]*assertDemoPresenceTestEnvironment\(\)[\s\S]*set_driver_demo_presence/)
  assert.match(m16Sql, /CREATE OR REPLACE FUNCTION public\.set_driver_demo_presence[\s\S]*?SECURITY DEFINER SET search_path = ''/i)
  assert.match(m16Sql, /d\.status = 'active'/)
  assert.match(m16Sql, /An active verified vehicle assignment is required to go online/)
  assert.match(m16Sql, /GRANT EXECUTE ON FUNCTION public\.set_driver_demo_presence\(uuid, boolean\) TO service_role;/i)
  assert.match(rideWorkflow, /isDemo:\s*Boolean\(presence\?\.is_demo\)/)
  assert.match(workspace, /Go DEMO ONLINE \(Shivamogga Bus Stand\)/)
  assert.match(workspace, /Switch DEMO ONLINE off \(return to normal GPS\)/)
  assert.match(passengerPanel, /DEMO DRIVER · Test presence/)
})

test('Driver GPS controls enforce 30-second session countdown, ON/OFF controls, duplicate prevention, and cleanup', () => {
  const gpsHook = fs.readFileSync(path.join(projectRoot, 'web/src/hooks/useDriverGpsPublisher.ts'), 'utf8')
  const workspace = fs.readFileSync(path.join(projectRoot, 'web/src/pages/RoleWorkspacePage.tsx'), 'utf8')

  assert.match(gpsHook, /GPS_SESSION_DURATION_SECONDS = 30/)
  assert.match(gpsHook, /watcherActiveRef\.current/)
  assert.match(gpsHook, /stopAllTracking\(\)/)
  assert.match(gpsHook, /navigator\.geolocation\.clearWatch/)
  assert.match(gpsHook, /pagehide/)
  assert.match(gpsHook, /beforeunload/)
  assert.match(gpsHook, /onExpiredRef\.current\?\.\(\)/)
  assert.match(workspace, /GPS ON/)
  assert.match(workspace, /GPS OFF/)
  assert.match(workspace, /GPS session expired after/)
  assert.match(workspace, /gpsReqSeqRef/)
})

test('Passenger pre-ride CANCEL BOOKING workflow allows requested/offering/awaiting_passenger_confirmation, handles expired offers, and blocks driver acceptance of cancelled bookings', () => {
  const m17Sql = fs.readFileSync(path.join(projectRoot, 'supabase/migrations/20261230090000_cancel_booking_closes_open_offers.sql'), 'utf8')
  const m18Sql = fs.readFileSync(path.join(projectRoot, 'supabase/migrations/20261230100000_allow_passenger_cancel_pre_ride.sql'), 'utf8')
  const rideWorkflow = fs.readFileSync(path.join(functionsRoot, 'ride-workflow/index.ts'), 'utf8')
  const passengerPanel = fs.readFileSync(path.join(projectRoot, 'web/src/components/workspaces/PassengerBookingPanel.tsx'), 'utf8')
  const utils = fs.readFileSync(path.join(projectRoot, 'web/src/components/common/edge-function-utils.ts'), 'utf8')

  assert.equal((m17Sql.match(/\$function\$/g) ?? []).length, 2, 'M17 dollar-quoting must stay balanced')
  assert.equal((m18Sql.match(/\$function\$/g) ?? []).length, 6, 'M18 dollar-quoting must stay balanced across 3 functions')
  assert.match(m18Sql, /CREATE OR REPLACE FUNCTION public\.cancel_ps5_booking[\s\S]*?SECURITY DEFINER SET search_path = ''/i)
  assert.match(m18Sql, /GRANT EXECUTE ON FUNCTION public\.cancel_ps5_booking\(uuid, uuid, text\) TO service_role;/i)
  assert.match(m18Sql, /IF v_booking\.status = 'completed' THEN[\s\S]*Completed rides cannot be cancelled/)
  assert.match(m18Sql, /IF v_booking\.status IN \('confirmed', 'in_progress'\) THEN[\s\S]*Confirmed or active rides cannot be cancelled by passenger/)
  assert.match(m18Sql, /v_booking\.status NOT IN \('requested', 'offering', 'awaiting_passenger_confirmation'\)/)
  assert.match(m18Sql, /UPDATE public\.ride_offers[\s\S]*SET status = 'cancelled'[\s\S]*WHERE booking_id = p_booking_id[\s\S]*AND status IN \('offered', 'awaiting_passenger_confirmation'\)/i)
  assert.match(m18Sql, /CREATE OR REPLACE FUNCTION public\.respond_to_ride_offer[\s\S]*IF NOT FOUND OR v_booking\.status NOT IN \('requested', 'offering'\) THEN[\s\S]*Booking is no longer open for driver acceptance/i)
  assert.match(m18Sql, /CREATE OR REPLACE FUNCTION public\.expire_ride_offer[\s\S]*v_booking\.status NOT IN \('requested', 'offering', 'awaiting_passenger_confirmation'\)/i)
  assert.doesNotMatch(m18Sql, /\bDELETE\s+FROM\s+public\.ride_bookings\b/i)

  assert.match(rideWorkflow, /offerExpiredAwaiting[\s\S]*expire_ride_offer[\s\S]*dispatchNext/)
  assert.match(rideWorkflow, /if \(action === 'cancel'\)[\s\S]*\.from\('ride_offers'\)[\s\S]*\.in\('status', \['offered', 'awaiting_passenger_confirmation'\]\)/)
  assert.match(rideWorkflow, /Passenger cancelled the ride request/)
  assert.match(rideWorkflow, /status:\s*data === 'booking_cancelled' \? 'cancelled' : 'offering'/)

  assert.match(passengerPanel, /CANCEL BOOKING/)
  assert.match(passengerPanel, /BOOKING CANCELLED/)
  assert.match(passengerPanel, /CANCELLATION_REASON_OPTIONS/)
  assert.match(passengerPanel, /Are you sure you want to cancel this ride\?/)
  assert.match(passengerPanel, /Confirm Cancellation/)
  assert.match(passengerPanel, /Go Back/)
  assert.match(passengerPanel, /Book another ride/)
  assert.match(passengerPanel, /action:\s*'cancel'/)
  assert.match(passengerPanel, /const canCancelBooking = booking\?\.status === 'requested'[\s\S]*booking\?\.status === 'offering'[\s\S]*booking\?\.status === 'awaiting_passenger_confirmation'/)
  assert.match(passengerPanel, /\{canCancelBooking && \(\s*<div className='ps5-cancel-box'>/)
  assert.match(passengerPanel, /expiredOfferHandledRef/)
  assert.match(passengerPanel, /loadSeqRef/)
  assert.match(passengerPanel, /fallbackBooking/)
  assert.match(passengerPanel, /hideWhenEmpty/)
  assert.match(passengerPanel, /ACTIVE_BOOKING_POLL_MS = 15_000/)
  assert.match(passengerPanel, /PASSENGER_PANEL_TIMEOUT_MS = 12_000/)
  assert.match(passengerPanel, /Loading your current booking details/)
  assert.doesNotMatch(passengerPanel, /onMouseEnter|onMouseOver|onMouseMove|onPointerEnter|onPointerMove|onFocusCapture/i)
  const styles = fs.readFileSync(path.join(projectRoot, 'web/src/styles/role-dashboard.css'), 'utf8')
  assert.match(styles, /\.desk-button:disabled\{[^}]*cursor:not-allowed/)
  assert.match(styles, /\.desk-button\[aria-busy='true'\]:disabled\{cursor:wait\}/)
  assert.match(utils, /BOOKING CANCELLED/)
})

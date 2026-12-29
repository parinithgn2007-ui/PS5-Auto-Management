import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'

const httpPath = path.join(import.meta.dirname, 'http.ts')

async function loadHttpModule() {
  const source = fs.readFileSync(httpPath, 'utf8').replace(
    /import\s+\{\s*AuthError\s*\}\s+from\s+'\.\/supabase\.ts'\r?\nexport\s+\{\s*AuthError\s*\}\s+from\s+'\.\/supabase\.ts'/,
    `export class AuthError extends Error { constructor(message, status) { super(message); this.status = status; this.name = 'AuthError' } }`,
  )
  const js = stripTypeScriptTypes(source, { mode: 'strip', sourceUrl: 'http.ts' })
  return await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
}

async function withEnv(envMap, fn) {
  const prevDeno = globalThis.Deno
  globalThis.Deno = { env: { get: (k) => envMap[k] } }
  try {
    await fn()
  } finally {
    if (prevDeno === undefined) delete globalThis.Deno
    else globalThis.Deno = prevDeno
  }
}

test('safeRpcError surfaces PostgrestError plain objects matching safe domain rules (regression for instanceof Error bug)', async () => {
  const { safeRpcError } = await loadHttpModule()
  await withEnv({ SUPABASE_URL: 'https://eclvjeovqqjpgizwnjhz.supabase.co' }, async () => {
    assert.throws(
      () => safeRpcError({ code: 'P0001', message: 'No active approved district fare policy', details: null, hint: null }, 'create_ride_booking'),
      (err) => err.name === 'AuthError' && err.status === 409 && err.message === 'No active approved district fare policy',
    )

    assert.throws(
      () => safeRpcError({ code: 'P0001', message: 'Idempotency key was already used for a different booking payload' }, 'create_ride_booking'),
      (err) => err.name === 'AuthError' && err.status === 409 && err.message === 'Idempotency key was already used for a different booking payload',
    )
  })
})

test('safeRpcError maps active booking unique constraint 23505 clearly and keeps fallback safe', async () => {
  const { safeRpcError } = await loadHttpModule()
  const prevErr = console.error
  console.error = () => {}

  try {
    await withEnv({ SUPABASE_URL: 'https://litpowfnuuxvriwcculs.supabase.co' }, async () => {
      assert.throws(
        () => safeRpcError({
          code: '23505',
          message: 'duplicate key value violates unique constraint "ride_bookings_one_active_per_passenger_uidx"',
        }, 'create_ride_booking'),
        (err) => err.status === 409 && /already have an active ride booking/i.test(err.message),
      )

      // Unknown DB failure in test env exposes stage + SQLSTATE only (no raw SQL/PII)
      assert.throws(
        () => safeRpcError({
          code: '42501',
          message: 'permission denied for table sensitive_internal_name passenger@example.com',
        }, 'create_ride_booking'),
        (err) => err.status === 409
          && err.message === 'The requested state change could not be completed [rpc_diag: stage=create_ride_booking; code=42501]'
          && !/passenger@example\.com|sensitive_internal_name/.test(err.message),
      )
    })

    // Production hides diagnostic suffix
    await withEnv({ SUPABASE_URL: 'https://eclvjeovqqjpgizwnjhz.supabase.co' }, async () => {
      assert.throws(
        () => safeRpcError({ code: '42501', message: 'permission denied' }, 'create_ride_booking'),
        (err) => err.status === 409 && err.message === 'The requested state change could not be completed',
      )
    })
  } finally {
    console.error = prevErr
  }
})

test('safeRpcError surfaces admin_set_user_role business rules and maps user_roles unique conflict 23505', async () => {
  const { safeRpcError } = await loadHttpModule()
  const prevErr = console.error
  console.error = () => {}

  try {
    await withEnv({ SUPABASE_URL: 'https://litpowfnuuxvriwcculs.supabase.co' }, async () => {
      for (const expectedMessage of [
        'An administrator cannot revoke their own active admin role from this endpoint',
        'Target user profile not found',
        'Target Supabase Auth user not found',
        'Active system administrator role is required',
        'Role must be admin, police, driver, or passenger',
      ]) {
        assert.throws(
          () => safeRpcError({ code: 'P0001', message: expectedMessage }, 'admin_set_user_role'),
          (err) => err.status === 409 && err.message === expectedMessage,
        )
      }

      assert.throws(
        () => safeRpcError({
          code: '23505',
          message: 'duplicate key value violates unique constraint "user_roles_one_active_role_per_user_idx"',
        }, 'admin_set_user_role'),
        (err) => err.status === 409 && /role update for this user is already active/i.test(err.message),
      )

      assert.throws(
        () => safeRpcError({ code: '23514', message: 'new row for relation "user_roles" violates check constraint' }, 'admin_set_user_role'),
        (err) => err.status === 409
          && err.message === 'The requested state change could not be completed [rpc_diag: stage=admin_set_user_role; code=23514]',
      )
    })
  } finally {
    console.error = prevErr
  }
})

test('police role provisioning stays Admin-only with one-active-role constraint and zero client user_roles writes', () => {
  const projectRoot = path.resolve(import.meta.dirname, '../../..')
  const adminOps = fs.readFileSync(path.join(projectRoot, 'supabase/functions/admin-operations/index.ts'), 'utf8')
  const m1 = fs.readFileSync(path.join(projectRoot, 'supabase/migrations/20261229170000_identity_and_roles.sql'), 'utf8')
  const m11 = fs.readFileSync(path.join(projectRoot, 'supabase/migrations/20261230030000_live_portal_contracts.sql'), 'utf8')
  const adminPanels = fs.readFileSync(path.join(projectRoot, 'web/src/components/workspaces/AdminOpsPanels.tsx'), 'utf8')

  assert.match(adminOps, /requireRole\(context,\s*\['admin'\]\)/)
  assert.match(adminOps, /safeRpcError\(result\.error,\s*'admin_set_user_role'\)/)
  assert.match(m1, /user_roles_one_active_role_per_user_idx[\s\S]*?WHERE revoked_at IS NULL/)
  assert.doesNotMatch(m1, /CREATE POLICY[\s\S]*?ON public\.user_roles[\s\S]*?FOR (INSERT|UPDATE|DELETE)/i)
  assert.match(m11, /CREATE OR REPLACE FUNCTION public\.admin_set_user_role[\s\S]*?REVOKE ALL ON FUNCTION public\.admin_set_user_role\(uuid, uuid, text\) FROM PUBLIC, anon, authenticated;[\s\S]*?GRANT EXECUTE ON FUNCTION public\.admin_set_user_role\(uuid, uuid, text\) TO service_role;/i)
  assert.doesNotMatch(adminPanels, /\.from\([^)]*user_roles[^)]*\)\.(insert|update|upsert|delete)\(/i)
})

test('every authored SQL RAISE EXCEPTION business rule surfaces clearly via safeRpcError and every safeRpcError call names a stage', async () => {
  const { safeRpcError } = await loadHttpModule()
  const projectRoot = path.resolve(import.meta.dirname, '../../..')
  const migrationsDir = path.join(projectRoot, 'supabase/migrations')
  const functionsDir = path.join(projectRoot, 'supabase/functions')

  const sqlMessages = []
  for (const filename of fs.readdirSync(migrationsDir).sort()) {
    if (!filename.endsWith('.sql')) continue
    const sql = fs.readFileSync(path.join(migrationsDir, filename), 'utf8')
    const matches = sql.matchAll(/RAISE EXCEPTION\s+'([^']+)'/g)
    for (const match of matches) {
      sqlMessages.push({ filename, message: match[1] })
    }
  }
  assert.ok(sqlMessages.length > 50, 'Expected SQL RAISE EXCEPTION rules across migrations')

  await withEnv({ SUPABASE_URL: 'https://litpowfnuuxvriwcculs.supabase.co' }, async () => {
    for (const { filename, message } of sqlMessages) {
      assert.throws(
        () => safeRpcError({ code: 'P0001', message }, 'sql_rule_check'),
        (err) => err.status === 409 && err.message === message.slice(0, 240),
        `${filename}: "${message}" should surface directly instead of falling back to generic rpc_diag`,
      )
    }

    assert.throws(
      () => safeRpcError({ code: '22P02', message: 'invalid input syntax for type uuid: "bad-id"' }, 'uuid_check'),
      (err) => err.status === 400 && /format is invalid/i.test(err.message) && !/bad-id/.test(err.message),
    )
  })

  for (const entry of fs.readdirSync(functionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === '_shared') continue
    const indexPath = path.join(functionsDir, entry.name, 'index.ts')
    if (!fs.existsSync(indexPath)) continue
    const source = fs.readFileSync(indexPath, 'utf8')
    const calls = [...source.matchAll(/safeRpcError\(([^)]+)\)/g)]
    for (const call of calls) {
      assert.match(call[1], /,/, `${entry.name}/index.ts has safeRpcError(${call[1]}) without an explicit diagnostic stage`)
    }
  }
})

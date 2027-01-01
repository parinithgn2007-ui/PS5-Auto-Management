import { AuthError } from './supabase.ts'
export { AuthError } from './supabase.ts'

export function corsHeaders(request: Request): HeadersInit {
  const origin = request.headers.get('origin') ?? ''
  const configured = Deno.env.get('PS5_ALLOWED_ORIGINS')?.split(',').map((value) => value.trim()).filter(Boolean) ?? []
  // Local Vite development is explicitly allowed; production origins must be
  // listed in PS5_ALLOWED_ORIGINS. Never reflect arbitrary request origins.
  const localDevelopmentOrigin = origin.startsWith('http://localhost:5173') || origin.startsWith('http://127.0.0.1:5173') || origin.startsWith('https://localhost:5173') || origin.startsWith('https://127.0.0.1:5173')
  const allowedOrigin = origin && (configured.includes(origin) || localDevelopmentOrigin) ? origin : ''
  return {
    ...(allowedOrigin ? { 'Access-Control-Allow-Origin': allowedOrigin, Vary: 'Origin' } : {}),
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-supabase-api-version, x-razorpay-signature, x-razorpay-event-id, x-ps5-worker-secret',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '600',
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }
}

export function jsonResponse(request: Request, status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: corsHeaders(request) })
}

export function serve(handler: (request: Request) => Promise<Response>): void {
  Deno.serve(async (request) => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) })
    if (request.method !== 'POST') return jsonResponse(request, 405, { error: 'Method not allowed' })
    const origin = request.headers.get('origin')
    const allowed = Deno.env.get('PS5_ALLOWED_ORIGINS')?.split(',').map((value) => value.trim()).filter(Boolean) ?? []
    if (origin && !allowed.includes(origin)) return jsonResponse(request, 403, { error: 'Origin is not configured' })
    try {
      return await handler(request)
    } catch (error) {
      if (error instanceof AuthError) return jsonResponse(request, error.status, { error: error.message })
      const message = error instanceof Error ? error.message : 'Unknown server error'
      console.error('PS-5 function request failed', { functionError: message.slice(0, 180) })
      return jsonResponse(request, 500, { error: 'The operation could not be completed' })
    }
  })
}

export async function readJson<T>(request: Request, maxBytes = 32_768): Promise<T> {
  const length = Number(request.headers.get('content-length') ?? 0)
  if (length > maxBytes) throw new AuthError('Request body is too large', 413)
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw new AuthError('Request body is too large', 413)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new AuthError('Request body must be valid JSON', 400)
  }
}

export function requiredString(value: unknown, name: string, maxLength = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new AuthError(`${name} is invalid`, 400)
  }
  return value.trim()
}

export function requiredUuid(value: unknown, name: string): string {
  const text = requiredString(value, name, 36)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text)) {
    throw new AuthError(`${name} is invalid`, 400)
  }
  return text
}

const INTEGRATION_TEST_PROJECT_REF = 'litpowfnuuxvriwcculs'

function isTestDiagnosticEnv(): boolean {
  const explicit = Deno.env.get('PS5_ROUTING_DIAGNOSTICS')?.trim().toLowerCase()
  if (explicit === 'false' || explicit === '0') return false
  if (explicit === 'true' || explicit === '1') return true
  const envName = (Deno.env.get('PS5_ENV') ?? Deno.env.get('PS5_ENVIRONMENT') ?? '').trim().toLowerCase()
  if (envName === 'test' || envName === 'integration_test' || envName === 'integration-test') return true
  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim().toLowerCase() ?? ''
  return supabaseUrl.startsWith(`https://${INTEGRATION_TEST_PROJECT_REF}.`)
    || supabaseUrl.startsWith('http://localhost')
    || supabaseUrl.startsWith('http://127.0.0.1')
}

export function extractRpcErrorDetails(error: unknown): { message: string; code: string | null } {
  if (error instanceof Error) {
    return { message: error.message, code: null }
  }
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    return {
      message: typeof record.message === 'string' ? record.message : '',
      code: typeof record.code === 'string' && record.code.trim() ? record.code.trim().slice(0, 32) : null,
    }
  }
  return { message: '', code: null }
}

const UNSAFE_PG_MESSAGE_PATTERN =
  /violates .* constraint|input syntax for type|relation ".*"|column ".*"|function .* does not exist|permission denied for (table|schema|function|relation)/i

const SAFE_RPC_MESSAGE_PATTERN =
  /active .* role|active assigned driver|active traffic police|active driver|active vehicle|active verified driver|not found|not eligible|not reviewable|not in a reviewable|not open|not awaiting|not owned|no longer|must be|must match|can only be|cannot|allowed only|limited to|does not match|matching supabase auth user does not exist|already assigned|already used|only pending|only an active|valid night permit|approved permit|vehicle assignment|complete your driver|photograph|fare (policy|rule|receipt)|audit_logs|webhook event|cash collection|document (access|grant)|otp hash|unsupported|invalid|expired|unavailable|immutable|append-only|\b(is|are|otp hash) required\b|required before/i

export function safeRpcError(error: unknown, stage?: string): never {
  const { message, code } = extractRpcErrorDetails(error)
  if (code === '23505' && /ride_bookings_one_active_per_passenger_uidx/i.test(message)) {
    throw new AuthError('You already have an active ride booking; cancel or complete it before booking another ride', 409)
  }
  if (code === '23505' && /user_roles_one_active_role_per_user_idx/i.test(message)) {
    throw new AuthError('A role update for this user is already active or in progress; refresh and retry', 409)
  }
  if (code === '23505' && /idempotency_key/i.test(message)) {
    throw new AuthError('Duplicate booking request key; retry with a new booking request', 409)
  }
  if (code === '22P02') {
    throw new AuthError('A required identifier or parameter format is invalid', 400)
  }
  if (!UNSAFE_PG_MESSAGE_PATTERN.test(message) && SAFE_RPC_MESSAGE_PATTERN.test(message)) {
    throw new AuthError(message.slice(0, 240), 409)
  }
  console.error('PS-5 RPC rejected request', {
    stage: stage ?? 'rpc',
    sqlstate: code,
    matchedSafeRule: false,
  })
  const baseMessage = 'The requested state change could not be completed'
  if (isTestDiagnosticEnv()) {
    const safeStage = (stage ?? 'rpc').replace(/[^a-zA-Z0-9_-]/g, '')
    const safeCode = (code ?? 'unknown').replace(/[^a-zA-Z0-9_-]/g, '')
    throw new AuthError(`${baseMessage} [rpc_diag: stage=${safeStage}; code=${safeCode}]`, 409)
  }
  throw new AuthError(baseMessage, 409)
}

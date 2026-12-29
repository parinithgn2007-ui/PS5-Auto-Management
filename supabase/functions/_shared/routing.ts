import { AuthError } from './supabase.ts'

export interface Coordinates { latitude: number; longitude: number }
export interface TrustedRoute { distanceKm: string; provider: string; reference: string | null }

const MAX_ROUTE_DISTANCE_METERS = 10_000
const ROUTING_TIMEOUT_MS = 12_000
const MAX_LOG_BODY_CHARS = 500
const INTEGRATION_TEST_PROJECT_REF = 'litpowfnuuxvriwcculs'

type RoutingFailureCategory =
  | 'missing_config'
  | 'invalid_config'
  | 'timeout'
  | 'network_failure'
  | 'http_status'
  | 'invalid_response'

function isDiagnosticResponseEnabled(): boolean {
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

function formatRoutingError(
  baseMessage: string,
  category: RoutingFailureCategory,
  details: Record<string, string | number | undefined>,
): string {
  if (!isDiagnosticResponseEnabled()) return baseMessage
  const parts = [`category=${category}`]
  for (const [key, value] of Object.entries(details)) {
    if (value !== undefined && value !== '') parts.push(`${key}=${value}`)
  }
  return `${baseMessage} [ors_diag: ${parts.join('; ')}]`
}

function sanitizeFinalResponseUrl(rawUrl: string | undefined): { finalUrl: string; isHttpsOrLocal: boolean } {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!trimmed) return { finalUrl: 'unspecified', isHttpsOrLocal: true }
  try {
    const parsed = new URL(trimmed)
    return {
      finalUrl: `${parsed.origin}${parsed.pathname}`,
      isHttpsOrLocal: parsed.protocol === 'https:' || parsed.hostname === 'localhost',
    }
  } catch {
    return { finalUrl: 'unparseable', isHttpsOrLocal: false }
  }
}

function logRoutingFailure(
  event: string,
  meta: {
    provider: string
    endpointOrigin: string
    endpointPath: string
    redirected: boolean
    finalUrl: string
    status: number | null
    timedOut: boolean
    errorName?: string
    errorMessage?: string
    body?: string
  },
  apiKey: string,
): void {
  console.error(event, {
    provider: meta.provider,
    endpointOrigin: meta.endpointOrigin,
    endpointPath: meta.endpointPath,
    redirected: meta.redirected,
    finalUrl: meta.finalUrl,
    status: meta.status,
    timedOut: meta.timedOut,
    ...(meta.errorName ? { errorName: meta.errorName } : {}),
    ...(meta.errorMessage !== undefined ? { errorMessage: redactSensitiveText(meta.errorMessage, apiKey, 300) } : {}),
    ...(meta.body !== undefined ? { body: redactSensitiveText(meta.body, apiKey, MAX_LOG_BODY_CHARS) } : {}),
  })
}

function extractSafeOrsErrorCode(rawText: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(rawText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const err = (parsed as Record<string, unknown>).error
    if (err && typeof err === 'object' && !Array.isArray(err)) {
      const code = (err as Record<string, unknown>).code
      if (typeof code === 'number' && Number.isFinite(code)) return String(code)
      if (typeof code === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(code.trim())) return code.trim()
    }
  } catch {
    // Non-JSON upstream error body; omit raw body from HTTP response.
  }
  return undefined
}

function stripControlChars(input: string): string {
  return Array.from(input.trim())
    .map((ch) => {
      const code = ch.charCodeAt(0)
      if (code === 0x0a || code === 0x0d || code === 0x09) return ' '
      return code >= 0x20 && code !== 0x7f ? ch : ''
    })
    .join('')
}

function redactSensitiveText(input: string, apiKey: string, maxLength: number): string {
  let sanitized = stripControlChars(input)
  if (apiKey) sanitized = sanitized.split(apiKey).join('[REDACTED_KEY]')
  sanitized = sanitized
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/(api[_-]?key|authorization)\s*[:=]\s*["']?[^"',\s}]+["']?/gi, '$1=[REDACTED]')
    .replace(/"coordinates"\s*:\s*\[[\s\S]*?\](?=\s*[,}])/gi, '"coordinates":"[REDACTED]"')
    .replace(/\[\s*-?\d{1,3}\.\d+\s*,\s*-?\d{1,3}\.\d+(?:\s*,\s*-?\d+(?:\.\d+)?)?\s*\]/g, '[REDACTED_COORDS]')
    .replace(/\s+/g, ' ')
    .trim()
  return sanitized.slice(0, maxLength)
}

function isValidCoordinate(point: Coordinates): boolean {
  return (
    Number.isFinite(point.latitude) && point.latitude >= -90 && point.latitude <= 90
    && Number.isFinite(point.longitude) && point.longitude >= -180 && point.longitude <= 180
  )
}

function sanitizeRouteReference(value: unknown, apiKey: string): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value !== 'string') return null
  const cleaned = stripControlChars(value).slice(0, 200)
  if (!cleaned || cleaned === apiKey) return null
  return cleaned
}

function extractSafeRouteReference(
  payload: Record<string, unknown>,
  firstFeature: Record<string, unknown>,
  headers: Headers,
  apiKey: string,
): string | null {
  const metadata = payload.metadata && typeof payload.metadata === 'object' && !Array.isArray(payload.metadata)
    ? payload.metadata as Record<string, unknown>
    : null
  const candidates: unknown[] = [
    firstFeature.id,
    metadata?.id,
    headers.get('x-request-id'),
    headers.get('x-ors-request-id'),
    typeof metadata?.timestamp === 'number' && Number.isFinite(metadata.timestamp)
      ? `ors-${metadata.timestamp}`
      : null,
  ]
  for (const candidate of candidates) {
    const safe = sanitizeRouteReference(candidate, apiKey)
    if (safe) return safe
  }
  return null
}

/**
 * Queries the configured OpenRouteService Directions GeoJSON endpoint and returns
 * a validated road distance in km (3 decimal places), provider name, and safe reference.
 * Fails closed on missing secrets, non-HTTPS endpoints, HTTP/network errors, invalid payloads, or >10 km routes.
 */
export async function getTrustedRoadRoute(origin: Coordinates, destination: Coordinates): Promise<TrustedRoute> {
  const endpoint = Deno.env.get('PS5_ROUTING_ENDPOINT')?.trim()
  const apiKey = Deno.env.get('PS5_ROUTING_API_KEY')?.trim()
  const provider = Deno.env.get('PS5_ROUTING_PROVIDER_NAME')?.trim()
  if (!endpoint || !apiKey || !provider) {
    const missing = [
      !endpoint ? 'PS5_ROUTING_ENDPOINT' : '',
      !apiKey ? 'PS5_ROUTING_API_KEY' : '',
      !provider ? 'PS5_ROUTING_PROVIDER_NAME' : '',
    ].filter(Boolean).join(',')
    throw new AuthError(
      formatRoutingError('Trusted routing is not configured; retry when the routing service is available', 'missing_config', { missing }),
      503,
    )
  }
  if (!isValidCoordinate(origin) || !isValidCoordinate(destination)) {
    throw new AuthError('Pickup or drop-off coordinate is invalid', 400)
  }
  let url: URL
  try { url = new URL(endpoint) }
  catch {
    throw new AuthError(
      formatRoutingError('Trusted routing configuration is invalid', 'invalid_config', { detail: 'invalid_url' }),
      503,
    )
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') {
    throw new AuthError(
      formatRoutingError('Trusted routing must use HTTPS', 'invalid_config', { detail: 'non_https_endpoint' }),
      503,
    )
  }

  const controller = new AbortController()
  let abortReasonTimeout = false
  const routingTimer = setTimeout(() => {
    abortReasonTimeout = true
    controller.abort(new DOMException('Routing request timed out', 'TimeoutError'))
  }, ROUTING_TIMEOUT_MS)

  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        Authorization: apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        coordinates: [
          [origin.longitude, origin.latitude],
          [destination.longitude, destination.latitude],
        ],
        units: 'm',
      }),
      signal: controller.signal,
    })
  } catch (error) {
    clearTimeout(routingTimer)
    const errObj = error && typeof error === 'object' ? (error as { name?: unknown; message?: unknown }) : null
    const errorName = typeof errObj?.name === 'string' && errObj.name ? errObj.name : 'UnknownError'
    const rawMsg = typeof errObj?.message === 'string' ? errObj.message : String(error ?? '')
    const timedOut = abortReasonTimeout || errorName === 'TimeoutError' || errorName === 'AbortError'
    logRoutingFailure('PS-5 routing fetch exception', {
      provider,
      endpointOrigin: url.origin,
      endpointPath: url.pathname,
      redirected: false,
      finalUrl: 'unavailable',
      status: null,
      timedOut,
      errorName,
      errorMessage: rawMsg,
    }, apiKey)
    throw new AuthError(
      formatRoutingError(
        'Trusted routing is temporarily unavailable; retry the booking',
        timedOut ? 'timeout' : 'network_failure',
        { error: errorName.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'UnknownError', stage: 'fetch' },
      ),
      503,
    )
  }

  const redirected = Boolean(response.redirected)
  const { finalUrl, isHttpsOrLocal } = sanitizeFinalResponseUrl(response.url)
  if (redirected && !isHttpsOrLocal) {
    clearTimeout(routingTimer)
    logRoutingFailure('PS-5 routing insecure redirect', {
      provider,
      endpointOrigin: url.origin,
      endpointPath: url.pathname,
      redirected,
      finalUrl,
      status: response.status,
      timedOut: false,
    }, apiKey)
    throw new AuthError(
      formatRoutingError('Trusted routing must use HTTPS', 'invalid_config', {
        detail: 'non_https_redirect',
        redirected: 'true',
        final_url: finalUrl,
      }),
      503,
    )
  }

  let rawText = ''
  try {
    rawText = await response.text()
  } catch (error) {
    const errObj = error && typeof error === 'object' ? (error as { name?: unknown; message?: unknown }) : null
    const errorName = typeof errObj?.name === 'string' && errObj.name ? errObj.name : 'UnknownError'
    const rawMsg = typeof errObj?.message === 'string' ? errObj.message : String(error ?? '')
    const timedOut = abortReasonTimeout || errorName === 'TimeoutError' || errorName === 'AbortError'
    logRoutingFailure('PS-5 routing body read failed', {
      provider,
      endpointOrigin: url.origin,
      endpointPath: url.pathname,
      redirected,
      finalUrl,
      status: response.status,
      timedOut,
      errorName,
      errorMessage: rawMsg,
    }, apiKey)
    throw new AuthError(
      formatRoutingError(
        'Trusted routing is temporarily unavailable; retry the booking',
        timedOut ? 'timeout' : 'network_failure',
        {
          status: response.status,
          error: errorName.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'UnknownError',
          stage: 'read_body',
          redirected: String(redirected),
          final_url: finalUrl,
        },
      ),
      503,
    )
  } finally {
    clearTimeout(routingTimer)
  }

  if (!response.ok) {
    logRoutingFailure('PS-5 routing HTTP error', {
      provider,
      endpointOrigin: url.origin,
      endpointPath: url.pathname,
      redirected,
      finalUrl,
      status: response.status,
      timedOut: false,
      body: rawText,
    }, apiKey)
    throw new AuthError(
      formatRoutingError('Trusted routing is temporarily unavailable; retry the booking', 'http_status', {
        status: response.status,
        ors_code: extractSafeOrsErrorCode(rawText),
        redirected: String(redirected),
        final_url: finalUrl,
      }),
      503,
    )
  }

  let payload: unknown
  try { payload = JSON.parse(rawText) }
  catch {
    logRoutingFailure('PS-5 routing invalid JSON response', {
      provider,
      endpointOrigin: url.origin,
      endpointPath: url.pathname,
      redirected,
      finalUrl,
      status: response.status,
      timedOut: false,
      body: rawText,
    }, apiKey)
    throw new AuthError(
      formatRoutingError('Trusted routing returned an invalid response; retry the booking', 'invalid_response', {
        status: response.status,
        detail: 'invalid_json',
        redirected: String(redirected),
        final_url: finalUrl,
      }),
      503,
    )
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    logRoutingFailure('PS-5 routing unexpected response shape', {
      provider,
      endpointOrigin: url.origin,
      endpointPath: url.pathname,
      redirected,
      finalUrl,
      status: response.status,
      timedOut: false,
      body: rawText,
    }, apiKey)
    throw new AuthError(
      formatRoutingError('Trusted routing returned an invalid response', 'invalid_response', {
        status: response.status,
        detail: 'non_object_payload',
        redirected: String(redirected),
        final_url: finalUrl,
      }),
      503,
    )
  }

  const data = payload as Record<string, unknown>
  if (!Array.isArray(data.features) || data.features.length === 0) {
    const detail = Array.isArray(data.routes) ? 'non_geojson_routes_format' : 'missing_features'
    logRoutingFailure('PS-5 routing missing features in response', {
      provider,
      endpointOrigin: url.origin,
      endpointPath: url.pathname,
      redirected,
      finalUrl,
      status: response.status,
      timedOut: false,
      body: rawText,
    }, apiKey)
    throw new AuthError(
      formatRoutingError('Trusted routing returned an invalid response; retry the booking', 'invalid_response', {
        status: response.status,
        detail,
        redirected: String(redirected),
        final_url: finalUrl,
      }),
      503,
    )
  }
  const firstFeature = data.features[0]
  if (!firstFeature || typeof firstFeature !== 'object' || Array.isArray(firstFeature)) {
    logRoutingFailure('PS-5 routing invalid first feature', {
      provider,
      endpointOrigin: url.origin,
      endpointPath: url.pathname,
      redirected,
      finalUrl,
      status: response.status,
      timedOut: false,
      body: rawText,
    }, apiKey)
    throw new AuthError(
      formatRoutingError('Trusted routing returned an invalid response; retry the booking', 'invalid_response', {
        status: response.status,
        detail: 'invalid_feature',
        redirected: String(redirected),
        final_url: finalUrl,
      }),
      503,
    )
  }

  const firstFeatureObj = firstFeature as Record<string, unknown>
  const properties = firstFeatureObj.properties && typeof firstFeatureObj.properties === 'object' && !Array.isArray(firstFeatureObj.properties)
    ? firstFeatureObj.properties as Record<string, unknown>
    : null
  const summary = properties?.summary && typeof properties.summary === 'object' && !Array.isArray(properties.summary)
    ? properties.summary as Record<string, unknown>
    : null
  const distanceMeters = summary?.distance

  if (typeof distanceMeters !== 'number' || !Number.isFinite(distanceMeters) || distanceMeters <= 0) {
    logRoutingFailure('PS-5 routing invalid road distance', {
      provider,
      endpointOrigin: url.origin,
      endpointPath: url.pathname,
      redirected,
      finalUrl,
      status: response.status,
      timedOut: false,
      body: rawText,
    }, apiKey)
    throw new AuthError(
      formatRoutingError('Trusted routing returned an invalid road distance; retry the booking', 'invalid_response', {
        status: response.status,
        detail: distanceMeters === 0 ? 'zero_distance' : 'invalid_distance',
        redirected: String(redirected),
        final_url: finalUrl,
      }),
      503,
    )
  }
  if (distanceMeters > MAX_ROUTE_DISTANCE_METERS) {
    throw new AuthError('The road route exceeds the 10 km limit', 422)
  }

  const distanceKm = (distanceMeters / 1000).toFixed(3)
  if (Number(distanceKm) <= 0 || Number(distanceKm) > 10) {
    throw new AuthError(
      formatRoutingError('Trusted routing returned an invalid road distance; retry the booking', 'invalid_response', {
        status: response.status,
        detail: 'rounded_zero_distance',
      }),
      503,
    )
  }

  return {
    distanceKm,
    provider,
    reference: extractSafeRouteReference(data, firstFeatureObj, response.headers, apiKey),
  }
}

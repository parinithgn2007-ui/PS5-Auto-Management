import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'

const routingPath = path.join(import.meta.dirname, 'routing.ts')

async function loadRoutingModule() {
  const source = fs.readFileSync(routingPath, 'utf8').replace(
    /import\s+\{\s*AuthError\s*\}\s+from\s+'\.\/supabase\.ts'/,
    `class AuthError extends Error { constructor(message, status) { super(message); this.status = status; this.name = 'AuthError' } }`,
  )
  const js = stripTypeScriptTypes(source, { mode: 'strip', sourceUrl: 'routing.ts' })
  return await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
}

const origin = { latitude: 13.9299, longitude: 75.5681 }
const destination = { latitude: 13.9412, longitude: 75.5795 }

async function withMockedRoutingEnv(envMap, mockFetch, fn) {
  const prevDeno = globalThis.Deno
  const prevFetch = globalThis.fetch
  globalThis.Deno = {
    env: {
      get: (key) => envMap[key],
    },
  }
  globalThis.fetch = mockFetch
  try {
    await fn()
  } finally {
    if (prevDeno === undefined) delete globalThis.Deno
    else globalThis.Deno = prevDeno
    globalThis.fetch = prevFetch
  }
}

const baseEnv = {
  PS5_ROUTING_ENDPOINT: 'https://api.openrouteservice.org/v2/directions/driving-car/geojson',
  PS5_ROUTING_API_KEY: 'test-ors-key-value',
  PS5_ROUTING_PROVIDER_NAME: 'openrouteservice',
}

test('ORS routing sends native GeoJSON POST payload with raw API key and parses valid road distance', async () => {
  const { getTrustedRoadRoute } = await loadRoutingModule()
  let capturedRequest = null

  await withMockedRoutingEnv(
    baseEnv,
    async (url, init) => {
      capturedRequest = { url: String(url), init }
      return new Response(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {
                summary: { distance: 3456.7, duration: 480.2 },
              },
            },
          ],
          metadata: { timestamp: 1735500000123 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'x-request-id': 'ors-req-987' } },
      )
    },
    async () => {
      const route = await getTrustedRoadRoute(origin, destination)
      assert.deepEqual(route, {
        distanceKm: '3.457',
        provider: 'openrouteservice',
        reference: 'ors-req-987',
      })
    },
  )

  assert.equal(capturedRequest.url, baseEnv.PS5_ROUTING_ENDPOINT)
  assert.equal(capturedRequest.init.method, 'POST')
  assert.equal(capturedRequest.init.headers.Authorization, baseEnv.PS5_ROUTING_API_KEY)
  assert.doesNotMatch(capturedRequest.init.headers.Authorization, /^Bearer\s/i)
  assert.equal(capturedRequest.init.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(capturedRequest.init.body), {
    coordinates: [
      [origin.longitude, origin.latitude],
      [destination.longitude, destination.latitude],
    ],
    units: 'm',
  })
  assert.ok(capturedRequest.init.signal instanceof AbortSignal)
})

test('ORS routing handles exact 10,000 m boundary and sanitizes missing or leaky references', async () => {
  const { getTrustedRoadRoute } = await loadRoutingModule()

  await withMockedRoutingEnv(
    baseEnv,
    async () => new Response(
      JSON.stringify({
        features: [{ id: baseEnv.PS5_ROUTING_API_KEY, properties: { summary: { distance: 10000 } } }],
      }),
      { status: 200 },
    ),
    async () => {
      const route = await getTrustedRoadRoute(origin, destination)
      assert.deepEqual(route, {
        distanceKm: '10.000',
        provider: 'openrouteservice',
        reference: null,
      })
    },
  )
})

test('ORS routing rejects missing environment secrets fail-closed without calling fetch', async () => {
  const { getTrustedRoadRoute } = await loadRoutingModule()

  for (const missingKey of ['PS5_ROUTING_ENDPOINT', 'PS5_ROUTING_API_KEY', 'PS5_ROUTING_PROVIDER_NAME']) {
    const env = { ...baseEnv }
    delete env[missingKey]
    let fetchCalled = false

    await withMockedRoutingEnv(
      env,
      async () => {
        fetchCalled = true
        throw new Error('fetch should not be called')
      },
      async () => {
        await assert.rejects(
          () => getTrustedRoadRoute(origin, destination),
          (err) => err.name === 'AuthError' && err.status === 503 && /not configured/i.test(err.message),
        )
      },
    )
    assert.equal(fetchCalled, false, `${missingKey} missing must not trigger network fetch`)
  }
})

test('ORS routing enforces HTTPS except localhost and rejects HTTP endpoints', async () => {
  const { getTrustedRoadRoute } = await loadRoutingModule()

  await withMockedRoutingEnv(
    { ...baseEnv, PS5_ROUTING_ENDPOINT: 'http://api.openrouteservice.org/v2/directions/driving-car/geojson' },
    async () => {
      throw new Error('fetch should not be called for non-HTTPS endpoint')
    },
    async () => {
      await assert.rejects(
        () => getTrustedRoadRoute(origin, destination),
        (err) => err.name === 'AuthError' && err.status === 503 && /HTTPS/i.test(err.message),
      )
    },
  )
})

test('ORS routing rejects routes exceeding 10,000 metres with HTTP 422', async () => {
  const { getTrustedRoadRoute } = await loadRoutingModule()

  await withMockedRoutingEnv(
    baseEnv,
    async () => new Response(
      JSON.stringify({
        features: [{ properties: { summary: { distance: 10000.1 } } }],
      }),
      { status: 200 },
    ),
    async () => {
      await assert.rejects(
        () => getTrustedRoadRoute(origin, destination),
        (err) => err.name === 'AuthError' && err.status === 422 && /exceeds the 10 km limit/i.test(err.message),
      )
    },
  )
})

test('ORS routing rejects zero, negative, non-numeric, and malformed responses fail-closed', async () => {
  const { getTrustedRoadRoute } = await loadRoutingModule()

  const invalidResponses = [
    () => new Response('not-json', { status: 200 }),
    () => new Response(JSON.stringify({ features: [] }), { status: 200 }),
    () => new Response(JSON.stringify({ features: [{ properties: {} }] }), { status: 200 }),
    () => new Response(JSON.stringify({ features: [{ properties: { summary: { distance: 0 } } }] }), { status: 200 }),
    () => new Response(JSON.stringify({ features: [{ properties: { summary: { distance: -150 } } }] }), { status: 200 }),
    () => new Response(JSON.stringify({ features: [{ properties: { summary: { distance: 0.4 } } }] }), { status: 200 }),
    () => new Response(JSON.stringify({ features: [{ properties: { summary: { distance: '1500' } } }] }), { status: 200 }),
    () => new Response(JSON.stringify({ error: { message: 'rate limit' } }), { status: 429 }),
  ]

  for (const makeResponse of invalidResponses) {
    await withMockedRoutingEnv(baseEnv, async () => makeResponse(), async () => {
      await assert.rejects(
        () => getTrustedRoadRoute(origin, destination),
        (err) => err.name === 'AuthError' && err.status === 503,
      )
    })
  }

  await withMockedRoutingEnv(
    baseEnv,
    async () => {
      throw new DOMException('Timed out', 'TimeoutError')
    },
    async () => {
      await assert.rejects(
        () => getTrustedRoadRoute(origin, destination),
        (err) => err.name === 'AuthError' && err.status === 503 && /unavailable/i.test(err.message),
      )
    },
  )
})

test('ORS routing logs sanitized diagnostics on HTTP error, timeout, and network exception without secrets or coordinates', async () => {
  const { getTrustedRoadRoute } = await loadRoutingModule()
  const logs = []
  const prevError = console.error
  console.error = (...args) => { logs.push(args) }

  try {
    const longNoise = 'x'.repeat(650)
    await withMockedRoutingEnv(
      baseEnv,
      async () => new Response(
        JSON.stringify({
          error: {
            message: `Invalid key ${baseEnv.PS5_ROUTING_API_KEY} for coordinates [75.5681, 13.9299] and Bearer secret-tok ${longNoise}`,
          },
          query: { coordinates: [[75.5681, 13.9299], [75.5795, 13.9412]] },
        }),
        { status: 403 },
      ),
      async () => {
        await assert.rejects(
          () => getTrustedRoadRoute(origin, destination),
          (err) => err.name === 'AuthError' && err.status === 503,
        )
      },
    )

    assert.equal(logs.length, 1)
    assert.equal(logs[0][0], 'PS-5 routing HTTP error')
    assert.equal(logs[0][1].status, 403)
    assert.equal(logs[0][1].timedOut, false)
    assert.ok(logs[0][1].body.length <= 500)
    assert.doesNotMatch(JSON.stringify(logs[0]), new RegExp(baseEnv.PS5_ROUTING_API_KEY))
    assert.doesNotMatch(JSON.stringify(logs[0]), /secret-tok/)
    assert.doesNotMatch(JSON.stringify(logs[0]), /75\.5681|13\.9299|75\.5795|13\.9412/)

    logs.length = 0
    await withMockedRoutingEnv(
      baseEnv,
      async () => {
        throw new DOMException('The operation timed out', 'TimeoutError')
      },
      async () => {
        await assert.rejects(
          () => getTrustedRoadRoute(origin, destination),
          (err) => err.name === 'AuthError' && err.status === 503,
        )
      },
    )

    assert.equal(logs.length, 1)
    assert.equal(logs[0][0], 'PS-5 routing fetch exception')
    assert.equal(logs[0][1].timedOut, true)
    assert.equal(logs[0][1].errorName, 'TimeoutError')
    assert.match(logs[0][1].errorMessage, /timed out/i)

    logs.length = 0
    await withMockedRoutingEnv(
      baseEnv,
      async () => {
        throw new TypeError(`DNS lookup failed with ${baseEnv.PS5_ROUTING_API_KEY}`)
      },
      async () => {
        await assert.rejects(
          () => getTrustedRoadRoute(origin, destination),
          (err) => err.name === 'AuthError' && err.status === 503,
        )
      },
    )

    assert.equal(logs.length, 1)
    assert.equal(logs[0][1].timedOut, false)
    assert.equal(logs[0][1].errorName, 'TypeError')
    assert.doesNotMatch(logs[0][1].errorMessage, new RegExp(baseEnv.PS5_ROUTING_API_KEY))
  } finally {
    console.error = prevError
  }
})

test('ORS routing exposes safe diagnostic categories only in test environments and omits them in production', async () => {
  const { getTrustedRoadRoute } = await loadRoutingModule()
  const testEnv = { ...baseEnv, SUPABASE_URL: 'https://litpowfnuuxvriwcculs.supabase.co' }
  const prodEnv = { ...baseEnv, SUPABASE_URL: 'https://eclvjeovqqjpgizwnjhz.supabase.co' }
  const prevError = console.error
  console.error = () => {}

  try {
    // 1. HTTP status category with ORS numeric code, stripping raw message/secrets/coords
    await withMockedRoutingEnv(
      testEnv,
      async () => new Response(
        JSON.stringify({ error: { code: 2010, message: `secret=${baseEnv.PS5_ROUTING_API_KEY} coords=[75.5681,13.9299]` } }),
        { status: 404 },
      ),
      async () => {
        await assert.rejects(
          () => getTrustedRoadRoute(origin, destination),
          (err) => {
            assert.equal(err.status, 503)
            assert.match(err.message, /\[ors_diag: category=http_status; status=404; ors_code=2010; redirected=false; final_url=unspecified\]/)
            assert.doesNotMatch(err.message, new RegExp(baseEnv.PS5_ROUTING_API_KEY))
            assert.doesNotMatch(err.message, /75\.5681|13\.9299/)
            return true
          },
        )
      },
    )

    // 2. Timeout category
    await withMockedRoutingEnv(
      testEnv,
      async () => { throw new DOMException('Timed out', 'TimeoutError') },
      async () => {
        await assert.rejects(
          () => getTrustedRoadRoute(origin, destination),
          (err) => err.status === 503 && /\[ors_diag: category=timeout; error=TimeoutError; stage=fetch\]/.test(err.message),
        )
      },
    )

    // 3. Network failure category
    await withMockedRoutingEnv(
      testEnv,
      async () => { throw new TypeError('socket hang up') },
      async () => {
        await assert.rejects(
          () => getTrustedRoadRoute(origin, destination),
          (err) => err.status === 503 && /\[ors_diag: category=network_failure; error=TypeError; stage=fetch\]/.test(err.message),
        )
      },
    )

    // 4. Invalid response category (detecting non-GeoJSON routes format vs invalid JSON)
    await withMockedRoutingEnv(
      testEnv,
      async () => new Response(JSON.stringify({ routes: [{ summary: { distance: 2500 } }] }), { status: 200 }),
      async () => {
        await assert.rejects(
          () => getTrustedRoadRoute(origin, destination),
          (err) => err.status === 503 && /\[ors_diag: category=invalid_response; status=200; detail=non_geojson_routes_format; redirected=false; final_url=unspecified\]/.test(err.message),
        )
      },
    )

    // 5. Redirected response logs final origin+pathname only and strips query string/credentials
    await withMockedRoutingEnv(
      testEnv,
      async () => {
        const res = new Response('Gone', { status: 410 })
        Object.defineProperty(res, 'redirected', { value: true })
        Object.defineProperty(res, 'url', { value: `https://user:pass@api.heigit.org/openrouteservice/v2/directions/driving-car/geojson?api_key=${baseEnv.PS5_ROUTING_API_KEY}` })
        return res
      },
      async () => {
        await assert.rejects(
          () => getTrustedRoadRoute(origin, destination),
          (err) => {
            assert.equal(err.status, 503)
            assert.match(err.message, /category=http_status; status=410; redirected=true; final_url=https:\/\/api\.heigit\.org\/openrouteservice\/v2\/directions\/driving-car\/geojson\]/)
            assert.doesNotMatch(err.message, /api_key|user:pass/)
            assert.doesNotMatch(err.message, new RegExp(baseEnv.PS5_ROUTING_API_KEY))
            return true
          },
        )
      },
    )

    // 6. Production mode must never emit diagnostic suffixes
    await withMockedRoutingEnv(
      prodEnv,
      async () => new Response(JSON.stringify({ error: { code: 2003, message: 'Forbidden' } }), { status: 403 }),
      async () => {
        await assert.rejects(
          () => getTrustedRoadRoute(origin, destination),
          (err) => err.status === 503 && err.message === 'Trusted routing is temporarily unavailable; retry the booking',
        )
      },
    )
  } finally {
    console.error = prevError
  }
})

import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { invokeAuthenticatedEdgeFunction } from '../components/common/edge-function-utils'

export const ALLOWED_DEMO_ONLINE_HOST = 'litpowfnuuxvriwcculs.supabase.co'
export const GPS_SESSION_DURATION_SECONDS = 30

export const DEMO_DRIVER_GPS_PRESET = {
  label: 'Shivamogga Bus Stand, Karnataka',
  latitude: 13.92899,
  longitude: 75.56807,
  source: 'OpenStreetMap KSRTC Bus Stand (node 1632208484)',
} as const

export function isDemoOnlineEnvironmentAllowed(
  supabaseUrl: string | undefined = import.meta.env.VITE_SUPABASE_URL,
): boolean {
  if (!supabaseUrl) return false
  try {
    const host = new URL(supabaseUrl).hostname.toLowerCase()
    return host === ALLOWED_DEMO_ONLINE_HOST
      || host === 'localhost'
      || host === '127.0.0.1'
      || host === 'e2e-mock.supabase.co'
  } catch {
    return false
  }
}

export interface DriverGpsState {
  status: 'idle' | 'sharing' | 'demo' | 'denied' | 'unavailable' | 'error'
  lastSentAt: string | null
  coords: { latitude: number; longitude: number } | null
  errorMessage: string | null
  isDemo: boolean
  locationLabel?: string | null
  remainingSeconds: number
}

export function useDriverGpsPublisher({
  enabled,
  demoMode = false,
  activeRide,
  sessionDurationMs = GPS_SESSION_DURATION_SECONDS * 1000,
  onPublished,
  onRejected,
  onExpired,
}: {
  enabled: boolean
  demoMode?: boolean
  activeRide: boolean
  sessionDurationMs?: number
  onPublished?: () => void
  onRejected?: (reason: string) => void
  onExpired?: () => void
}): DriverGpsState {
  const [state, setState] = useState<DriverGpsState>({
    status: 'idle',
    lastSentAt: null,
    coords: null,
    errorMessage: null,
    isDemo: false,
    remainingSeconds: 0,
  })
  const lastSentMsRef = useRef(0)
  const latestCoordsRef = useRef<{ latitude: number; longitude: number } | null>(null)
  const watcherActiveRef = useRef(false)
  const onPublishedRef = useRef(onPublished)
  const onRejectedRef = useRef(onRejected)
  const onExpiredRef = useRef(onExpired)
  useEffect(() => {
    onPublishedRef.current = onPublished
  }, [onPublished])
  useEffect(() => {
    onRejectedRef.current = onRejected
  }, [onRejected])
  useEffect(() => {
    onExpiredRef.current = onExpired
  }, [onExpired])

  useEffect(() => {
    if (!enabled || demoMode) return
    if (!navigator.geolocation || !supabase) return
    if (watcherActiveRef.current) return
    const client = supabase

    let active = true
    let pushInFlight = false
    watcherActiveRef.current = true
    const effectiveDurationMs = Math.max(1000, sessionDurationMs)
    const expiresAtMs = Date.now() + effectiveDurationMs
    const intervalMs = activeRide ? 10_000 : effectiveDurationMs
    const initialSeconds = Math.ceil(effectiveDurationMs / 1000)

    const initialSyncTimer = window.setTimeout(() => {
      if (!active) return
      setState((current) => ({
        ...current,
        status: current.status === 'idle' ? 'sharing' : current.status,
        errorMessage: null,
        isDemo: false,
        remainingSeconds: Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000)),
      }))
    }, 0)

    let watchId: number | null = null
    let publishTimer: number | null = null
    let countdownTimer: number | null = null

    const stopAllTracking = () => {
      active = false
      watcherActiveRef.current = false
      window.clearTimeout(initialSyncTimer)
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId)
        watchId = null
      }
      if (publishTimer !== null) {
        window.clearInterval(publishTimer)
        publishTimer = null
      }
      if (countdownTimer !== null) {
        window.clearInterval(countdownTimer)
        countdownTimer = null
      }
    }

    const pushPresence = async (latitude: number, longitude: number, force = false) => {
      if (!active || pushInFlight || Date.now() >= expiresAtMs) return
      const now = Date.now()
      if (!force && now - lastSentMsRef.current < intervalMs - 1000) return
      if (force && now - lastSentMsRef.current < 2_000) return
      pushInFlight = true
      lastSentMsRef.current = now
      try {
        const result = await invokeAuthenticatedEdgeFunction(client, 'driver-vehicle-admin', {
          action: 'driver_presence',
          online: true,
          latitude,
          longitude,
        })
        if (!active) return
        if (result.error) {
          const detail = result.errorMessage || 'GPS presence update failed.'
          const terminalRejection = result.sessionExpired || result.httpStatus === 403 || result.httpStatus === 409
          if (terminalRejection) {
            stopAllTracking()
            onRejectedRef.current?.(detail)
          }
          setState((current) => ({ ...current, status: 'error', coords: { latitude, longitude }, errorMessage: detail, isDemo: false }))
          return
        }
        setState((current) => ({
          ...current,
          status: 'sharing',
          lastSentAt: new Date().toISOString(),
          coords: { latitude, longitude },
          errorMessage: null,
          isDemo: false,
          remainingSeconds: Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000)),
        }))
        onPublishedRef.current?.()
      } catch (err) {
        if (!active) return
        setState((current) => ({
          ...current,
          status: 'error',
          errorMessage: err instanceof Error ? err.message : 'Network error updating GPS presence.',
          isDemo: false,
        }))
      } finally {
        pushInFlight = false
      }
    }

    watchId = navigator.geolocation.watchPosition(
      (position) => {
        if (!active || Date.now() >= expiresAtMs) return
        const next = { latitude: position.coords.latitude, longitude: position.coords.longitude }
        const firstFix = latestCoordsRef.current === null
        latestCoordsRef.current = next
        setState((current) => ({ ...current, coords: next, isDemo: false }))
        void pushPresence(next.latitude, next.longitude, firstFix)
      },
      (geoError) => {
        if (!active) return
        const denied = geoError.code === geoError.PERMISSION_DENIED
        setState((current) => ({
          ...current,
          status: denied ? 'denied' : 'unavailable',
          lastSentAt: null,
          coords: null,
          errorMessage: denied ? 'Location permission denied.' : 'Unable to determine current GPS position.',
          isDemo: false,
        }))
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 5_000 },
    )

    publishTimer = window.setInterval(() => {
      if (!active || Date.now() >= expiresAtMs) return
      if (latestCoordsRef.current) {
        void pushPresence(latestCoordsRef.current.latitude, latestCoordsRef.current.longitude, true)
      }
    }, intervalMs)

    countdownTimer = window.setInterval(() => {
      if (!active) return
      const remaining = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000))
      if (remaining <= 0) {
        stopAllTracking()
        latestCoordsRef.current = null
        setState({
          status: 'idle',
          lastSentAt: null,
          coords: null,
          errorMessage: null,
          isDemo: false,
          remainingSeconds: 0,
        })
        onExpiredRef.current?.()
        return
      }
      setState((current) => (current.remainingSeconds === remaining ? current : { ...current, remainingSeconds: remaining }))
    }, 250)

    const handlePageExit = () => {
      stopAllTracking()
    }
    window.addEventListener('pagehide', handlePageExit)
    window.addEventListener('beforeunload', handlePageExit)

    void initialSeconds
    return () => {
      window.removeEventListener('pagehide', handlePageExit)
      window.removeEventListener('beforeunload', handlePageExit)
      stopAllTracking()
      latestCoordsRef.current = null
    }
  }, [enabled, demoMode, activeRide, sessionDurationMs])

  if (demoMode) {
    return {
      status: 'demo',
      lastSentAt: null,
      coords: { latitude: DEMO_DRIVER_GPS_PRESET.latitude, longitude: DEMO_DRIVER_GPS_PRESET.longitude },
      errorMessage: null,
      isDemo: true,
      locationLabel: DEMO_DRIVER_GPS_PRESET.label,
      remainingSeconds: 0,
    }
  }
  if (!enabled) {
    return { status: 'idle', lastSentAt: null, coords: null, errorMessage: null, isDemo: false, remainingSeconds: 0 }
  }
  if (typeof navigator !== 'undefined' && !navigator.geolocation) {
    return { status: 'unavailable', lastSentAt: null, coords: null, errorMessage: 'Browser geolocation is unavailable.', isDemo: false, remainingSeconds: 0 }
  }
  if (!supabase) {
    return { status: 'error', lastSentAt: null, coords: null, errorMessage: 'Supabase client is unavailable.', isDemo: false, remainingSeconds: 0 }
  }
  return state
}

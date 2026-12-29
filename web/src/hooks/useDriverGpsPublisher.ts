import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { invokeAuthenticatedEdgeFunction } from '../components/common/edge-function-utils'

export interface DriverGpsState {
  status: 'idle' | 'sharing' | 'denied' | 'unavailable' | 'error'
  lastSentAt: string | null
  coords: { latitude: number; longitude: number } | null
  errorMessage: string | null
}

export function useDriverGpsPublisher({
  enabled,
  activeRide,
  onPublished,
  onRejected,
}: {
  enabled: boolean
  activeRide: boolean
  onPublished?: () => void
  onRejected?: (reason: string) => void
}): DriverGpsState {
  const [state, setState] = useState<DriverGpsState>({
    status: 'idle',
    lastSentAt: null,
    coords: null,
    errorMessage: null,
  })
  const lastSentMsRef = useRef(0)
  const latestCoordsRef = useRef<{ latitude: number; longitude: number } | null>(null)
  const onPublishedRef = useRef(onPublished)
  const onRejectedRef = useRef(onRejected)
  useEffect(() => {
    onPublishedRef.current = onPublished
  }, [onPublished])
  useEffect(() => {
    onRejectedRef.current = onRejected
  }, [onRejected])

  useEffect(() => {
    if (!enabled) return
    if (!navigator.geolocation || !supabase) return
    const client = supabase

    let active = true
    let pushInFlight = false
    const intervalMs = activeRide ? 10_000 : 30_000

    const pushPresence = async (latitude: number, longitude: number, force = false) => {
      if (pushInFlight) return
      const now = Date.now()
      if (!force && now - lastSentMsRef.current < intervalMs - 1000) return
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
            active = false
            navigator.geolocation.clearWatch(watchId)
            window.clearInterval(timer)
            onRejectedRef.current?.(detail)
          }
          setState((current) => ({ ...current, status: 'error', coords: { latitude, longitude }, errorMessage: detail }))
          return
        }
        setState({
          status: 'sharing',
          lastSentAt: new Date().toISOString(),
          coords: { latitude, longitude },
          errorMessage: null,
        })
        onPublishedRef.current?.()
      } catch (err) {
        if (!active) return
        setState((current) => ({
          ...current,
          status: 'error',
          errorMessage: err instanceof Error ? err.message : 'Network error updating GPS presence.',
        }))
      } finally {
        pushInFlight = false
      }
    }

    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        if (!active) return
        const next = { latitude: position.coords.latitude, longitude: position.coords.longitude }
        const firstFix = latestCoordsRef.current === null
        latestCoordsRef.current = next
        void pushPresence(next.latitude, next.longitude, firstFix)
      },
      (geoError) => {
        if (!active) return
        const denied = geoError.code === geoError.PERMISSION_DENIED
        setState({
          status: denied ? 'denied' : 'unavailable',
          lastSentAt: null,
          coords: null,
          errorMessage: denied ? 'Location permission denied.' : 'Unable to determine current GPS position.',
        })
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 5_000 },
    )

    const timer = window.setInterval(() => {
      if (latestCoordsRef.current) {
        void pushPresence(latestCoordsRef.current.latitude, latestCoordsRef.current.longitude, true)
      }
    }, intervalMs)

    return () => {
      active = false
      navigator.geolocation.clearWatch(watchId)
      window.clearInterval(timer)
    }
  }, [enabled, activeRide])

  if (!enabled) return { status: 'idle', lastSentAt: null, coords: null, errorMessage: null }
  if (typeof navigator !== 'undefined' && !navigator.geolocation) {
    return { status: 'unavailable', lastSentAt: null, coords: null, errorMessage: 'Browser geolocation is unavailable.' }
  }
  if (!supabase) {
    return { status: 'error', lastSentAt: null, coords: null, errorMessage: 'Supabase client is unavailable.' }
  }
  return state
}

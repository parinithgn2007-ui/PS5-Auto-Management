import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { extractEdgeFunctionError } from '../components/common/edge-function-utils'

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
}: {
  enabled: boolean
  activeRide: boolean
  onPublished?: () => void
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
  useEffect(() => {
    onPublishedRef.current = onPublished
  }, [onPublished])

  useEffect(() => {
    if (!enabled) return
    if (!navigator.geolocation || !supabase) return
    const client = supabase

    let active = true
    const intervalMs = activeRide ? 10_000 : 30_000

    const pushPresence = async (latitude: number, longitude: number, force = false) => {
      const now = Date.now()
      if (!force && now - lastSentMsRef.current < intervalMs - 1000) return
      lastSentMsRef.current = now
      try {
        const { error } = await client.functions.invoke('driver-vehicle-admin', {
          body: { action: 'driver_presence', online: true, latitude, longitude },
        })
        if (!active) return
        if (error) {
          const detail = await extractEdgeFunctionError(error)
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

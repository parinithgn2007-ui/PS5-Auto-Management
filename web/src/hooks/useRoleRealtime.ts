import { useEffect, useRef } from 'react'
import { supabase } from '../lib/supabase'
import type { RoleKey } from '../types/navigation'

let channelSequence = 0

export function useRoleRealtime({
  enabled,
  role,
  onChange,
}: {
  enabled: boolean
  role: RoleKey
  onChange: () => void
}) {
  const onChangeRef = useRef(onChange)
  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    if (!enabled || !supabase) return
    const client = supabase
    let active = true
    let debounceTimer: number | null = null
    const triggerRefresh = () => {
      if (!active) return
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      debounceTimer = window.setTimeout(() => {
        if (active) onChangeRef.current()
      }, 350)
    }

    const channel = client.channel(`ps5-role-${role}-${++channelSequence}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ride_bookings' }, triggerRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ride_offers' }, triggerRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications' }, triggerRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'night_permits' }, triggerRefresh)
      .subscribe()

    return () => {
      active = false
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      void client.removeChannel(channel)
    }
  }, [enabled, role])
}

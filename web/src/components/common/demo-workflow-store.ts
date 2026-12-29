import type { RoleKey } from '../../types/navigation'

export interface DemoRide {
  id: string
  pickup: string
  destination: string
  status: 'requested' | 'driver_accepted' | 'confirmed' | 'otp_issued' | 'in_progress' | 'cancelled'
  otp?: string
  otpAttempts?: number
  otpLocked?: boolean
}

export interface DemoEvent { id: string; role: RoleKey; message: string; at: string }
export interface DemoState { ride: DemoRide | null; online: boolean; events: DemoEvent[] }
export type DemoStateChange = (current: DemoState) => DemoState

export const DEMO_STORAGE_KEY = 'ps5-local-demo-workflow-v1'
export const DEMO_WORKFLOW_EVENT = 'ps5-demo-workflow-updated'
const statuses = new Set<DemoRide['status']>(['requested', 'driver_accepted', 'confirmed', 'otp_issued', 'in_progress', 'cancelled'])
const roles = new Set<RoleKey>(['admin', 'police', 'driver', 'passenger'])

export function emptyDemoState(): DemoState { return { ride: null, online: false, events: [] } }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function normalizeState(value: unknown): DemoState {
  if (!isRecord(value)) return emptyDemoState()
  const rideValue = value.ride
  let ride: DemoRide | null = null
  if (isRecord(rideValue) && typeof rideValue.id === 'string' && typeof rideValue.pickup === 'string' && typeof rideValue.destination === 'string' && typeof rideValue.status === 'string' && statuses.has(rideValue.status as DemoRide['status'])) {
    ride = {
      id: rideValue.id,
      pickup: rideValue.pickup,
      destination: rideValue.destination,
      status: rideValue.status as DemoRide['status'],
      ...(typeof rideValue.otp === 'string' ? { otp: rideValue.otp } : {}),
      ...(typeof rideValue.otpAttempts === 'number' && Number.isFinite(rideValue.otpAttempts) ? { otpAttempts: rideValue.otpAttempts } : {}),
      ...(rideValue.otpLocked === true ? { otpLocked: true } : {}),
    }
  }
  const events = Array.isArray(value.events) ? value.events.filter((event): event is DemoEvent => isRecord(event) && typeof event.id === 'string' && typeof event.role === 'string' && roles.has(event.role as RoleKey) && typeof event.message === 'string' && typeof event.at === 'string').slice(0, 12) : []
  return { ride, online: value.online === true, events }
}

export function readDemoState(): DemoState {
  if (typeof window === 'undefined') return emptyDemoState()
  try {
    const raw = window.localStorage.getItem(DEMO_STORAGE_KEY)
    return raw ? normalizeState(JSON.parse(raw) as unknown) : emptyDemoState()
  } catch {
    return emptyDemoState()
  }
}

export function subscribeDemoState(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const refreshForKey = (event: StorageEvent) => {
    if (event.key === DEMO_STORAGE_KEY || event.key === null) onChange()
  }
  window.addEventListener('storage', refreshForKey)
  window.addEventListener(DEMO_WORKFLOW_EVENT, onChange)
  return () => {
    window.removeEventListener('storage', refreshForKey)
    window.removeEventListener(DEMO_WORKFLOW_EVENT, onChange)
  }
}

export function updateDemoState(change: DemoStateChange): { state: DemoState; persisted: boolean } {
  const state = normalizeState(change(readDemoState()))
  let persisted = false
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(state))
      persisted = true
    } catch {
      persisted = false
    }
    window.dispatchEvent(new Event(DEMO_WORKFLOW_EVENT))
  }
  return { state, persisted }
}

export function createDemoBooking(state: DemoState, pickup: string, destination: string, id: string, at: string): DemoState {
  return {
    ...state,
    ride: { id, pickup: pickup.trim(), destination: destination.trim(), status: 'requested' },
    events: [{ id: `${id}-created`, role: 'passenger' as const, message: 'Local request only; no route, fare, or dispatch call occurred.', at }, ...state.events].slice(0, 12),
  }
}

export function acceptDemoBooking(state: DemoState, eventId: string, at: string): DemoState {
  if (!state.ride || state.ride.status !== 'requested') return state
  return {
    ...state,
    ride: { ...state.ride, status: 'driver_accepted' },
    events: [{ id: eventId, role: 'driver' as const, message: 'Acceptance simulated locally; no backend offer was accepted.', at }, ...state.events].slice(0, 12),
  }
}

export function declineDemoDriverOffer(state: DemoState, eventId: string, at: string): DemoState {
  if (!state.ride || state.ride.status !== 'requested') return state
  return {
    ...state,
    events: [{ id: eventId, role: 'driver' as const, message: 'Driver decline simulated locally; request remains open for next demo candidate.', at }, ...state.events].slice(0, 12),
  }
}

export function cancelDemoPassengerBooking(state: DemoState, eventId: string, at: string): DemoState {
  if (!state.ride || state.ride.status !== 'requested') return state
  return {
    ...state,
    ride: { ...state.ride, status: 'cancelled' },
    events: [{ id: eventId, role: 'passenger' as const, message: 'Passenger cancellation simulated locally before driver acceptance.', at }, ...state.events].slice(0, 12),
  }
}

export function withdrawDemoDriverOffer(state: DemoState, eventId: string, at: string): DemoState {
  if (!state.ride || state.ride.status !== 'driver_accepted') return state
  return {
    ...state,
    ride: { ...state.ride, status: 'requested' },
    events: [{ id: eventId, role: 'driver' as const, message: 'Driver withdrawal simulated locally before passenger confirmation; request remains in demo dispatch.', at }, ...state.events].slice(0, 12),
  }
}

export function confirmDemoOffer(state: DemoState, eventId: string, at: string): DemoState {
  if (!state.ride || state.ride.status !== 'driver_accepted') return state
  return {
    ...state,
    ride: { ...state.ride, status: 'confirmed' },
    events: [{ id: eventId, role: 'passenger' as const, message: 'Passenger confirmation simulated locally; no driver or permit was verified.', at }, ...state.events].slice(0, 12),
  }
}

export function rejectDemoDriverOffer(state: DemoState, eventId: string, at: string): DemoState {
  if (!state.ride || state.ride.status !== 'driver_accepted') return state
  return {
    ...state,
    ride: { ...state.ride, status: 'requested' },
    events: [{ id: eventId, role: 'passenger' as const, message: 'Passenger rejected driver locally; demo request returned to driver dispatch.', at }, ...state.events].slice(0, 12),
  }
}

export function issueDemoPickupCode(state: DemoState, eventId: string, code: string, at: string): DemoState {
  if (!state.ride || state.ride.status !== 'confirmed') return state
  return {
    ...state,
    ride: { ...state.ride, status: 'otp_issued', otp: code, otpAttempts: 0, otpLocked: false },
    events: [{ id: eventId, role: 'passenger' as const, message: 'Demo-only pickup code created locally.', at }, ...state.events].slice(0, 12),
  }
}

export function verifyDemoPickupCode(state: DemoState, candidateCode: string, eventId: string, at: string): DemoState {
  if (!state.ride || state.ride.status !== 'otp_issued' || state.ride.otpLocked) return state
  if (candidateCode === state.ride.otp) {
    return {
      ...state,
      ride: { id: state.ride.id, pickup: state.ride.pickup, destination: state.ride.destination, status: 'in_progress' },
      events: [{ id: eventId, role: 'driver' as const, message: 'Code match simulated locally; no ride started in Supabase.', at }, ...state.events].slice(0, 12),
    }
  }
  const nextAttempts = (state.ride.otpAttempts ?? 0) + 1
  const locked = nextAttempts >= 5
  return {
    ...state,
    ride: { ...state.ride, otpAttempts: nextAttempts, otpLocked: locked },
    events: [{
      id: eventId,
      role: 'driver' as const,
      message: locked ? 'Demo pickup code locked after 5 incorrect local attempts.' : `Demo pickup code mismatch (${nextAttempts}/5 local attempts).`,
      at,
    }, ...state.events].slice(0, 12),
  }
}

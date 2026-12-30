import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { invokeAuthenticatedEdgeFunction, summarizeActionResponse } from '../common/edge-function-utils'
import { QrCameraScanner, QrVerificationPopup, type QrVerificationPayload } from '../common/QrTools'

export interface PassengerFareSummary {
  isAuthoritative: boolean
  label: string
  amountInr: number | null
  baseAmountInr: number | null
  nightSurchargeApplied: boolean
  surchargePercent: number
  surchargeAmountInr: number
  policyVersion: number | null
  currency: string
  note: string
}

export interface PassengerBookingSummary {
  id: string
  referenceNumber?: string | null
  status: string
  pickupLabel: string | null
  dropoffLabel: string | null
  routeDistanceKm: number | string | null
  requestedAt: string | null
  passengerConfirmedAt: string | null
  rideStartedAt: string | null
  cancellationReason: string | null
  fare?: PassengerFareSummary | null
}

export interface PassengerDriverAssignment {
  offerId: string
  offerStatus: string
  confirmationDeadlineAt: string | null
  confirmedAt: string | null
  driver: {
    displayName: string
    registrationReference?: string | null
    verificationStatus: string
    photoUrl: string | null
    isDemo?: boolean
    locationLabel?: string | null
  }
  vehicle: {
    registrationNumber: string
    vehicleType: string
    makeModel: string | null
    verificationStatus?: string
  } | null
  nightPermit?: {
    status: string
    validFrom: string | null
    validUntil: string | null
    required: boolean
    missing?: boolean
    referenceNumber?: string | null
    reason: string
  } | null
  verification?: {
    confirmationBlocked: boolean
    blockReason: string | null
    unavailable: boolean
    timezone?: string
  } | null
}

interface AssignmentResponse {
  booking: PassengerBookingSummary | null
  assignment: PassengerDriverAssignment | null
}

function formatDeadlineCountdown(deadlineIso: string | null, nowMs: number): {
  label: string
  expired: boolean
  deadlineDisplay: string | null
} {
  if (!deadlineIso) return { label: '2-minute confirmation window active', expired: false, deadlineDisplay: null }
  const deadlineMs = Date.parse(deadlineIso)
  if (!Number.isFinite(deadlineMs)) return { label: '2-minute confirmation window active', expired: false, deadlineDisplay: null }
  const deadlineDisplay = new Date(deadlineMs).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  const diffSec = Math.ceil((deadlineMs - nowMs) / 1000)
  if (diffSec <= 0) return { label: 'Confirmation window expired — requesting next driver…', expired: true, deadlineDisplay }
  const mins = Math.floor(diffSec / 60)
  const secs = diffSec % 60
  return {
    label: `${mins}m ${String(secs).padStart(2, '0')}s remaining to confirm`,
    expired: false,
    deadlineDisplay,
  }
}

function formatIstDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return '—'
  return new Date(ms).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function normalizeVerificationStatus(raw: string | null | undefined): string {
  if (!raw) return 'UNAVAILABLE'
  const upper = raw.trim().toUpperCase()
  if (upper === 'ACTIVE' || upper === 'VERIFIED' || upper === 'APPROVED') return 'APPROVED'
  if (upper === 'PENDING') return 'PENDING'
  if (upper === 'REJECTED' || upper === 'SUSPENDED' || upper === 'INACTIVE') return 'REJECTED'
  if (upper === 'EXPIRED') return 'EXPIRED'
  if (upper === 'REVOKED') return 'REVOKED'
  if (upper === 'NOT_REQUIRED') return 'NOT REQUIRED'
  if (upper === 'NOT_APPROVED') return 'REJECTED'
  if (upper === 'UNAVAILABLE') return 'UNAVAILABLE'
  return 'UNAVAILABLE'
}

function verificationBadgeClass(normalized: string): string {
  if (normalized === 'APPROVED' || normalized === 'NOT REQUIRED') return 'ps5-vbadge ps5-vbadge-approved'
  if (normalized === 'PENDING') return 'ps5-vbadge ps5-vbadge-pending'
  if (normalized === 'REJECTED' || normalized === 'EXPIRED' || normalized === 'REVOKED') return 'ps5-vbadge ps5-vbadge-danger'
  return 'ps5-vbadge ps5-vbadge-unavailable'
}

function formatCurrencyInr(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return 'Pending ride start'
  return `₹${amount.toFixed(2)}`
}

const PASSENGER_PANEL_TIMEOUT_MS = 12_000
const ACTIVE_BOOKING_POLL_MS = 15_000
const CANCELLATION_REASON_OPTIONS = [
  'Change of plans',
  'Driver wait time is too long',
  'Found alternative transport',
  'Booked wrong pickup or destination',
  'Other',
] as const

function parseWorkflowPayload(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw)
      return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
}

function normalizeBookingSummary(raw: unknown): PassengerBookingSummary | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || typeof r.status !== 'string') return null
  const fareRaw = typeof r.fare === 'object' && r.fare !== null ? (r.fare as Record<string, unknown>) : null
  return {
    id: r.id,
    referenceNumber: typeof r.referenceNumber === 'string' ? r.referenceNumber : `BK-${r.id.slice(0, 8).toUpperCase()}`,
    status: r.status,
    pickupLabel: typeof r.pickupLabel === 'string' ? r.pickupLabel : (typeof r.pickup_label === 'string' ? r.pickup_label : null),
    dropoffLabel: typeof r.dropoffLabel === 'string' ? r.dropoffLabel : (typeof r.dropoff_label === 'string' ? r.dropoff_label : null),
    routeDistanceKm: (typeof r.routeDistanceKm === 'number' || typeof r.routeDistanceKm === 'string')
      ? r.routeDistanceKm
      : ((typeof r.route_distance_km === 'number' || typeof r.route_distance_km === 'string') ? r.route_distance_km : null),
    requestedAt: typeof r.requestedAt === 'string' ? r.requestedAt : (typeof r.requested_at === 'string' ? r.requested_at : null),
    passengerConfirmedAt: typeof r.passengerConfirmedAt === 'string' ? r.passengerConfirmedAt : (typeof r.passenger_confirmed_at === 'string' ? r.passenger_confirmed_at : null),
    rideStartedAt: typeof r.rideStartedAt === 'string' ? r.rideStartedAt : (typeof r.ride_started_at === 'string' ? r.ride_started_at : null),
    cancellationReason: typeof r.cancellationReason === 'string' ? r.cancellationReason : (typeof r.cancellation_reason === 'string' ? r.cancellation_reason : null),
    fare: fareRaw
      ? {
          isAuthoritative: fareRaw.isAuthoritative === true,
          label: typeof fareRaw.label === 'string' ? fareRaw.label : 'Fare',
          amountInr: typeof fareRaw.amountInr === 'number' ? fareRaw.amountInr : null,
          baseAmountInr: typeof fareRaw.baseAmountInr === 'number' ? fareRaw.baseAmountInr : null,
          nightSurchargeApplied: fareRaw.nightSurchargeApplied === true,
          surchargePercent: typeof fareRaw.surchargePercent === 'number' ? fareRaw.surchargePercent : 30,
          surchargeAmountInr: typeof fareRaw.surchargeAmountInr === 'number' ? fareRaw.surchargeAmountInr : 0,
          policyVersion: typeof fareRaw.policyVersion === 'number' ? fareRaw.policyVersion : null,
          currency: typeof fareRaw.currency === 'string' ? fareRaw.currency : 'INR',
          note: typeof fareRaw.note === 'string' ? fareRaw.note : '',
        }
      : null,
  }
}

export function PassengerBookingPanel({
  selectedBookingId,
  fallbackBooking = null,
  hideWhenEmpty = false,
  refreshToken,
  onCompleted,
  onBookingResolved,
}: {
  selectedBookingId?: string
  fallbackBooking?: PassengerBookingSummary | null
  hideWhenEmpty?: boolean
  refreshToken: number
  onCompleted: () => void
  onBookingResolved?: (booking: PassengerBookingSummary | null) => void
}) {
  const [state, setState] = useState<{
    loading: boolean
    settledKey: string | null
    error: string
    data: AssignmentResponse
  }>({
    loading: Boolean(supabase),
    settledKey: null,
    error: '',
    data: { booking: null, assignment: null },
  })
  const currentSelectionKey = selectedBookingId ?? ''
  const [busy, setBusy] = useState(false)
  const [actionMessage, setActionMessage] = useState('')
  const [qrVerificationPopup, setQrVerificationPopup] = useState<QrVerificationPayload | null>(null)
  const [manualScanCode, setManualScanCode] = useState('')
  const [issuedOtp, setIssuedOtp] = useState<string | null>(null)
  const [cancelReasonPreset, setCancelReasonPreset] = useState<string>(CANCELLATION_REASON_OPTIONS[0])
  const [cancelReason, setCancelReason] = useState('')
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false)
  const [confirmAcceptOpen, setConfirmAcceptOpen] = useState(false)
  const [confirmRejectOpen, setConfirmRejectOpen] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [localRefresh, setLocalRefresh] = useState(0)
  const onBookingResolvedRef = useRef(onBookingResolved)
  const loadInFlightRef = useRef(false)
  const loadSeqRef = useRef(0)
  const busyInFlightRef = useRef(false)
  const expiredOfferHandledRef = useRef<string | null>(null)

  useEffect(() => {
    onBookingResolvedRef.current = onBookingResolved
  }, [onBookingResolved])

  useEffect(() => {
    const client = supabase
    if (!client) return
    let active = true
    const seqRef = loadSeqRef
    const inFlightRef = loadInFlightRef
    const seq = ++seqRef.current
    const selectionKey = selectedBookingId ?? ''
    inFlightRef.current = true
    const loadAssignment = async () => {
      try {
        const body: Record<string, unknown> = { action: 'get_passenger_booking_assignment' }
        if (selectedBookingId) body.bookingId = selectedBookingId
        const result = await invokeAuthenticatedEdgeFunction(client, 'ride-workflow', body, {
          timeoutMs: PASSENGER_PANEL_TIMEOUT_MS,
        })
        if (!active || seq !== seqRef.current) return
        if (result.error) {
          setState((current) => ({
            loading: false,
            settledKey: selectionKey,
            error: result.errorMessage || 'Unable to load current booking assignment.',
            data: current.data,
          }))
          return
        }
        const payload = parseWorkflowPayload(result.data)
        const nextBooking = normalizeBookingSummary(payload.booking)
        const nextAssignment = (typeof payload.assignment === 'object' && payload.assignment !== null
          ? payload.assignment
          : null) as PassengerDriverAssignment | null
        const nextData: AssignmentResponse = {
          booking: nextBooking,
          assignment: nextAssignment,
        }
        setState({ loading: false, settledKey: selectionKey, error: '', data: nextData })
        onBookingResolvedRef.current?.(nextData.booking)
      } catch (err) {
        if (!active || seq !== seqRef.current) return
        setState((current) => ({
          loading: false,
          settledKey: selectionKey,
          error: err instanceof Error ? err.message : 'Unable to load current booking assignment.',
          data: current.data,
        }))
      } finally {
        if (seq === seqRef.current) {
          inFlightRef.current = false
          if (active) {
            setState((current) => (current.loading || current.settledKey !== selectionKey
              ? { ...current, loading: false, settledKey: selectionKey }
              : current))
          }
        }
      }
    }
    void loadAssignment()
    return () => {
      active = false
      if (seq === seqRef.current) {
        inFlightRef.current = false
      }
    }
  }, [selectedBookingId, refreshToken, localRefresh])

  const isLoading = state.loading || state.settledKey !== currentSelectionKey
  const booking = state.data.booking ?? ((isLoading || Boolean(state.error)) ? fallbackBooking : null)
  const assignment = state.data.assignment
  const awaitingConfirmation = assignment?.offerStatus === 'awaiting_passenger_confirmation'
  const waitingForOffer = booking?.status === 'requested' || booking?.status === 'offering'
  const canCancelBooking = booking?.status === 'requested'
    || booking?.status === 'offering'
    || booking?.status === 'awaiting_passenger_confirmation'
    || awaitingConfirmation
  const hasAssignedBookingStatus = booking?.status === 'awaiting_passenger_confirmation'
    || booking?.status === 'confirmed'
    || booking?.status === 'in_progress'

  useEffect(() => {
    if (!awaitingConfirmation) return
    const tick = window.setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    return () => {
      window.clearInterval(tick)
    }
  }, [awaitingConfirmation])

  const deadline = awaitingConfirmation
    ? formatDeadlineCountdown(assignment?.confirmationDeadlineAt ?? null, nowMs)
    : null

  useEffect(() => {
    if (!awaitingConfirmation || !assignment?.offerId || !deadline?.expired) return
    if (expiredOfferHandledRef.current === assignment.offerId) return
    expiredOfferHandledRef.current = assignment.offerId
    if (!loadInFlightRef.current) setLocalRefresh((v) => v + 1)
  }, [awaitingConfirmation, assignment?.offerId, deadline?.expired])

  useEffect(() => {
    if (!awaitingConfirmation && !waitingForOffer) return
    const poll = window.setInterval(() => {
      if (!loadInFlightRef.current) setLocalRefresh((v) => v + 1)
    }, ACTIVE_BOOKING_POLL_MS)
    return () => {
      window.clearInterval(poll)
    }
  }, [awaitingConfirmation, waitingForOffer])

  const runWorkflow = async (functionName: string, body: Record<string, unknown>) => {
    if (!supabase) { setActionMessage('Supabase configuration is unavailable.'); return }
    if (busyInFlightRef.current) return
    busyInFlightRef.current = true
    setBusy(true)
    setActionMessage('')
    try {
      const result = await invokeAuthenticatedEdgeFunction(supabase, functionName, body)
      if (result.error) {
        setActionMessage('Request did not complete: ' + (result.errorMessage || 'Operation failed.'))
        return
      }
      const payload = (result.data ?? {}) as Record<string, unknown>
      if (typeof payload.pickupOtp === 'string') setIssuedOtp(payload.pickupOtp)
      if (functionName === 'ride-workflow' && body.action === 'cancel' && payload.result === 'booking_cancelled') {
        const nextReason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'Passenger cancelled ride'
        setState((current) => {
          const base = current.data.booking ?? fallbackBooking
          return {
            loading: false,
            settledKey: currentSelectionKey,
            error: '',
            data: {
              booking: base ? { ...base, status: 'cancelled', cancellationReason: nextReason } : null,
              assignment: null,
            },
          }
        })
        setConfirmCancelOpen(false)
        setIssuedOtp(null)
        setCancelReasonPreset(CANCELLATION_REASON_OPTIONS[0])
        setCancelReason('')
      }
      if (functionName === 'ride-workflow' && body.action === 'confirm_offer') {
        setConfirmAcceptOpen(false)
      }
      if (functionName === 'ride-workflow' && body.action === 'reject_offer') {
        const nextStatus = typeof payload.dispatchStatus === 'string' ? payload.dispatchStatus : 'offering'
        setState((current) => {
          const base = current.data.booking ?? fallbackBooking
          return {
            loading: false,
            settledKey: currentSelectionKey,
            error: '',
            data: {
              booking: base ? { ...base, status: nextStatus } : null,
              assignment: null,
            },
          }
        })
        setConfirmRejectOpen(false)
      }
      if (functionName === 'permit-qr' && body.action === 'verify_passenger_qr' && typeof payload.details === 'object' && payload.details !== null) {
        setQrVerificationPopup(payload.details as QrVerificationPayload)
      }
      setActionMessage('Operation completed: ' + summarizeActionResponse(payload))
      setLocalRefresh((v) => v + 1)
      onCompleted()
    } catch (error) {
      setActionMessage('Request did not complete: ' + (error instanceof Error ? error.message : 'Operation failed.'))
    } finally {
      if (functionName === 'ride-workflow' && body.action === 'cancel') setConfirmCancelOpen(false)
      if (functionName === 'ride-workflow' && body.action === 'confirm_offer') setConfirmAcceptOpen(false)
      if (functionName === 'ride-workflow' && body.action === 'reject_offer') setConfirmRejectOpen(false)
      busyInFlightRef.current = false
      setBusy(false)
    }
  }

  if (!supabase) {
    return (
      <section className='desk-panel'>
        <div className='desk-inline-error'><strong>Supabase unavailable</strong><span>Configure environment keys to view live booking verification details.</span></div>
      </section>
    )
  }

  const initials = assignment?.driver.displayName
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('') || 'DR'

  const driverStatusBadge = normalizeVerificationStatus(assignment?.driver.verificationStatus)
  const vehicleStatusBadge = normalizeVerificationStatus(assignment?.vehicle?.verificationStatus)
  const permitStatusRaw = assignment?.nightPermit?.status
  const permitStatusBadge = permitStatusRaw ? normalizeVerificationStatus(permitStatusRaw) : 'UNAVAILABLE'
  const verificationMissingFromPayload = Boolean(assignment && (!assignment.verification || !assignment.nightPermit))
  const verificationUnavailable = Boolean(
    verificationMissingFromPayload
    || assignment?.verification?.unavailable
    || driverStatusBadge === 'UNAVAILABLE'
    || vehicleStatusBadge === 'UNAVAILABLE'
    || permitStatusBadge === 'UNAVAILABLE',
  )
  const confirmationBlocked = Boolean(
    verificationUnavailable
    || assignment?.verification?.confirmationBlocked
    || driverStatusBadge !== 'APPROVED'
    || vehicleStatusBadge !== 'APPROVED'
    || (assignment?.nightPermit?.required && permitStatusBadge !== 'APPROVED'),
  )
  const confirmationBlockReason = verificationUnavailable
    ? 'Verification information unavailable — confirmation is blocked until driver, vehicle, and permit statuses load from the trusted backend.'
    : assignment?.verification?.blockReason
      || (confirmationBlocked
        ? `Confirmation blocked until driver (${driverStatusBadge}), vehicle (${vehicleStatusBadge}), and night permit (${permitStatusBadge}) checks satisfy PS-5 rules.`
        : null)

  if (hideWhenEmpty && !booking && !state.error && !actionMessage) {
    return null
  }

  const bookingRef = booking?.referenceNumber || (booking ? `BK-${booking.id.slice(0, 8).toUpperCase()}` : '—')

  return (
    <section className='desk-panel ps5-verify-section' aria-label='Driver and ride verification'>
      <div className='desk-panel-head'>
        <div>
          <h2>Driver &amp; Ride Verification</h2>
          <p>Trusted backend verification for your driver, auto, night permit, and ride details</p>
        </div>
        <div className='desk-panel-tools'>
          <button type='button' className='desk-refresh' disabled={busy} onClick={() => setLocalRefresh((v) => v + 1)}>
            Refresh
          </button>
          <span className='desk-status'>{busy ? 'processing' : (isLoading && !booking) ? 'loading' : (booking?.status.replaceAll('_', ' ') ?? 'no booking')}</span>
        </div>
      </div>

      {isLoading && !booking && !state.error && (
        <div className='ps5-skeleton-grid' aria-live='polite'>
          <p className='desk-muted'>Loading your current booking details…</p>
          <div className='ps5-skeleton-card'><span className='ps5-skeleton-line wide' /><span className='ps5-skeleton-line' /></div>
          <div className='ps5-skeleton-card'><span className='ps5-skeleton-line wide' /><span className='ps5-skeleton-line' /></div>
        </div>
      )}

      {state.error && (
        <div className='desk-inline-error'>
          <strong>Could not refresh booking verification</strong>
          <span>{state.error}</span>
          <button type='button' className='desk-refresh' onClick={() => setLocalRefresh((v) => v + 1)}>Retry</button>
        </div>
      )}

      {!isLoading && !booking && !state.error && (
        <div className='desk-empty'>
          <strong>No active or recent booking</strong>
          <p>Submit a route first to automatically match the nearest verified driver.</p>
          <div className='desk-action-row'>
            <Link className='desk-link-button' to='/passenger/book'>Book a ride</Link>
          </div>
        </div>
      )}

      {booking && (
        <div className='ps5-verify-layout'>
          <article className='ps5-verify-card' aria-label='Ride information'>
            <div className='ps5-verify-card-head'>
              <h3>Ride information</h3>
              <span className='desk-status'>{booking.status.replaceAll('_', ' ')}</span>
            </div>
            <dl className='ps5-verify-facts'>
              <div><dt>Booking reference</dt><dd>{bookingRef}</dd></div>
              <div><dt>Current ride status</dt><dd>{booking.status.replaceAll('_', ' ')}</dd></div>
              <div><dt>Pickup location</dt><dd>{booking.pickupLabel || 'Pickup point'}</dd></div>
              <div><dt>Destination</dt><dd>{booking.dropoffLabel || 'Destination'}</dd></div>
              <div><dt>Calculated distance</dt><dd>{booking.routeDistanceKm !== null ? `${booking.routeDistanceKm} km` : '—'}</dd></div>
              <div>
                <dt>{booking.fare?.label ?? 'Fare (locked at ride start)'}</dt>
                <dd>{formatCurrencyInr(booking.fare?.amountInr)}</dd>
              </div>
              <div>
                <dt>Applicable night surcharge</dt>
                <dd>
                  {booking.fare
                    ? (booking.fare.nightSurchargeApplied
                        ? `${booking.fare.surchargePercent}% (${formatCurrencyInr(booking.fare.surchargeAmountInr)}) · 10 PM – 6 AM IST`
                        : '0% (Daytime hours 6 AM – 10 PM IST)')
                    : '30% applies if server ride start is 10 PM – 6 AM IST'}
                </dd>
              </div>
            </dl>
            {booking.fare?.note && <p className='desk-help'>{booking.fare.note}</p>}
          </article>

          {waitingForOffer && !assignment && (
            <div className='ps5-gps-bar' role='status'>
              <strong>Searching for the nearest eligible driver…</strong>
              <span>Offers expire every 30 seconds until an available driver accepts. This view updates automatically.</span>
            </div>
          )}

          {booking.status === 'no_driver_available' && !assignment && (
            <div className='desk-inline-error' role='status'>
              <strong>No driver available right now</strong>
              <span>No nearby verified driver accepted this request. You can submit a new booking from Book a Ride.</span>
            </div>
          )}

          {hasAssignedBookingStatus && !assignment && !isLoading && (
            <div className='desk-inline-error' role='alert'>
              <strong>Verification information unavailable</strong>
              <span>Assigned driver, vehicle, and night permit verification records could not be loaded. Refresh to retry.</span>
            </div>
          )}

          {assignment && (
            <>
              <div className='ps5-verify-grid'>
                <article className='ps5-verify-card' aria-label='Assigned driver details'>
                  <div className='ps5-verify-card-head'>
                    <h3>Driver information</h3>
                    <span className={verificationBadgeClass(driverStatusBadge)}>{driverStatusBadge}</span>
                  </div>
                  <div className='ps5-driver-verify-body'>
                    <div className='ps5-driver-photo-wrap'>
                      {assignment.driver.photoUrl ? (
                        <img
                          className='ps5-driver-photo-img'
                          src={assignment.driver.photoUrl}
                          alt={`${assignment.driver.displayName} photograph`}
                        />
                      ) : (
                        <div className='ps5-driver-photo-fallback' aria-hidden='true'>
                          <strong>{initials}</strong>
                          <span>No approved photo</span>
                        </div>
                      )}
                    </div>
                    <div className='ps5-driver-meta'>
                      <h4>{assignment.driver.displayName}</h4>
                      {assignment.driver.isDemo && (
                        <span className='demo-mode-chip'>DEMO DRIVER · Test presence</span>
                      )}
                      <dl className='ps5-verify-facts'>
                        <div><dt>Driver name</dt><dd>{assignment.driver.displayName}</dd></div>
                        <div><dt>Driver registration number</dt><dd>{assignment.driver.registrationReference || 'Unavailable'}</dd></div>
                        <div><dt>Driver verification</dt><dd>{driverStatusBadge}</dd></div>
                      </dl>
                    </div>
                  </div>
                  {assignment.driver.isDemo && (
                    <div className='ps5-gps-bar ps5-gps-bar-demo' role='status'>
                      <strong>DEMO DRIVER RECORD (Test Project Only)</strong>
                      <span>
                        Simulated location: {assignment.driver.locationLabel || 'Shivamogga Bus Stand, Karnataka'} — not a real live driver GPS stream.
                      </span>
                    </div>
                  )}
                </article>

                <article className='ps5-verify-card' aria-label='Vehicle information'>
                  <div className='ps5-verify-card-head'>
                    <h3>Vehicle information</h3>
                    <span className={verificationBadgeClass(vehicleStatusBadge)}>{vehicleStatusBadge}</span>
                  </div>
                  {assignment.vehicle ? (
                    <dl className='ps5-verify-facts'>
                      <div><dt>Vehicle registration number</dt><dd>{assignment.vehicle.registrationNumber}</dd></div>
                      <div><dt>Vehicle model</dt><dd>{assignment.vehicle.makeModel || 'Not specified'}</dd></div>
                      <div><dt>Vehicle type</dt><dd>{assignment.vehicle.vehicleType.replaceAll('_', ' ')}</dd></div>
                      <div><dt>Vehicle verification</dt><dd>{vehicleStatusBadge}</dd></div>
                    </dl>
                  ) : (
                    <p className='desk-muted'>Verification information unavailable — assigned vehicle record missing.</p>
                  )}
                </article>
              </div>

              <article className='ps5-verify-card ps5-permit-highlight-card' aria-label='Night permit information'>
                <div className='ps5-verify-card-head'>
                  <div>
                    <h3>Night permit information</h3>
                    <p className='desk-help'>Evaluated via authoritative server time in Asia/Kolkata (10:00 PM – 6:00 AM IST)</p>
                  </div>
                  <span className={verificationBadgeClass(permitStatusBadge)}>{permitStatusBadge}</span>
                </div>
                {assignment.nightPermit ? (
                  <>
                    <dl className='ps5-verify-facts'>
                      <div><dt>Night permit status</dt><dd>{permitStatusBadge}</dd></div>
                      <div><dt>Permit reference</dt><dd>{assignment.nightPermit.referenceNumber || (assignment.nightPermit.missing ? 'Missing permit' : '—')}</dd></div>
                      <div><dt>Validity start (IST)</dt><dd>{formatIstDateTime(assignment.nightPermit.validFrom)}</dd></div>
                      <div><dt>Validity end (IST)</dt><dd>{formatIstDateTime(assignment.nightPermit.validUntil)}</dd></div>
                    </dl>
                    <p className={assignment.nightPermit.missing || permitStatusBadge === 'EXPIRED' || permitStatusBadge === 'REVOKED' ? 'desk-inline-error' : 'desk-help'}>
                      {assignment.nightPermit.reason}
                    </p>
                  </>
                ) : (
                  <p className='desk-inline-error'>
                    <strong>Verification information unavailable</strong>
                    <span>Night permit status could not be loaded from the backend. Confirmation is blocked instead of assuming approval.</span>
                  </p>
                )}
              </article>

              {deadline && (
                <div className={deadline.expired ? 'desk-inline-error' : 'ps5-deadline-banner'} role='status'>
                  <strong>{deadline.label}</strong>
                  {deadline.deadlineDisplay && <span>Deadline: {deadline.deadlineDisplay} IST (2-minute passenger confirmation window)</span>}
                </div>
              )}

              {awaitingConfirmation && confirmationBlocked && confirmationBlockReason && (
                <div className='desk-inline-error' role='alert'>
                  <strong>Verification check failed — confirmation blocked</strong>
                  <span>{confirmationBlockReason}</span>
                </div>
              )}

              {awaitingConfirmation && (
                <div className='ps5-action-buttons-lg'>
                  <button
                    type='button'
                    className='desk-button ps5-action-btn-lg'
                    disabled={busy || deadline?.expired || confirmationBlocked}
                    aria-busy={busy || undefined}
                    onClick={() => setConfirmAcceptOpen(true)}
                  >
                    {busy ? 'Working…' : 'Confirm Driver'}
                  </button>
                  <button
                    type='button'
                    className='desk-button desk-button-secondary ps5-action-btn-lg'
                    disabled={busy || deadline?.expired}
                    aria-busy={busy || undefined}
                    onClick={() => setConfirmRejectOpen(true)}
                  >
                    Reject Driver
                  </button>
                </div>
              )}

              {booking.status === 'confirmed' && (
                <div className='desk-action-row'>
                  <button
                    type='button'
                    className='desk-button'
                    disabled={busy}
                    aria-busy={busy || undefined}
                    onClick={() => void runWorkflow('ride-workflow', {
                      action: 'issue_pickup_otp',
                      bookingId: booking.id,
                    })}
                  >
                    {busy ? 'Working…' : 'Issue pickup OTP'}
                  </button>
                </div>
              )}

              {(awaitingConfirmation || booking.status === 'confirmed') && (
                <details className='ps5-optional-qr'>
                  <summary>Optional additional check: Verify driver QR code with camera</summary>
                  <p className='desk-help'>You do not need to scan or type QR tokens manually to confirm your driver. If you choose to check the driver&apos;s roadside QR permit, scan it below.</p>
                  <QrCameraScanner
                    label='Optional: Scan assigned driver QR'
                    disabled={busy}
                    onTokenDetected={(token) => void runWorkflow('permit-qr', {
                      action: 'verify_passenger_qr',
                      bookingId: booking.id,
                      token,
                    })}
                  />
                  <div className='desk-subdivider' />
                  <div className='desk-form-grid'>
                    <label className='desk-field'>
                      Manual QR credential fallback (optional)
                      <input
                        value={manualScanCode}
                        onChange={(event) => setManualScanCode(event.target.value)}
                        placeholder='Paste driver QR token if camera is unavailable'
                      />
                    </label>
                    <button
                      type='button'
                      className='desk-button desk-button-secondary'
                      disabled={busy || !manualScanCode.trim()}
                      onClick={() => void runWorkflow('permit-qr', {
                        action: 'verify_passenger_qr',
                        bookingId: booking.id,
                        token: manualScanCode.trim(),
                      })}
                    >
                      Verify driver QR &amp; night permit
                    </button>
                  </div>
                </details>
              )}
            </>
          )}

          {issuedOtp && (
            <div className='desk-otp-callout' role='status'>
              <strong>Active pickup OTP (share only at pickup)</strong>
              <code>{issuedOtp}</code>
              <span>Expires in 5 minutes · max 5 incorrect driver attempts.</span>
            </div>
          )}

          {canCancelBooking && (
            <div className='ps5-cancel-box'>
              <div className='desk-action-row'>
                <button
                  type='button'
                  className='desk-button ps5-cancel-ride-btn ps5-action-btn-lg'
                  disabled={busy}
                  aria-busy={busy || undefined}
                  onClick={() => setConfirmCancelOpen(true)}
                >
                  CANCEL BOOKING
                </button>
              </div>
              <p className='desk-help'>You can cancel this booking at any pre-ride stage (requested, offering, or awaiting confirmation — even after confirmation expiry) before the ride is confirmed.</p>
            </div>
          )}

          {booking.status === 'cancelled' && (
            <div className='desk-response' role='status'>
              <strong>BOOKING CANCELLED</strong> — {booking.cancellationReason || 'Cancelled cleanly'}. Your booking record is preserved in history.{' '}
              <Link className='desk-link-button' to='/passenger/book'>Book another ride</Link>
            </div>
          )}

          {(booking.status === 'confirmed' || booking.status === 'in_progress' || booking.status === 'completed') && (
            <p className='desk-help'>
              Cancellation is unavailable once a ride is confirmed, in progress, or completed ({booking.status.replaceAll('_', ' ')}).
            </p>
          )}

          <div className='ps5-payment-policy-box' role='status'>
            <div className='desk-action-row'>
              <button
                className='desk-button desk-button-secondary'
                type='button'
                disabled
                title='UPI is unavailable until pre-confirmation versus ride-start fare timing policy is approved'
              >
                UPI order unavailable
              </button>
              <span className='desk-status'>Cash booking active</span>
            </div>
            <p className='desk-help'>
              UPI order creation is disabled by backend policy (<code>upi_fare_timing_policy_pending</code>) because the authoritative final fare (including any 30% night surcharge from 10 PM to 6 AM IST) is calculated only at server-recorded ride start, not before confirmation. Your cash booking remains available — pay cash after ride completion.
            </p>
          </div>
        </div>
      )}

      {actionMessage && (
        <div className={actionMessage.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>
          {actionMessage}
        </div>
      )}

      <QrVerificationPopup roleView='passenger' details={qrVerificationPopup} onClose={() => setQrVerificationPopup(null)} />

      {confirmAcceptOpen && booking && awaitingConfirmation && assignment && !confirmationBlocked && (
        <div className='ps5-qr-modal-backdrop' role='presentation'>
          <div className='ps5-qr-modal ps5-confirm-modal' role='dialog' aria-modal='true' aria-label='Confirm driver assignment'>
            <div className='ps5-qr-modal-head'>
              <h2>Confirm this verified driver for your ride?</h2>
            </div>
            <dl className='ps5-verify-facts'>
              <div><dt>Driver</dt><dd>{assignment.driver.displayName} ({driverStatusBadge})</dd></div>
              <div><dt>Driver registration</dt><dd>{assignment.driver.registrationReference || '—'}</dd></div>
              <div><dt>Vehicle</dt><dd>{assignment.vehicle ? `${assignment.vehicle.registrationNumber} · ${assignment.vehicle.makeModel || assignment.vehicle.vehicleType.replaceAll('_', ' ')}` : '—'} ({vehicleStatusBadge})</dd></div>
              <div><dt>Night permit</dt><dd>{permitStatusBadge}</dd></div>
            </dl>
            <div className='desk-action-row'>
              <button
                type='button'
                className='desk-button'
                disabled={busy || deadline?.expired || confirmationBlocked}
                aria-busy={busy || undefined}
                onClick={() => void runWorkflow('ride-workflow', {
                  action: 'confirm_offer',
                  bookingId: booking.id,
                  offerId: assignment.offerId,
                })}
              >
                {busy ? 'Confirming…' : 'Confirm & Accept Driver'}
              </button>
              <button
                type='button'
                className='desk-button desk-button-secondary'
                disabled={busy}
                onClick={() => setConfirmAcceptOpen(false)}
              >
                Go Back
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmRejectOpen && booking && awaitingConfirmation && assignment && (
        <div className='ps5-qr-modal-backdrop' role='presentation'>
          <div className='ps5-qr-modal ps5-confirm-modal' role='dialog' aria-modal='true' aria-label='Confirm driver rejection'>
            <div className='ps5-qr-modal-head'>
              <h2>Are you sure you want to reject this driver and request another driver?</h2>
            </div>
            <p className='desk-help'>
              Declining {assignment.driver.displayName} ({assignment.vehicle?.registrationNumber ?? 'assigned auto'}) marks this offer rejected on the backend and continues sequential matching with nearby verified drivers.
            </p>
            <div className='desk-action-row'>
              <button
                type='button'
                className='desk-button ps5-cancel-ride-btn'
                disabled={busy || deadline?.expired}
                aria-busy={busy || undefined}
                onClick={() => void runWorkflow('ride-workflow', {
                  action: 'reject_offer',
                  bookingId: booking.id,
                  offerId: assignment.offerId,
                })}
              >
                {busy ? 'Rejecting…' : 'Confirm Rejection'}
              </button>
              <button
                type='button'
                className='desk-button desk-button-secondary'
                disabled={busy}
                onClick={() => setConfirmRejectOpen(false)}
              >
                Go Back
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmCancelOpen && booking && canCancelBooking && (
        <div className='ps5-qr-modal-backdrop' role='presentation'>
          <div className='ps5-qr-modal ps5-confirm-modal' role='dialog' aria-modal='true' aria-label='Confirm ride cancellation'>
            <div className='ps5-qr-modal-head'>
              <h2>Are you sure you want to cancel this ride?</h2>
            </div>
            <p className='desk-help'>
              Route: <strong>{booking.pickupLabel || 'Pickup'} → {booking.dropoffLabel || 'Destination'}</strong> ({booking.status.replaceAll('_', ' ')}). All outstanding driver offers will be closed and your booking history will be preserved.
            </p>
            <label className='desk-field'>
              Cancellation reason
              <select
                value={cancelReasonPreset}
                onChange={(event) => setCancelReasonPreset(event.target.value)}
              >
                {CANCELLATION_REASON_OPTIONS.map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
            </label>
            <label className='desk-field'>
              Additional details (optional)
              <input
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                placeholder='Optional note (required if Other is selected)'
                maxLength={500}
              />
            </label>
            <div className='desk-action-row'>
              <button
                type='button'
                className='desk-button ps5-cancel-ride-btn'
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() => {
                  const detail = cancelReason.trim()
                  const reason = cancelReasonPreset === 'Other'
                    ? (detail || 'Other cancellation reason')
                    : (detail ? `${cancelReasonPreset}: ${detail}` : cancelReasonPreset)
                  void runWorkflow('ride-workflow', { action: 'cancel', bookingId: booking.id, reason })
                }}
              >
                {busy ? 'Cancelling…' : 'Confirm Cancellation'}
              </button>
              <button
                type='button'
                className='desk-button desk-button-secondary'
                disabled={busy}
                onClick={() => setConfirmCancelOpen(false)}
              >
                Go Back
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

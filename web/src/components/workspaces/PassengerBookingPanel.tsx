import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { invokeAuthenticatedEdgeFunction, summarizeActionResponse } from '../common/edge-function-utils'
import { QrCameraScanner } from '../common/QrTools'

export interface PassengerBookingSummary {
  id: string
  status: string
  pickupLabel: string | null
  dropoffLabel: string | null
  routeDistanceKm: number | string | null
  requestedAt: string | null
  passengerConfirmedAt: string | null
  rideStartedAt: string | null
  cancellationReason: string | null
}

export interface PassengerDriverAssignment {
  offerId: string
  offerStatus: string
  confirmationDeadlineAt: string | null
  confirmedAt: string | null
  driver: {
    displayName: string
    verificationStatus: string
    photoUrl: string | null
  }
  vehicle: {
    registrationNumber: string
    vehicleType: string
    makeModel: string | null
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

export function PassengerBookingPanel({
  selectedBookingId,
  refreshToken,
  onCompleted,
  onBookingResolved,
}: {
  selectedBookingId?: string
  refreshToken: number
  onCompleted: () => void
  onBookingResolved?: (booking: PassengerBookingSummary | null) => void
}) {
  const [state, setState] = useState<{
    loading: boolean
    error: string
    data: AssignmentResponse
  }>({
    loading: Boolean(supabase),
    error: '',
    data: { booking: null, assignment: null },
  })
  const [busy, setBusy] = useState(false)
  const [actionMessage, setActionMessage] = useState('')
  const [issuedOtp, setIssuedOtp] = useState<string | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [localRefresh, setLocalRefresh] = useState(0)
  const onBookingResolvedRef = useRef(onBookingResolved)
  const loadInFlightRef = useRef(false)
  const busyInFlightRef = useRef(false)

  useEffect(() => {
    onBookingResolvedRef.current = onBookingResolved
  }, [onBookingResolved])

  useEffect(() => {
    const client = supabase
    if (!client) return
    if (loadInFlightRef.current) return
    let active = true
    loadInFlightRef.current = true
    const loadAssignment = async () => {
      try {
        const body: Record<string, unknown> = { action: 'get_passenger_booking_assignment' }
        if (selectedBookingId) body.bookingId = selectedBookingId
        const result = await invokeAuthenticatedEdgeFunction(client, 'ride-workflow', body)
        if (!active) return
        if (result.error) {
          setState((current) => ({
            loading: false,
            error: result.errorMessage || 'Unable to load current booking assignment.',
            data: current.data,
          }))
          return
        }
        const payload = (result.data ?? {}) as {
          booking?: PassengerBookingSummary | null
          assignment?: PassengerDriverAssignment | null
        }
        const nextData: AssignmentResponse = {
          booking: payload.booking ?? null,
          assignment: payload.assignment ?? null,
        }
        setState({ loading: false, error: '', data: nextData })
        onBookingResolvedRef.current?.(nextData.booking)
      } catch (err) {
        if (!active) return
        setState((current) => ({
          loading: false,
          error: err instanceof Error ? err.message : 'Unable to load current booking assignment.',
          data: current.data,
        }))
      } finally {
        loadInFlightRef.current = false
        if (active) {
          setState((current) => (current.loading ? { ...current, loading: false } : current))
        }
      }
    }
    void loadAssignment()
    return () => {
      active = false
      loadInFlightRef.current = false
    }
  }, [selectedBookingId, refreshToken, localRefresh])

  const booking = state.data.booking
  const assignment = state.data.assignment
  const awaitingConfirmation = assignment?.offerStatus === 'awaiting_passenger_confirmation'
  const waitingForOffer = booking?.status === 'requested' || booking?.status === 'offering'

  useEffect(() => {
    if (!awaitingConfirmation && !waitingForOffer) return
    const tick = window.setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    const poll = window.setInterval(() => {
      setLocalRefresh((v) => v + 1)
    }, 6000)
    return () => {
      window.clearInterval(tick)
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
      setActionMessage('Operation completed: ' + summarizeActionResponse(payload))
      setLocalRefresh((v) => v + 1)
      onCompleted()
    } catch (error) {
      setActionMessage('Request did not complete: ' + (error instanceof Error ? error.message : 'Operation failed.'))
    } finally {
      busyInFlightRef.current = false
      setBusy(false)
    }
  }

  if (!supabase) {
    return (
      <section className='desk-panel'>
        <div className='desk-inline-error'><strong>Supabase unavailable</strong><span>Configure environment keys to view live booking assignments.</span></div>
      </section>
    )
  }

  const deadline = awaitingConfirmation
    ? formatDeadlineCountdown(assignment?.confirmationDeadlineAt ?? null, nowMs)
    : null
  const initials = assignment?.driver.displayName
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('') || 'DR'

  return (
    <section className='desk-panel'>
      <div className='desk-panel-head'>
        <div>
          <h2>Active ride &amp; driver confirmation</h2>
          <p>Updates automatically via Supabase Realtime when a driver accepts your booking</p>
        </div>
        <span className='desk-status'>{busy ? 'processing' : state.loading ? 'loading' : (booking?.status.replaceAll('_', ' ') ?? 'no booking')}</span>
      </div>

      {state.error && (
        <div className='desk-inline-error'>
          <strong>Could not refresh booking assignment</strong>
          <span>{state.error}</span>
          <button type='button' className='desk-refresh' onClick={() => setLocalRefresh((v) => v + 1)}>Retry</button>
        </div>
      )}

      {!state.loading && !booking && !state.error && (
        <div className='desk-empty'>
          <strong>No active or recent booking</strong>
          <p>Submit a route first to automatically match the nearest verified driver.</p>
          <div className='desk-action-row'>
            <Link className='desk-link-button' to='/passenger/book'>Book a ride</Link>
          </div>
        </div>
      )}

      {booking && (
        <div className='desk-form-grid'>
          <div className='ps5-booking-summary'>
            <div>
              <span>Route</span>
              <strong>{booking.pickupLabel || 'Pickup point'} → {booking.dropoffLabel || 'Destination'}</strong>
            </div>
            <div>
              <span>Road distance</span>
              <strong>{booking.routeDistanceKm !== null ? `${booking.routeDistanceKm} km` : '—'}</strong>
            </div>
            <div>
              <span>Status</span>
              <strong>{booking.status.replaceAll('_', ' ')}</strong>
            </div>
          </div>

          {waitingForOffer && !assignment && (
            <div className='ps5-gps-bar' role='status'>
              <strong>Searching for the nearest eligible driver…</strong>
              <span>Offers expire every 30 seconds until an available driver accepts. This view updates automatically.</span>
            </div>
          )}

          {booking.status === 'no_driver_available' && !assignment && (
            <div className='desk-inline-error' role='status'>
              <strong>No driver available right now</strong>
              <span>No nearby verified driver accepted this request. You can submit a new booking from Book Ride.</span>
            </div>
          )}

          {assignment && (
            <article className='ps5-driver-card' aria-label='Assigned driver details'>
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
                    <span>Photo pending</span>
                  </div>
                )}
              </div>

              <div className='ps5-driver-meta'>
                <div className='ps5-driver-title-row'>
                  <div>
                    <h3>{assignment.driver.displayName}</h3>
                    <p>
                      {assignment.vehicle
                        ? `${assignment.vehicle.registrationNumber} · ${assignment.vehicle.vehicleType.replaceAll('_', ' ')}${assignment.vehicle.makeModel ? ` · ${assignment.vehicle.makeModel}` : ''}`
                        : 'Assigned vehicle details pending'}
                    </p>
                  </div>
                  <span className='desk-status'>{assignment.driver.verificationStatus}</span>
                </div>

                <dl className='ps5-driver-facts'>
                  <div><dt>Auto registration</dt><dd>{assignment.vehicle?.registrationNumber ?? '—'}</dd></div>
                  <div><dt>Vehicle type</dt><dd>{assignment.vehicle?.vehicleType.replaceAll('_', ' ') ?? '—'}</dd></div>
                  <div><dt>Make &amp; model</dt><dd>{assignment.vehicle?.makeModel ?? '—'}</dd></div>
                  <div><dt>Driver verification</dt><dd>{assignment.driver.verificationStatus}</dd></div>
                </dl>

                {deadline && (
                  <div className={deadline.expired ? 'desk-inline-error' : 'ps5-deadline-banner'} role='status'>
                    <strong>{deadline.label}</strong>
                    {deadline.deadlineDisplay && <span>Deadline: {deadline.deadlineDisplay} IST (2-minute passenger confirmation window)</span>}
                  </div>
                )}

                {awaitingConfirmation && (
                  <div className='desk-action-row'>
                    <button
                      type='button'
                      className='desk-button'
                      disabled={busy || deadline?.expired}
                      onClick={() => void runWorkflow('ride-workflow', {
                        action: 'confirm_offer',
                        bookingId: booking.id,
                        offerId: assignment.offerId,
                      })}
                    >
                      {busy ? 'Working…' : 'Confirm Driver'}
                    </button>
                    <button
                      type='button'
                      className='desk-button desk-button-secondary'
                      disabled={busy || deadline?.expired}
                      onClick={() => void runWorkflow('ride-workflow', {
                        action: 'reject_offer',
                        bookingId: booking.id,
                        offerId: assignment.offerId,
                      })}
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
                  </details>
                )}
              </div>
            </article>
          )}

          {issuedOtp && (
            <div className='desk-otp-callout' role='status'>
              <strong>Active pickup OTP (share only at pickup)</strong>
              <code>{issuedOtp}</code>
              <span>Expires in 5 minutes · max 5 incorrect driver attempts.</span>
            </div>
          )}

          {waitingForOffer && (
            <div className='ps5-cancel-box'>
              <label className='desk-field'>
                Cancellation reason (optional before driver acceptance)
                <input
                  value={cancelReason}
                  onChange={(event) => setCancelReason(event.target.value)}
                  placeholder='Enter reason if you want to cancel before a driver accepts'
                />
              </label>
              <div className='desk-action-row'>
                <button
                  type='button'
                  className='desk-button desk-button-secondary'
                  disabled={busy}
                  onClick={() => {
                    const reason = cancelReason.trim() || 'Passenger cancelled before driver acceptance'
                    void runWorkflow('ride-workflow', { action: 'cancel', bookingId: booking.id, reason })
                  }}
                >
                  Cancel booking before driver acceptance
                </button>
              </div>
            </div>
          )}

          <div className='desk-action-row'>
            <button className='desk-button desk-button-secondary' type='button' disabled title='UPI is disabled pending approved fare timing policy'>
              UPI order unavailable
            </button>
          </div>
        </div>
      )}

      {actionMessage && (
        <div className={actionMessage.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>
          {actionMessage}
        </div>
      )}
    </section>
  )
}

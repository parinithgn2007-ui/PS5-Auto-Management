import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/useAuth'
import { DEMO_DRIVER_GPS_PRESET, GPS_SESSION_DURATION_SECONDS, isDemoOnlineEnvironmentAllowed, useDriverGpsPublisher } from '../hooks/useDriverGpsPublisher'
import { useRoleRealtime } from '../hooks/useRoleRealtime'
import { DemoWorkflow } from '../components/common/DemoWorkflow'
import { createClientUuid, extractEdgeFunctionError, invokeAuthenticatedEdgeFunction, summarizeActionResponse } from '../components/common/edge-function-utils'
import { FareDesignReference } from '../components/common/FareDesignReference'
import { LiveMetrics, LiveRecords } from '../components/common/LiveData'
import { LiveMapPanel, type MapStand } from '../components/common/LiveMapPanel'
import { QrCameraScanner, QrTokenDisplay, QrVerificationPopup, type QrVerificationPayload } from '../components/common/QrTools'
import { getLiveSources } from '../components/common/role-data'
import { AdminCasesPanel, AdminFarePolicyPanel, AdminReportsPanel, AdminRidesOversightPanel, AdminStandsPanel, AdminUsersPanel, AdminVerificationEmailPanel, type VerificationEmailDelivery } from '../components/workspaces/AdminOpsPanels'
import { ComplaintEvidenceUploadPanel, DriverDocumentsUploadPanel, DriverProfilePhotoSection, DriverProfileVehiclePanel, PassengerFeedbackPanel, PassengerProfilePanel, PrivateDocumentViewerButton, PrivatePhotoPreview } from '../components/workspaces/OnboardingAndStoragePanels'
import { PassengerBookingPanel, type PassengerBookingSummary } from '../components/workspaces/PassengerBookingPanel'
import { PoliceComplaintsPanel, PoliceEnforcementPanel } from '../components/workspaces/PoliceOpsPanels'
import { supabase } from '../lib/supabase'
import { roleConfig, type RoleKey } from '../types/navigation'
import '../styles/role-dashboard.css'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function getTonightIstWindowInputs() {
  const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000)
  const base = new Date(Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate(), 22, 0, 0))
  if (nowIst.getUTCHours() < 6) base.setUTCDate(base.getUTCDate() - 1)
  const end = new Date(base.getTime() + 8 * 60 * 60 * 1000)
  const fmt = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  return { validFrom: fmt(base), validUntil: fmt(end) }
}

const descriptions: Record<RoleKey, string> = {
  admin: 'District administration, service oversight, and operational configuration.',
  police: 'Traffic enforcement, permit decisions, document review, and citizen-service monitoring.',
  driver: 'Driver service status, ride offers, pickup workflow, and permitted records.',
  passenger: 'Ride requests, booking status, support cases, and payment status.',
}

const adminSectionDescriptions: Record<string, string> = {
  users: 'Manage PS-5 profiles, active roles, and account statuses through trusted audited operations.',
  verification: 'Review driver and vehicle registration information, complete final verification, and assign verified vehicles to active drivers.',
  fares: 'View district fare policies, propose new versions, and activate authority-approved fare policies.',
  stands: 'Manage Shivamogga auto stands and coordinates through trusted administrative operations.',
  rides: 'Monitor fare receipts and redacted district booking, payment, and cash-dispute oversight.',
  cases: 'Review complaints and emergencies and assign cases to active traffic police officers.',
  reports: 'Live district operational breakdown aggregated from trusted backend counts.',
  'audit-logs': 'Audit records, security events, and document access grants are displayed as read-only data.',
}

const policeSectionDescriptions: Record<string, string> = {
  drivers: 'RLS-scoped driver registrations, grant-scoped document metadata, expiry dates, and review history appear below. Police review and document decisions use the existing trusted function.',
  vehicles: 'RLS-scoped vehicle registrations, grant-scoped document metadata, active assignments, and review history appear below. Private files remain in private Storage.',
  'night-permits': 'Review permit applications, validity windows, and review history. Permit decisions are sent through the existing trusted permit function.',
  'qr-verification': 'Scan or enter an opaque QR token to verify driver, vehicle, and permit validity against the trusted backend.',
  inspections: 'Create roadside inspections, record violations, apply authorised enforcement actions (no automatic fines), and manage inspection-bound document grants.',
  complaints: 'Review and update complaints and emergency reports assigned to your officer account.',
}

const bookingStages = [
  { key: 'requested', label: 'Requested' },
  { key: 'offering', label: 'Offering driver' },
  { key: 'awaiting_passenger_confirmation', label: 'Driver accepted' },
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'completed', label: 'Completed' },
] as const

function BookingStatusTracker({ booking }: { booking: Record<string, unknown> }) {
  const status = typeof booking.status === 'string' ? booking.status : ''
  const id = typeof booking.id === 'string' ? booking.id : ''
  const terminal = status === 'cancelled' || status === 'no_driver_available' || status === 'routing_unavailable'
  const activeIndex = bookingStages.findIndex((stage) => stage.key === status)
  return (
    <section className='desk-panel' aria-label='Active booking status'>
      <div className='desk-panel-head'>
        <div>
          <h2>Booking progress · {id.slice(0, 8)}</h2>
          <p>{String(booking.pickup_label || 'Pickup')} to {String(booking.dropoff_label || 'Destination')}</p>
        </div>
        <span className='desk-status'>{status.replaceAll('_', ' ')}</span>
      </div>
      {terminal ? (
        <div className='desk-inline-error'>
          <strong>Booking ended ({status.replaceAll('_', ' ')})</strong>
          <span>{typeof booking.cancellation_reason === 'string' && booking.cancellation_reason ? booking.cancellation_reason : 'No active ride progression remains for this booking.'}</span>
        </div>
      ) : (
        <ol className='desk-stepper'>
          {bookingStages.map((stage, index) => {
            const stateClass = index < activeIndex ? 'done' : index === activeIndex ? 'current' : 'pending'
            return <li key={stage.key} className={`desk-step desk-step-${stateClass}`}><span>{index + 1}</span><strong>{stage.label}</strong></li>
          })}
        </ol>
      )}
    </section>
  )
}

function WorkflowActions({
  role,
  section,
  onCompleted,
  fields,
  setField,
  loadedRows,
  pickTarget,
  setPickTarget,
  driverGpsEnabled,
  setDriverGpsEnabled,
  demoGpsEnabled,
  setDemoGpsEnabled,
  gpsSessionExpired,
  onClearGpsExpired,
  driverGpsStatus,
  selectedDoc,
  driverVerified,
  onEmailDeliveryResult,
}: {
  role: RoleKey
  section: string
  onCompleted: () => void
  fields: Record<string, string>
  setField: (name: string, value: string) => void
  loadedRows: Record<string, Record<string, unknown>[]>
  pickTarget: 'pickup' | 'dropoff' | null
  setPickTarget: (target: 'pickup' | 'dropoff' | null) => void
  driverGpsEnabled: boolean
  setDriverGpsEnabled: (enabled: boolean) => void
  demoGpsEnabled: boolean
  setDemoGpsEnabled: (enabled: boolean) => void
  gpsSessionExpired: boolean
  onClearGpsExpired: () => void
  driverGpsStatus: { status: string; lastSentAt: string | null; coords: { latitude: number; longitude: number } | null; errorMessage: string | null; isDemo: boolean; locationLabel?: string | null; remainingSeconds: number }
  selectedDoc: { bucket: string; path: string; documentType?: string; status?: string } | null
  driverVerified: boolean | null
  onEmailDeliveryResult?: (delivery: VerificationEmailDelivery | null) => void
}) {
  const [message, setMessage] = useState('')
  const [issuedQrToken, setIssuedQrToken] = useState<string | null>(null)
  const [qrVerificationPopup, setQrVerificationPopup] = useState<QrVerificationPayload | null>(null)
  const [busy, setBusy] = useState(false)
  const [bookingRequestKey, setBookingRequestKey] = useState(createClientUuid)
  const gpsReqSeqRef = useRef(0)
  useEffect(() => () => {
    gpsReqSeqRef.current += 1
  }, [])
  const [runGate] = useState(() => {
    let active = false
    return {
      tryAcquire: () => {
        if (active) return false
        active = true
        return true
      },
      release: () => {
        active = false
      },
    }
  })
  const field = (name: string) => fields[name] || ''
  const demoOnlineAllowed = isDemoOnlineEnvironmentAllowed()

  const submit = (functionName: string, body: Record<string, unknown>, required: string[], uuidFields: string[] = [], afterSuccess?: () => void) => {
    const missing = required.filter((name) => !field(name).trim())
    if (missing.length) { setMessage('Complete these fields before continuing: ' + missing.join(', ')); return }
    const invalidUuids = uuidFields.filter((name) => field(name).trim() && !UUID_PATTERN.test(field(name).trim()))
    if (invalidUuids.length) { setMessage('Enter a valid UUID for: ' + invalidUuids.join(', ')); return }
    void run(functionName, body, afterSuccess)
  }

  const run = async (functionName: string, body: Record<string, unknown>, afterSuccess?: () => void) => {
    if (!supabase) { setMessage('Supabase configuration is unavailable.'); return }
    if (!runGate.tryAcquire()) return
    setBusy(true)
    setMessage('')
    try {
      const result = await invokeAuthenticatedEdgeFunction(supabase, functionName, body, {
        timeoutMs: functionName === 'ride-booking' ? 25_000 : 20_000,
      })
      if (result.error) {
        if (result.sessionExpired) setDriverGpsEnabled(false)
        if (functionName === 'ride-booking' && /idempotency key was already used/i.test(result.errorMessage ?? '')) {
          setBookingRequestKey(createClientUuid())
        }
        setMessage('Request did not complete: ' + (result.errorMessage || 'Operation failed.'))
        return
      }
      const data = result.data
      if (typeof data === 'object' && data !== null) {
        const payload = data as Record<string, unknown>
        if (typeof payload.token === 'string') setIssuedQrToken(payload.token)
        if (functionName === 'permit-qr' && body.action === 'verify_qr' && typeof payload.details === 'object' && payload.details !== null) {
          setQrVerificationPopup(payload.details as QrVerificationPayload)
        }
        if (functionName === 'driver-vehicle-admin' && (body.action === 'admin_verify_driver' || body.action === 'admin_verify_vehicle')) {
          const delivery = typeof payload.emailDelivery === 'object' && payload.emailDelivery !== null
            ? (payload.emailDelivery as VerificationEmailDelivery)
            : null
          onEmailDeliveryResult?.(delivery)
        }
      }
      setMessage('Operation completed: ' + summarizeActionResponse(data))
      onCompleted()
      afterSuccess?.()
    } catch (error) {
      setMessage('Request did not complete: ' + await extractEdgeFunctionError(error))
    } finally {
      runGate.release()
      setBusy(false)
    }
  }

  const fillCoordinatesFromStand = (prefix: 'pickup' | 'dropoff', standId: string) => {
    const stands = loadedRows.auto_stands ?? []
    const stand = stands.find((entry) => entry.id === standId)
    if (!stand) return
    setField(`${prefix}Label`, String(stand.name ?? stand.code ?? ''))
    if (stand.latitude !== null && stand.latitude !== undefined) setField(`${prefix}Lat`, String(stand.latitude))
    if (stand.longitude !== null && stand.longitude !== undefined) setField(`${prefix}Lon`, String(stand.longitude))
  }

  const attachCurrentGps = (latField: string, lonField: string, labelField?: string, defaultLabel?: string) => {
    if (!navigator.geolocation) { setMessage('This browser does not provide geolocation.'); return }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setField(latField, position.coords.latitude.toFixed(6))
        setField(lonField, position.coords.longitude.toFixed(6))
        if (labelField && defaultLabel && !field(labelField).trim()) setField(labelField, defaultLabel)
        setMessage('Device coordinates loaded into the form. Review and submit when ready.')
      },
      () => setMessage('Location permission was unavailable or denied. Coordinates were not filled.'),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    )
  }

  const input = (name: string, label: string, placeholder = '') => <label className='desk-field'>{label}<input value={field(name)} onChange={(event) => setField(name, event.target.value)} placeholder={placeholder} /></label>
  const button = (label: string, callback: () => void, secondary = false, extraDisabled = false) => <button className={`desk-button ${secondary ? 'desk-button-secondary' : ''}`} type='button' disabled={busy || extraDisabled} onClick={callback}>{busy ? 'Working…' : label}</button>

  const handleGpsOn = () => {
    if (busy || driverGpsEnabled || demoGpsEnabled) return
    onClearGpsExpired()
    if (driverVerified === false) { setMessage('Your active verified driver profile and vehicle assignment are required before turning GPS ON.'); return }
    if (!navigator.geolocation) { setMessage('This browser does not provide geolocation.'); return }
    const reqSeq = ++gpsReqSeqRef.current
    setBusy(true)
    setMessage('')
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (reqSeq !== gpsReqSeqRef.current) return
        setBusy(false)
        void run(
          'driver-vehicle-admin',
          { action: 'driver_presence', online: true, latitude: position.coords.latitude, longitude: position.coords.longitude },
          () => {
            if (reqSeq === gpsReqSeqRef.current) setDriverGpsEnabled(true)
          },
        )
      },
      (geoError) => {
        if (reqSeq !== gpsReqSeqRef.current) return
        setBusy(false)
        setDriverGpsEnabled(false)
        const denied = geoError.code === geoError.PERMISSION_DENIED
        setMessage(denied
          ? 'Location permission was denied. GPS remains OFF.'
          : 'Location permission was unavailable. GPS remains OFF.')
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    )
  }

  const handleGpsOff = () => {
    gpsReqSeqRef.current += 1
    const wasDemo = demoGpsEnabled
    setBusy(false)
    setDriverGpsEnabled(false)
    setDemoGpsEnabled(false)
    onClearGpsExpired()
    void run('driver-vehicle-admin', { action: wasDemo ? 'driver_demo_presence' : 'driver_presence', online: false })
  }

  const renderGpsStatusBar = (activeRideBanner = false) => {
    const liveActive = driverGpsEnabled && !driverGpsStatus.isDemo
    const countdownDisplay = liveActive ? (driverGpsStatus.remainingSeconds || GPS_SESSION_DURATION_SECONDS) : 0
    return (
      <div className={`ps5-gps-bar ${driverGpsStatus.isDemo ? 'ps5-gps-bar-demo' : ''}`} role='status'>
        <strong>
          {driverGpsStatus.isDemo
            ? `DEMO ONLINE MODE (Test Project Only): ${driverGpsStatus.locationLabel || DEMO_DRIVER_GPS_PRESET.label}`
            : liveActive
              ? `GPS ON (${activeRideBanner ? 'Active ride · ' : ''}${countdownDisplay}s remaining)`
              : gpsSessionExpired
                ? 'GPS OFF · GPS session expired'
                : `GPS OFF · Status: ${driverGpsStatus.status}`}
        </strong>
        <span>
          {driverGpsStatus.isDemo
            ? `Lat ${driverGpsStatus.coords?.latitude.toFixed(5)}, Lon ${driverGpsStatus.coords?.longitude.toFixed(5)} · Simulated test coordinates discoverable on litpowfnuuxvriwcculs — real browser GPS is paused`
            : liveActive
              ? `${driverGpsStatus.coords ? `Lat ${driverGpsStatus.coords.latitude.toFixed(5)}, Lon ${driverGpsStatus.coords.longitude.toFixed(5)}` : 'Tracking active browser GPS fix…'} · Auto-stops in ${countdownDisplay}s${driverGpsStatus.lastSentAt ? ` · Last sent ${new Date(driverGpsStatus.lastSentAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}` : ''}${driverGpsStatus.errorMessage ? ` · ${driverGpsStatus.errorMessage}` : ''}`
              : gpsSessionExpired
                ? `GPS session expired after ${GPS_SESSION_DURATION_SECONDS} seconds. Press GPS ON again to restart live tracking.`
                : `Real browser GPS is stopped.${driverGpsStatus.errorMessage ? ` ${driverGpsStatus.errorMessage}` : ' Press GPS ON for a 30-second tracking session.'}`}
        </span>
      </div>
    )
  }

  const renderGpsControls = (requireVerified: boolean) => (
    <div className='desk-action-row'>
      <button
        className='desk-button'
        type='button'
        disabled={busy || driverVerified === false || driverGpsEnabled || demoGpsEnabled}
        onClick={handleGpsOn}
      >
        {busy ? 'Working…' : 'GPS ON'}
      </button>
      <button
        className='desk-button desk-button-secondary'
        type='button'
        disabled={busy}
        onClick={handleGpsOff}
      >
        {busy ? 'Working…' : 'GPS OFF'}
      </button>
      <button
        className={`desk-button ${!demoGpsEnabled ? 'desk-button-secondary' : ''}`}
        type='button'
        disabled={busy || !demoOnlineAllowed || (requireVerified && !demoGpsEnabled && driverVerified === false)}
        onClick={() => {
          if (!demoOnlineAllowed) { setMessage('DEMO ONLINE is disabled outside the dedicated test Supabase project.'); return }
          if (requireVerified && !demoGpsEnabled && driverVerified === false) { setMessage('Your driver profile and vehicle assignment must be verified (active) before going DEMO ONLINE.'); return }
          const nextOnline = !demoGpsEnabled
          onClearGpsExpired()
          void run(
            'driver-vehicle-admin',
            { action: 'driver_demo_presence', online: nextOnline },
            () => {
              if (nextOnline) setDriverGpsEnabled(false)
              setDemoGpsEnabled(nextOnline)
            },
          )
        }}
      >
        {busy ? 'Working…' : (demoGpsEnabled ? 'Switch DEMO ONLINE off (return to normal GPS)' : 'Go DEMO ONLINE (Shivamogga Bus Stand)')}
      </button>
    </div>
  )

  let panel: ReactNode = null

  if (role === 'admin' && section === 'verification') {
    const driverDocs = loadedRows.driver_documents ?? []
    const selectedDriverPhoto = field('recordType') !== 'vehicle' && field('recordId').trim()
      ? driverDocs.find((doc) => doc.driver_id === field('recordId').trim() && doc.document_type === 'photograph')
      : null
    const photoStatusText = typeof selectedDriverPhoto?.status === 'string' ? selectedDriverPhoto.status : 'Missing'
    panel = <>
      {input('recordId', 'Driver or vehicle record UUID', 'Click Use ID on a row above or paste UUID')}
      <label className='desk-field'>Record type<select value={field('recordType') || 'driver'} onChange={(event) => setField('recordType', event.target.value)}><option value='driver'>Driver</option><option value='vehicle'>Vehicle</option></select></label>
      <label className='desk-field'>Decision<select value={field('decision') || 'approve'} onChange={(event) => setField('decision', event.target.value)}><option value='approve'>Approve</option><option value='reject'>Reject</option></select></label>
      {input('remarks', 'Review remarks')}
      {field('recordType') !== 'vehicle' && field('recordId').trim() && (
        <div className='ps5-admin-photo-box'>
          <div>
            <strong>Driver Profile Photograph status: <span className='desk-status'>{photoStatusText}</span></strong>
            <p className='desk-help'>Drivers cannot be activated unless a mandatory photograph is uploaded in private Storage.</p>
          </div>
          {typeof selectedDriverPhoto?.storage_bucket === 'string' && typeof selectedDriverPhoto?.storage_path === 'string' && (
            <PrivatePhotoPreview
              bucket={selectedDriverPhoto.storage_bucket}
              path={selectedDriverPhoto.storage_path}
              status={photoStatusText}
              alt='Submitted driver profile photograph'
            />
          )}
        </div>
      )}
      <div className='desk-action-row'>
        {button('Submit trusted verification', () => submit('driver-vehicle-admin', { action: field('recordType') === 'vehicle' ? 'admin_verify_vehicle' : 'admin_verify_driver', [field('recordType') === 'vehicle' ? 'vehicleId' : 'driverId']: field('recordId').trim(), decision: field('decision') || 'approve', remarks: field('remarks') }, ['recordId'], ['recordId']))}
        {selectedDoc && <PrivateDocumentViewerButton bucket={selectedDoc.bucket} path={selectedDoc.path} label='Open selected document' />}
      </div>
      <div className='desk-subdivider' />
      <p className='desk-help'><strong>Vehicle assignment:</strong> assign one active verified vehicle to one active verified driver. Existing active assignments for either party are closed in history.</p>
      {input('assignDriverId', 'Active verified driver UUID', 'Click Use ID on a driver row')}
      {input('assignVehicleId', 'Active verified vehicle UUID', 'Click Use ID on a vehicle row')}
      {button('Assign vehicle to driver', () => submit('driver-vehicle-admin', { action: 'admin_assign_vehicle', driverId: field('assignDriverId').trim(), vehicleId: field('assignVehicleId').trim() }, ['assignDriverId', 'assignVehicleId'], ['assignDriverId', 'assignVehicleId']))}
      <p className='desk-help'>The browser calls trusted Edge Functions and never writes verification or assignment columns directly.</p>
    </>
  }
  else if (role === 'police' && section === 'drivers') panel = <>
    <p className='desk-help'><strong>Driver record review:</strong> record a police review note on a driver registration (does not activate the driver; final verification stays with Admin).</p>
    {input('driverRecordId', 'Driver UUID', 'Click Use ID on a driver row')}
    {input('driverReviewRemarks', 'Police driver review remarks')}
    <div className='desk-action-row'>{button('Record police driver review', () => submit('driver-vehicle-admin', { action: 'police_review_driver', driverId: field('driverRecordId').trim(), remarks: field('driverReviewRemarks') }, ['driverRecordId'], ['driverRecordId']))}</div>
    <div className='desk-subdivider' />
    <p className='desk-help'><strong>Driver document review:</strong> review grant-scoped driver documents. Expired documents cannot be approved.</p>
    {input('recordId', 'Driver document UUID', 'Click Use ID on a driver document row')}
    <label className='desk-field'>Decision<select value={field('decision') || 'approve'} onChange={(event) => setField('decision', event.target.value)}><option value='approve'>Approve</option><option value='reject'>Reject</option></select></label>
    {input('reason', 'Review reason')}
    <div className='desk-action-row'>
      {button('Submit police document review', () => submit('driver-vehicle-admin', { action: 'police_review_driver_document', documentId: field('recordId').trim(), decision: field('decision') || 'approve', reason: field('reason') }, ['recordId'], ['recordId']))}
    {selectedDoc && (
      <div className='ps5-admin-photo-box'>
        {selectedDoc.documentType === 'photograph' && (
          <PrivatePhotoPreview bucket={selectedDoc.bucket} path={selectedDoc.path} status={selectedDoc.status} alt='Grant-authorized driver photograph' />
        )}
        <PrivateDocumentViewerButton bucket={selectedDoc.bucket} path={selectedDoc.path} label='Open selected private document' />
      </div>
    )}
    </div>
  </>
  else if (role === 'police' && section === 'vehicles') panel = <>
    <p className='desk-help'><strong>Vehicle record review:</strong> record a police review note on a vehicle registration (final verification stays with Admin).</p>
    {input('vehicleRecordId', 'Vehicle UUID', 'Click Use ID on a vehicle row')}
    {input('vehicleReviewRemarks', 'Police vehicle review remarks')}
    <div className='desk-action-row'>{button('Record police vehicle review', () => submit('driver-vehicle-admin', { action: 'police_review_vehicle', vehicleId: field('vehicleRecordId').trim(), remarks: field('vehicleReviewRemarks') }, ['vehicleRecordId'], ['vehicleRecordId']))}</div>
    <div className='desk-subdivider' />
    <p className='desk-help'><strong>Vehicle document review:</strong> review grant-scoped vehicle documents. Expired documents cannot be approved.</p>
    {input('recordId', 'Vehicle document UUID', 'Click Use ID on a vehicle document row')}
    <label className='desk-field'>Decision<select value={field('decision') || 'approve'} onChange={(event) => setField('decision', event.target.value)}><option value='approve'>Approve</option><option value='reject'>Reject</option></select></label>
    {input('reason', 'Review reason')}
    <div className='desk-action-row'>
      {button('Submit police document review', () => submit('driver-vehicle-admin', { action: 'police_review_vehicle_document', documentId: field('recordId').trim(), decision: field('decision') || 'approve', reason: field('reason') }, ['recordId'], ['recordId']))}
    {selectedDoc && (
      <div className='ps5-admin-photo-box'>
        {selectedDoc.documentType === 'photograph' && (
          <PrivatePhotoPreview bucket={selectedDoc.bucket} path={selectedDoc.path} status={selectedDoc.status} alt='Grant-authorized driver photograph' />
        )}
        <PrivateDocumentViewerButton bucket={selectedDoc.bucket} path={selectedDoc.path} label='Open selected private document' />
      </div>
    )}
    </div>
  </>
  else if (role === 'police' && section === 'night-permits') panel = <>
    {input('recordId', 'Permit UUID', 'Click Use ID on a night permit row')}
    <label className='desk-field'>Decision<select value={field('decision') || 'approved'} onChange={(event) => setField('decision', event.target.value)}><option value='approved'>Approve</option><option value='rejected'>Reject</option><option value='revoked'>Revoke</option></select></label>
    {input('reason', 'Remarks')}
    {button('Submit permit decision', () => submit('permit-qr', { action: 'decide_permit', permitId: field('recordId').trim(), decision: field('decision') || 'approved', remarks: field('reason') }, ['recordId'], ['recordId']))}
  </>
  else if (role === 'police' && section === 'qr-verification') panel = <>
    <QrCameraScanner
      label='Scan driver night-permit QR'
      disabled={busy}
      onTokenDetected={(token) => {
        setField('token', token)
        void run('permit-qr', { action: 'verify_qr', token })
      }}
    />
    <div className='desk-subdivider' />
    {input('token', 'Opaque QR token (manual fallback)', 'Paste token from driver QR')}
    {button('Verify QR with backend', () => {
      if (!field('token').trim()) { setMessage('Enter the opaque token to submit a verification request.'); return }
      void run('permit-qr', { action: 'verify_qr', token: field('token').trim() })
    })}
    <p className='desk-help'>The backend verifies the opaque token hash, driver/vehicle/assignment eligibility, and logs the check without exposing token contents.</p>
  </>
  else if (role === 'police' && section === 'inspections') panel = <>
    <p className='desk-help'><strong>Inspection document access grant:</strong> request short-lived private read access for a document linked to your own inspection. Duration requires server-side `PS5_DOCUMENT_GRANT_SECONDS`.</p>
    {input('inspectionId', 'Inspection UUID', 'Click Use ID on an inspection row')}
    <label className='desk-field'>Document type<select value={field('documentType') || 'driver'} onChange={(event) => setField('documentType', event.target.value)}><option value='driver'>Driver document</option><option value='vehicle'>Vehicle document</option></select></label>
    {input('grantDocumentId', 'Document UUID')}
    <div className='desk-action-row'>{button('Grant inspection document access', () => submit('document-access', { action: 'grant', inspectionId: field('inspectionId').trim(), documentType: field('documentType') || 'driver', documentId: field('grantDocumentId').trim() }, ['inspectionId', 'grantDocumentId'], ['inspectionId', 'grantDocumentId']))}</div>
    <div className='desk-subdivider' />
    {input('grantId', 'Active grant UUID to revoke', 'Click Use ID on a grant row')}
    {button('Revoke document access grant', () => submit('document-access', { action: 'revoke', grantId: field('grantId').trim() }, ['grantId'], ['grantId']), true)}
  </>
  else if (role === 'driver' && section === 'availability') panel = <>
    {driverVerified === false && (
      <div className='desk-inline-error'>
        <strong>Verification required before going online</strong>
        <span>Unverified or pending drivers cannot publish live or DEMO ONLINE availability. Complete your <Link to='/driver/profile'>driver & vehicle profile</Link> and <Link to='/driver/documents'>document uploads</Link>, then wait for Police review and Admin approval.</span>
      </div>
    )}
    {renderGpsStatusBar(false)}
    <p className='desk-help'>GPS ON runs an authenticated 30-second live tracking session (`driver_presence`) and stops automatically when the timer reaches 0. Requires an active verified driver profile and active vehicle assignment. DEMO ONLINE stays restricted to test project `litpowfnuuxvriwcculs`.</p>
    {renderGpsControls(true)}
  </>
  else if (role === 'driver' && section === 'ride-requests') panel = <>
    {driverVerified === false && (
      <div className='desk-inline-error'>
        <strong>Unverified drivers cannot accept ride offers</strong>
        <span>Complete onboarding in <Link to='/driver/profile'>My Profile</Link> and <Link to='/driver/documents'>Documents</Link>. Only active verified drivers receive and accept offers.</span>
      </div>
    )}
    {input('offerId', 'Offer UUID', 'Click Use ID on a ride offer row')}
    <div className='desk-action-row'>{button('Accept offer', () => submit('ride-workflow', { action: 'respond_offer', offerId: field('offerId').trim(), accept: true }, ['offerId'], ['offerId']), false, driverVerified === false)}{button('Reject offer', () => submit('ride-workflow', { action: 'respond_offer', offerId: field('offerId').trim(), accept: false }, ['offerId'], ['offerId']), true)}</div>
    <div className='desk-subdivider' />
    {input('bookingId', 'Booking UUID for cancelling an accepted offer', 'Auto-filled when selecting an offer row')}
    {input('cancelReason', 'Cancellation reason')}
    {button('Cancel my offer before passenger confirmation', () => submit('ride-workflow', { action: 'cancel', bookingId: field('bookingId').trim(), reason: field('cancelReason') }, ['bookingId', 'cancelReason'], ['bookingId']), true)}
    <p className='desk-help'>Driver acceptance is not final ride confirmation. The passenger has a separate two-minute confirmation step.</p>
  </>
  else if (role === 'driver' && section === 'rides') panel = <>
    {renderGpsStatusBar(true)}
    {renderGpsControls(false)}
    <div className='desk-subdivider' />
    {input('bookingId', 'Confirmed booking UUID', 'Click Use ID on a ride row')}
    {input('otp', 'Six-digit pickup OTP', '6 digits from passenger')}
    <div className='desk-action-row'>{button('Verify pickup OTP & start ride', () => {
      if (!/^\d{6}$/.test(field('otp').trim())) { setMessage('Enter the exact six-digit pickup OTP.'); return }
      submit('ride-workflow', { action: 'verify_pickup_otp', bookingId: field('bookingId').trim(), otp: field('otp').trim() }, ['bookingId', 'otp'], ['bookingId'])
    })}</div>
    <div className='desk-subdivider' />
    {input('paymentId', 'Cash-due payment UUID', 'Click Use ID on a payment row')}
    <div className='desk-action-row'>
      {button('Record cash collection', () => submit('payments', { action: 'collect_cash', paymentId: field('paymentId').trim() }, ['paymentId'], ['paymentId']))}
      <button className='desk-button desk-button-secondary' type='button' disabled title='Ride completion is disabled pending approved completion and passenger acknowledgement policy'>Ride completion unavailable</button>
    </div>
    <div className='desk-subdivider' />
    {input('emergencyBookingId', 'Optional booking UUID for emergency report')}
    {input('emergencyType', 'Emergency report type')}
    <label className='desk-field'>Emergency description<textarea value={field('emergencyDescription')} onChange={(event) => setField('emergencyDescription', event.target.value)} rows={3} /></label>
    {input('emergencyLat', 'Optional latitude')}
    {input('emergencyLon', 'Optional longitude')}
    <div className='desk-action-row'>
      {button('Attach current GPS', () => attachCurrentGps('emergencyLat', 'emergencyLon'), true)}
      {button('Submit emergency report', () => {
        const latText = field('emergencyLat').trim()
        const lonText = field('emergencyLon').trim()
        if ((latText && !lonText) || (!latText && lonText)) { setMessage('Provide both latitude and longitude or leave both empty.'); return }
        const lat = latText ? Number(latText) : undefined
        const lon = lonText ? Number(lonText) : undefined
        if (lat !== undefined && (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || (lon as number) < -180 || (lon as number) > 180)) {
          setMessage('Enter valid emergency coordinates.'); return
        }
        submit('citizen-services', {
          action: 'report_emergency',
          reportType: field('emergencyType'),
          description: field('emergencyDescription'),
          ...(field('emergencyBookingId').trim() ? { bookingId: field('emergencyBookingId').trim() } : {}),
          ...(lat !== undefined && lon !== undefined ? { latitude: lat, longitude: lon } : {}),
        }, ['emergencyType', 'emergencyDescription'], field('emergencyBookingId').trim() ? ['emergencyBookingId'] : [])
      })}
    </div>
    <p className='desk-help'>Ride completion remains disabled pending the approved completion authority and passenger acknowledgement policy.</p>
  </>
  else if (role === 'driver' && section === 'night-permit') panel = <>
    {input('vehicleId', 'Assigned vehicle UUID', 'Click Use ID on your vehicle assignment')}
    <label className='desk-field'>Valid from (Asia/Kolkata IST)
      <input
        type='datetime-local'
        value={field('validFrom')}
        onChange={(event) => setField('validFrom', event.target.value)}
      />
    </label>
    <label className='desk-field'>Valid until (Asia/Kolkata IST)
      <input
        type='datetime-local'
        value={field('validUntil')}
        onChange={(event) => setField('validUntil', event.target.value)}
      />
    </label>
    {input('purpose', 'Purpose')}
    <div className='desk-action-row'>
      <button
        className='desk-button desk-button-secondary'
        type='button'
        disabled={busy}
        onClick={() => {
          const tonight = getTonightIstWindowInputs()
          setField('validFrom', tonight.validFrom)
          setField('validUntil', tonight.validUntil)
        }}
      >
        Fill tonight (10 PM – 6 AM IST)
      </button>
      {button('Request night permit', () => {
        const rawFrom = field('validFrom').trim()
        const rawUntil = field('validUntil').trim()
        if (!field('vehicleId').trim() || !rawFrom || !rawUntil || !field('purpose').trim()) {
          setMessage('Select your vehicle, valid-from/valid-until date & time, and enter purpose.')
          return
        }
        const toIstIso = (v: string) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(v) ? `${v.length === 16 ? `${v}:00` : v}+05:30` : v)
        const fromIso = toIstIso(rawFrom)
        const untilIso = toIstIso(rawUntil)
        const fromMs = Date.parse(fromIso)
        const untilMs = Date.parse(untilIso)
        if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs)) {
          setMessage('Select valid date and time values for night permit validity.')
          return
        }
        if (untilMs <= fromMs) {
          setMessage('Valid-until time must be later than valid-from time.')
          return
        }
        submit('permit-qr', { action: 'request_permit', vehicleId: field('vehicleId').trim(), validFrom: fromIso, validUntil: untilIso, purpose: field('purpose') }, ['vehicleId', 'validFrom', 'validUntil', 'purpose'], ['vehicleId'])
      })}
    </div>
    <div className='desk-subdivider' />
    {input('permitId', 'Approved permit UUID', 'Click Use ID on an approved permit row')}
    {button('Request opaque QR credential', () => submit('permit-qr', { action: 'issue_qr', permitId: field('permitId').trim() }, ['permitId'], ['permitId']))}
    {issuedQrToken && <QrTokenDisplay token={issuedQrToken} />}
    <p className='desk-help'>Permit times default to Asia/Kolkata (+05:30). QR issuance fails closed unless `PS5_QR_ISSUER_ROLES` is configured on the server. Regeneration automatically revokes your prior credential.</p>
  </>
  else if (role === 'passenger' && section === 'book') {
    const stands = loadedRows.auto_stands ?? []
    panel = <>
      {stands.length > 0 && <>
        <label className='desk-field'>Quick pickup stand
          <select value='' onChange={(event) => { if (event.target.value) fillCoordinatesFromStand('pickup', event.target.value) }}>
            <option value=''>Choose active auto stand…</option>
            {stands.filter((stand) => stand.latitude !== null && stand.longitude !== null).map((stand) => <option key={String(stand.id)} value={String(stand.id)}>{String(stand.name)} ({String(stand.code)})</option>)}
          </select>
        </label>
        <label className='desk-field'>Quick destination stand
          <select value='' onChange={(event) => { if (event.target.value) fillCoordinatesFromStand('dropoff', event.target.value) }}>
            <option value=''>Choose active auto stand…</option>
            {stands.filter((stand) => stand.latitude !== null && stand.longitude !== null).map((stand) => <option key={String(stand.id)} value={String(stand.id)}>{String(stand.name)} ({String(stand.code)})</option>)}
          </select>
        </label>
      </>}
      {input('pickupLabel', 'Pickup location')}
      {input('pickupLat', 'Pickup latitude', 'e.g. 13.9299')}
      {input('pickupLon', 'Pickup longitude', 'e.g. 75.5681')}
      {input('dropoffLabel', 'Destination')}
      {input('dropoffLat', 'Destination latitude', 'e.g. 13.9380')}
      {input('dropoffLon', 'Destination longitude', 'e.g. 75.5750')}
      <div className='desk-action-row'>
        {button(pickTarget === 'pickup' ? 'Cancel map pickup pick' : 'Pick pickup on map', () => setPickTarget(pickTarget === 'pickup' ? null : 'pickup'), true)}
        {button(pickTarget === 'dropoff' ? 'Cancel map destination pick' : 'Pick destination on map', () => setPickTarget(pickTarget === 'dropoff' ? null : 'dropoff'), true)}
        {button('Use current GPS for pickup', () => attachCurrentGps('pickupLat', 'pickupLon', 'pickupLabel', 'Current GPS pickup'), true)}
        {button('Request trusted route and booking', () => {
          const coordinates = ['pickupLat', 'pickupLon', 'dropoffLat', 'dropoffLon'].map((name) => field(name).trim() ? Number(field(name)) : Number.NaN)
          const [pickupLatitude, pickupLongitude, dropoffLatitude, dropoffLongitude] = coordinates
          if (!field('pickupLabel').trim() || !field('dropoffLabel').trim() || !coordinates.every(Number.isFinite)
            || pickupLatitude < -90 || pickupLatitude > 90 || dropoffLatitude < -90 || dropoffLatitude > 90
            || pickupLongitude < -180 || pickupLongitude > 180 || dropoffLongitude < -180 || dropoffLongitude > 180) {
            setMessage('Enter pickup and destination labels and valid latitude/longitude values before requesting a route.')
            return
          }
          void run('ride-booking', { pickup: { label: field('pickupLabel').trim(), latitude: pickupLatitude, longitude: pickupLongitude }, dropoff: { label: field('dropoffLabel').trim(), latitude: dropoffLatitude, longitude: dropoffLongitude }, idempotencyKey: bookingRequestKey }, () => setBookingRequestKey(createClientUuid()))
        })}
        <Link className='desk-link-button' to='/passenger/bookings'>Go to My Bookings</Link>
      </div>
      <p className='desk-help'>Trusted routing rejects unavailable routes and actual road routes over 10 km. This browser never calculates fares.</p>
    </>
  }
  else if (role === 'passenger' && section === 'complaints') panel = <>
    {input('bookingId', 'Optional related booking UUID')}
    <label className='desk-field'>Complaint category<select value={field('category') || 'other'} onChange={(event) => setField('category', event.target.value)}>{['driver_behaviour','overcharging','unsafe_driving','refusal','permit_qr_issue','other'].map((value) => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}</select></label>
    {input('subject', 'Subject')}
    <label className='desk-field'>Description<textarea value={field('description') || ''} onChange={(event) => setField('description', event.target.value)} rows={3} /></label>
    <div className='desk-action-row'>
      {button('Submit complaint', () => submit('citizen-services', { action: 'submit_grievance', category: field('category') || 'other', subject: field('subject'), description: field('description'), ...(field('bookingId').trim() ? { bookingId: field('bookingId').trim() } : {}) }, ['subject', 'description'], field('bookingId').trim() ? ['bookingId'] : []))}
      {selectedDoc && <PrivateDocumentViewerButton bucket={selectedDoc.bucket} path={selectedDoc.path} label='Open selected evidence file' />}
    </div>
    <div className='desk-subdivider' />
    {input('emergencyType', 'Emergency report type')}
    {input('emergencyLat', 'Optional latitude')}
    {input('emergencyLon', 'Optional longitude')}
    <div className='desk-action-row'>
      {button('Attach current GPS', () => attachCurrentGps('emergencyLat', 'emergencyLon'), true)}
      {button('Report emergency', () => {
        const latText = field('emergencyLat').trim()
        const lonText = field('emergencyLon').trim()
        if ((latText && !lonText) || (!latText && lonText)) { setMessage('Provide both latitude and longitude or leave both empty.'); return }
        const lat = latText ? Number(latText) : undefined
        const lon = lonText ? Number(lonText) : undefined
        if (lat !== undefined && (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || (lon as number) < -180 || (lon as number) > 180)) {
          setMessage('Enter valid emergency coordinates.'); return
        }
        submit('citizen-services', {
          action: 'report_emergency',
          reportType: field('emergencyType'),
          description: field('description'),
          ...(field('bookingId').trim() ? { bookingId: field('bookingId').trim() } : {}),
          ...(lat !== undefined && lon !== undefined ? { latitude: lat, longitude: lon } : {}),
        }, ['emergencyType', 'description'], field('bookingId').trim() ? ['bookingId'] : [])
      })}
    </div>
    <p className='desk-help'>Emergency reporting is not a replacement for official services; no responder guarantee is configured.</p>
  </>
  else if (role === 'passenger' && section === 'history') panel = <>
    {input('paymentId', 'Collected cash payment UUID', 'Click Use ID on a cash_collected payment row')}
    <label className='desk-field'>Dispute description<textarea value={field('description') || ''} onChange={(event) => setField('description', event.target.value)} rows={3} /></label>
    {button('Submit cash dispute', () => submit('payments', { action: 'dispute_cash_collection', paymentId: field('paymentId').trim(), description: field('description') }, ['paymentId', 'description'], ['paymentId']))}
  </>
  else if (role === 'driver' && section === 'documents') panel = selectedDoc ? (
    <div className='desk-action-row'><PrivateDocumentViewerButton bucket={selectedDoc.bucket} path={selectedDoc.path} label='Open selected private document' /></div>
  ) : null

  if (!panel) return null
  return <>
    <section className='desk-panel'><div className='desk-panel-head'><div><h2>Available actions</h2><p>Trusted backend operations only</p></div><span className='desk-status'>{busy ? 'processing' : 'ready'}</span></div><div className='desk-form-grid'>{panel}</div>{message && <div className={message.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{message}</div>}</section>
    <QrVerificationPopup roleView='police' details={qrVerificationPopup} onClose={() => setQrVerificationPopup(null)} />
  </>
}

export function RoleWorkspacePage({ role, section = '', preview = false }: { role: RoleKey; section?: string; preview?: boolean }) {
  const { profile } = useAuth()
  const config = roleConfig[role]
  const item = config.items.find((entry) => entry.path === section)
  const title = item?.label || config.items[0].label
  const sources = useMemo(() => getLiveSources(role, section), [role, section])
  const [mode, setMode] = useState<'live' | 'demo'>(preview ? 'demo' : 'live')
  const effectiveMode = preview ? 'demo' : mode
  const [recordsVersion, setRecordsVersion] = useState(0)
  const [fieldsByScope, setFieldsByScope] = useState<Record<string, Record<string, string>>>({})
  const [selectionByScope, setSelectionByScope] = useState<{ scope: string; id: string; table: string; row: Record<string, unknown> | null }>({
    scope: '',
    id: '',
    table: '',
    row: null,
  })
  const [loadedRowsByScope, setLoadedRowsByScope] = useState<{ scope: string; rows: Record<string, Record<string, unknown>[]> }>({
    scope: '',
    rows: {},
  })
  const [pickTarget, setPickTarget] = useState<'pickup' | 'dropoff' | null>(null)
  const [driverGpsEnabled, setDriverGpsEnabled] = useState(false)
  const [demoGpsEnabled, setDemoGpsEnabled] = useState(false)
  const [gpsSessionExpired, setGpsSessionExpired] = useState(false)
  const [driverGpsNotice, setDriverGpsNotice] = useState('')
  const [latestVerificationEmail, setLatestVerificationEmail] = useState<VerificationEmailDelivery | null>(null)
  const [assignedDriverLoc, setAssignedDriverLoc] = useState<{ bookingId: string; lat: number; lon: number; observedAt?: string; isDemo?: boolean; locationLabel?: string | null } | null>(null)

  const scopeKey = `${role}:${section}`
  const selectedRowId = selectionByScope.scope === scopeKey ? selectionByScope.id : ''
  const selectedTable = selectionByScope.scope === scopeKey ? selectionByScope.table : ''
  const selectedRow = selectionByScope.scope === scopeKey ? selectionByScope.row : null
  const loadedRows = useMemo(
    () => (loadedRowsByScope.scope === scopeKey ? loadedRowsByScope.rows : {}),
    [loadedRowsByScope, scopeKey],
  )
  const handleRowsLoaded = useCallback((rows: Record<string, Record<string, unknown>[]>) => {
    setLoadedRowsByScope({ scope: scopeKey, rows })
  }, [scopeKey])
  const fields = useMemo(() => fieldsByScope[scopeKey] ?? {}, [fieldsByScope, scopeKey])

  const triggerRefresh = useCallback(() => {
    setRecordsVersion((version) => version + 1)
  }, [])

  useRoleRealtime({
    enabled: effectiveMode === 'live',
    role,
    onChange: triggerRefresh,
  })

  const setField = useCallback((name: string, value: string) => {
    setFieldsByScope((current) => ({
      ...current,
      [scopeKey]: { ...(current[scopeKey] ?? {}), [name]: value },
    }))
  }, [scopeKey])

  const driverPhotoRow = useMemo(() => {
    if (role !== 'driver') return null
    const docs = loadedRows.driver_documents ?? []
    return docs.find((doc) => doc.document_type === 'photograph' && doc.status !== 'rejected')
      ?? docs.find((doc) => doc.document_type === 'photograph')
      ?? null
  }, [role, loadedRows.driver_documents])

  const hasDriverPhotograph = Boolean(driverPhotoRow && driverPhotoRow.status !== 'rejected')

  const driverActiveRide = useMemo(() => {
    if (role !== 'driver') return false
    const rides = loadedRows.ride_bookings ?? []
    return rides.some((r) => r.status === 'confirmed' || r.status === 'in_progress')
  }, [role, loadedRows.ride_bookings])

  const driverVerified = useMemo(() => {
    if (role !== 'driver' || !loadedRows.drivers) return null
    const row = loadedRows.drivers[0]
    return Boolean(row && row.status === 'active')
  }, [role, loadedRows.drivers])

  const updateDriverGpsEnabled = useCallback((next: boolean) => {
    if (next) {
      setDriverGpsNotice('')
      setGpsSessionExpired(false)
    }
    setDriverGpsEnabled(next)
  }, [])

  const handleDriverGpsRejected = useCallback((reason: string) => {
    setDriverGpsEnabled(false)
    setGpsSessionExpired(false)
    setDriverGpsNotice(reason)
  }, [])

  const handleDriverGpsExpired = useCallback(() => {
    setDriverGpsEnabled(false)
    setGpsSessionExpired(true)
  }, [])

  const driverGpsStatus = useDriverGpsPublisher({
    enabled: effectiveMode === 'live' && role === 'driver' && driverGpsEnabled && driverVerified !== false,
    demoMode: effectiveMode === 'live' && role === 'driver' && demoGpsEnabled,
    activeRide: driverActiveRide,
    onRejected: handleDriverGpsRejected,
    onExpired: handleDriverGpsExpired,
  })

  const activeBookingForStepper = useMemo(() => {
    if (role !== 'passenger' || section !== 'bookings') return null
    const bookings = loadedRows.ride_bookings ?? []
    if (!bookings.length) return null
    return bookings.find((entry) => entry.id === fields.bookingId) ?? bookings[0]
  }, [role, section, loadedRows, fields.bookingId])

  const fallbackPassengerBooking = useMemo<PassengerBookingSummary | null>(() => {
    if (role !== 'passenger' || section !== 'bookings') return null
    const bookings = loadedRows.ride_bookings ?? []
    if (!bookings.length) return null
    const preferred = (selectedTable === 'ride_bookings' && selectedRowId
      ? bookings.find((entry) => entry.id === selectedRowId)
      : undefined)
      ?? bookings.find((entry) => typeof entry.status === 'string' && ['awaiting_passenger_confirmation', 'offering', 'requested', 'confirmed', 'in_progress'].includes(entry.status))
      ?? bookings[0]
    if (!preferred || typeof preferred.id !== 'string' || typeof preferred.status !== 'string') return null
    return {
      id: preferred.id,
      status: preferred.status,
      pickupLabel: typeof preferred.pickup_label === 'string' ? preferred.pickup_label : null,
      dropoffLabel: typeof preferred.dropoff_label === 'string' ? preferred.dropoff_label : null,
      routeDistanceKm: typeof preferred.route_distance_km === 'number' || typeof preferred.route_distance_km === 'string' ? preferred.route_distance_km : null,
      requestedAt: typeof preferred.requested_at === 'string' ? preferred.requested_at : null,
      passengerConfirmedAt: typeof preferred.passenger_confirmed_at === 'string' ? preferred.passenger_confirmed_at : null,
      rideStartedAt: typeof preferred.ride_started_at === 'string' ? preferred.ride_started_at : null,
      cancellationReason: typeof preferred.cancellation_reason === 'string' ? preferred.cancellation_reason : null,
    }
  }, [role, section, loadedRows.ride_bookings, selectedTable, selectedRowId])

  const activeBookingId = typeof activeBookingForStepper?.id === 'string' ? activeBookingForStepper.id : ''
  const activeBookingStatus = typeof activeBookingForStepper?.status === 'string' ? activeBookingForStepper.status : ''

  useEffect(() => {
    if (effectiveMode !== 'live' || role !== 'passenger' || section !== 'bookings' || !supabase) return
    if (!activeBookingId || (activeBookingStatus !== 'confirmed' && activeBookingStatus !== 'in_progress')) return
    const client = supabase
    let active = true
    let inFlight = false
    const fetchDriverLocation = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const result = await invokeAuthenticatedEdgeFunction(client, 'ride-workflow', {
          action: 'get_assigned_driver_location',
          bookingId: activeBookingId,
        })
        if (!active || result.error) return
        const data = result.data
        const loc = (data as { location?: { latitude?: number; longitude?: number; observedAt?: string; isDemo?: boolean; locationLabel?: string | null } | null } | null)?.location
        if (loc && typeof loc.latitude === 'number' && typeof loc.longitude === 'number') {
          setAssignedDriverLoc({
            bookingId: activeBookingId,
            lat: loc.latitude,
            lon: loc.longitude,
            observedAt: loc.observedAt,
            isDemo: Boolean(loc.isDemo),
            locationLabel: typeof loc.locationLabel === 'string' ? loc.locationLabel : null,
          })
        }
      } catch {
        // Ignore transient location polling failures.
      } finally {
        inFlight = false
      }
    }
    void fetchDriverLocation()
    const timer = window.setInterval(() => void fetchDriverLocation(), 10_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [effectiveMode, role, section, activeBookingId, activeBookingStatus])

  const visibleDriverLoc = useMemo(() => {
    if (effectiveMode !== 'live' || role !== 'passenger' || section !== 'bookings' || !activeBookingForStepper) return null
    const status = typeof activeBookingForStepper.status === 'string' ? activeBookingForStepper.status : ''
    if ((status !== 'confirmed' && status !== 'in_progress') || !assignedDriverLoc || assignedDriverLoc.bookingId !== activeBookingForStepper.id) {
      return null
    }
    return {
      lat: assignedDriverLoc.lat,
      lon: assignedDriverLoc.lon,
      observedAt: assignedDriverLoc.observedAt,
      label: assignedDriverLoc.isDemo ? `DEMO DRIVER GPS: ${assignedDriverLoc.locationLabel || DEMO_DRIVER_GPS_PRESET.label}` : undefined,
    }
  }, [effectiveMode, role, section, activeBookingForStepper, assignedDriverLoc])

  const handleSelectRow = useCallback((table: string, row: Record<string, unknown>) => {
    const id = typeof row.id === 'string' ? row.id : ''
    setSelectionByScope((current) => ({
      scope: scopeKey,
      id: id || (current.scope === scopeKey ? current.id : ''),
      table,
      row,
    }))
    const patch: Record<string, string> = {}

    if (role === 'admin' && section === 'verification') {
      if (table === 'drivers' && id) { patch.recordId = id; patch.recordType = 'driver'; patch.assignDriverId = id }
      else if (table === 'driver_documents' && typeof row.driver_id === 'string') { patch.recordId = row.driver_id; patch.recordType = 'driver'; patch.assignDriverId = row.driver_id }
      else if (table === 'vehicles' && id) { patch.recordId = id; patch.recordType = 'vehicle'; patch.assignVehicleId = id }
      else if (table === 'vehicle_driver_assignments') {
        if (typeof row.driver_id === 'string') patch.assignDriverId = row.driver_id
        if (typeof row.vehicle_id === 'string') patch.assignVehicleId = row.vehicle_id
      }
    } else if (role === 'police' && section === 'drivers') {
      if (table === 'drivers' && id) patch.driverRecordId = id
      else if (table === 'driver_documents' && id) patch.recordId = id
    } else if (role === 'police' && section === 'vehicles') {
      if (table === 'vehicles' && id) patch.vehicleRecordId = id
      else if (table === 'vehicle_documents' && id) patch.recordId = id
    } else if (role === 'police' && section === 'night-permits' && table === 'night_permits' && id) {
      patch.recordId = id
    } else if (role === 'police' && section === 'inspections') {
      if (table === 'inspections' && id) patch.inspectionId = id
      else if (table === 'document_access_grants' && id) patch.grantId = id
    } else if (role === 'driver' && section === 'ride-requests' && table === 'ride_offers') {
      if (id) patch.offerId = id
      if (typeof row.booking_id === 'string') patch.bookingId = row.booking_id
    } else if (role === 'driver' && section === 'rides') {
      if (table === 'ride_bookings' && id) { patch.bookingId = id; patch.emergencyBookingId = id }
      else if (table === 'ride_payments' && id) patch.paymentId = id
      else if (table === 'fare_records' && typeof row.ride_booking_id === 'string') patch.bookingId = row.ride_booking_id
    } else if (role === 'driver' && section === 'night-permit') {
      if (table === 'vehicle_driver_assignments' && typeof row.vehicle_id === 'string') patch.vehicleId = row.vehicle_id
      else if (table === 'night_permits' && id) patch.permitId = id
    } else if (role === 'passenger' && section === 'book' && table === 'auto_stands') {
      const target = fields.dropoffLabel && !fields.pickupLabel ? 'pickup' : fields.pickupLabel ? 'dropoff' : 'pickup'
      patch[`${target}Label`] = String(row.name ?? row.code ?? '')
      if (row.latitude !== null && row.latitude !== undefined) patch[`${target}Lat`] = String(row.latitude)
      if (row.longitude !== null && row.longitude !== undefined) patch[`${target}Lon`] = String(row.longitude)
    } else if (role === 'passenger' && section === 'bookings') {
      if (table === 'ride_bookings' && id) patch.bookingId = id
      else if (table === 'ride_offers') {
        if (id) patch.offerId = id
        if (typeof row.booking_id === 'string') patch.bookingId = row.booking_id
      }
    } else if (role === 'passenger' && section === 'history') {
      if (table === 'ride_payments' && id) patch.paymentId = id
      else if (table === 'ride_bookings' && id) patch.bookingId = id
    } else if (role === 'passenger' && section === 'complaints') {
      if (typeof row.ride_booking_id === 'string') patch.bookingId = row.ride_booking_id
    }

    if (Object.keys(patch).length > 0) {
      setFieldsByScope((current) => ({
        ...current,
        [scopeKey]: { ...(current[scopeKey] ?? {}), ...patch },
      }))
    }
  }, [role, section, scopeKey, fields.pickupLabel, fields.dropoffLabel])

  const mapStands: MapStand[] = useMemo(() => {
    const stands = loadedRows.auto_stands ?? []
    return stands
      .filter((s) => typeof s.id === 'string' && typeof s.latitude === 'number' && typeof s.longitude === 'number')
      .map((s) => ({ id: String(s.id), name: String(s.name ?? ''), code: String(s.code ?? ''), latitude: Number(s.latitude), longitude: Number(s.longitude) }))
  }, [loadedRows.auto_stands])

  const selectedDoc = useMemo(() => {
    if (!selectedRow || typeof selectedRow.storage_bucket !== 'string' || typeof selectedRow.storage_path !== 'string') return null
    return {
      bucket: selectedRow.storage_bucket,
      path: selectedRow.storage_path,
      documentType: typeof selectedRow.document_type === 'string' ? selectedRow.document_type : undefined,
      status: typeof selectedRow.status === 'string' ? selectedRow.status : undefined,
    }
  }, [selectedRow])

  const bookingPickupPoint = useMemo(() => {
    if (role === 'passenger' && section === 'book') {
      const lat = Number(fields.pickupLat)
      const lon = Number(fields.pickupLon)
      return fields.pickupLat && fields.pickupLon && Number.isFinite(lat) && Number.isFinite(lon)
        ? { lat, lon, label: fields.pickupLabel || 'Pickup' } : null
    }
    const targetBooking = role === 'passenger' && section === 'bookings' ? activeBookingForStepper : (role === 'driver' && section === 'rides' ? (loadedRows.ride_bookings ?? [])[0] : null)
    if (targetBooking && typeof targetBooking.pickup_latitude === 'number' && typeof targetBooking.pickup_longitude === 'number') {
      return { lat: targetBooking.pickup_latitude, lon: targetBooking.pickup_longitude, label: String(targetBooking.pickup_label || 'Pickup') }
    }
    return null
  }, [role, section, fields.pickupLat, fields.pickupLon, fields.pickupLabel, activeBookingForStepper, loadedRows.ride_bookings])

  const bookingDropoffPoint = useMemo(() => {
    if (role === 'passenger' && section === 'book') {
      const lat = Number(fields.dropoffLat)
      const lon = Number(fields.dropoffLon)
      return fields.dropoffLat && fields.dropoffLon && Number.isFinite(lat) && Number.isFinite(lon)
        ? { lat, lon, label: fields.dropoffLabel || 'Destination' } : null
    }
    const targetBooking = role === 'passenger' && section === 'bookings' ? activeBookingForStepper : (role === 'driver' && section === 'rides' ? (loadedRows.ride_bookings ?? [])[0] : null)
    if (targetBooking && typeof targetBooking.dropoff_latitude === 'number' && typeof targetBooking.dropoff_longitude === 'number') {
      return { lat: targetBooking.dropoff_latitude, lon: targetBooking.dropoff_longitude, label: String(targetBooking.dropoff_label || 'Destination') }
    }
    return null
  }, [role, section, fields.dropoffLat, fields.dropoffLon, fields.dropoffLabel, activeBookingForStepper, loadedRows.ride_bookings])

  return <div className='role-desk'>
    {preview && <div className='preview-banner'>Development preview · no authentication and no protected data access. All actions stay in local demo state.</div>}
    <header className='desk-page-head'><div><p className='desk-eyebrow'>{config.shortLabel} · Shivamogga</p><h1>{title}</h1><p>{descriptions[role]}{section ? ' ' + title + ' workspace.' : ''}</p></div><div className='desk-head-actions'>{profile && <span className='desk-user-chip'>{profile.display_name || config.shortLabel}</span>}{!preview && <Link className='desk-link-button' to={'/preview/' + role}>Open demo preview</Link>}</div></header>
    {!preview && <div className='desk-mode-switch' role='group' aria-label='Workspace mode'><span>Workspace mode</span><button className={effectiveMode === 'live' ? 'active' : ''} onClick={() => setMode('live')}>Live backend</button><button className={effectiveMode === 'demo' ? 'active demo-active' : ''} onClick={() => setMode('demo')}>Local demo</button><small>Demo actions never write to Supabase.</small></div>}
    {effectiveMode === 'live' && <section className='desk-intro'><strong>Live mode</strong><span>Reads use the signed-in Supabase client, PostgreSQL RLS, and Realtime subscriptions. Actions call trusted Edge Functions. Missing migrations or secrets show actual backend errors.</span></section>}
    {!section && effectiveMode === 'live' && <LiveMetrics role={role} refreshToken={recordsVersion} />}
    {role === 'admin' && effectiveMode === 'live' && section && <section className='desk-policy-note'><strong>{title} · live workspace</strong><p>{adminSectionDescriptions[section] || 'This section uses authenticated data access and trusted operations where available.'}</p></section>}
    {role === 'police' && effectiveMode === 'live' && section && <section className='desk-policy-note'><strong>{title} · live police workspace</strong><p>{policeSectionDescriptions[section] || 'This section uses authenticated, RLS-scoped police data.'}</p></section>}
    {role === 'admin' && effectiveMode === 'live' && section === 'fares' && <FareDesignReference />}
    {role === 'passenger' && effectiveMode === 'live' && section === 'book' && <FareDesignReference title='District fare rules (calculated at ride start)' />}
    {activeBookingForStepper && effectiveMode === 'live' && <BookingStatusTracker booking={activeBookingForStepper} />}
    {effectiveMode === 'live' && role === 'passenger' && section === 'book' && (
      <LiveMapPanel
        title='Interactive pickup & destination map'
        subtitle='Click Pick pickup/destination below then click the map, choose an auto stand pin, or use current GPS'
        stands={mapStands}
        pickup={bookingPickupPoint}
        dropoff={bookingDropoffPoint}
        pickTarget={pickTarget}
        onPickPoint={(target, lat, lon) => {
          setField(`${target}Lat`, String(lat))
          setField(`${target}Lon`, String(lon))
          if (!fields[`${target}Label`]) setField(`${target}Label`, `Map ${target} (${lat.toFixed(4)}, ${lon.toFixed(4)})`)
          setPickTarget(null)
        }}
        onSelectStand={(standId) => {
          const stand = mapStands.find((s) => s.id === standId)
          if (!stand) return
          const target = fields.pickupLabel && !fields.dropoffLabel ? 'dropoff' : 'pickup'
          setField(`${target}Label`, stand.name)
          setField(`${target}Lat`, String(stand.latitude))
          setField(`${target}Lon`, String(stand.longitude))
        }}
      />
    )}
    {effectiveMode === 'live' && role === 'passenger' && section === 'bookings' && (bookingPickupPoint || visibleDriverLoc) && (
      <LiveMapPanel
        title='Live trip & assigned driver map'
        subtitle='Driver marker updates automatically from authorised `driver_presence` during confirmed/in-progress rides and stops on completion'
        pickup={bookingPickupPoint}
        dropoff={bookingDropoffPoint}
        driverLocation={visibleDriverLoc}
      />
    )}
    {effectiveMode === 'live' && role === 'driver' && (section === 'availability' || section === 'rides') && (
      <LiveMapPanel
        title={section === 'rides' ? 'Active ride & driver GPS map' : 'Driver live GPS & stands map'}
        subtitle={driverGpsStatus.isDemo
          ? `DEMO ONLINE MODE active on test project: ${driverGpsStatus.locationLabel || DEMO_DRIVER_GPS_PRESET.label} (${DEMO_DRIVER_GPS_PRESET.latitude}, ${DEMO_DRIVER_GPS_PRESET.longitude}) — real browser GPS paused`
          : 'Shows your live browser GPS position (only while sharing is enabled) and Shivamogga auto stands'}
        stands={mapStands}
        pickup={bookingPickupPoint}
        dropoff={bookingDropoffPoint}
        driverLocation={driverGpsStatus.coords ? { lat: driverGpsStatus.coords.latitude, lon: driverGpsStatus.coords.longitude, label: driverGpsStatus.isDemo ? `DEMO ONLINE: ${DEMO_DRIVER_GPS_PRESET.label}` : undefined, observedAt: driverGpsStatus.lastSentAt ?? undefined } : null}
      />
    )}
    {effectiveMode === 'live' && section && (
      <div className='desk-stack'>
        {role === 'driver' && driverGpsNotice && (
          <div className='desk-inline-error' role='alert'>
            <strong>Live GPS sharing stopped</strong>
            <span>{driverGpsNotice}</span>
          </div>
        )}
        <LiveRecords key={`records:${role}:${section}`} items={sources} refreshToken={recordsVersion} onSelectRow={handleSelectRow} onRowsLoaded={handleRowsLoaded} selectedId={selectedRowId} />
        <WorkflowActions
          key={`actions:${role}:${section}`}
          role={role}
          section={section}
          fields={fields}
          setField={setField}
          loadedRows={loadedRows}
          pickTarget={pickTarget}
          setPickTarget={setPickTarget}
          driverGpsEnabled={driverGpsEnabled}
          setDriverGpsEnabled={updateDriverGpsEnabled}
          demoGpsEnabled={demoGpsEnabled}
          setDemoGpsEnabled={setDemoGpsEnabled}
          gpsSessionExpired={gpsSessionExpired}
          onClearGpsExpired={() => setGpsSessionExpired(false)}
          driverGpsStatus={driverGpsStatus}
          selectedDoc={selectedDoc}
          driverVerified={driverVerified}
          onEmailDeliveryResult={setLatestVerificationEmail}
          onCompleted={triggerRefresh}
        />
        {role === 'admin' && section === 'verification' && (
          <AdminVerificationEmailPanel
            refreshToken={recordsVersion}
            latestDelivery={latestVerificationEmail}
            onDeliveryUpdated={setLatestVerificationEmail}
            onCompleted={triggerRefresh}
          />
        )}
        {role === 'admin' && section === 'users' && <AdminUsersPanel onCompleted={triggerRefresh} />}
        {role === 'admin' && section === 'fares' && <AdminFarePolicyPanel selectedFareId={selectedTable === 'fare_rules' ? selectedRowId : ''} onCompleted={triggerRefresh} />}
        {role === 'admin' && section === 'stands' && <AdminStandsPanel stands={loadedRows.auto_stands ?? []} selectedStand={selectedTable === 'auto_stands' ? selectedRow : null} onCompleted={triggerRefresh} />}
        {role === 'admin' && section === 'rides' && <AdminRidesOversightPanel />}
        {role === 'admin' && section === 'cases' && <AdminCasesPanel selectedRowId={selectedRowId} selectedTable={selectedTable} loadedRows={loadedRows} refreshToken={recordsVersion} onCompleted={triggerRefresh} />}
        {role === 'admin' && section === 'reports' && <AdminReportsPanel />}
        {role === 'police' && section === 'inspections' && <PoliceEnforcementPanel selectedRowId={selectedRowId} selectedTable={selectedTable} onCompleted={triggerRefresh} />}
        {role === 'police' && section === 'complaints' && <PoliceComplaintsPanel selectedRowId={selectedRowId} selectedTable={selectedTable} loadedRows={loadedRows} refreshToken={recordsVersion} onCompleted={triggerRefresh} />}
        {role === 'driver' && section === 'profile' && <DriverProfileVehiclePanel onCompleted={triggerRefresh} />}
        {role === 'driver' && section === 'documents' && <>
          <DriverProfilePhotoSection existingPhotoRow={driverPhotoRow} onCompleted={triggerRefresh} />
          <DriverDocumentsUploadPanel selectedVehicleId={selectedTable === 'vehicles' ? selectedRowId : ''} hasDriverPhotograph={hasDriverPhotograph} onCompleted={triggerRefresh} />
        </>}
        {role === 'passenger' && (section === 'bookings' || section === 'book') && (
          <PassengerBookingPanel
            selectedBookingId={section === 'bookings' && selectedTable === 'ride_bookings' ? selectedRowId : undefined}
            fallbackBooking={section === 'bookings' ? fallbackPassengerBooking : null}
            hideWhenEmpty={section === 'book'}
            refreshToken={recordsVersion}
            onCompleted={triggerRefresh}
          />
        )}
        {role === 'passenger' && section === 'profile' && <PassengerProfilePanel onCompleted={triggerRefresh} />}
        {role === 'passenger' && section === 'complaints' && <ComplaintEvidenceUploadPanel selectedGrievanceId={selectedTable === 'grievances' ? selectedRowId : ''} onCompleted={triggerRefresh} />}
        {role === 'passenger' && section === 'history' && <PassengerFeedbackPanel selectedBookingId={selectedTable === 'ride_bookings' ? selectedRowId : ''} onCompleted={triggerRefresh} />}
      </div>
    )}
    {effectiveMode === 'live' && !section && role === 'admin' && <>
      <section className='desk-panel'><div className='desk-panel-head'><div><h2>Administration queues</h2><p>Jump to users, verification, fare policy, stands, citizen cases, reports, and audit trails.</p></div></div><div className='desk-action-row'><Link className='desk-link-button' to='/admin/users'>Users & roles</Link><Link className='desk-link-button' to='/admin/verification'>Verification & assignment</Link><Link className='desk-link-button' to='/admin/fares'>Fare policy</Link><Link className='desk-link-button' to='/admin/stands'>Auto stands</Link><Link className='desk-link-button' to='/admin/cases'>Complaints & emergencies</Link><Link className='desk-link-button' to='/admin/reports'>Reports</Link><Link className='desk-link-button' to='/admin/audit-logs'>Audit logs</Link></div></section>
      <section className='desk-panel'><div className='desk-panel-head'><div><h2>Verified registration sources</h2><p>Counts above are fetched under RLS; rows below are also permission-checked.</p></div></div><LiveRecords key={`${role}:verification`} items={getLiveSources(role, 'verification')} refreshToken={recordsVersion} /></section>
    </>}
    {effectiveMode === 'live' && !section && role === 'police' && <section className='desk-panel'><div className='desk-panel-head'><div><h2>Police activity and pending task areas</h2><p>Counts above come from permitted RLS-scoped queries; open a work queue to inspect visible records.</p></div></div><div className='desk-action-row'><Link className='desk-link-button' to='/police/drivers'>Driver documents</Link><Link className='desk-link-button' to='/police/vehicles'>Vehicle documents</Link><Link className='desk-link-button' to='/police/night-permits'>Night permits</Link><Link className='desk-link-button' to='/police/qr-verification'>QR verification</Link><Link className='desk-link-button' to='/police/inspections'>Inspections & grants</Link><Link className='desk-link-button' to='/police/complaints'>Complaints</Link></div></section>}
    {effectiveMode === 'live' && !section && role === 'driver' && <section className='desk-panel'><div className='desk-panel-head'><div><h2>Driver onboarding & service status</h2><p>New drivers must complete profile, vehicle registration, and document uploads before Police review and Admin verification. Unverified drivers cannot go online or accept rides.</p></div></div><div className='desk-action-row'><Link className='desk-link-button' to='/driver/profile'>1. Profile & vehicle</Link><Link className='desk-link-button' to='/driver/documents'>2. Upload documents</Link><Link className='desk-link-button' to='/driver/availability'>3. Availability & GPS</Link><Link className='desk-link-button' to='/driver/ride-requests'>Ride requests</Link><Link className='desk-link-button' to='/driver/rides'>My rides</Link><Link className='desk-link-button' to='/driver/night-permit'>Night permit</Link></div><LiveRecords key={`${role}:overview`} items={sources} refreshToken={recordsVersion} /></section>}
    {effectiveMode === 'live' && !section && role === 'passenger' && <section className='desk-panel'><div className='desk-panel-head'><div><h2>Passenger bookings and support</h2><p>Bookings, complaints, notifications, and payment rows are fetched through the signed-in passenger's RLS view.</p></div></div><div className='desk-action-row'><Link className='desk-link-button' to='/passenger/book'>Book a ride</Link><Link className='desk-link-button' to='/passenger/bookings'>My bookings</Link><Link className='desk-link-button' to='/passenger/history'>Ride history</Link><Link className='desk-link-button' to='/passenger/complaints'>Support</Link><Link className='desk-link-button' to='/passenger/profile'>My profile</Link></div><LiveRecords key={`${role}:overview`} items={sources} refreshToken={recordsVersion} /></section>}
    {effectiveMode === 'demo' && <DemoWorkflow key={`demo:${role}:${section}`} role={role} section={section} />}
    {role === 'passenger' && effectiveMode === 'live' && section === 'book' && <section className='desk-policy-note'><strong>Fare and route safety</strong><p>Trusted routing supplies actual road distance; routes over 10 km are rejected. The backend calculates fare using the actual server-recorded ride-start time. No client estimate is shown.</p></section>}
    {role === 'passenger' && effectiveMode === 'live' && section === 'bookings' && <section className='desk-policy-note'><strong>Confirmation and payment</strong><p>Driver acceptance does not confirm a ride. Passenger confirmation is separate. UPI creation and ride completion remain blocked by approved policy decisions.</p></section>}
  </div>
}


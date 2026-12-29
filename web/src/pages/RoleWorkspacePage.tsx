import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/useAuth'
import { useDriverGpsPublisher } from '../hooks/useDriverGpsPublisher'
import { useRoleRealtime } from '../hooks/useRoleRealtime'
import { DemoWorkflow } from '../components/common/DemoWorkflow'
import { createClientUuid, extractEdgeFunctionError, summarizeActionResponse } from '../components/common/edge-function-utils'
import { FareDesignReference } from '../components/common/FareDesignReference'
import { LiveMetrics, LiveRecords } from '../components/common/LiveData'
import { LiveMapPanel, type MapStand } from '../components/common/LiveMapPanel'
import { QrCameraScanner, QrTokenDisplay } from '../components/common/QrTools'
import { getLiveSources } from '../components/common/role-data'
import { AdminCasesPanel, AdminFarePolicyPanel, AdminReportsPanel, AdminRidesOversightPanel, AdminStandsPanel, AdminUsersPanel } from '../components/workspaces/AdminOpsPanels'
import { ComplaintEvidenceUploadPanel, DriverDocumentsUploadPanel, DriverProfilePhotoSection, DriverProfileVehiclePanel, PassengerFeedbackPanel, PassengerProfilePanel, PrivateDocumentViewerButton, PrivatePhotoPreview } from '../components/workspaces/OnboardingAndStoragePanels'
import { PoliceComplaintsPanel, PoliceEnforcementPanel } from '../components/workspaces/PoliceOpsPanels'
import { supabase } from '../lib/supabase'
import { roleConfig, type RoleKey } from '../types/navigation'
import '../styles/role-dashboard.css'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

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
  driverGpsStatus,
  selectedDoc,
  driverVerified,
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
  driverGpsStatus: { status: string; lastSentAt: string | null; coords: { latitude: number; longitude: number } | null; errorMessage: string | null }
  selectedDoc: { bucket: string; path: string; documentType?: string; status?: string } | null
  driverVerified: boolean | null
}) {
  const [message, setMessage] = useState('')
  const [issuedOtp, setIssuedOtp] = useState<string | null>(null)
  const [issuedQrToken, setIssuedQrToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [bookingRequestKey, setBookingRequestKey] = useState(createClientUuid)
  const field = (name: string) => fields[name] || ''

  const submit = (functionName: string, body: Record<string, unknown>, required: string[], uuidFields: string[] = [], afterSuccess?: () => void) => {
    const missing = required.filter((name) => !field(name).trim())
    if (missing.length) { setMessage('Complete these fields before continuing: ' + missing.join(', ')); return }
    const invalidUuids = uuidFields.filter((name) => field(name).trim() && !UUID_PATTERN.test(field(name).trim()))
    if (invalidUuids.length) { setMessage('Enter a valid UUID for: ' + invalidUuids.join(', ')); return }
    void run(functionName, body, afterSuccess)
  }

  const run = async (functionName: string, body: Record<string, unknown>, afterSuccess?: () => void) => {
    if (!supabase) { setMessage('Supabase configuration is unavailable.'); return }
    setBusy(true)
    setMessage('')
    try {
      const { data, error } = await supabase.functions.invoke(functionName, { body })
      if (error) {
        const detail = await extractEdgeFunctionError(error)
        setMessage('Request did not complete: ' + detail)
        return
      }
      if (typeof data === 'object' && data !== null) {
        const payload = data as Record<string, unknown>
        if (typeof payload.pickupOtp === 'string') setIssuedOtp(payload.pickupOtp)
        if (typeof payload.token === 'string') setIssuedQrToken(payload.token)
      }
      setMessage('Operation completed: ' + summarizeActionResponse(data))
      onCompleted()
      afterSuccess?.()
    } catch (error) {
      setMessage('Request did not complete: ' + await extractEdgeFunctionError(error))
    } finally { setBusy(false) }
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
        <span>Unverified or pending drivers cannot publish live availability. Complete your <Link to='/driver/profile'>driver & vehicle profile</Link> and <Link to='/driver/documents'>document uploads</Link>, then wait for Police review and Admin approval.</span>
      </div>
    )}
    <div className='ps5-gps-bar' role='status'>
      <strong>Live GPS sharing: {driverGpsStatus.status}</strong>
      <span>
        {driverGpsStatus.coords ? `Lat ${driverGpsStatus.coords.latitude.toFixed(5)}, Lon ${driverGpsStatus.coords.longitude.toFixed(5)}` : 'No active GPS fix yet'}
        {driverGpsStatus.lastSentAt ? ` · Last updated ${new Date(driverGpsStatus.lastSentAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}` : ''}
        {driverGpsStatus.errorMessage ? ` · ${driverGpsStatus.errorMessage}` : ''}
      </span>
    </div>
    <p className='desk-help'>Going online publishes live GPS coordinates roughly every 30 seconds (every 10 seconds on active rides) and requires an active verified driver profile with an active vehicle assignment.</p>
    <div className='desk-action-row'>
      {button(driverGpsEnabled ? 'Live GPS sharing active (30s)' : 'Go online with live GPS (30s updates)', () => {
        if (driverVerified === false) { setMessage('Your driver profile must be verified (active) before going online.'); return }
        if (!navigator.geolocation) { setMessage('This browser does not provide geolocation.'); return }
        setDriverGpsEnabled(true)
        navigator.geolocation.getCurrentPosition(
          (position) => void run('driver-vehicle-admin', { action: 'driver_presence', online: true, latitude: position.coords.latitude, longitude: position.coords.longitude }),
          () => { setDriverGpsEnabled(false); setMessage('Location permission was unavailable or denied. Driver availability was not changed.') },
          { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
        )
      }, false, driverVerified === false)}
      {button('Go offline & stop GPS', () => {
        setDriverGpsEnabled(false)
        void run('driver-vehicle-admin', { action: 'driver_presence', online: false })
      }, true)}
    </div>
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
    <div className='ps5-gps-bar' role='status'>
      <strong>Active ride GPS (10s interval): {driverGpsStatus.status}</strong>
      <span>
        {driverGpsStatus.coords ? `Lat ${driverGpsStatus.coords.latitude.toFixed(5)}, Lon ${driverGpsStatus.coords.longitude.toFixed(5)}` : 'Toggle GPS sharing below or on Availability while on a confirmed/in-progress ride'}
        {driverGpsStatus.errorMessage ? ` · ${driverGpsStatus.errorMessage}` : ''}
      </span>
    </div>
    <div className='desk-action-row'>
      {button(driverGpsEnabled ? 'Stop active ride GPS sharing' : 'Share live ride GPS (10s)', () => setDriverGpsEnabled(!driverGpsEnabled), driverGpsEnabled)}
    </div>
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
    {input('validFrom', 'Valid from (ISO timestamp)', '2026-12-30T22:00:00+05:30')}
    {input('validUntil', 'Valid until (ISO timestamp)', '2026-12-31T06:00:00+05:30')}
    {input('purpose', 'Purpose')}
    <div className='desk-action-row'>{button('Request night permit', () => submit('permit-qr', { action: 'request_permit', vehicleId: field('vehicleId').trim(), validFrom: field('validFrom').trim(), validUntil: field('validUntil').trim(), purpose: field('purpose') }, ['vehicleId', 'validFrom', 'validUntil', 'purpose'], ['vehicleId']))}</div>
    <div className='desk-subdivider' />
    {input('permitId', 'Approved permit UUID', 'Click Use ID on an approved permit row')}
    {button('Request opaque QR credential', () => submit('permit-qr', { action: 'issue_qr', permitId: field('permitId').trim() }, ['permitId'], ['permitId']))}
    {issuedQrToken && <QrTokenDisplay token={issuedQrToken} />}
    <p className='desk-help'>QR issuance fails closed unless `PS5_QR_ISSUER_ROLES` is configured on the server. Regeneration automatically revokes your prior credential.</p>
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
  else if (role === 'passenger' && section === 'bookings') panel = <>
    {input('bookingId', 'Booking UUID', 'Click Use ID on a booking row')}
    {input('offerId', 'Accepted offer UUID', 'Click Use ID on a driver offer row')}
    <div className='desk-subdivider' />
    <QrCameraScanner
      label='Verify assigned driver QR before confirmation'
      disabled={busy}
      onTokenDetected={(token) => {
        setField('qrToken', token)
        if (!field('bookingId').trim()) {
          setMessage('Select your booking UUID first, then submit the scanned QR token.')
          return
        }
        void run('permit-qr', { action: 'verify_passenger_qr', bookingId: field('bookingId').trim(), token })
      }}
    />
    {input('qrToken', 'Driver opaque QR token (manual fallback)', 'Scan or paste assigned driver QR token')}
    <div className='desk-action-row'>
      {button('Verify driver QR with backend', () => submit('permit-qr', { action: 'verify_passenger_qr', bookingId: field('bookingId').trim(), token: field('qrToken').trim() }, ['bookingId', 'qrToken'], ['bookingId']), true)}
    </div>
    <div className='desk-subdivider' />
    <div className='desk-action-row'>
      {button('Confirm accepted driver', () => submit('ride-workflow', { action: 'confirm_offer', bookingId: field('bookingId').trim(), offerId: field('offerId').trim() }, ['bookingId', 'offerId'], ['bookingId', 'offerId']))}
      {button('Reject this driver and request next offer', () => submit('ride-workflow', { action: 'reject_offer', bookingId: field('bookingId').trim(), offerId: field('offerId').trim() }, ['bookingId', 'offerId'], ['bookingId', 'offerId']), true)}
      {button('Issue pickup OTP', () => submit('ride-workflow', { action: 'issue_pickup_otp', bookingId: field('bookingId').trim() }, ['bookingId'], ['bookingId']))}
    </div>
    {issuedOtp && <div className='desk-otp-callout' role='status'><strong>Active pickup OTP (share only at pickup)</strong><code>{issuedOtp}</code><span>Expires in 5 minutes · max 5 incorrect driver attempts.</span></div>}
    <div className='desk-subdivider' />
    {input('cancelReason', 'Cancellation reason')}
    <div className='desk-action-row'>
      {button('Cancel booking before driver acceptance', () => submit('ride-workflow', { action: 'cancel', bookingId: field('bookingId').trim(), reason: field('cancelReason') }, ['bookingId', 'cancelReason'], ['bookingId']), true)}
      <button className='desk-button desk-button-secondary' type='button' disabled title='UPI is disabled pending approved fare timing policy'>UPI order unavailable</button>
    </div>
    <p className='desk-help'>UPI creation is blocked by fare timing policy (`upi_fare_timing_policy_pending`). Cash remains pending until ride completion and collection can proceed.</p>
  </>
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
  return <section className='desk-panel'><div className='desk-panel-head'><div><h2>Available actions</h2><p>Trusted backend operations only</p></div><span className='desk-status'>{busy ? 'processing' : 'ready'}</span></div><div className='desk-form-grid'>{panel}</div>{message && <div className={message.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{message}</div>}</section>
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
  const [selectedRowId, setSelectedRowId] = useState<string>('')
  const [selectedTable, setSelectedTable] = useState<string>('')
  const [selectedRow, setSelectedRow] = useState<Record<string, unknown> | null>(null)
  const [loadedRows, setLoadedRows] = useState<Record<string, Record<string, unknown>[]>>({})
  const [pickTarget, setPickTarget] = useState<'pickup' | 'dropoff' | null>(null)
  const [driverGpsEnabled, setDriverGpsEnabled] = useState(false)
  const [assignedDriverLoc, setAssignedDriverLoc] = useState<{ bookingId: string; lat: number; lon: number; observedAt?: string } | null>(null)

  const scopeKey = `${role}:${section}`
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

  const driverGpsStatus = useDriverGpsPublisher({
    enabled: effectiveMode === 'live' && role === 'driver' && driverGpsEnabled && driverVerified !== false,
    activeRide: driverActiveRide,
  })

  const activeBookingForStepper = useMemo(() => {
    if (role !== 'passenger' || section !== 'bookings') return null
    const bookings = loadedRows.ride_bookings ?? []
    if (!bookings.length) return null
    return bookings.find((entry) => entry.id === fields.bookingId) ?? bookings[0]
  }, [role, section, loadedRows, fields.bookingId])

  useEffect(() => {
    if (effectiveMode !== 'live' || role !== 'passenger' || section !== 'bookings' || !supabase) return
    const booking = activeBookingForStepper
    const bookingId = typeof booking?.id === 'string' ? booking.id : ''
    const status = typeof booking?.status === 'string' ? booking.status : ''
    if (!bookingId || (status !== 'confirmed' && status !== 'in_progress')) return
    const client = supabase
    let active = true
    const fetchDriverLocation = async () => {
      try {
        const { data, error } = await client.functions.invoke('ride-workflow', {
          body: { action: 'get_assigned_driver_location', bookingId },
        })
        if (!active || error) return
        const loc = (data as { location?: { latitude?: number; longitude?: number; observedAt?: string } | null } | null)?.location
        if (loc && typeof loc.latitude === 'number' && typeof loc.longitude === 'number') {
          setAssignedDriverLoc({ bookingId, lat: loc.latitude, lon: loc.longitude, observedAt: loc.observedAt })
        }
      } catch {
        // Ignore transient location polling failures.
      }
    }
    void fetchDriverLocation()
    const timer = window.setInterval(() => void fetchDriverLocation(), 10_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [effectiveMode, role, section, activeBookingForStepper])

  const visibleDriverLoc = useMemo(() => {
    if (effectiveMode !== 'live' || role !== 'passenger' || section !== 'bookings' || !activeBookingForStepper) return null
    const status = typeof activeBookingForStepper.status === 'string' ? activeBookingForStepper.status : ''
    if ((status !== 'confirmed' && status !== 'in_progress') || !assignedDriverLoc || assignedDriverLoc.bookingId !== activeBookingForStepper.id) {
      return null
    }
    return { lat: assignedDriverLoc.lat, lon: assignedDriverLoc.lon, observedAt: assignedDriverLoc.observedAt }
  }, [effectiveMode, role, section, activeBookingForStepper, assignedDriverLoc])

  const handleSelectRow = useCallback((table: string, row: Record<string, unknown>) => {
    const id = typeof row.id === 'string' ? row.id : ''
    if (id) setSelectedRowId(id)
    setSelectedTable(table)
    setSelectedRow(row)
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
        subtitle='Shows your live browser GPS position (only while sharing is enabled) and Shivamogga auto stands'
        stands={mapStands}
        pickup={bookingPickupPoint}
        dropoff={bookingDropoffPoint}
        driverLocation={driverGpsStatus.coords ? { lat: driverGpsStatus.coords.latitude, lon: driverGpsStatus.coords.longitude, observedAt: driverGpsStatus.lastSentAt ?? undefined } : null}
      />
    )}
    {effectiveMode === 'live' && section && (
      <div className='desk-stack'>
        <LiveRecords key={`${role}:${section}`} items={sources} refreshToken={recordsVersion} onSelectRow={handleSelectRow} onRowsLoaded={setLoadedRows} selectedId={selectedRowId} />
        <WorkflowActions
          key={`${role}:${section}`}
          role={role}
          section={section}
          fields={fields}
          setField={setField}
          loadedRows={loadedRows}
          pickTarget={pickTarget}
          setPickTarget={setPickTarget}
          driverGpsEnabled={driverGpsEnabled}
          setDriverGpsEnabled={setDriverGpsEnabled}
          driverGpsStatus={driverGpsStatus}
          selectedDoc={selectedDoc}
          driverVerified={driverVerified}
          onCompleted={triggerRefresh}
        />
        {role === 'admin' && section === 'users' && <AdminUsersPanel onCompleted={triggerRefresh} />}
        {role === 'admin' && section === 'fares' && <AdminFarePolicyPanel selectedFareId={selectedTable === 'fare_rules' ? selectedRowId : ''} onCompleted={triggerRefresh} />}
        {role === 'admin' && section === 'stands' && <AdminStandsPanel stands={loadedRows.auto_stands ?? []} selectedStand={selectedTable === 'auto_stands' ? selectedRow : null} onCompleted={triggerRefresh} />}
        {role === 'admin' && section === 'rides' && <AdminRidesOversightPanel />}
        {role === 'admin' && section === 'cases' && <AdminCasesPanel selectedRowId={selectedRowId} selectedTable={selectedTable} onCompleted={triggerRefresh} />}
        {role === 'admin' && section === 'reports' && <AdminReportsPanel />}
        {role === 'police' && section === 'inspections' && <PoliceEnforcementPanel selectedRowId={selectedRowId} selectedTable={selectedTable} onCompleted={triggerRefresh} />}
        {role === 'police' && section === 'complaints' && <PoliceComplaintsPanel selectedRowId={selectedRowId} selectedTable={selectedTable} onCompleted={triggerRefresh} />}
        {role === 'driver' && section === 'profile' && <DriverProfileVehiclePanel onCompleted={triggerRefresh} />}
        {role === 'driver' && section === 'documents' && <>
          <DriverProfilePhotoSection existingPhotoRow={driverPhotoRow} onCompleted={triggerRefresh} />
          <DriverDocumentsUploadPanel selectedVehicleId={selectedTable === 'vehicles' ? selectedRowId : ''} hasDriverPhotograph={hasDriverPhotograph} onCompleted={triggerRefresh} />
        </>}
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
    {effectiveMode === 'demo' && <DemoWorkflow key={`${role}:${section}`} role={role} section={section} />}
    {role === 'passenger' && effectiveMode === 'live' && section === 'book' && <section className='desk-policy-note'><strong>Fare and route safety</strong><p>Trusted routing supplies actual road distance; routes over 10 km are rejected. The backend calculates fare using the actual server-recorded ride-start time. No client estimate is shown.</p></section>}
    {role === 'passenger' && effectiveMode === 'live' && section === 'bookings' && <section className='desk-policy-note'><strong>Confirmation and payment</strong><p>Driver acceptance does not confirm a ride. Passenger confirmation is separate. UPI creation and ride completion remain blocked by approved policy decisions.</p></section>}
  </div>
}


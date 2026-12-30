import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import QRCode from 'qrcode'

export function QrTokenDisplay({ token, subtitle = 'Opaque credential · contains no personal details' }: { token: string; subtitle?: string }) {
  const [dataUrl, setDataUrl] = useState<string>('')
  const [error, setError] = useState<string>('')

  useEffect(() => {
    let active = true
    void QRCode.toDataURL(token, { width: 220, margin: 2, errorCorrectionLevel: 'M' })
      .then((url) => { if (active) { setDataUrl(url); setError('') } })
      .catch(() => { if (active) setError('Could not render QR image for this token.') })
    return () => { active = false }
  }, [token])

  return (
    <div className='ps5-qr-card' role='status'>
      <div>
        <strong>Issued Night Permit QR Credential</strong>
        <p>{subtitle}</p>
        <code className='ps5-qr-token'>{token}</code>
      </div>
      {error ? <p className='desk-inline-error'>{error}</p> : dataUrl && <img className='ps5-qr-image' src={dataUrl} alt='Opaque PS-5 night permit QR code' />}
    </div>
  )
}

export function QrCameraScanner({
  onTokenDetected,
  label = 'Camera QR Scanner',
  disabled = false,
}: {
  onTokenDetected: (token: string) => void
  label?: string
  disabled?: boolean
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<number | null>(null)
  const [scanning, setScanning] = useState(false)
  const [status, setStatus] = useState('')

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null
    }
    setScanning(false)
  }, [])

  useEffect(() => () => stopCamera(), [stopCamera])

  const startCamera = async () => {
    if (disabled) return
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setStatus('Camera scanning is unavailable in this browser context. Use the manual opaque token field below.')
      return
    }
    setStatus('Requesting camera permission…')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      })
      streamRef.current = stream
      setScanning(true)
      setStatus('Camera active. Point at the driver QR credential.')
      const video = videoRef.current
      if (video) {
        video.srcObject = stream
        await video.play()
      }
      timerRef.current = window.setInterval(() => {
        const v = videoRef.current
        const canvas = canvasRef.current
        if (!v || !canvas || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return
        canvas.width = v.videoWidth
        canvas.height = v.videoHeight
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
        const decoded = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'dontInvert' })
        if (decoded?.data && decoded.data.trim()) {
          const token = decoded.data.trim()
          stopCamera()
          setStatus('QR captured from camera. Submitting to backend verification…')
          onTokenDetected(token)
        }
      }, 260)
    } catch {
      stopCamera()
      setStatus('Camera permission was denied or no camera device was found. Use the manual opaque token fallback.')
    }
  }

  return (
    <div className='ps5-qr-scanner'>
      <div className='desk-action-row'>
        <strong>{label}</strong>
        {!scanning ? (
          <button type='button' className='desk-button desk-button-secondary' disabled={disabled} onClick={() => void startCamera()}>
            Start camera QR scan
          </button>
        ) : (
          <button type='button' className='desk-button desk-button-secondary' onClick={stopCamera}>
            Stop camera
          </button>
        )}
      </div>
      {status && <p className='desk-help'>{status}</p>}
      <video ref={videoRef} className={scanning ? 'ps5-qr-video' : 'ps5-qr-video-hidden'} playsInline muted />
      <canvas ref={canvasRef} className='ps5-qr-canvas-hidden' />
    </div>
  )
}

export interface QrChecklistDocument {
  documentType?: string
  status?: string
  expiresOn?: string | null
}

export interface QrVerificationPayload {
  result?: string
  qrValid?: boolean
  overallStatus?: 'verified' | 'partially_verified' | 'not_verified' | string
  nightPermitStatus?: 'APPROVED' | 'NOT_APPROVED' | 'PENDING' | 'EXPIRED' | 'REVOKED' | string
  nightPermitReason?: string
  statusReason?: string
  checkedAt?: string
  timezone?: string
  nightWindow?: boolean
  permitId?: string | null
  permitStatus?: string | null
  validFrom?: string | null
  validUntil?: string | null
  permitPurpose?: string | null
  permitDecisionAt?: string | null
  driverStatus?: string | null
  registrationNumber?: string | null
  vehicleType?: string | null
  makeModel?: string | null
  vehicleStatus?: string | null
  driver?: {
    displayName?: string | null
    verificationStatus?: string | null
    accountStatus?: string | null
    accountActive?: boolean | null
    verified?: boolean | null
  } | null
  vehicle?: {
    registrationNumber?: string | null
    vehicleType?: string | null
    makeModel?: string | null
    verificationStatus?: string | null
    assigned?: boolean | null
    verified?: boolean | null
    documentValidity?: string | null
    documentSummary?: {
      driverApproved?: number
      driverPending?: number
      driverExpired?: number
      driverRejected?: number
      vehicleApproved?: number
      vehiclePending?: number
      vehicleExpired?: number
      vehicleRejected?: number
    } | null
  } | null
  nightPermit?: {
    status?: string | null
    rawStatus?: string | null
    referenceNumber?: string | null
    validFrom?: string | null
    validUntil?: string | null
    reason?: string | null
  } | null
  documentChecklist?: {
    driverDocuments?: QrChecklistDocument[]
    vehicleDocuments?: QrChecklistDocument[]
  } | null
}

function formatIstDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  let normalized = value.trim()
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(normalized)) {
    normalized = normalized.replace(' ', 'T')
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(normalized)) {
    normalized = `${normalized}+05:30`
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    normalized = `${normalized}T00:00:00+05:30`
  } else if (/[+-]\d{2}$/.test(normalized)) {
    normalized = `${normalized}:00`
  } else if (/[+-]\d{4}$/.test(normalized)) {
    normalized = `${normalized.slice(0, -2)}:${normalized.slice(-2)}`
  }
  const parsed = new Date(normalized)
  if (!Number.isFinite(parsed.getTime())) return 'Invalid timestamp'
  return parsed.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }) + ' IST'
}

function overallBadgeInfo(status: string | undefined): { label: string; toneClass: string } {
  if (status === 'verified') return { label: 'Verified', toneClass: 'ps5-badge-verified' }
  if (status === 'partially_verified') return { label: 'Partially verified', toneClass: 'ps5-badge-partial' }
  return { label: 'Not verified', toneClass: 'ps5-badge-danger' }
}

function permitBadgeInfo(status: string | undefined): { label: string; toneClass: string } {
  switch (status) {
    case 'APPROVED':
      return { label: 'APPROVED', toneClass: 'ps5-badge-verified' }
    case 'PENDING':
      return { label: 'PENDING', toneClass: 'ps5-badge-warning' }
    case 'EXPIRED':
      return { label: 'EXPIRED', toneClass: 'ps5-badge-warning' }
    case 'REVOKED':
      return { label: 'REVOKED', toneClass: 'ps5-badge-danger' }
    default:
      return { label: 'NOT APPROVED', toneClass: 'ps5-badge-danger' }
  }
}

function formatDocValidity(validity: string | null | undefined): string {
  switch (validity) {
    case 'valid':
      return 'All checked documents valid'
    case 'pending':
      return 'Pending document review'
    case 'expired_or_rejected':
      return 'Expired or rejected document found'
    case 'missing':
      return 'Documents missing or incomplete'
    default:
      return 'Not available'
  }
}

export function QrVerificationPopup({
  details,
  roleView,
  onClose,
}: {
  details: QrVerificationPayload | null
  roleView: 'passenger' | 'police'
  onClose: () => void
}) {
  useEffect(() => {
    if (!details) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [details, onClose])

  if (!details) return null

  const overall = overallBadgeInfo(details.overallStatus)
  const nightPermitStatus = details.nightPermit?.status ?? details.nightPermitStatus ?? 'NOT_APPROVED'
  const permitBadge = permitBadgeInfo(nightPermitStatus)
  const driverName = details.driver?.displayName || (details.driverStatus ? 'PS-5 Registered Driver' : 'Unavailable')
  const driverVerStatus = details.driver?.verificationStatus ?? details.driverStatus ?? '—'
  const accountActiveLabel = details.driver?.accountActive === true
    ? 'Active'
    : details.driver?.accountActive === false
      ? `Inactive (${details.driver?.accountStatus ?? 'inactive'})`
      : '—'
  const regNo = details.vehicle?.registrationNumber ?? details.registrationNumber ?? '—'
  const vehType = details.vehicle?.vehicleType ?? details.vehicleType ?? '—'
  const makeModel = details.vehicle?.makeModel ?? details.makeModel
  const vehVerStatus = details.vehicle?.verificationStatus ?? details.vehicleStatus ?? '—'
  const validFrom = details.nightPermit?.validFrom ?? details.validFrom
  const validUntil = details.nightPermit?.validUntil ?? details.validUntil
  const permitRef = details.nightPermit?.referenceNumber ?? (details.permitId ? `NP-${details.permitId.slice(0, 8).toUpperCase()}` : null)
  const docSummary = details.vehicle?.documentSummary

  return (
    <div className='ps5-qr-modal-backdrop' role='presentation' onClick={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section className='ps5-qr-modal' role='dialog' aria-modal='true' aria-labelledby='qr-popup-title'>
        <div className='ps5-qr-modal-head'>
          <div>
            <p className='desk-eyebrow'>{roleView === 'police' ? 'Traffic Police Inspection Check' : 'Passenger Ride Safety Check'}</p>
            <h2 id='qr-popup-title'>Driver &amp; Vehicle QR Verification</h2>
          </div>
          <button type='button' className='desk-refresh' onClick={onClose} aria-label='Close verification popup'>Close</button>
        </div>

        <div className={`ps5-qr-overall-banner ${overall.toneClass}`} role='status'>
          <div>
            <span>Overall verification</span>
            <strong>{overall.label}</strong>
          </div>
          <span className={`ps5-status-pill ${overall.toneClass}`}>{overall.label}</span>
        </div>
        {details.statusReason && <p className='ps5-qr-reason'>{details.statusReason}</p>}

        <div className='ps5-qr-sections-grid'>
          <article className='ps5-qr-detail-card'>
            <div className='ps5-qr-card-title'>
              <h3>Driver information</h3>
              <span className={`ps5-status-pill ${details.driver?.verified ? 'ps5-badge-verified' : 'ps5-badge-danger'}`}>
                {details.driver?.verified ? 'Verified' : 'Unverified'}
              </span>
            </div>
            <dl className='ps5-driver-facts'>
              <div><dt>Driver name</dt><dd>{driverName}</dd></div>
              <div><dt>Verification status</dt><dd>{String(driverVerStatus)}</dd></div>
              <div><dt>Account status</dt><dd>{accountActiveLabel}</dd></div>
              <div><dt>QR credential</dt><dd>{details.qrValid ? 'Active credential' : String(details.result ?? 'Invalid')}</dd></div>
            </dl>
          </article>

          <article className='ps5-qr-detail-card'>
            <div className='ps5-qr-card-title'>
              <h3>Vehicle information</h3>
              <span className={`ps5-status-pill ${details.vehicle?.verified ? 'ps5-badge-verified' : 'ps5-badge-danger'}`}>
                {details.vehicle?.verified ? 'Verified' : 'Unverified'}
              </span>
            </div>
            <dl className='ps5-driver-facts'>
              <div><dt>Registration no.</dt><dd>{regNo}</dd></div>
              <div><dt>Vehicle type</dt><dd>{String(vehType).replaceAll('_', ' ')}{makeModel ? ` · ${makeModel}` : ''}</dd></div>
              <div><dt>Vehicle status</dt><dd>{String(vehVerStatus)}</dd></div>
              <div><dt>Document validity</dt><dd>{formatDocValidity(details.vehicle?.documentValidity)}</dd></div>
            </dl>
            {docSummary && (
              <p className='desk-help'>
                Docs summary: {docSummary.driverApproved ?? 0} approved driver / {docSummary.vehicleApproved ?? 0} approved vehicle
                {(docSummary.driverExpired ?? 0) + (docSummary.vehicleExpired ?? 0) > 0
                  ? ` · ${(docSummary.driverExpired ?? 0) + (docSummary.vehicleExpired ?? 0)} expired`
                  : ''}
              </p>
            )}
          </article>
        </div>

        <article className='ps5-qr-detail-card ps5-qr-permit-card'>
          <div className='ps5-qr-card-title'>
            <h3>Night Permit Approval Status</h3>
            <span className={`ps5-status-pill ${permitBadge.toneClass}`}>{permitBadge.label}</span>
          </div>
          <dl className='ps5-driver-facts'>
            <div><dt>Night permit status</dt><dd><strong>{permitBadge.label}</strong></dd></div>
            <div><dt>Permit reference</dt><dd>{permitRef || 'Not assigned'}</dd></div>
            <div><dt>Valid from (IST)</dt><dd>{formatIstDateTime(validFrom)}</dd></div>
            <div><dt>Valid until (IST)</dt><dd>{formatIstDateTime(validUntil)}</dd></div>
          </dl>
          {(details.nightPermit?.reason ?? details.nightPermitReason) && (
            <p className='desk-help'>{details.nightPermit?.reason ?? details.nightPermitReason}</p>
          )}
          {roleView === 'police' && details.permitPurpose && (
            <p className='desk-help'><strong>Permit purpose:</strong> {details.permitPurpose}</p>
          )}
        </article>

        {roleView === 'police' && details.documentChecklist && (
          <article className='ps5-qr-detail-card'>
            <div className='ps5-qr-card-title'>
              <h3>Authorised police document checklist</h3>
              <span className='desk-status'>Asia/Kolkata</span>
            </div>
            <div className='ps5-qr-checklist-cols'>
              <div>
                <strong>Driver documents</strong>
                <ul>
                  {(details.documentChecklist.driverDocuments ?? []).length === 0
                    ? <li>No uploaded driver documents found</li>
                    : (details.documentChecklist.driverDocuments ?? []).map((doc, idx) => (
                      <li key={`drv-${idx}`}>{String(doc.documentType ?? 'doc')}: <strong>{String(doc.status ?? '—')}</strong>{doc.expiresOn ? ` (exp ${doc.expiresOn})` : ''}</li>
                    ))}
                </ul>
              </div>
              <div>
                <strong>Vehicle documents</strong>
                <ul>
                  {(details.documentChecklist.vehicleDocuments ?? []).length === 0
                    ? <li>No uploaded vehicle documents found</li>
                    : (details.documentChecklist.vehicleDocuments ?? []).map((doc, idx) => (
                      <li key={`veh-${idx}`}>{String(doc.documentType ?? 'doc')}: <strong>{String(doc.status ?? '—')}</strong>{doc.expiresOn ? ` (exp ${doc.expiresOn})` : ''}</li>
                    ))}
                </ul>
              </div>
            </div>
          </article>
        )}

        <div className='ps5-qr-modal-foot'>
          <span>Checked live from Supabase · {formatIstDateTime(details.checkedAt)}</span>
          <button type='button' className='desk-button' onClick={onClose}>Done</button>
        </div>
      </section>
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../../auth/useAuth'
import { supabase } from '../../lib/supabase'
import { invokeAuthenticatedEdgeFunction, summarizeActionResponse } from '../common/edge-function-utils'
import {
  buildPrivateStoragePath,
  downloadPrivateObjectUrl,
  openPrivateStorageDocument,
  removePrivateStorageObject,
  uploadPrivateStorageObject,
  validateDriverPhotoFile,
  validatePrivateUploadFile,
  verifyImageDecodable,
} from '../common/storage-utils'

export function PrivatePhotoPreview({
  bucket,
  path,
  status,
  alt = 'Driver profile photograph',
}: {
  bucket: string
  path: string
  status?: string
  alt?: string
}) {
  const [state, setState] = useState<{ key: string; url: string; error: string }>({ key: '', url: '', error: '' })
  const requestKey = bucket && path ? `${bucket}:${path}` : ''

  useEffect(() => {
    if (!requestKey) return
    let active = true
    let createdUrl = ''
    void downloadPrivateObjectUrl(bucket, path)
      .then((url) => {
        createdUrl = url
        if (active) setState({ key: requestKey, url, error: '' })
        else URL.revokeObjectURL(url)
      })
      .catch((err) => {
        if (active) setState({ key: requestKey, url: '', error: err instanceof Error ? err.message : 'Unable to load private photograph.' })
      })
    return () => {
      active = false
      if (createdUrl) URL.revokeObjectURL(createdUrl)
    }
  }, [bucket, path, requestKey])

  if (!requestKey) return null
  const isCurrent = state.key === requestKey
  return (
    <div className='ps5-photo-preview-box'>
      {!isCurrent ? (
        <p className='desk-muted'>Loading private photograph…</p>
      ) : state.error ? (
        <div className='desk-inline-error'><strong>Photograph preview unavailable</strong><span>{state.error}</span></div>
      ) : (
        <img className='ps5-photo-preview-img' src={state.url} alt={alt} />
      )}
      {status && <span className='desk-status'>Photo: {status}</span>}
    </div>
  )
}

export function PrivateDocumentViewerButton({ bucket, path, label = 'Open private file' }: { bucket: string; path: string; label?: string }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (!bucket || !path) return null
  return (
    <div className='desk-action-row'>
      <button type='button' className='desk-button desk-button-secondary' disabled={busy} onClick={() => {
        setBusy(true); setError('')
        void openPrivateStorageDocument(bucket, path)
          .catch((err) => setError(err instanceof Error ? err.message : 'Unable to open private file.'))
          .finally(() => setBusy(false))
      }}>{busy ? 'Opening…' : label}</button>
      {error && <span className='desk-inline-error'>{error}</span>}
    </div>
  )
}

export function DriverProfileVehiclePanel({ onCompleted }: { onCompleted: () => void }) {
  const [licenseNumber, setLicenseNumber] = useState('')
  const [licenseState, setLicenseState] = useState('Karnataka')
  const [regNumber, setRegNumber] = useState('')
  const [makeModel, setMakeModel] = useState('Bajaj RE Auto')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const run = async (body: Record<string, unknown>) => {
    if (!supabase) { setMsg('Supabase configuration is unavailable.'); return }
    setBusy(true); setMsg('')
    try {
      const result = await invokeAuthenticatedEdgeFunction(supabase, 'driver-vehicle-admin', body)
      if (result.error) { setMsg('Request did not complete: ' + (result.errorMessage || 'Operation failed.')); return }
      setMsg('Operation completed: ' + summarizeActionResponse(result.data))
      onCompleted()
    } catch (error) {
      setMsg('Request did not complete: ' + (error instanceof Error ? error.message : 'Operation failed.'))
    } finally { setBusy(false) }
  }

  return (
    <section className='desk-panel'>
      <div className='desk-panel-head'><div><h2>Driver onboarding & vehicle registration</h2><p>Submissions enter `pending` status for police review and admin verification</p></div><span className='desk-status'>{busy ? 'processing' : 'ready'}</span></div>
      <div className='desk-form-grid'>
        <label className='desk-field'>Driving license number<input value={licenseNumber} onChange={(e) => setLicenseNumber(e.target.value)} placeholder='e.g. KA14 20200012345' /></label>
        <label className='desk-field'>License state<input value={licenseState} onChange={(e) => setLicenseState(e.target.value)} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => {
            if (!licenseNumber.trim()) { setMsg('Enter your driving license number.'); return }
            void run({ action: 'driver_register_profile', licenseNumber: licenseNumber.trim(), licenseState: licenseState.trim() })
          }}>Save pending driver registration</button>
        </div>
        <div className='desk-subdivider' />
        <label className='desk-field'>Vehicle registration number<input value={regNumber} onChange={(e) => setRegNumber(e.target.value)} placeholder='e.g. KA14AB1234' /></label>
        <label className='desk-field'>Make & model<input value={makeModel} onChange={(e) => setMakeModel(e.target.value)} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => {
            if (!regNumber.trim()) { setMsg('Enter a vehicle registration number.'); return }
            void run({ action: 'driver_register_vehicle', registrationNumber: regNumber.trim(), makeModel: makeModel.trim() })
          }}>Register vehicle for review</button>
        </div>
      </div>
      {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
    </section>
  )
}

export function DriverProfilePhotoSection({
  existingPhotoRow,
  onCompleted,
}: {
  existingPhotoRow?: Record<string, unknown> | null
  onCompleted: () => void
}) {
  const { user } = useAuth()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [stagedFile, setStagedFile] = useState<File | null>(null)
  const [stagedPreviewUrl, setStagedPreviewUrl] = useState<string>('')
  const [progress, setProgress] = useState<number>(0)
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [statusMsg, setStatusMsg] = useState('')

  useEffect(() => {
    return () => {
      if (stagedPreviewUrl) URL.revokeObjectURL(stagedPreviewUrl)
    }
  }, [stagedPreviewUrl])

  const existingStatus = typeof existingPhotoRow?.status === 'string' ? existingPhotoRow.status : ''
  const existingBucket = typeof existingPhotoRow?.storage_bucket === 'string' ? existingPhotoRow.storage_bucket : ''
  const existingPath = typeof existingPhotoRow?.storage_path === 'string' ? existingPhotoRow.storage_path : ''
  const hasUploadedPhoto = Boolean(existingPath && existingStatus !== 'rejected')

  const clearStaged = () => {
    if (stagedPreviewUrl) URL.revokeObjectURL(stagedPreviewUrl)
    setStagedPreviewUrl('')
    setStagedFile(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleFileSelected = async (file: File | null) => {
    setErrorMsg('')
    setStatusMsg('')
    if (!file) { clearStaged(); return }
    const formatError = validateDriverPhotoFile(file)
    if (formatError) {
      clearStaged()
      setErrorMsg(formatError)
      return
    }
    try {
      await verifyImageDecodable(file)
    } catch (err) {
      clearStaged()
      setErrorMsg(err instanceof Error ? err.message : 'Selected file is not a valid image.')
      return
    }
    if (stagedPreviewUrl) URL.revokeObjectURL(stagedPreviewUrl)
    setStagedPreviewUrl(URL.createObjectURL(file))
    setStagedFile(file)
  }

  const handleUploadPhoto = async () => {
    if (!supabase || !user) { setErrorMsg('Authenticated Supabase session required.'); return }
    if (!stagedFile) { setErrorMsg('Please select a JPG, PNG, or WEBP photograph first.'); return }
    setBusy(true)
    setErrorMsg('')
    setStatusMsg('')
    setProgress(20)
    try {
      const storagePath = buildPrivateStoragePath(user.id, 'photograph', stagedFile.name)
      setProgress(45)
      const metaResult = await invokeAuthenticatedEdgeFunction(supabase, 'driver-vehicle-admin', {
        action: 'driver_record_document',
        targetKind: 'driver',
        storagePath,
        documentType: 'photograph',
      })
      if (metaResult.error) {
        setErrorMsg('Photograph metadata could not be saved: ' + (metaResult.errorMessage || 'Request failed.'))
        setProgress(0)
        return
      }
      setProgress(80)
      await uploadPrivateStorageObject('driver-documents', storagePath, stagedFile)
      if (existingPath && existingPath !== storagePath && existingStatus !== 'approved') {
        await removePrivateStorageObject('driver-documents', existingPath).catch(() => undefined)
      }
      setProgress(100)
      clearStaged()
      setStatusMsg('Driver photograph uploaded to private Storage (pending verification).')
      onCompleted()
    } catch (error) {
      setProgress(0)
      setErrorMsg('Photograph upload failed: ' + (error instanceof Error ? error.message : 'Storage error'))
    } finally {
      setBusy(false)
    }
  }

  const handleRemovePhoto = async () => {
    if (stagedFile) {
      clearStaged()
      setErrorMsg('')
      setStatusMsg('Selected photograph preview removed.')
      return
    }
    if (!supabase || !existingPath || existingStatus === 'approved') return
    setBusy(true)
    setErrorMsg('')
    setStatusMsg('')
    try {
      const result = await invokeAuthenticatedEdgeFunction(supabase, 'driver-vehicle-admin', {
        action: 'driver_remove_pending_photograph',
      })
      if (result.error) {
        setErrorMsg('Could not remove photograph: ' + (result.errorMessage || 'Request failed.'))
        return
      }
      const removedPath = typeof (result.data as { result?: unknown } | null)?.result === 'string'
        ? (result.data as { result: string }).result
        : existingPath
      await removePrivateStorageObject('driver-documents', removedPath).catch(() => undefined)
      setProgress(0)
      setStatusMsg('Pending driver photograph removed. Upload a new photograph before submitting for verification.')
      onCompleted()
    } catch (error) {
      setErrorMsg('Could not remove photograph: ' + (error instanceof Error ? error.message : 'Request failed.'))
    } finally {
      setBusy(false)
    }
  }

  const badgeText = stagedFile
    ? 'Preview ready · not uploaded'
    : existingStatus
      ? `Uploaded · ${existingStatus}`
      : 'Missing · Required'

  return (
    <section className='desk-panel ps5-photo-section' aria-labelledby='driver-photo-heading'>
      <div className='desk-panel-head'>
        <div>
          <h2 id='driver-photo-heading'>Driver Profile Photograph <span className='ps5-required-badge'>Required</span></h2>
          <p>Accepted formats: JPG / JPEG, PNG, WEBP up to 5 MB. Stored in private Storage for verification only.</p>
        </div>
        <span className={hasUploadedPhoto ? 'desk-status' : 'ps5-missing-badge'}>{badgeText}</span>
      </div>

      <div className='ps5-photo-layout'>
        <div className='ps5-photo-preview-frame'>
          {stagedPreviewUrl ? (
            <img className='ps5-photo-preview-img' src={stagedPreviewUrl} alt='Selected driver photograph preview' />
          ) : existingBucket && existingPath ? (
            <PrivatePhotoPreview bucket={existingBucket} path={existingPath} status={existingStatus} alt='Uploaded driver profile photograph' />
          ) : (
            <div className='ps5-photo-placeholder'>
              <strong>No photograph uploaded</strong>
              <span>Upload a clear front-facing driver photograph before verification submission.</span>
            </div>
          )}
        </div>

        <div className='ps5-photo-controls'>
          <label className='desk-field'>
            {hasUploadedPhoto || stagedFile ? 'Choose replacement photograph (JPG, PNG, WEBP ≤ 5 MB)' : 'Choose driver photograph (JPG, PNG, WEBP ≤ 5 MB)'}
            <input
              ref={fileInputRef}
              type='file'
              accept='.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp'
              disabled={busy}
              onChange={(event) => void handleFileSelected(event.target.files?.[0] ?? null)}
            />
          </label>

          {busy && (
            <div className='ps5-progress-wrap' role='progressbar' aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
              <div className='ps5-progress-bar' style={{ width: `${progress}%` }} />
              <span>Uploading photograph… {progress}%</span>
            </div>
          )}

          <div className='desk-action-row'>
            <button
              type='button'
              className='desk-button'
              disabled={busy || !stagedFile}
              onClick={() => void handleUploadPhoto()}
            >
              {busy ? 'Uploading…' : hasUploadedPhoto ? 'Replace photograph' : 'Upload photograph'}
            </button>
            {hasUploadedPhoto && !stagedFile && (
              <button
                type='button'
                className='desk-button desk-button-secondary'
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
              >
                Replace photograph
              </button>
            )}
            {(stagedFile || (existingPath && existingStatus !== 'approved')) && (
              <button
                type='button'
                className='desk-button desk-button-secondary'
                disabled={busy}
                onClick={() => void handleRemovePhoto()}
              >
                Remove photograph
              </button>
            )}
          </div>

          {!hasUploadedPhoto && (
            <p className='desk-help'>Please upload your driver photograph before submitting for verification.</p>
          )}
        </div>
      </div>

      {errorMsg && <div className='desk-inline-error' role='alert'>{errorMsg}</div>}
      {statusMsg && <div className='desk-response' role='status'>{statusMsg}</div>}
    </section>
  )
}

export function DriverDocumentsUploadPanel({
  selectedVehicleId = '',
  hasDriverPhotograph = false,
  onCompleted,
}: {
  selectedVehicleId?: string
  hasDriverPhotograph?: boolean
  onCompleted: () => void
}) {
  const { user } = useAuth()
  const [targetKind, setTargetKind] = useState<'driver' | 'vehicle'>('driver')
  const [vehicleIdInput, setVehicleIdInput] = useState<string | null>(null)
  const [documentType, setDocumentType] = useState('license')
  const [last4, setLast4] = useState('')
  const [expiresOn, setExpiresOn] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const vehicleId = vehicleIdInput ?? selectedVehicleId

  const handleUpload = async () => {
    if (!supabase || !user) { setMsg('Authenticated Supabase session required.'); return }
    if (!file) { setMsg('Choose a PDF, JPEG, PNG, or WebP document file.'); return }
    const fileError = validatePrivateUploadFile(file)
    if (fileError) { setMsg(fileError); return }
    if (targetKind === 'vehicle' && !vehicleId.trim()) { setMsg('Provide your vehicle UUID.'); return }
    if (last4.trim() && !/^[0-9A-Za-z]{4}$/.test(last4.trim())) { setMsg('Last 4 characters must be 4 alphanumeric characters.'); return }

    setBusy(true); setMsg('')
    try {
      const storagePath = buildPrivateStoragePath(user.id, targetKind === 'vehicle' ? vehicleId.trim() : 'driver', file.name)
      // M2 Storage RLS requires the pending metadata row to exist before the Storage object upload.
      const metaResult = await invokeAuthenticatedEdgeFunction(supabase, 'driver-vehicle-admin', {
        action: 'driver_record_document',
        targetKind,
        ...(targetKind === 'vehicle' ? { vehicleId: vehicleId.trim() } : {}),
        storagePath,
        documentType,
        ...(last4.trim() ? { last4: last4.trim() } : {}),
        ...(expiresOn.trim() ? { expiresOn: expiresOn.trim() } : {}),
      })
      if (metaResult.error) { setMsg('Metadata step failed: ' + (metaResult.errorMessage || 'Request failed.')); return }
      await uploadPrivateStorageObject(targetKind === 'vehicle' ? 'vehicle-documents' : 'driver-documents', storagePath, file)
      setMsg('Operation completed: Private document uploaded and queued for police review.')
      setFile(null)
      onCompleted()
    } catch (error) {
      setMsg('Upload failed: ' + (error instanceof Error ? error.message : 'Storage error'))
    } finally { setBusy(false) }
  }

  const handleSubmitForVerification = async () => {
    if (!hasDriverPhotograph) {
      setMsg('Please upload your driver photograph before submitting for verification.')
      return
    }
    if (!supabase) { setMsg('Supabase configuration is unavailable.'); return }
    setBusy(true); setMsg('')
    try {
      const result = await invokeAuthenticatedEdgeFunction(supabase, 'driver-vehicle-admin', {
        action: 'driver_submit_verification',
      })
      if (result.error) { setMsg('Submission blocked: ' + (result.errorMessage || 'Request failed.')); return }
      setMsg('Operation completed: ' + summarizeActionResponse(result.data))
      onCompleted()
    } catch (error) {
      setMsg('Submission failed: ' + (error instanceof Error ? error.message : 'Request failed.'))
    } finally { setBusy(false) }
  }

  return (
    <section className='desk-panel'>
      <div className='desk-panel-head'><div><h2>Driver & vehicle document upload</h2><p>Files stay in private Storage buckets and are never exposed via public URLs</p></div><span className='desk-status'>{busy ? 'uploading' : 'ready'}</span></div>
      <div className='desk-form-grid'>
        <label className='desk-field'>Category
          <select value={targetKind} onChange={(e) => {
            const next = e.target.value as 'driver' | 'vehicle'
            setTargetKind(next)
            setDocumentType(next === 'driver' ? 'license' : 'registration')
          }}>
            <option value='driver'>Driver document</option>
            <option value='vehicle'>Vehicle document</option>
          </select>
        </label>
        {targetKind === 'vehicle' && <label className='desk-field'>Vehicle UUID<input value={vehicleId} onChange={(e) => setVehicleIdInput(e.target.value)} placeholder='Click Use ID on your vehicle above' /></label>}
        <label className='desk-field'>Document type
          <select value={documentType} onChange={(e) => setDocumentType(e.target.value)}>
            {(targetKind === 'driver' ? ['license', 'identity', 'address', 'other'] : ['registration', 'insurance', 'permit', 'fitness', 'pollution', 'other']).map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className='desk-field'>Document last 4 digits (optional)<input value={last4} onChange={(e) => setLast4(e.target.value)} maxLength={4} /></label>
        <label className='desk-field'>Expiry date (optional)<input type='date' value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} /></label>
        <label className='desk-field'>Document file (PDF/Image ≤5 MB)<input type='file' accept='.pdf,image/jpeg,image/png,image/webp' onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => void handleUpload()}>Upload private document</button>
          <button type='button' className='desk-button desk-button-secondary' disabled={busy} onClick={() => void handleSubmitForVerification()}>Submit documents for verification</button>
        </div>
        {!hasDriverPhotograph && (
          <p className='desk-help'>Driver Profile Photograph is required before final verification submission.</p>
        )}
      </div>
      {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
    </section>
  )
}

export function ComplaintEvidenceUploadPanel({ selectedGrievanceId, onCompleted }: { selectedGrievanceId: string; onCompleted: () => void }) {
  const { user } = useAuth()
  const [grievanceId, setGrievanceId] = useState(selectedGrievanceId)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const effectiveGrievanceId = grievanceId || selectedGrievanceId

  const handleUpload = async () => {
    if (!supabase || !user) { setMsg('Authenticated Supabase session required.'); return }
    if (!effectiveGrievanceId.trim()) { setMsg('Select or enter a grievance UUID.'); return }
    if (!file) { setMsg('Choose an evidence file (PDF/JPEG/PNG/WebP ≤5 MB).'); return }
    const fileError = validatePrivateUploadFile(file)
    if (fileError) { setMsg(fileError); return }
    setBusy(true); setMsg('')
    try {
      const storagePath = buildPrivateStoragePath(user.id, effectiveGrievanceId.trim(), file.name)
      const metaResult = await invokeAuthenticatedEdgeFunction(supabase, 'citizen-services', {
        action: 'record_grievance_evidence',
        grievanceId: effectiveGrievanceId.trim(),
        storagePath,
        mediaType: file.type,
        byteSize: file.size,
      })
      if (metaResult.error) { setMsg('Evidence metadata failed: ' + (metaResult.errorMessage || 'Request failed.')); return }
      await uploadPrivateStorageObject('complaint-evidence', storagePath, file)
      setMsg('Operation completed: Private complaint evidence uploaded.')
      setFile(null)
      onCompleted()
    } catch (error) {
      setMsg('Upload failed: ' + (error instanceof Error ? error.message : 'Storage error'))
    } finally { setBusy(false) }
  }

  return (
    <section className='desk-panel'>
      <div className='desk-panel-head'><div><h2>Attach private complaint evidence</h2><p>Stored in private `complaint-evidence` bucket for submitter & assigned staff only</p></div><span className='desk-status'>{busy ? 'uploading' : 'ready'}</span></div>
      <div className='desk-form-grid'>
        <label className='desk-field'>Complaint UUID<input value={effectiveGrievanceId} onChange={(e) => setGrievanceId(e.target.value)} placeholder='Click Use ID on a complaint above' /></label>
        <label className='desk-field'>Evidence file (PDF/Image ≤5 MB)<input type='file' accept='.pdf,image/jpeg,image/png,image/webp' onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => void handleUpload()}>Upload private evidence</button>
        </div>
      </div>
      {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
    </section>
  )
}

export function PassengerFeedbackPanel({ selectedBookingId, onCompleted }: { selectedBookingId: string; onCompleted: () => void }) {
  const [bookingId, setBookingId] = useState(selectedBookingId)
  const [rating, setRating] = useState('5')
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const effectiveBookingId = bookingId || selectedBookingId

  const submitFeedback = async () => {
    if (!supabase) { setMsg('Supabase configuration is unavailable.'); return }
    if (!effectiveBookingId.trim()) { setMsg('Select or enter a completed booking UUID.'); return }
    setBusy(true); setMsg('')
    try {
      const result = await invokeAuthenticatedEdgeFunction(supabase, 'citizen-services', {
        action: 'submit_ride_feedback',
        bookingId: effectiveBookingId.trim(),
        rating: Number(rating),
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      })
      if (result.error) { setMsg('Request did not complete: ' + (result.errorMessage || 'Request failed.')); return }
      setMsg('Operation completed: ' + summarizeActionResponse(result.data))
      setComment('')
      onCompleted()
    } catch (error) {
      setMsg('Request did not complete: ' + (error instanceof Error ? error.message : 'Request failed.'))
    } finally { setBusy(false) }
  }

  return (
    <section className='desk-panel'>
      <div className='desk-panel-head'><div><h2>Post-ride rating & feedback</h2><p>Enabled strictly for `completed` rides</p></div><span className='desk-status'>{busy ? 'saving' : 'ready'}</span></div>
      <div className='desk-form-grid'>
        <label className='desk-field'>Completed booking UUID<input value={effectiveBookingId} onChange={(e) => setBookingId(e.target.value)} placeholder='Click Use ID on a completed ride above' /></label>
        <label className='desk-field'>Rating (1–5)
          <select value={rating} onChange={(e) => setRating(e.target.value)}>
            <option value='5'>5 — Excellent</option>
            <option value='4'>4 — Good</option>
            <option value='3'>3 — Average</option>
            <option value='2'>2 — Poor</option>
            <option value='1'>1 — Very poor</option>
          </select>
        </label>
        <label className='desk-field'>Feedback comment (optional)<textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => void submitFeedback()}>Submit ride feedback</button>
        </div>
      </div>
      {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
    </section>
  )
}

export function PassengerProfilePanel({ onCompleted }: { onCompleted: () => void }) {
  const { profile, refreshIdentity } = useAuth()
  const [displayName, setDisplayName] = useState(profile?.display_name ?? '')
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const saveProfile = async () => {
    if (!supabase) { setMsg('Supabase configuration is unavailable.'); return }
    if (!displayName.trim()) { setMsg('Display name is required.'); return }
    setBusy(true); setMsg('')
    try {
      const result = await invokeAuthenticatedEdgeFunction(supabase, 'citizen-services', {
        action: 'update_profile',
        displayName: displayName.trim(),
        ...(phone.trim() ? { phone: phone.trim() } : {}),
      })
      if (result.error) { setMsg('Request did not complete: ' + (result.errorMessage || 'Request failed.')); return }
      setMsg('Operation completed: ' + summarizeActionResponse(result.data))
      await refreshIdentity()
      onCompleted()
    } catch (error) {
      setMsg('Request did not complete: ' + (error instanceof Error ? error.message : 'Request failed.'))
    } finally { setBusy(false) }
  }

  return (
    <section className='desk-panel'>
      <div className='desk-panel-head'><div><h2>Update profile details</h2><p>Role and account status remain protected and read-only</p></div><span className='desk-status'>{busy ? 'saving' : 'ready'}</span></div>
      <div className='desk-form-grid'>
        <label className='desk-field'>Display name<input value={displayName} onChange={(e) => setDisplayName(e.target.value)} /></label>
        <label className='desk-field'>Phone (optional)<input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder='+91...' /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => void saveProfile()}>Save profile</button>
        </div>
      </div>
      {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
    </section>
  )
}

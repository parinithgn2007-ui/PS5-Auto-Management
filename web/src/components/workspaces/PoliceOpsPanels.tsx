import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { invokeAuthenticatedEdgeFunction, summarizeActionResponse } from '../common/edge-function-utils'

async function invokePoliceOp(body: Record<string, unknown>) {
  if (!supabase) throw new Error('Supabase configuration is unavailable.')
  const result = await invokeAuthenticatedEdgeFunction(supabase, 'police-operations', body)
  if (result.error) throw new Error(result.errorMessage || 'Police operation failed.')
  return (result.data ?? {}) as Record<string, unknown>
}

export function PoliceEnforcementPanel({
  selectedRowId,
  selectedTable,
  onCompleted,
}: {
  selectedRowId: string
  selectedTable: string
  onCompleted: () => void
}) {
  const [driverId, setDriverId] = useState('')
  const [vehicleId, setVehicleId] = useState('')
  const [inspectionIdInput, setInspectionIdInput] = useState<string | null>(null)
  const [violationIdInput, setViolationIdInput] = useState<string | null>(null)
  const [inspectionType, setInspectionType] = useState('roadside_document_check')
  const [outcome, setOutcome] = useState('clear')
  const [notes, setNotes] = useState('')
  const [category, setCategory] = useState('permit_missing')
  const [description, setDescription] = useState('')
  const [actionType, setActionType] = useState('warning')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const inspectionId = inspectionIdInput ?? (selectedTable === 'inspections' ? selectedRowId : '')
  const violationId = violationIdInput ?? (selectedTable === 'violations' ? selectedRowId : '')

  const run = async (body: Record<string, unknown>) => {
    setBusy(true); setMsg('')
    try {
      const res = await invokePoliceOp(body)
      setMsg('Operation completed: ' + summarizeActionResponse(res))
      onCompleted()
    } catch (error) {
      setMsg('Request did not complete: ' + (error instanceof Error ? error.message : 'Failed'))
    } finally { setBusy(false) }
  }

  return (
    <section className='desk-panel'>
      <div className='desk-panel-head'><div><h2>Inspections, violations & enforcement actions</h2><p>Officer-attributed enforcement via `police-operations` (no automatic fines)</p></div><span className='desk-status'>{busy ? 'processing' : 'ready'}</span></div>
      <div className='desk-form-grid'>
        <label className='desk-field'>Driver UUID (required if no vehicle)<input value={driverId} onChange={(e) => setDriverId(e.target.value)} /></label>
        <label className='desk-field'>Vehicle UUID (required if no driver)<input value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} /></label>
        <label className='desk-field'>Inspection type<input value={inspectionType} onChange={(e) => setInspectionType(e.target.value)} /></label>
        <label className='desk-field'>Outcome<select value={outcome} onChange={(e) => setOutcome(e.target.value)}><option value='clear'>Clear</option><option value='issue_found'>Issue found</option><option value='follow_up_required'>Follow-up required</option></select></label>
        <label className='desk-field'>Notes<input value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => {
            if (!driverId.trim() && !vehicleId.trim()) { setMsg('Provide a Driver UUID or Vehicle UUID.'); return }
            void run({ action: 'create_inspection', ...(driverId.trim() ? { driverId: driverId.trim() } : {}), ...(vehicleId.trim() ? { vehicleId: vehicleId.trim() } : {}), inspectionType, outcome, ...(notes.trim() ? { notes: notes.trim() } : {}) })
          }}>Create inspection</button>
        </div>

        <div className='desk-subdivider' />
        <label className='desk-field'>Inspection UUID<input value={inspectionId} onChange={(e) => setInspectionIdInput(e.target.value)} placeholder='Click Use ID on an inspection above' /></label>
        <label className='desk-field'>Violation category<input value={category} onChange={(e) => setCategory(e.target.value)} /></label>
        <label className='desk-field'>Violation description<input value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => {
            if (!inspectionId.trim() || !description.trim()) { setMsg('Provide inspection UUID and violation description.'); return }
            void run({ action: 'record_violation', inspectionId: inspectionId.trim(), category, description })
          }}>Record violation</button>
        </div>

        <div className='desk-subdivider' />
        <label className='desk-field'>Violation UUID (optional)<input value={violationId} onChange={(e) => setViolationIdInput(e.target.value)} placeholder='Click Use ID on a violation above' /></label>
        <label className='desk-field'>Enforcement action<select value={actionType} onChange={(e) => setActionType(e.target.value)}><option value='warning'>Warning</option><option value='suspension'>Driver suspension</option><option value='vehicle_restriction'>Vehicle restriction</option><option value='other'>Other</option></select></label>
        <label className='desk-field'>Reason<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => {
            if ((!inspectionId.trim() && !violationId.trim()) || (!driverId.trim() && !vehicleId.trim()) || !reason.trim()) {
              setMsg('Provide inspection or violation UUID, driver or vehicle UUID, and reason.'); return
            }
            void run({
              action: 'apply_enforcement_action',
              ...(inspectionId.trim() ? { inspectionId: inspectionId.trim() } : {}),
              ...(violationId.trim() ? { violationId: violationId.trim() } : {}),
              ...(driverId.trim() ? { driverId: driverId.trim() } : {}),
              ...(vehicleId.trim() ? { vehicleId: vehicleId.trim() } : {}),
              actionType,
              reason,
            })
          }}>Apply enforcement action</button>
        </div>
      </div>
      {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
    </section>
  )
}

export function PoliceComplaintsPanel({ selectedRowId, selectedTable, onCompleted }: { selectedRowId: string; selectedTable: string; onCompleted: () => void }) {
  const [grievanceIdInput, setGrievanceIdInput] = useState<string | null>(null)
  const [grievanceStatus, setGrievanceStatus] = useState('under_review')
  const [note, setNote] = useState('')
  const [emergencyIdInput, setEmergencyIdInput] = useState<string | null>(null)
  const [emergencyStatus, setEmergencyStatus] = useState('investigating')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const grievanceId = grievanceIdInput ?? (selectedTable === 'grievances' ? selectedRowId : '')
  const emergencyId = emergencyIdInput ?? (selectedTable === 'emergency_reports' ? selectedRowId : '')

  const run = async (body: Record<string, unknown>) => {
    setBusy(true); setMsg('')
    try {
      const res = await invokePoliceOp(body)
      setMsg('Operation completed: ' + summarizeActionResponse(res))
      onCompleted()
    } catch (error) {
      setMsg('Request did not complete: ' + (error instanceof Error ? error.message : 'Failed'))
    } finally { setBusy(false) }
  }

  return (
    <section className='desk-panel'>
      <div className='desk-panel-head'><div><h2>Assigned case actions</h2><p>Update complaints and emergencies assigned to your officer account</p></div><span className='desk-status'>{busy ? 'processing' : 'ready'}</span></div>
      <div className='desk-form-grid'>
        <label className='desk-field'>Assigned grievance UUID<input value={grievanceId} onChange={(e) => setGrievanceIdInput(e.target.value)} placeholder='Click Use ID on an assigned complaint above' /></label>
        <label className='desk-field'>New status<select value={grievanceStatus} onChange={(e) => setGrievanceStatus(e.target.value)}>{['under_review', 'action_required', 'resolved', 'rejected'].map((s) => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}</select></label>
        <label className='desk-field'>Officer update note<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => {
            if (!grievanceId.trim()) { setMsg('Provide an assigned grievance UUID.'); return }
            void run({ action: 'update_assigned_grievance', grievanceId: grievanceId.trim(), status: grievanceStatus, ...(note.trim() ? { note: note.trim() } : {}) })
          }}>Update assigned complaint</button>
        </div>
        <div className='desk-subdivider' />
        <label className='desk-field'>Assigned emergency UUID<input value={emergencyId} onChange={(e) => setEmergencyIdInput(e.target.value)} placeholder='Click Use ID on an assigned emergency above' /></label>
        <label className='desk-field'>Emergency status<select value={emergencyStatus} onChange={(e) => setEmergencyStatus(e.target.value)}><option value='received'>Received</option><option value='investigating'>Investigating</option><option value='resolved'>Resolved</option></select></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => {
            if (!emergencyId.trim()) { setMsg('Provide an assigned emergency UUID.'); return }
            void run({ action: 'update_assigned_emergency', emergencyId: emergencyId.trim(), status: emergencyStatus })
          }}>Update assigned emergency</button>
        </div>
      </div>
      {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
    </section>
  )
}

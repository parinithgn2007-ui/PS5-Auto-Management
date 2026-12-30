import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { CaseDemoSection } from './CaseDemoSection'
import {
  UUID_CASE_PATTERN,
  formatIstTimestamp,
  getCaseStatusBadgeClass,
  type EmergencyAuditNote,
} from '../common/demo-cases'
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

export function PoliceComplaintsPanel({
  selectedRowId,
  selectedTable,
  loadedRows = {},
  refreshToken = 0,
  onCompleted,
}: {
  selectedRowId: string
  selectedTable: string
  loadedRows?: Record<string, Record<string, unknown>[]>
  refreshToken?: number
  onCompleted: () => void
}) {
  const externalGrievanceId = selectedTable === 'grievances' ? selectedRowId : ''
  const externalEmergencyId = selectedTable === 'emergency_reports' ? selectedRowId : ''

  const [grievanceDraft, setGrievanceDraft] = useState<{ forExternalId: string; value: string } | null>(null)
  const [emergencyDraft, setEmergencyDraft] = useState<{ forExternalId: string; value: string } | null>(null)
  const [grievanceStatus, setGrievanceStatus] = useState('under_review')
  const [note, setNote] = useState('')
  const [emergencyStatus, setEmergencyStatus] = useState('investigating')
  const [emergencyNote, setEmergencyNote] = useState('')

  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [openCase, setOpenCase] = useState<{ kind: 'grievance' | 'emergency'; id: string } | null>(null)
  const [emergencyNotes, setEmergencyNotes] = useState<EmergencyAuditNote[]>([])
  const [localRefreshTick, setLocalRefreshTick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const grievanceId = grievanceDraft && grievanceDraft.forExternalId === externalGrievanceId
    ? grievanceDraft.value
    : externalGrievanceId
  const emergencyId = emergencyDraft && emergencyDraft.forExternalId === externalEmergencyId
    ? emergencyDraft.value
    : externalEmergencyId

  useEffect(() => {
    let active = true
    const loadNotes = async () => {
      try {
        const res = await invokePoliceOp({ action: 'list_assigned_emergency_notes' })
        if (active) setEmergencyNotes(Array.isArray(res.notes) ? (res.notes as EmergencyAuditNote[]) : [])
      } catch {
        if (active) setEmergencyNotes([])
      }
    }
    void loadNotes()
    return () => { active = false }
  }, [refreshToken, localRefreshTick])

  const grievances = loadedRows.grievances ?? []
  const emergencies = loadedRows.emergency_reports ?? []
  const grievanceUpdates = loadedRows.grievance_updates ?? []
  const normalizedQuery = searchQuery.trim().toLowerCase()
  const matchesSearch = (parts: unknown[]) => !normalizedQuery || parts.some((p) => String(p ?? '').toLowerCase().includes(normalizedQuery))

  const filteredGrievances = grievances.filter((row) => {
    const status = String(row.status ?? '')
    if (statusFilter !== 'all' && status !== statusFilter) return false
    return matchesSearch([row.reference_number, row.id, row.category, row.subject, row.description, status])
  })

  const filteredEmergencies = emergencies.filter((row) => {
    const status = String(row.status ?? '')
    if (statusFilter !== 'all' && status !== statusFilter) return false
    return matchesSearch([row.reference_number, row.id, row.report_type, row.description, status])
  })

  const run = async (body: Record<string, unknown>, afterSuccess?: () => void) => {
    setBusy(true); setMsg('')
    try {
      const res = await invokePoliceOp(body)
      setMsg('Operation completed: ' + summarizeActionResponse(res))
      afterSuccess?.()
      setLocalRefreshTick((t) => t + 1)
      onCompleted()
    } catch (error) {
      setMsg('Request did not complete: ' + (error instanceof Error ? error.message : 'Failed'))
    } finally { setBusy(false) }
  }

  const activeGrievance = openCase?.kind === 'grievance'
    ? grievances.find((r) => String(r.id) === openCase.id) ?? null
    : grievances.find((r) => String(r.id) === grievanceId.trim()) ?? null
  const activeEmergency = openCase?.kind === 'emergency'
    ? emergencies.find((r) => String(r.id) === openCase.id) ?? null
    : emergencies.find((r) => String(r.id) === emergencyId.trim()) ?? null

  return (
    <div className='desk-stack'>
      <section className='desk-panel'>
        <div className='desk-panel-head'>
          <div>
            <h2>Assigned complaints &amp; emergencies</h2>
            <p>Review, search, inspect details, update statuses, and record notes on cases assigned to your officer account</p>
          </div>
          <div className='desk-panel-tools'>
            <button type='button' className='desk-refresh' onClick={() => { setLocalRefreshTick((t) => t + 1); onCompleted() }}>Refresh</button>
            <span className='desk-status'>{filteredGrievances.length} complaints · {filteredEmergencies.length} emergencies</span>
          </div>
        </div>

        <div className='ps5-cases-toolbar'>
          <label className='desk-field'>
            Search assigned cases
            <input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder='Search reference #, subject, description...' />
          </label>
          <label className='desk-field'>
            Status filter
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value='all'>All statuses</option>
              {['submitted', 'under_review', 'action_required', 'resolved', 'rejected', 'reported', 'received', 'investigating'].map((s) => (
                <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>
              ))}
            </select>
          </label>
        </div>

        <div className='ps5-cases-split'>
          <div className='ps5-case-list-block'>
            <h3>My assigned complaints ({filteredGrievances.length})</h3>
            {filteredGrievances.length === 0 ? (
              <div className='desk-empty'><strong>No assigned complaints</strong><p>Complaints assigned to your officer account will appear here.</p></div>
            ) : (
              <div className='desk-table-wrap'>
                <table>
                  <thead><tr><th>Reference</th><th>Category</th><th>Subject</th><th>Status</th><th>Action</th></tr></thead>
                  <tbody>
                    {filteredGrievances.map((row) => {
                      const rowId = String(row.id ?? '')
                      const status = String(row.status ?? '')
                      return (
                        <tr key={rowId} className={grievanceId === rowId ? 'desk-row-selected' : undefined}>
                          <td>{String(row.reference_number ?? rowId.slice(0, 8))}</td>
                          <td>{String(row.category ?? '').replaceAll('_', ' ')}</td>
                          <td>{String(row.subject ?? '—')}</td>
                          <td><span className={`ps5-status-pill ${getCaseStatusBadgeClass(status)}`}>{status.replaceAll('_', ' ')}</span></td>
                          <td>
                            <button
                              type='button'
                              className='desk-row-select'
                              onClick={() => {
                                setGrievanceDraft({ forExternalId: externalGrievanceId, value: rowId })
                                if (typeof row.status === 'string' && row.status !== 'submitted') setGrievanceStatus(row.status)
                                setOpenCase({ kind: 'grievance', id: rowId })
                              }}
                            >
                              Open details
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className='ps5-case-list-block'>
            <h3>My assigned emergencies ({filteredEmergencies.length})</h3>
            {filteredEmergencies.length === 0 ? (
              <div className='desk-empty'><strong>No assigned emergencies</strong><p>Emergency alerts assigned to your officer account will appear here.</p></div>
            ) : (
              <div className='desk-table-wrap'>
                <table>
                  <thead><tr><th>Reference</th><th>Type</th><th>Status</th><th>Reported</th><th>Action</th></tr></thead>
                  <tbody>
                    {filteredEmergencies.map((row) => {
                      const rowId = String(row.id ?? '')
                      const status = String(row.status ?? '')
                      return (
                        <tr key={rowId} className={emergencyId === rowId ? 'desk-row-selected' : undefined}>
                          <td>{String(row.reference_number ?? rowId.slice(0, 8))}</td>
                          <td>{String(row.report_type ?? 'Emergency')}</td>
                          <td><span className={`ps5-status-pill ${getCaseStatusBadgeClass(status)}`}>{status.replaceAll('_', ' ')}</span></td>
                          <td>{formatIstTimestamp(row.created_at)}</td>
                          <td>
                            <button
                              type='button'
                              className='desk-row-select'
                              onClick={() => {
                                setEmergencyDraft({ forExternalId: externalEmergencyId, value: rowId })
                                if (typeof row.status === 'string' && row.status !== 'reported') setEmergencyStatus(row.status)
                                setOpenCase({ kind: 'emergency', id: rowId })
                              }}
                            >
                              Open details
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {activeGrievance && (
          <div className='ps5-case-detail' role='region' aria-label='Assigned complaint details'>
            <h3>{String(activeGrievance.reference_number ?? '')} · {String(activeGrievance.subject ?? '')}</h3>
            <p>{String(activeGrievance.description ?? 'No description provided.')}</p>
            <div className='ps5-notes-timeline'>
              <strong>Update notes</strong>
              <ul>
                {grievanceUpdates
                  .filter((u) => String(u.grievance_id ?? '') === String(activeGrievance.id))
                  .map((u) => (
                    <li key={String(u.id)}>
                      <span>{formatIstTimestamp(u.created_at)} · {String(u.old_status ?? '—')} → {String(u.new_status ?? '—')}</span>
                      {typeof u.body === 'string' && u.body.trim() && <p>{u.body}</p>}
                    </li>
                  ))}
              </ul>
            </div>
          </div>
        )}

        {activeEmergency && (
          <div className='ps5-case-detail' role='region' aria-label='Assigned emergency details'>
            <h3>{String(activeEmergency.reference_number ?? '')} · {String(activeEmergency.report_type ?? '')}</h3>
            <p>{String(activeEmergency.description ?? 'No description provided.')}</p>
            <div className='ps5-notes-timeline'>
              <strong>Response notes</strong>
              <ul>
                {emergencyNotes
                  .filter((n) => String(n.entity_id) === String(activeEmergency.id))
                  .map((n) => (
                    <li key={n.id}>
                      <span>{formatIstTimestamp(n.created_at)} · {String(n.actor_role ?? 'police')} · {String(n.after_data?.status ?? '')}</span>
                      {typeof n.after_data?.note === 'string' && n.after_data.note.trim() && <p>{n.after_data.note}</p>}
                    </li>
                  ))}
              </ul>
            </div>
          </div>
        )}
      </section>

      <section className='desk-panel'>
        <div className='desk-panel-head'><div><h2>Assigned case actions</h2><p>Update complaints and emergencies assigned to your officer account</p></div><span className='desk-status'>{busy ? 'processing' : 'ready'}</span></div>
        <div className='desk-form-grid'>
          <label className='desk-field'>Assigned grievance UUID<input value={grievanceId} onChange={(e) => setGrievanceDraft({ forExternalId: externalGrievanceId, value: e.target.value })} placeholder='Click Open details or Use ID on an assigned complaint' /></label>
          <label className='desk-field'>New status<select value={grievanceStatus} onChange={(e) => setGrievanceStatus(e.target.value)}>{['under_review', 'action_required', 'resolved', 'rejected'].map((s) => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}</select></label>
          <label className='desk-field'>Officer investigation note<input value={note} onChange={(e) => setNote(e.target.value)} placeholder='Add investigation findings or response note...' /></label>
          <div className='desk-action-row'>
            <button type='button' className='desk-button' disabled={busy} onClick={() => {
              const trimmedId = grievanceId.trim()
              if (!trimmedId) { setMsg('Provide an assigned grievance UUID.'); return }
              if (!UUID_CASE_PATTERN.test(trimmedId)) { setMsg('Enter a valid assigned grievance UUID.'); return }
              void run({ action: 'update_assigned_grievance', grievanceId: trimmedId, status: grievanceStatus, ...(note.trim() ? { note: note.trim() } : {}) }, () => setNote(''))
            }}>Update assigned complaint</button>
          </div>
          <div className='desk-subdivider' />
          <label className='desk-field'>Assigned emergency UUID<input value={emergencyId} onChange={(e) => setEmergencyDraft({ forExternalId: externalEmergencyId, value: e.target.value })} placeholder='Click Open details or Use ID on an assigned emergency' /></label>
          <label className='desk-field'>Emergency status<select value={emergencyStatus} onChange={(e) => setEmergencyStatus(e.target.value)}><option value='received'>Received</option><option value='investigating'>Investigating</option><option value='resolved'>Resolved</option></select></label>
          <label className='desk-field'>Response / investigation note<input value={emergencyNote} onChange={(e) => setEmergencyNote(e.target.value)} placeholder='Add emergency response note...' /></label>
          <div className='desk-action-row'>
            <button type='button' className='desk-button' disabled={busy} onClick={() => {
              const trimmedId = emergencyId.trim()
              if (!trimmedId) { setMsg('Provide an assigned emergency UUID.'); return }
              if (!UUID_CASE_PATTERN.test(trimmedId)) { setMsg('Enter a valid assigned emergency UUID.'); return }
              void run({ action: 'update_assigned_emergency', emergencyId: trimmedId, status: emergencyStatus, ...(emergencyNote.trim() ? { note: emergencyNote.trim() } : {}) }, () => setEmergencyNote(''))
            }}>Update assigned emergency</button>
          </div>
        </div>
        {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
      </section>

      <CaseDemoSection />
    </div>
  )
}

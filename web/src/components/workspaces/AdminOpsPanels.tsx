import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { AdminCharts, type OperationalSummary } from '../common/AdminCharts'
import { CaseDemoSection } from './CaseDemoSection'
import {
  UUID_CASE_PATTERN,
  formatIstTimestamp,
  getCaseStatusBadgeClass,
  resolveAssigneeLabel,
  type CaseAssigneeOption,
  type EmergencyAuditNote,
} from '../common/demo-cases'
import { DEMO_ADMIN_FARE_RECEIPTS } from '../common/demo-fare-receipts'
import { invokeAuthenticatedEdgeFunction, summarizeActionResponse } from '../common/edge-function-utils'
import { LiveMapPanel, type MapStand } from '../common/LiveMapPanel'

interface UserRow {
  id: string
  display_name: string | null
  phone: string | null
  email: string | null
  account_status: string
  role: string | null
  role_granted_at: string | null
  created_at: string
}

async function invokeAdminOp(body: Record<string, unknown>) {
  if (!supabase) throw new Error('Supabase configuration is unavailable.')
  const result = await invokeAuthenticatedEdgeFunction(supabase, 'admin-operations', body)
  if (result.error) throw new Error(result.errorMessage || 'Admin operation failed.')
  return (result.data ?? {}) as Record<string, unknown>
}

export function AdminUsersPanel({ onCompleted }: { onCompleted: () => void }) {
  const [users, setUsers] = useState<UserRow[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)
  const [targetUserId, setTargetUserId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [role, setRole] = useState('passenger')
  const [accountStatus, setAccountStatus] = useState('active')
  const [busy, setBusy] = useState(false)
  const [statusMsg, setStatusMsg] = useState('')

  useEffect(() => {
    let active = true
    const runFetch = async () => {
      try {
        const res = await invokeAdminOp({ action: 'list_users', limit: 25, offset: 0 })
        if (active) {
          setUsers(Array.isArray(res.users) ? (res.users as UserRow[]) : [])
          setLoadError('')
        }
      } catch (error) {
        if (active) setLoadError(error instanceof Error ? error.message : 'Unable to load user directory.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void runFetch()
    return () => { active = false }
  }, [refreshTick])

  const runAction = async (body: Record<string, unknown>) => {
    if (!targetUserId.trim()) { setStatusMsg('Select or enter a target user UUID.'); return }
    setBusy(true)
    setStatusMsg('')
    try {
      const res = await invokeAdminOp(body)
      setStatusMsg('Operation completed: ' + summarizeActionResponse(res))
      setRefreshTick((t) => t + 1)
      onCompleted()
    } catch (error) {
      setStatusMsg('Request did not complete: ' + (error instanceof Error ? error.message : 'Failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='desk-stack'>
      <section className='desk-panel'>
        <div className='desk-panel-head'>
          <div><h2>Authorised user directory</h2><p>Fetched via trusted `admin-operations` RPC (M11 required)</p></div>
          <div className='desk-panel-tools'><button type='button' className='desk-refresh' onClick={() => { setLoading(true); setRefreshTick((t) => t + 1) }}>Refresh</button><span className='desk-status'>{loading ? 'loading' : loadError ? 'unavailable' : `${users.length} users`}</span></div>
        </div>
        {loadError ? (
          <div className='desk-inline-error'><strong>Directory unavailable</strong><span>{loadError}</span><button type='button' className='desk-refresh' onClick={() => { setLoading(true); setRefreshTick((t) => t + 1) }}>Retry</button></div>
        ) : users.length === 0 ? (
          <div className='desk-empty'><strong>No users returned</strong><p>No user rows are currently visible.</p></div>
        ) : (
          <div className='desk-table-wrap'>
            <table>
              <thead><tr><th>Action</th><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>User UUID</th></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className={targetUserId === u.id ? 'desk-row-selected' : undefined}>
                    <td><button type='button' className='desk-row-select' onClick={() => { setTargetUserId(u.id); if (u.role) setRole(u.role); setAccountStatus(u.account_status) }}>Use ID</button></td>
                    <td>{u.display_name || '—'}</td>
                    <td>{u.email || '—'}</td>
                    <td><span className='desk-status'>{u.role || 'unassigned'}</span></td>
                    <td>{u.account_status}</td>
                    <td>{u.id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className='desk-panel'>
        <div className='desk-panel-head'><div><h2>Role & account status management</h2><p>Audited server-side transitions</p></div><span className='desk-status'>{busy ? 'processing' : 'ready'}</span></div>
        <div className='desk-form-grid'>
          <label className='desk-field'>Target user UUID<input value={targetUserId} onChange={(e) => setTargetUserId(e.target.value)} placeholder='Click Use ID above or paste Auth user UUID' /></label>
          <label className='desk-field'>Display name (optional, for Auth profile provisioning)<input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder='Defaults from Auth metadata or email' maxLength={120} /></label>
          <label className='desk-field'>Canonical role
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value='passenger'>Passenger</option>
              <option value='driver'>Driver</option>
              <option value='police'>Traffic Police</option>
              <option value='admin'>Administrator</option>
            </select>
          </label>
          <label className='desk-field'>Account status
            <select value={accountStatus} onChange={(e) => setAccountStatus(e.target.value)}>
              <option value='active'>Active</option>
              <option value='pending'>Pending</option>
              <option value='suspended'>Suspended</option>
              <option value='closed'>Closed</option>
            </select>
          </label>
          <div className='desk-action-row'>
            <button type='button' className='desk-button desk-button-secondary' disabled={busy} onClick={() => void runAction({ action: 'provision_user_profile', targetUserId: targetUserId.trim(), ...(displayName.trim() ? { displayName: displayName.trim() } : {}) })}>Provision Auth profile</button>
            <button type='button' className='desk-button' disabled={busy} onClick={() => void runAction({ action: 'set_user_role', targetUserId: targetUserId.trim(), role })}>Assign role</button>
            <button type='button' className='desk-button desk-button-secondary' disabled={busy} onClick={() => void runAction({ action: 'set_account_status', targetUserId: targetUserId.trim(), accountStatus })}>Update account status</button>
          </div>
          <p className='desk-help'>For an account created in Supabase Authentication → Users that does not appear above yet, paste its Auth user UUID and click Provision Auth profile before assigning a role. Role updates take effect on subsequent RLS checks.</p>
        </div>
        {statusMsg && <div className={statusMsg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{statusMsg}</div>}
      </section>
    </div>
  )
}

export function AdminFarePolicyPanel({ selectedFareId, onCompleted }: { selectedFareId: string; onCompleted: () => void }) {
  const [baseFare, setBaseFare] = useState('40')
  const [includedKm, setIncludedKm] = useState('1.5')
  const [nightPercent, setNightPercent] = useState('30')
  const [maxKm, setMaxKm] = useState('10')
  const [fareRuleIdInput, setFareRuleIdInput] = useState<string | null>(null)
  const [approvalRef, setApprovalRef] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const fareRuleId = fareRuleIdInput ?? selectedFareId

  const run = async (body: Record<string, unknown>) => {
    setBusy(true); setMsg('')
    try {
      const res = await invokeAdminOp(body)
      setMsg('Operation completed: ' + summarizeActionResponse(res))
      onCompleted()
    } catch (error) {
      setMsg('Request did not complete: ' + (error instanceof Error ? error.message : 'Failed'))
    } finally { setBusy(false) }
  }

  return (
    <section className='desk-panel'>
      <div className='desk-panel-head'><div><h2>Fare policy proposals & authority activation</h2><p>Versioned district-wide fare governance</p></div><span className='desk-status'>{busy ? 'processing' : 'ready'}</span></div>
      <div className='desk-form-grid'>
        <label className='desk-field'>Base fare (INR)<input value={baseFare} onChange={(e) => setBaseFare(e.target.value)} /></label>
        <label className='desk-field'>Included distance (km)<input value={includedKm} onChange={(e) => setIncludedKm(e.target.value)} /></label>
        <label className='desk-field'>Night surcharge (%)<input value={nightPercent} onChange={(e) => setNightPercent(e.target.value)} /></label>
        <label className='desk-field'>Max route (km, ≤10)<input value={maxKm} onChange={(e) => setMaxKm(e.target.value)} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => void run({ action: 'propose_fare_rule', baseFare: Number(baseFare), includedDistanceKm: Number(includedKm), nightSurchargePercent: Number(nightPercent), maxRouteDistanceKm: Number(maxKm) })}>Propose new fare version</button>
        </div>
        <div className='desk-subdivider' />
        <label className='desk-field'>Proposed/Draft fare rule UUID<input value={fareRuleId} onChange={(e) => setFareRuleIdInput(e.target.value)} placeholder='Click Use ID on a fare rule above' /></label>
        <label className='desk-field'>Transport authority approval reference<input value={approvalRef} onChange={(e) => setApprovalRef(e.target.value)} placeholder='e.g. RTA-SMG-2026-01' /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => {
            if (!fareRuleId.trim() || !approvalRef.trim()) { setMsg('Provide fare rule UUID and authority approval reference.'); return }
            void run({ action: 'activate_fare_rule', fareRuleId: fareRuleId.trim(), authorityApprovalReference: approvalRef.trim() })
          }}>Activate with authority reference</button>
        </div>
      </div>
      {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
    </section>
  )
}

function AdminStandsForm({
  stands,
  selectedStand,
  onCompleted,
}: {
  stands: Record<string, unknown>[]
  selectedStand: Record<string, unknown> | null
  onCompleted: () => void
}) {
  const [standId, setStandId] = useState(typeof selectedStand?.id === 'string' ? selectedStand.id : '')
  const [name, setName] = useState(typeof selectedStand?.name === 'string' ? selectedStand.name : '')
  const [code, setCode] = useState(typeof selectedStand?.code === 'string' ? selectedStand.code : '')
  const [address, setAddress] = useState(typeof selectedStand?.address === 'string' ? selectedStand.address : '')
  const [lat, setLat] = useState(selectedStand?.latitude !== null && selectedStand?.latitude !== undefined ? String(selectedStand.latitude) : '')
  const [lon, setLon] = useState(selectedStand?.longitude !== null && selectedStand?.longitude !== undefined ? String(selectedStand.longitude) : '')
  const [status, setStatus] = useState(typeof selectedStand?.status === 'string' ? selectedStand.status : 'active')
  const [pickOnMap, setPickOnMap] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const mapStands: MapStand[] = stands
    .filter((s) => typeof s.id === 'string' && typeof s.latitude === 'number' && typeof s.longitude === 'number')
    .map((s) => ({ id: String(s.id), name: String(s.name ?? ''), code: String(s.code ?? ''), latitude: Number(s.latitude), longitude: Number(s.longitude) }))

  const parsedLat = Number(lat)
  const parsedLon = Number(lon)
  const pin = lat.trim() && lon.trim() && Number.isFinite(parsedLat) && Number.isFinite(parsedLon) ? { lat: parsedLat, lon: parsedLon, label: name || code || 'Stand' } : null

  const saveStand = async () => {
    if (!name.trim() || !code.trim()) { setMsg('Stand name and code are required.'); return }
    const hasCoords = Boolean(lat.trim() || lon.trim())
    if (hasCoords && (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLon))) {
      setMsg('Provide both valid latitude and longitude or leave both empty.'); return
    }
    setBusy(true); setMsg('')
    try {
      const res = await invokeAdminOp({
        action: 'upsert_auto_stand',
        ...(standId.trim() ? { standId: standId.trim() } : {}),
        name: name.trim(),
        code: code.trim(),
        address: address.trim() || null,
        latitude: hasCoords ? parsedLat : null,
        longitude: hasCoords ? parsedLon : null,
        status,
      })
      setMsg('Operation completed: ' + summarizeActionResponse(res))
      onCompleted()
    } catch (error) {
      setMsg('Request did not complete: ' + (error instanceof Error ? error.message : 'Failed'))
    } finally { setBusy(false) }
  }

  return (
    <div className='desk-stack'>
      <LiveMapPanel
        title='Shivamogga auto stands map'
        subtitle='View configured auto stands or click the map when picking a stand location'
        stands={mapStands}
        pickup={pin}
        pickTarget={pickOnMap ? 'pickup' : null}
        onPickPoint={(_t, pickedLat, pickedLon) => { setLat(String(pickedLat)); setLon(String(pickedLon)); setPickOnMap(false) }}
      />
      <section className='desk-panel'>
        <div className='desk-panel-head'><div><h2>Create or update auto stand</h2><p>Leave Stand UUID blank to create a new stand</p></div><span className='desk-status'>{busy ? 'processing' : 'ready'}</span></div>
        <div className='desk-form-grid'>
          <label className='desk-field'>Stand UUID (optional for update)<input value={standId} onChange={(e) => setStandId(e.target.value)} placeholder='Click Use ID above or leave blank' /></label>
          <label className='desk-field'>Stand name<input value={name} onChange={(e) => setName(e.target.value)} placeholder='e.g. Shivamogga Bus Stand' /></label>
          <label className='desk-field'>Code<input value={code} onChange={(e) => setCode(e.target.value)} placeholder='e.g. SMG-BUS-01' /></label>
          <label className='desk-field'>Address<input value={address} onChange={(e) => setAddress(e.target.value)} /></label>
          <label className='desk-field'>Latitude<input value={lat} onChange={(e) => setLat(e.target.value)} placeholder='13.9299' /></label>
          <label className='desk-field'>Longitude<input value={lon} onChange={(e) => setLon(e.target.value)} placeholder='75.5681' /></label>
          <label className='desk-field'>Status<select value={status} onChange={(e) => setStatus(e.target.value)}><option value='active'>Active</option><option value='inactive'>Inactive</option></select></label>
          <div className='desk-action-row'>
            <button type='button' className='desk-button desk-button-secondary' onClick={() => setPickOnMap((v) => !v)}>{pickOnMap ? 'Cancel map pick' : 'Pick coordinates on map'}</button>
            <button type='button' className='desk-button' disabled={busy} onClick={() => void saveStand()}>Save auto stand</button>
            {standId && <button type='button' className='desk-button desk-button-secondary' onClick={() => { setStandId(''); setName(''); setCode(''); setAddress(''); setLat(''); setLon('') }}>New stand</button>}
          </div>
        </div>
        {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
      </section>
    </div>
  )
}

export function AdminStandsPanel({
  stands,
  selectedStand,
  onCompleted,
}: {
  stands: Record<string, unknown>[]
  selectedStand: Record<string, unknown> | null
  onCompleted: () => void
}) {
  return <AdminStandsForm key={typeof selectedStand?.id === 'string' ? selectedStand.id : 'new'} stands={stands} selectedStand={selectedStand} onCompleted={onCompleted} />
}

export function AdminRidesOversightPanel() {
  const [data, setData] = useState<{ rides: Record<string, unknown>[]; payments: Record<string, unknown>[]; disputes: Record<string, unknown>[] } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshTick, setRefreshTick] = useState(0)

  useEffect(() => {
    let active = true
    const runFetch = async () => {
      try {
        const res = await invokeAdminOp({ action: 'list_rides_and_payments', limit: 25 })
        const oversight = (res.oversight ?? {}) as { rides?: Record<string, unknown>[]; payments?: Record<string, unknown>[]; disputes?: Record<string, unknown>[] }
        if (active) {
          setData({ rides: oversight.rides ?? [], payments: oversight.payments ?? [], disputes: oversight.disputes ?? [] })
          setError('')
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load admin ride/payment oversight.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void runFetch()
    return () => { active = false }
  }, [refreshTick])

  return (
    <div className='desk-stack'>
      <section className='desk-panel'>
        <div className='desk-panel-head'>
          <div><h2>District rides, payments & disputes oversight</h2><p>Redacted read-only monitoring via `admin-operations`</p></div>
          <div className='desk-panel-tools'><button type='button' className='desk-refresh' onClick={() => { setLoading(true); setRefreshTick((t) => t + 1) }}>Refresh</button><span className='desk-status'>{loading ? 'loading' : error ? 'unavailable' : `${data?.rides.length ?? 0} rides`}</span></div>
        </div>
        {loading && !data ? <p className='desk-muted'>Loading oversight records…</p> : error ? (
          <div className='desk-inline-error'><strong>Oversight feed unavailable</strong><span>{error}</span><button type='button' className='desk-refresh' onClick={() => { setLoading(true); setRefreshTick((t) => t + 1) }}>Retry</button></div>
        ) : data && (
          <div className='desk-stack'>
            <p className='desk-help'>Loaded {data.rides.length} recent bookings, {data.payments.length} payment records, and {data.disputes.length} cash disputes.</p>
            {data.rides.length > 0 && (
              <div className='desk-table-wrap'>
                <table>
                  <thead><tr><th>Booking</th><th>Status</th><th>Route</th><th>Distance (km)</th><th>Final fare</th><th>Requested</th></tr></thead>
                  <tbody>{data.rides.map((r) => (
                    <tr key={String(r.id)}>
                      <td>{String(r.id).slice(0, 8)}</td>
                      <td><span className='desk-status'>{String(r.status).replaceAll('_', ' ')}</span></td>
                      <td>{String(r.pickup_label || '—')} → {String(r.dropoff_label || '—')}</td>
                      <td>{String(r.route_distance_km ?? '—')}</td>
                      <td>{r.final_fare !== null && r.final_fare !== undefined ? `₹${String(r.final_fare)}` : '—'}</td>
                      <td>{typeof r.requested_at === 'string' ? new Date(r.requested_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            {data.payments.length > 0 && (
              <div className='desk-table-wrap'>
                <table>
                  <thead><tr><th>Payment</th><th>Method</th><th>Amount</th><th>Status</th><th>Created</th></tr></thead>
                  <tbody>{data.payments.map((p) => (
                    <tr key={String(p.id)}>
                      <td>{String(p.id).slice(0, 8)}</td>
                      <td>{String(p.method)}</td>
                      <td>₹{String(p.amount)}</td>
                      <td><span className='desk-status'>{String(p.status).replaceAll('_', ' ')}</span></td>
                      <td>{typeof p.created_at === 'string' ? new Date(p.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      <section className='desk-panel ps5-demo-receipts-panel' aria-label='Demo fare receipts for admin oversight'>
        <div className='desk-panel-head'>
          <div>
            <h2>Fare receipts (admin oversight) · DEMO samples</h2>
            <p>Illustrative sample receipts kept strictly separate from real `fare_records`, `ride_payments`, and `ride_bookings` transactions</p>
          </div>
          <span className='demo-mode-chip'>DEMO ONLY · Not live DB records</span>
        </div>
        <div className='ps5-receipts-grid'>
          {DEMO_ADMIN_FARE_RECEIPTS.map((receipt) => (
            <article className='ps5-receipt-card' key={receipt.receiptId} data-demo-receipt={receipt.receiptId}>
              <div className='ps5-receipt-head'>
                <div>
                  <p className='desk-eyebrow'>Receipt ID · {receipt.receiptId}</p>
                  <h3>{receipt.receiptId}</h3>
                  <p className='ps5-receipt-subtitle'>{receipt.distanceKm} km · {receipt.tariffWindowLabel}</p>
                </div>
                <div className='ps5-receipt-badges'>
                  <span className='demo-mode-chip'>{receipt.demoLabel}</span>
                  <span className='ps5-status-pill ps5-badge-verified'>{receipt.rideStatus}</span>
                </div>
              </div>

              <dl className='ps5-receipt-meta'>
                <div><dt>Receipt ID</dt><dd>{receipt.receiptId}</dd></div>
                <div><dt>Passenger</dt><dd>{receipt.passengerName}</dd></div>
                <div><dt>Driver</dt><dd>{receipt.driverDisplay}</dd></div>
                <div><dt>Distance</dt><dd>{receipt.distanceKm} km</dd></div>
                <div><dt>Payment method</dt><dd>{receipt.paymentMethod}</dd></div>
                <div><dt>Payment status</dt><dd>{receipt.paymentStatus}</dd></div>
                <div><dt>Ride status</dt><dd>{receipt.rideStatus}</dd></div>
              </dl>

              <div className='ps5-receipt-breakdown'>
                <div>
                  <span>Base fare ({receipt.distanceKm} km)</span>
                  <strong>₹{receipt.baseFareInr.toFixed(2)}</strong>
                </div>
                <div>
                  <span>Night surcharge ({receipt.nightSurchargePercent}%)</span>
                  <strong>₹{receipt.nightSurchargeInr.toFixed(2)}</strong>
                </div>
                <div className='ps5-receipt-total'>
                  <span>Total fare</span>
                  <strong>₹{receipt.totalFareInr.toFixed(2)}</strong>
                </div>
              </div>

              <p className='desk-help'>DEMO sample receipt only — separate from real database fare calculations and payment transactions.</p>
            </article>
          ))}
        </div>
      </section>
    </div>
  )
}

export function AdminCasesPanel({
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
  const [assignedTo, setAssignedTo] = useState('')
  const [grievanceNote, setGrievanceNote] = useState('')
  const [emergencyStatus, setEmergencyStatus] = useState('received')
  const [responderId, setResponderId] = useState('')
  const [emergencyNote, setEmergencyNote] = useState('')

  const [searchQuery, setSearchQuery] = useState('')
  const [kindFilter, setKindFilter] = useState<'all' | 'complaints' | 'emergencies'>('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [openCase, setOpenCase] = useState<{ kind: 'grievance' | 'emergency'; id: string } | null>(null)

  const [assignees, setAssignees] = useState<CaseAssigneeOption[]>([])
  const [assigneesLoading, setAssigneesLoading] = useState(true)
  const [assigneesError, setAssigneesError] = useState('')
  const [emergencyNotes, setEmergencyNotes] = useState<EmergencyAuditNote[]>([])
  const [notesError, setNotesError] = useState('')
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
    const loadCaseSupport = async () => {
      try {
        const [assigneesRes, notesRes] = await Promise.allSettled([
          invokeAdminOp({ action: 'list_case_assignees' }),
          invokeAdminOp({ action: 'list_emergency_notes' }),
        ])
        if (!active) return
        if (assigneesRes.status === 'fulfilled') {
          setAssignees(Array.isArray(assigneesRes.value.assignees) ? (assigneesRes.value.assignees as CaseAssigneeOption[]) : [])
          setAssigneesError('')
        } else {
          setAssigneesError(assigneesRes.reason instanceof Error ? assigneesRes.reason.message : 'Unable to load authorised police officers.')
        }
        if (notesRes.status === 'fulfilled') {
          setEmergencyNotes(Array.isArray(notesRes.value.notes) ? (notesRes.value.notes as EmergencyAuditNote[]) : [])
          setNotesError('')
        } else {
          setNotesError(notesRes.reason instanceof Error ? notesRes.reason.message : 'Unable to load emergency notes.')
        }
      } finally {
        if (active) setAssigneesLoading(false)
      }
    }
    void loadCaseSupport()
    return () => { active = false }
  }, [refreshToken, localRefreshTick])

  const assigneeById = new Map(assignees.map((entry) => [entry.id, entry]))
  const policeResponders = assignees.filter((entry) => entry.role === 'police')

  const grievances = loadedRows.grievances ?? []
  const emergencies = loadedRows.emergency_reports ?? []
  const grievanceUpdates = loadedRows.grievance_updates ?? []

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const matchesSearch = (parts: unknown[]) => !normalizedQuery || parts.some((p) => String(p ?? '').toLowerCase().includes(normalizedQuery))

  const filteredGrievances = kindFilter === 'emergencies'
    ? []
    : grievances.filter((row) => {
      const status = String(row.status ?? '')
      if (statusFilter !== 'all' && status !== statusFilter) return false
      return matchesSearch([
        row.reference_number,
        row.id,
        row.category,
        row.subject,
        row.description,
        status,
        resolveAssigneeLabel(row.assigned_to, assigneeById),
      ])
    })

  const filteredEmergencies = kindFilter === 'complaints'
    ? []
    : emergencies.filter((row) => {
      const status = String(row.status ?? '')
      if (statusFilter !== 'all' && status !== statusFilter) return false
      return matchesSearch([
        row.reference_number,
        row.id,
        row.report_type,
        row.description,
        status,
        resolveAssigneeLabel(row.assigned_responder_id, assigneeById),
      ])
    })

  const selectComplaint = (row: Record<string, unknown>) => {
    const id = String(row.id ?? '')
    setGrievanceDraft({ forExternalId: externalGrievanceId, value: id })
    if (typeof row.status === 'string') setGrievanceStatus(row.status)
    setAssignedTo(typeof row.assigned_to === 'string' ? row.assigned_to : '')
    setOpenCase({ kind: 'grievance', id })
  }

  const selectEmergency = (row: Record<string, unknown>) => {
    const id = String(row.id ?? '')
    setEmergencyDraft({ forExternalId: externalEmergencyId, value: id })
    if (typeof row.status === 'string') setEmergencyStatus(row.status)
    setResponderId(typeof row.assigned_responder_id === 'string' ? row.assigned_responder_id : '')
    setOpenCase({ kind: 'emergency', id })
  }

  const run = async (body: Record<string, unknown>, afterSuccess?: () => void) => {
    setBusy(true)
    setMsg('')
    try {
      const res = await invokeAdminOp(body)
      setMsg('Operation completed: ' + summarizeActionResponse(res))
      afterSuccess?.()
      setLocalRefreshTick((t) => t + 1)
      onCompleted()
    } catch (error) {
      setMsg('Request did not complete: ' + (error instanceof Error ? error.message : 'Failed'))
    } finally {
      setBusy(false)
    }
  }

  const activeGrievance = openCase?.kind === 'grievance'
    ? grievances.find((r) => String(r.id) === openCase.id) ?? null
    : grievances.find((r) => String(r.id) === grievanceId.trim()) ?? null
  const activeEmergency = openCase?.kind === 'emergency'
    ? emergencies.find((r) => String(r.id) === openCase.id) ?? null
    : emergencies.find((r) => String(r.id) === emergencyId.trim()) ?? null

  const activeGrievanceUpdates = activeGrievance
    ? grievanceUpdates.filter((u) => String(u.grievance_id ?? '') === String(activeGrievance.id))
    : []
  const activeEmergencyNotes = activeEmergency
    ? emergencyNotes.filter((n) => String(n.entity_id) === String(activeEmergency.id))
    : []

  const selectedGrievanceExistingAssignee = activeGrievance && typeof activeGrievance.assigned_to === 'string'
    ? activeGrievance.assigned_to
    : ''
  const selectedEmergencyExistingResponder = activeEmergency && typeof activeEmergency.assigned_responder_id === 'string'
    ? activeEmergency.assigned_responder_id
    : ''

  return (
    <div className='desk-stack'>
      <section className='desk-panel' aria-label='Complaints and emergencies directory'>
        <div className='desk-panel-head'>
          <div>
            <h2>Complaints &amp; emergency alerts workbench</h2>
            <p>Search, filter, open full details, assign or reassign authorised Traffic Police officers, and record investigation notes</p>
          </div>
          <div className='desk-panel-tools'>
            <button
              type='button'
              className='desk-refresh'
              onClick={() => { setLocalRefreshTick((t) => t + 1); onCompleted() }}
            >
              Refresh cases
            </button>
            <span className='desk-status'>
              {assigneesLoading ? 'loading officers' : `${filteredGrievances.length} complaints · ${filteredEmergencies.length} emergencies`}
            </span>
          </div>
        </div>

        <div className='ps5-cases-toolbar'>
          <label className='desk-field'>
            Search complaints &amp; emergencies
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder='Search reference #, subject, description, category, officer...'
            />
          </label>
          <label className='desk-field'>
            Record type
            <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value as 'all' | 'complaints' | 'emergencies')}>
              <option value='all'>All (Complaints &amp; Emergencies)</option>
              <option value='complaints'>Complaints only</option>
              <option value='emergencies'>Emergencies only</option>
            </select>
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

        {assigneesError && (
          <div className='desk-inline-error'>
            <strong>Authorised officer directory unavailable</strong>
            <span>{assigneesError}</span>
            <button type='button' className='desk-refresh' onClick={() => setLocalRefreshTick((t) => t + 1)}>Retry</button>
          </div>
        )}

        <div className='ps5-cases-split'>
          {kindFilter !== 'emergencies' && (
            <div className='ps5-case-list-block'>
              <h3>Real complaints ({filteredGrievances.length})</h3>
              {filteredGrievances.length === 0 ? (
                <div className='desk-empty'>
                  <strong>No matching complaints</strong>
                  <p>{grievances.length ? 'Adjust the search or status filter to see saved complaints.' : 'No live complaint rows exist in PostgreSQL yet.'}</p>
                </div>
              ) : (
                <div className='desk-table-wrap'>
                  <table>
                    <thead>
                      <tr><th>Reference</th><th>Category</th><th>Subject</th><th>Status</th><th>Assigned officer</th><th>Action</th></tr>
                    </thead>
                    <tbody>
                      {filteredGrievances.map((row) => {
                        const rowId = String(row.id ?? '')
                        const status = String(row.status ?? 'submitted')
                        return (
                          <tr key={rowId} className={grievanceId === rowId ? 'desk-row-selected' : undefined}>
                            <td>{String(row.reference_number ?? rowId.slice(0, 8))}</td>
                            <td>{String(row.category ?? '').replaceAll('_', ' ')}</td>
                            <td>{String(row.subject ?? '—')}</td>
                            <td><span className={`ps5-status-pill ${getCaseStatusBadgeClass(status)}`}>{status.replaceAll('_', ' ')}</span></td>
                            <td>{resolveAssigneeLabel(row.assigned_to, assigneeById)}</td>
                            <td>
                              <button type='button' className='desk-row-select' onClick={() => selectComplaint(row)}>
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
          )}

          {kindFilter !== 'complaints' && (
            <div className='ps5-case-list-block'>
              <h3>Real emergency alerts ({filteredEmergencies.length})</h3>
              {filteredEmergencies.length === 0 ? (
                <div className='desk-empty'>
                  <strong>No matching emergency alerts</strong>
                  <p>{emergencies.length ? 'Adjust the search or status filter to see saved emergencies.' : 'No live emergency reports exist in PostgreSQL yet.'}</p>
                </div>
              ) : (
                <div className='desk-table-wrap'>
                  <table>
                    <thead>
                      <tr><th>Reference</th><th>Type</th><th>Status</th><th>Assigned police responder</th><th>Reported</th><th>Action</th></tr>
                    </thead>
                    <tbody>
                      {filteredEmergencies.map((row) => {
                        const rowId = String(row.id ?? '')
                        const status = String(row.status ?? 'reported')
                        return (
                          <tr key={rowId} className={emergencyId === rowId ? 'desk-row-selected' : undefined}>
                            <td>{String(row.reference_number ?? rowId.slice(0, 8))}</td>
                            <td>{String(row.report_type ?? 'Emergency')}</td>
                            <td><span className={`ps5-status-pill ${getCaseStatusBadgeClass(status)}`}>{status.replaceAll('_', ' ')}</span></td>
                            <td>{resolveAssigneeLabel(row.assigned_responder_id, assigneeById)}</td>
                            <td>{formatIstTimestamp(row.created_at)}</td>
                            <td>
                              <button type='button' className='desk-row-select' onClick={() => selectEmergency(row)}>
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
          )}
        </div>

        {activeGrievance && (
          <div className='ps5-case-detail' role='region' aria-label='Complaint details'>
            <div className='ps5-receipt-head'>
              <div>
                <p className='desk-eyebrow'>COMPLAINT DETAILS · {String(activeGrievance.reference_number ?? activeGrievance.id)}</p>
                <h3>{String(activeGrievance.subject ?? 'Complaint')}</h3>
              </div>
              <span className={`ps5-status-pill ${getCaseStatusBadgeClass(String(activeGrievance.status ?? ''))}`}>
                {String(activeGrievance.status ?? '').replaceAll('_', ' ')}
              </span>
            </div>
            <p>{String(activeGrievance.description ?? 'No description provided.')}</p>
            <dl className='ps5-receipt-meta'>
              <div><dt>Complaint UUID</dt><dd>{String(activeGrievance.id)}</dd></div>
              <div><dt>Category</dt><dd>{String(activeGrievance.category ?? '—').replaceAll('_', ' ')}</dd></div>
              <div><dt>Assigned Officer</dt><dd>{resolveAssigneeLabel(activeGrievance.assigned_to, assigneeById)}</dd></div>
              <div><dt>Assigned At</dt><dd>{formatIstTimestamp(activeGrievance.assigned_at)}</dd></div>
              <div><dt>Created At</dt><dd>{formatIstTimestamp(activeGrievance.created_at)}</dd></div>
              <div><dt>Resolved At</dt><dd>{formatIstTimestamp(activeGrievance.resolved_at)}</dd></div>
            </dl>
            <div className='ps5-notes-timeline'>
              <strong>Updates &amp; investigation notes ({activeGrievanceUpdates.length})</strong>
              {activeGrievanceUpdates.length === 0 ? (
                <p className='desk-muted'>No update notes recorded yet.</p>
              ) : (
                <ul>
                  {activeGrievanceUpdates.map((u) => (
                    <li key={String(u.id)}>
                      <span>{formatIstTimestamp(u.created_at)} · {String(u.update_type ?? 'update')} ({String(u.old_status ?? '—')} → {String(u.new_status ?? '—')})</span>
                      {typeof u.body === 'string' && u.body.trim() && <p>{u.body}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {activeEmergency && (
          <div className='ps5-case-detail' role='region' aria-label='Emergency details'>
            <div className='ps5-receipt-head'>
              <div>
                <p className='desk-eyebrow'>EMERGENCY DETAILS · {String(activeEmergency.reference_number ?? activeEmergency.id)}</p>
                <h3>{String(activeEmergency.report_type ?? 'Emergency alert')}</h3>
              </div>
              <span className={`ps5-status-pill ${getCaseStatusBadgeClass(String(activeEmergency.status ?? ''))}`}>
                {String(activeEmergency.status ?? '').replaceAll('_', ' ')}
              </span>
            </div>
            <p>{String(activeEmergency.description ?? 'No description provided.')}</p>
            <dl className='ps5-receipt-meta'>
              <div><dt>Emergency UUID</dt><dd>{String(activeEmergency.id)}</dd></div>
              <div><dt>Assigned Responder</dt><dd>{resolveAssigneeLabel(activeEmergency.assigned_responder_id, assigneeById)}</dd></div>
              <div><dt>Coordinates</dt><dd>{activeEmergency.latitude !== null && activeEmergency.longitude !== null ? `${String(activeEmergency.latitude)}, ${String(activeEmergency.longitude)}` : 'Not attached'}</dd></div>
              <div><dt>Received At</dt><dd>{formatIstTimestamp(activeEmergency.received_at)}</dd></div>
              <div><dt>Created At</dt><dd>{formatIstTimestamp(activeEmergency.created_at)}</dd></div>
              <div><dt>Resolved At</dt><dd>{formatIstTimestamp(activeEmergency.resolved_at)}</dd></div>
            </dl>
            <div className='ps5-notes-timeline'>
              <strong>Response &amp; investigation notes ({activeEmergencyNotes.length})</strong>
              {notesError && <p className='desk-muted'>Notes unavailable: {notesError}</p>}
              {activeEmergencyNotes.length === 0 ? (
                <p className='desk-muted'>No response notes recorded yet.</p>
              ) : (
                <ul>
                  {activeEmergencyNotes.map((n) => (
                    <li key={n.id}>
                      <span>{formatIstTimestamp(n.created_at)} · {String(n.actor_role ?? 'staff')} · {String(n.after_data?.status ?? '')}</span>
                      {typeof n.after_data?.note === 'string' && n.after_data.note.trim() && <p>{n.after_data.note}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </section>

      <section className='desk-panel'>
        <div className='desk-panel-head'>
          <div>
            <h2>Complaint &amp; emergency assignment</h2>
            <p>Assign or reassign cases to active Traffic Police officers and persist status + investigation notes</p>
          </div>
          <span className='desk-status'>{busy ? 'processing' : 'ready'}</span>
        </div>
        <div className='desk-form-grid'>
          <label className='desk-field'>
            Grievance UUID
            <input
              value={grievanceId}
              onChange={(e) => setGrievanceDraft({ forExternalId: externalGrievanceId, value: e.target.value })}
              placeholder='Click Open details or Use ID on a complaint'
            />
          </label>
          <label className='desk-field'>
            Complaint status
            <select value={grievanceStatus} onChange={(e) => setGrievanceStatus(e.target.value)}>
              {['submitted', 'under_review', 'action_required', 'resolved', 'rejected'].map((s) => (
                <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>
              ))}
            </select>
          </label>
          <label className='desk-field'>
            Assign / Reassign police officer
            <select value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)}>
              <option value=''>-- Keep current assignee --</option>
              {assignees.map((officer) => (
                <option key={officer.id} value={officer.id}>
                  {officer.display_name} ({officer.role}{officer.email ? ` · ${officer.email}` : ''})
                </option>
              ))}
            </select>
          </label>
          <label className='desk-field'>
            Investigation / public update note
            <input
              value={grievanceNote}
              onChange={(e) => setGrievanceNote(e.target.value)}
              placeholder='Add assignment or investigation note...'
            />
          </label>
          {selectedGrievanceExistingAssignee && assignedTo && selectedGrievanceExistingAssignee !== assignedTo && (
            <p className='desk-help'>Reassigning complaint from {resolveAssigneeLabel(selectedGrievanceExistingAssignee, assigneeById)} to {resolveAssigneeLabel(assignedTo, assigneeById)}.</p>
          )}
          <div className='desk-action-row'>
            <button
              type='button'
              className='desk-button'
              disabled={busy}
              onClick={() => {
                const trimmedId = grievanceId.trim()
                if (!trimmedId) { setMsg('Select a complaint first or enter a valid Grievance UUID.'); return }
                if (!UUID_CASE_PATTERN.test(trimmedId)) { setMsg('Enter a valid Grievance UUID.'); return }
                if (assignedTo.trim() && !UUID_CASE_PATTERN.test(assignedTo.trim())) { setMsg('Selected officer UUID is invalid.'); return }
                void run({
                  action: 'update_grievance',
                  grievanceId: trimmedId,
                  status: grievanceStatus,
                  ...(assignedTo.trim() ? { assignedTo: assignedTo.trim() } : {}),
                  ...(grievanceNote.trim() ? { note: grievanceNote.trim() } : {}),
                }, () => setGrievanceNote(''))
              }}
            >
              {busy ? 'Saving…' : 'Update & assign complaint'}
            </button>
          </div>

          <div className='desk-subdivider' />

          <label className='desk-field'>
            Emergency report UUID
            <input
              value={emergencyId}
              onChange={(e) => setEmergencyDraft({ forExternalId: externalEmergencyId, value: e.target.value })}
              placeholder='Click Open details or Use ID on an emergency alert'
            />
          </label>
          <label className='desk-field'>
            Emergency status
            <select value={emergencyStatus} onChange={(e) => setEmergencyStatus(e.target.value)}>
              {['reported', 'received', 'investigating', 'resolved'].map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className='desk-field'>
            Assign / Reassign police responder
            <select value={responderId} onChange={(e) => setResponderId(e.target.value)}>
              <option value=''>-- Keep current police responder --</option>
              {policeResponders.map((officer) => (
                <option key={officer.id} value={officer.id}>
                  {officer.display_name} (police{officer.email ? ` · ${officer.email}` : ''})
                </option>
              ))}
            </select>
          </label>
          <label className='desk-field'>
            Response / investigation note
            <input
              value={emergencyNote}
              onChange={(e) => setEmergencyNote(e.target.value)}
              placeholder='Record dispatch, acknowledgement, or field update note...'
            />
          </label>
          {!assigneesLoading && policeResponders.length === 0 && (
            <p className='desk-help'>No active Traffic Police users found yet. Provision a Police role in Admin → Users before assigning an emergency responder.</p>
          )}
          {selectedEmergencyExistingResponder && responderId && selectedEmergencyExistingResponder !== responderId && (
            <p className='desk-help'>Reassigning emergency alert from {resolveAssigneeLabel(selectedEmergencyExistingResponder, assigneeById)} to {resolveAssigneeLabel(responderId, assigneeById)}.</p>
          )}
          <div className='desk-action-row'>
            <button
              type='button'
              className='desk-button'
              disabled={busy}
              onClick={() => {
                const trimmedId = emergencyId.trim()
                if (!trimmedId) { setMsg('Select an emergency report first or enter a valid Emergency report UUID.'); return }
                if (!UUID_CASE_PATTERN.test(trimmedId)) { setMsg('Enter a valid Emergency report UUID.'); return }
                if (responderId.trim() && !UUID_CASE_PATTERN.test(responderId.trim())) { setMsg('Selected police responder UUID is invalid.'); return }
                void run({
                  action: 'update_emergency',
                  emergencyId: trimmedId,
                  status: emergencyStatus,
                  ...(responderId.trim() ? { assignedResponderId: responderId.trim() } : {}),
                  ...(emergencyNote.trim() ? { note: emergencyNote.trim() } : {}),
                }, () => setEmergencyNote(''))
              }}
            >
              {busy ? 'Saving…' : 'Update & assign emergency'}
            </button>
          </div>
        </div>
        {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
      </section>

      <CaseDemoSection />
    </div>
  )
}

export function AdminReportsPanel() {
  const [summary, setSummary] = useState<OperationalSummary | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshTick, setRefreshTick] = useState(0)

  useEffect(() => {
    let active = true
    const runFetch = async () => {
      try {
        const res = await invokeAdminOp({ action: 'operational_summary' })
        if (active) {
          setSummary((res.summary ?? {}) as OperationalSummary)
          setError('')
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'District operational summary is unavailable.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void runFetch()
    return () => { active = false }
  }, [refreshTick])

  return (
    <div className='desk-stack'>
      <section className='desk-panel'>
        <div className='desk-panel-head'>
          <div><h2>Live district operational report</h2><p>Aggregated via trusted `admin-operations` RPC — zero fabricated figures</p></div>
          <div className='desk-panel-tools'><button type='button' className='desk-refresh' onClick={() => { setLoading(true); setRefreshTick((t) => t + 1) }}>Refresh</button><span className='desk-status'>{loading ? 'loading' : error ? 'unavailable' : 'live'}</span></div>
        </div>
        {loading && !summary && <p className='desk-muted'>Loading operational report…</p>}
        {error && <div className='desk-inline-error'><strong>Reporting unavailable</strong><span>{error}</span><button type='button' className='desk-refresh' onClick={() => { setLoading(true); setRefreshTick((t) => t + 1) }}>Retry</button></div>}
      </section>
      {summary && !error && <AdminCharts summary={summary} />}
    </div>
  )
}

export interface VerificationEmailDelivery {
  notificationId: string
  kind: 'driver' | 'vehicle'
  entityType: 'drivers' | 'vehicles'
  entityId: string
  status: 'sent' | 'delivered' | 'pending' | 'failed'
  alreadySent: boolean
  attemptCount: number
  providerName: string | null
  providerReference: string | null
  lastErrorCode: string | null
  recipientName: string
  recipientEmailMasked: string | null
  vehicleRegistrationNumber: string | null
  attemptedAt: string | null
  deliveredAt: string | null
  nextAttemptAt: string | null
  createdAt: string | null
}

function getEmailDeliveryLabel(status: VerificationEmailDelivery['status']): { text: string; badgeClass: string } {
  if (status === 'sent' || status === 'delivered') return { text: 'Email sent successfully', badgeClass: 'ps5-badge-verified' }
  if (status === 'pending') return { text: 'Email pending', badgeClass: 'ps5-badge-warning' }
  return { text: 'Email delivery failed', badgeClass: 'ps5-badge-danger' }
}

export function AdminVerificationEmailPanel({
  refreshToken,
  latestDelivery,
  onCompleted,
  onDeliveryUpdated,
}: {
  refreshToken: number
  latestDelivery: VerificationEmailDelivery | null
  onCompleted: () => void
  onDeliveryUpdated: (next: VerificationEmailDelivery | null) => void
}) {
  const [deliveries, setDeliveries] = useState<VerificationEmailDelivery[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [actionMessage, setActionMessage] = useState('')
  const [localRefreshTick, setLocalRefreshTick] = useState(0)

  useEffect(() => {
    let active = true
    const runFetch = async () => {
      if (!supabase) {
        if (active) {
          setLoadError('Supabase configuration is unavailable.')
          setLoading(false)
        }
        return
      }
      try {
        const result = await invokeAuthenticatedEdgeFunction(supabase, 'driver-vehicle-admin', {
          action: 'admin_list_verification_emails',
        })
        if (!active) return
        if (result.error) {
          setLoadError(result.errorMessage || 'Verification email log is unavailable.')
        } else {
          const payload = (result.data ?? {}) as { deliveries?: unknown }
          setDeliveries(Array.isArray(payload.deliveries) ? (payload.deliveries as VerificationEmailDelivery[]) : [])
          setLoadError('')
        }
      } catch (err) {
        if (active) setLoadError(err instanceof Error ? err.message : 'Verification email log is unavailable.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void runFetch()
    return () => { active = false }
  }, [refreshToken, localRefreshTick])

  const retryEmail = async (notificationId: string) => {
    if (!supabase || !notificationId || retryingId) return
    setRetryingId(notificationId)
    setActionMessage('')
    try {
      const result = await invokeAuthenticatedEdgeFunction(supabase, 'driver-vehicle-admin', {
        action: 'admin_retry_verification_email',
        notificationId,
      })
      if (result.error) {
        setActionMessage('Request did not complete: ' + (result.errorMessage || 'Email retry failed.'))
        return
      }
      const payload = (result.data ?? {}) as { emailDelivery?: VerificationEmailDelivery }
      if (payload.emailDelivery) {
        onDeliveryUpdated(payload.emailDelivery)
        const label = getEmailDeliveryLabel(payload.emailDelivery.status)
        setActionMessage(`Operation completed: ${label.text}.`)
      } else {
        setActionMessage('Operation completed: ' + summarizeActionResponse(payload))
      }
      setLocalRefreshTick((t) => t + 1)
      onCompleted()
    } finally {
      setRetryingId(null)
    }
  }

  const latestLabel = latestDelivery ? getEmailDeliveryLabel(latestDelivery.status) : null

  return (
    <section className='desk-panel'>
      <div className='desk-panel-head'>
        <div>
          <h2>Approval email notifications</h2>
          <p>Tracks driver and vehicle registration approval emails separately with deduplication and retry support</p>
        </div>
        <div className='desk-panel-tools'>
          <button
            type='button'
            className='desk-refresh'
            onClick={() => { setLoading(true); setLocalRefreshTick((t) => t + 1) }}
          >
            Refresh
          </button>
          <span className='desk-status'>{loading ? 'loading' : loadError ? 'unavailable' : `${deliveries.length} tracked`}</span>
        </div>
      </div>

      {latestDelivery && latestLabel && (
        <div className={`ps5-email-callout ${latestLabel.badgeClass}`} role='status'>
          <div>
            <strong>Approval successful. {latestLabel.text}.</strong>
            <p>
              {latestDelivery.kind === 'vehicle'
                ? `Vehicle registration (${latestDelivery.vehicleRegistrationNumber || latestDelivery.entityId})`
                : `Driver registration (${latestDelivery.entityId})`}
              {latestDelivery.recipientEmailMasked ? ` · Recipient: ${latestDelivery.recipientEmailMasked}` : ''}
              {` · Attempts: ${latestDelivery.attemptCount}`}
              {latestDelivery.lastErrorCode ? ` · Reason: ${latestDelivery.lastErrorCode}` : ''}
            </p>
          </div>
          {(latestDelivery.status === 'pending' || latestDelivery.status === 'failed') && latestDelivery.notificationId && (
            <button
              type='button'
              className='desk-button desk-button-secondary'
              disabled={Boolean(retryingId)}
              onClick={() => void retryEmail(latestDelivery.notificationId)}
            >
              {retryingId === latestDelivery.notificationId ? 'Retrying…' : 'Retry email'}
            </button>
          )}
        </div>
      )}

      {actionMessage && (
        <div className={actionMessage.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>
          {actionMessage}
        </div>
      )}

      {loadError ? (
        <div className='desk-inline-error'>
          <strong>Email delivery log unavailable</strong>
          <span>{loadError}</span>
          <button type='button' className='desk-refresh' onClick={() => { setLoading(true); setLocalRefreshTick((t) => t + 1) }}>Retry</button>
        </div>
      ) : loading && deliveries.length === 0 ? (
        <p className='desk-muted'>Loading verification email delivery status…</p>
      ) : deliveries.length === 0 ? (
        <div className='desk-empty'>
          <strong>No approval emails recorded yet</strong>
          <p>When a driver or vehicle registration is approved, its email notification status and delivery attempts appear here.</p>
        </div>
      ) : (
        <div className='desk-table-wrap'>
          <table>
            <thead>
              <tr>
                <th>Event</th>
                <th>Recipient</th>
                <th>Target</th>
                <th>Email status</th>
                <th>Attempts</th>
                <th>Provider</th>
                <th>Error</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((entry) => {
                const badge = getEmailDeliveryLabel(entry.status)
                const canRetry = entry.status === 'pending' || entry.status === 'failed'
                return (
                  <tr key={entry.notificationId}>
                    <td>{entry.kind === 'vehicle' ? 'Vehicle approval' : 'Driver approval'}</td>
                    <td>{entry.recipientEmailMasked ? `${entry.recipientName} (${entry.recipientEmailMasked})` : entry.recipientName}</td>
                    <td>{entry.vehicleRegistrationNumber || entry.entityId}</td>
                    <td><span className={`ps5-status-pill ${badge.badgeClass}`}>{badge.text}</span></td>
                    <td>{entry.attemptCount}</td>
                    <td>{entry.providerName || 'unconfigured'}</td>
                    <td>{entry.lastErrorCode || '—'}</td>
                    <td>
                      {canRetry ? (
                        <button
                          type='button'
                          className='desk-row-select'
                          disabled={Boolean(retryingId)}
                          onClick={() => void retryEmail(entry.notificationId)}
                        >
                          {retryingId === entry.notificationId ? 'Retrying…' : 'Retry email'}
                        </button>
                      ) : 'Delivered'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { AdminCharts, type OperationalSummary } from '../common/AdminCharts'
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
  )
}

export function AdminCasesPanel({ selectedRowId, selectedTable, onCompleted }: { selectedRowId: string; selectedTable: string; onCompleted: () => void }) {
  const [grievanceIdInput, setGrievanceIdInput] = useState<string | null>(null)
  const [grievanceStatus, setGrievanceStatus] = useState('under_review')
  const [assignedTo, setAssignedTo] = useState('')
  const [note, setNote] = useState('')
  const [emergencyIdInput, setEmergencyIdInput] = useState<string | null>(null)
  const [emergencyStatus, setEmergencyStatus] = useState('received')
  const [responderId, setResponderId] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const grievanceId = grievanceIdInput ?? (selectedTable === 'grievances' ? selectedRowId : '')
  const emergencyId = emergencyIdInput ?? (selectedTable === 'emergency_reports' ? selectedRowId : '')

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
      <div className='desk-panel-head'><div><h2>Complaint & emergency assignment</h2><p>Assign cases to active traffic police officers</p></div><span className='desk-status'>{busy ? 'processing' : 'ready'}</span></div>
      <div className='desk-form-grid'>
        <label className='desk-field'>Grievance UUID<input value={grievanceId} onChange={(e) => setGrievanceIdInput(e.target.value)} placeholder='Click Use ID on a complaint above' /></label>
        <label className='desk-field'>Status<select value={grievanceStatus} onChange={(e) => setGrievanceStatus(e.target.value)}>{['submitted', 'under_review', 'action_required', 'resolved', 'rejected'].map((s) => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}</select></label>
        <label className='desk-field'>Assign to Police/Admin UUID (optional)<input value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)} /></label>
        <label className='desk-field'>Public update note<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => {
            if (!grievanceId.trim()) { setMsg('Enter a grievance UUID.'); return }
            void run({ action: 'update_grievance', grievanceId: grievanceId.trim(), status: grievanceStatus, ...(assignedTo.trim() ? { assignedTo: assignedTo.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) })
          }}>Update & assign complaint</button>
        </div>
        <div className='desk-subdivider' />
        <label className='desk-field'>Emergency report UUID<input value={emergencyId} onChange={(e) => setEmergencyIdInput(e.target.value)} placeholder='Click Use ID on an emergency report above' /></label>
        <label className='desk-field'>Emergency status<select value={emergencyStatus} onChange={(e) => setEmergencyStatus(e.target.value)}>{['reported', 'received', 'investigating', 'resolved'].map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
        <label className='desk-field'>Assign police responder UUID (optional)<input value={responderId} onChange={(e) => setResponderId(e.target.value)} /></label>
        <div className='desk-action-row'>
          <button type='button' className='desk-button' disabled={busy} onClick={() => {
            if (!emergencyId.trim()) { setMsg('Enter an emergency report UUID.'); return }
            void run({ action: 'update_emergency', emergencyId: emergencyId.trim(), status: emergencyStatus, ...(responderId.trim() ? { assignedResponderId: responderId.trim() } : {}) })
          }}>Update & assign emergency</button>
        </div>
      </div>
      {msg && <div className={msg.startsWith('Operation completed:') ? 'desk-response' : 'desk-inline-error'} role='status'>{msg}</div>}
    </section>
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

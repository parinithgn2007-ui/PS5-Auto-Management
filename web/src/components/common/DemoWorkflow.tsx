import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { RoleKey } from '../../types/navigation'
import { roleConfig } from '../../types/navigation'
import {
  acceptDemoBooking,
  cancelDemoPassengerBooking,
  confirmDemoOffer,
  createDemoBooking,
  declineDemoDriverOffer,
  emptyDemoState,
  issueDemoPickupCode,
  readDemoState,
  rejectDemoDriverOffer,
  subscribeDemoState,
  updateDemoState,
  verifyDemoPickupCode,
  withdrawDemoDriverOffer,
} from './demo-workflow-store'
import type { DemoState } from './demo-workflow-store'
import { createClientUuid } from './edge-function-utils'
import { DEMO_ADMIN_FARE_RECEIPTS } from './demo-fare-receipts'
import { policeDemoSections } from './police-demo-content'
import { driverDemoSections, passengerDemoSections } from './role-demo-content'

const adminDemoSections: Record<string, { title: string; action: string; rows: Array<[string, string, string]> }> = {
  '': { title: 'Overview · illustrative district snapshot', action: 'Add local overview note', rows: [['Demo registrations', 'Sample total', 'Illustrative only'], ['Demo reviews', 'Sample queue', 'No real verification'], ['Demo service cases', 'Sample summary', 'No real complaints']] },
  users: { title: 'User management · sample directory', action: 'Add local account review note', rows: [['DEMO-U-001', 'Sample passenger account', 'Passenger · illustrative'], ['DEMO-U-002', 'Sample driver account', 'Driver · illustrative']] },
  verification: { title: 'Driver and vehicle verification · sample queue', action: 'Add local review note', rows: [['DEMO-D-001', 'Sample driver record', 'Pending · demo only'], ['DEMO-V-001', 'Sample vehicle record', 'Pending · demo only']] },
  fares: { title: 'Fare policy · sample proposal', action: 'Add local fare proposal note', rows: [['DEMO-F-02', 'District fare policy draft', 'Not approved or active'], ['Approved baseline', '₹40 / first 1.5 km', '30% night surcharge · 10 km limit']] },
  stands: { title: 'Auto stands · sample directory', action: 'Add local stand note', rows: [['DEMO-ST-001', 'Sample Central Stand', 'Illustrative location'], ['DEMO-ST-002', 'Sample Market Stand', 'Illustrative location']] },
  rides: { title: 'Fare Receipts (Admin Oversight) · DEMO samples', action: 'Add local ride observation', rows: DEMO_ADMIN_FARE_RECEIPTS.map((r) => [r.receiptId, `${r.distanceKm} km · ₹${r.totalFareInr} (${r.paymentMethod})`, `${r.demoLabel} · ${r.paymentStatus} · ${r.rideStatus}`]) },
  cases: { title: 'Complaints and emergencies · sample queue', action: 'Add local case note', rows: [['DEMO-C-001', 'Sample complaint', 'Demo queue only'], ['DEMO-E-001', 'Sample emergency report', 'No responder or outcome implied']] },
  reports: { title: 'Reports · illustrative preview', action: 'Add local report note', rows: [['DEMO-REPORT-01', 'Sample service summary', 'Not derived from live records'], ['Data boundary', 'No live report endpoint', 'Use authorized backend reporting']] },
  'audit-logs': { title: 'Audit logs · local walkthrough', action: 'Add local audit walkthrough note', rows: [['DEMO-A-001', 'Illustrative event label', 'Not a real audit event'], ['Integrity', 'Live audit records are read-only', 'This note stays in demo storage']] },
}

function AdminDemoSection({ section, note, setNote, onAdd }: { section: string; note: string; setNote: (value: string) => void; onAdd: (message: string) => void }) {
  const sample = adminDemoSections[section] ?? adminDemoSections['']
  return <div className='desk-demo-step'>
    <div className='desk-panel-head'><div><h3>{sample.title}</h3><p>DEMO MODE · illustrative sample data · not Supabase records</p></div><span className='demo-mode-chip'>Local only</span></div>
    <div className='desk-table-wrap'><table><thead><tr><th>Reference</th><th>Sample item</th><th>Demo state</th></tr></thead><tbody>{sample.rows.map(([reference, label, status]) => <tr key={reference}><td>{reference}</td><td>{label}</td><td>{status}</td></tr>)}</tbody></table></div>
    <label className='desk-field'>Local walkthrough note<input value={note} onChange={(event) => setNote(event.target.value)} placeholder='Optional note for this demo section' /></label>
    <button className='desk-button' onClick={() => { if (note.trim()) onAdd(sample.action + ': ' + note.trim()) }}>Save local demo note</button>
    <p className='desk-help'>This action only adds a note to the browser’s local demo timeline. It cannot change a user, verification decision, fare policy, stand, ride, case, report, or audit record.</p>
  </div>
}

function PoliceDemoSection({ section, note, setNote, onAdd }: { section: string; note: string; setNote: (value: string) => void; onAdd: (message: string) => void }) {
  const [qrInput, setQrInput] = useState('')
  const [qrResult, setQrResult] = useState('')
  const content = policeDemoSections[section] ?? policeDemoSections['']
  return <div className='desk-demo-step'>
    <div className='desk-panel-head'><div><h3>{content.title}</h3><p>DEMO MODE · illustrative police workspace · no real police action</p></div><span className='demo-mode-chip'>Local sample</span></div>
    <p>{content.description}</p>
    {section === '' && <div className='desk-metric-grid police-demo-summary'>{content.rows.map((row) => <article className='desk-metric' key={row.reference}><span>Sample pending task</span><strong>{row.reference}</strong><small>{row.subject}</small></article>)}</div>}
    <div className='desk-table-wrap'><table><thead><tr><th>Demo reference</th><th>Illustrative record</th><th>Sample information</th></tr></thead><tbody>{content.rows.map((row) => <tr key={row.reference}><td>{row.reference}</td><td>{row.subject}</td><td>{row.detail}</td></tr>)}</tbody></table></div>
    {content.qrMode ? <div className='desk-form-grid'>
      <label className='desk-field'>Demo input (not a real QR token)<input value={qrInput} onChange={(event) => setQrInput(event.target.value)} placeholder='Type sample text' /></label>
      <button className='desk-button' onClick={() => { setQrResult(qrInput.trim() ? 'DEMO MODE: simulated response only; no QR token was sent or verified.' : 'DEMO MODE: enter sample text to see the simulated response.') }} type='button'>Simulate QR verification response</button>
      {qrResult && <p className='desk-response' role='status'>{qrResult}</p>}
    </div> : <>
      <label className='desk-field'>Local walkthrough note<input value={note} onChange={(event) => setNote(event.target.value)} placeholder='Optional note; stored in local demo timeline only' /></label>
      <button className='desk-button' onClick={() => { if (note.trim()) onAdd(content.action + ': ' + note.trim()) }} type='button'>{content.action}</button>
    </>}
    <p className='desk-help'>Sample records and actions stay local to this browser. No document, permit, QR credential, inspection, complaint, or emergency record is changed.</p>
  </div>
}

function RoleDemoSection({ role, section, note, setNote, online, onAdd }: { role: 'driver' | 'passenger'; section: string; note: string; setNote: (value: string) => void; online: boolean; onAdd: (message: string) => void }) {
  const content = (role === 'driver' ? driverDemoSections : passengerDemoSections)[section]
  if (!content) return <div className='desk-empty'><strong>Demo section unavailable</strong><p>No demo content is configured for this route.</p></div>
  return <div className='desk-demo-step'>
    <div className='desk-panel-head'><div><h3>{content.title}</h3><p>DEMO MODE · illustrative sample data · not live account records</p></div><span className='demo-mode-chip'>Local only</span></div>
    <p>{content.description}</p>
    <div className='desk-table-wrap'><table><thead><tr><th>Demo reference</th><th>Illustrative item</th><th>Sample state</th></tr></thead><tbody>{content.rows.map(([reference, item, sampleState]) => <tr key={reference}><td>{reference}</td><td>{item}</td><td>{reference === 'DEMO-PRESENCE' ? online ? 'Online in this browser demo only' : 'Offline in this browser demo only' : sampleState}</td></tr>)}</tbody></table></div>
    {content.action && <><label className='desk-field'>Local walkthrough note<input value={note} onChange={(event) => setNote(event.target.value)} placeholder='Optional note; local demo timeline only' /></label><button className='desk-button' onClick={() => { if (note.trim()) onAdd(content.action + ': ' + note.trim()) }} type='button'>{content.action}</button></>}
  </div>
}

function useDemoState() {
  const [state, setState] = useState<DemoState>(readDemoState)
  useEffect(() => {
    return subscribeDemoState(() => setState(readDemoState()))
  }, [])
  const update = useCallback((change: (current: DemoState) => DemoState) => {
    const result = updateDemoState(change)
    setState(result.state)
    return result.persisted
  }, [])
  return [state, update] as const
}

export function DemoWorkflow({ role, section }: { role: RoleKey; section: string }) {
  const [state, update] = useDemoState()
  const [pickup, setPickup] = useState('')
  const [destination, setDestination] = useState('')
  const [note, setNote] = useState('')
  const [otpInput, setOtpInput] = useState('')
  const [result, setResult] = useState('')
  const ride = state.ride

  const addEvent = (message: string) => update((current) => ({
    ...current,
    events: [{ id: createClientUuid(), role, message, at: new Date().toISOString() }, ...current.events].slice(0, 12),
  }))
  const createBooking = (event: FormEvent) => {
    event.preventDefault()
    if (!pickup.trim() || !destination.trim()) return
    const saved = update((current) => createDemoBooking(current, pickup, destination, createClientUuid(), new Date().toISOString()))
    setResult(saved ? 'DEMO MODE: Local request saved for the other role previews. No real driver was contacted and no fare was calculated.' : 'DEMO MODE: Browser storage is unavailable. This request is visible only in this current page.')
  }

  return <section className='demo-workbench'>
    <div className='demo-workbench-head'><div><p className='desk-eyebrow'>DEMO MODE · LOCAL BROWSER STATE</p><h2>{roleConfig[role].shortLabel} · {roleConfig[role].items.find((item) => item.path === section)?.label || 'Overview'}</h2><p>Actions stay in this browser. They do not create Supabase records or represent real verification, GPS, notifications, or payment.</p></div><span className='demo-mode-chip'>Simulation only</span></div>
    {role === 'passenger' && section === 'book' && <form className='desk-form-grid' onSubmit={createBooking}>
      <label className='desk-field'>Pickup description<input value={pickup} onChange={(event) => setPickup(event.target.value)} required /></label>
      <label className='desk-field'>Destination description<input value={destination} onChange={(event) => setDestination(event.target.value)} required /></label>
      <button className='desk-button' type='submit'>Create local demo request</button><p className='desk-help'>No client fare math is performed. Trusted routing and fare calculation require the backend.</p>
    </form>}
    {role === 'driver' && (section === 'ride-requests' || section === '') && <div className='desk-demo-step'><h3>DEMO MODE · Driver request inbox</h3>{ride?.status === 'requested' ? <><p>Local demo request: {ride.pickup} to {ride.destination}</p><div className='desk-action-row'><button className='desk-button' onClick={() => update((current) => acceptDemoBooking(current, createClientUuid(), new Date().toISOString()))}>Simulate driver acceptance</button><button className='desk-button desk-button-secondary' onClick={() => update((current) => declineDemoDriverOffer(current, createClientUuid(), new Date().toISOString()))}>Simulate driver decline (next candidate)</button></div></> : ride?.status === 'driver_accepted' ? <><p>Shared request accepted locally and waiting for passenger confirmation.</p><button className='desk-button desk-button-secondary' onClick={() => update((current) => withdrawDemoDriverOffer(current, createClientUuid(), new Date().toISOString()))}>Simulate driver withdrawal before confirmation</button></> : ride ? <p>Shared demo booking status: <strong>{ride.status.replaceAll('_', ' ')}</strong>. No pending request is available for acceptance.</p> : <p>No local demo request is waiting for a driver.</p>}</div>}
    {role === 'passenger' && section === 'bookings' && <div className='desk-demo-step'>
      {!ride && <p>No local demo booking yet. Start in Book a Ride.</p>}
      {ride && <><p>Demo booking <code>{ride.id.slice(0, 8)}</code> · <span className='desk-status'>{ride.status.replaceAll('_', ' ')}</span></p><p>{ride.pickup} to {ride.destination}</p>
        {ride.status === 'requested' && <button className='desk-button desk-button-secondary' onClick={() => update((current) => cancelDemoPassengerBooking(current, createClientUuid(), new Date().toISOString()))}>Simulate cancellation before driver acceptance</button>}
        {ride.status === 'driver_accepted' && <div className='desk-action-row'><button className='desk-button' onClick={() => update((current) => confirmDemoOffer(current, createClientUuid(), new Date().toISOString()))}>Simulate passenger confirmation</button><button className='desk-button desk-button-secondary' onClick={() => update((current) => rejectDemoDriverOffer(current, createClientUuid(), new Date().toISOString()))}>Simulate rejecting driver (re-offer)</button></div>}
        {ride.status === 'confirmed' && <button className='desk-button' onClick={() => { const bytes = new Uint32Array(1); crypto.getRandomValues(bytes); const code = String(bytes[0] % 1000000).padStart(6, '0'); update((current) => issueDemoPickupCode(current, createClientUuid(), code, new Date().toISOString())) }}>Create demo-only pickup code</button>}
        {ride.status === 'otp_issued' && <p>Demo-only code: <strong>{ride.otp}</strong>. This is not a real OTP.{ride.otpLocked ? ' (Locked after 5 failed checks)' : ''}</p>}
      </>}
      <p className='desk-help'>UPI remains blocked by fare timing. Cash collection and ride completion are not simulated as successful.</p>
    </div>}
    {role === 'driver' && section === 'rides' && <div className='desk-demo-step'>
      {ride?.status === 'otp_issued' ? (ride.otpLocked ? <p>Demo pickup code locked locally after 5 incorrect attempts. Clear or restart the local demo to try again.</p> : <><p>Enter the demo-only pickup code shown in the passenger demo booking. Attempts used: {ride.otpAttempts ?? 0}/5.</p><label className='desk-field'>Demo code<input value={otpInput} onChange={(event) => setOtpInput(event.target.value)} inputMode='numeric' maxLength={6} /></label><button className='desk-button' onClick={() => { const matched = otpInput === ride.otp; update((current) => verifyDemoPickupCode(current, otpInput, createClientUuid(), new Date().toISOString())); setResult(matched ? 'Demo code matched locally. No real ride state changed.' : 'Demo code did not match.') }}>Check demo code</button></>) : <p>{ride?.status === 'in_progress' ? 'Local demo state is in progress. No GPS is available and completion is not simulated.' : 'No local demo pickup code is ready.'}</p>}
    </div>}
    {role === 'driver' && section === 'availability' && <div className='desk-demo-step'><p>Local demo availability: <strong>{state.online ? 'online in demo only' : 'offline in demo only'}</strong></p><div className='desk-action-row'><button className='desk-button' onClick={() => update((current) => ({ ...current, online: true, events: [{ id: createClientUuid(), role, message: 'Demo availability changed locally; no GPS or backend update occurred.', at: new Date().toISOString() }, ...current.events].slice(0, 12) }))}>Set demo online</button><button className='desk-button desk-button-secondary' onClick={() => update((current) => ({ ...current, online: false, events: [{ id: createClientUuid(), role, message: 'Demo availability set offline locally.', at: new Date().toISOString() }, ...current.events].slice(0, 12) }))}>Set demo offline</button></div></div>}
    {role === 'police' && <PoliceDemoSection section={section} note={note} setNote={setNote} onAdd={(message) => { addEvent(message); setResult('DEMO MODE: Added to local browser timeline only.') }} />}
    {role === 'admin' && <AdminDemoSection section={section} note={note} setNote={setNote} onAdd={(message) => { addEvent(message); setResult('DEMO MODE: Added to the local browser timeline only.') }} />}
    {(role === 'driver' || role === 'passenger') && <RoleDemoSection role={role} section={section} note={note} setNote={setNote} online={state.online} onAdd={(message) => { addEvent(message); setResult('DEMO MODE: Added to the local browser timeline only.') }} />}
    {role === 'driver' && section === 'night-permit' && <div className='desk-demo-step'><p>Permit status is never simulated as approved. Live decisions are police-only.</p></div>}
    {result && <p className='desk-response' role='status'>{result}</p>}
    <div className='desk-demo-ride'><h3>DEMO MODE · Shared local demo ride</h3>{ride ? <p><span className='desk-status'>{ride.status.replaceAll('_', ' ')}</span> · {ride.pickup} to {ride.destination}</p> : <p>No demo booking has been created.</p>}<button className='desk-button desk-button-secondary' onClick={() => { const saved = update(() => emptyDemoState()); setResult(saved ? 'DEMO MODE: Shared local demo state cleared.' : 'DEMO MODE: Browser storage was unavailable while clearing this page state.') }}>Clear local demo</button></div>
    <div className='desk-demo-timeline'><h3>Local demonstration timeline</h3>{state.events.length ? state.events.map((event) => <div key={event.id}><span>{roleConfig[event.role].shortLabel}</span><p>{event.message}</p><time>{new Date(event.at).toLocaleString()}</time></div>) : <p>No local demo actions yet.</p>}</div>
  </section>
}


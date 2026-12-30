import { useState } from 'react'
import { DEMO_COMPLAINTS, DEMO_EMERGENCIES, type DemoCaseComplaint, type DemoCaseEmergency } from '../common/demo-cases'

export function CaseDemoSection() {
  const [selectedDemo, setSelectedDemo] = useState<
    | { kind: 'complaint'; record: DemoCaseComplaint }
    | { kind: 'emergency'; record: DemoCaseEmergency }
    | null
  >(null)

  return (
    <section className='desk-panel ps5-demo-cases-panel' aria-label='Demo complaints and emergency alerts'>
      <div className='desk-panel-head'>
        <div>
          <h2>Complaints &amp; Emergencies · DEMO Records (4 Samples)</h2>
          <p>Clearly labelled illustrative cases kept strictly separate from live Supabase records — zero real dispatch or notifications triggered</p>
        </div>
        <span className='demo-mode-chip'>DEMO ONLY · 2 complaints + 2 emergencies</span>
      </div>

      <div className='ps5-receipts-grid'>
        {DEMO_COMPLAINTS.map((complaint) => (
          <article className='ps5-receipt-card' key={complaint.id} data-demo-case={complaint.id}>
            <div className='ps5-receipt-head'>
              <div>
                <p className='desk-eyebrow'>DEMO COMPLAINT · {complaint.id}</p>
                <h3>{complaint.categoryLabel}</h3>
                <p className='ps5-receipt-subtitle'>{complaint.subject}</p>
              </div>
              <div className='ps5-receipt-badges'>
                <span className='demo-mode-chip'>{complaint.demoLabel}</span>
                <span className='ps5-status-pill ps5-badge-partial'>{complaint.assignmentLabel}</span>
              </div>
            </div>
            <dl className='ps5-receipt-meta'>
              <div><dt>Reference</dt><dd>{complaint.id}</dd></div>
              <div><dt>Category</dt><dd>{complaint.categoryLabel}</dd></div>
              {complaint.expectedFareInr !== null && (
                <div><dt>Expected fare</dt><dd>₹{complaint.expectedFareInr}</dd></div>
              )}
              <div><dt>Status</dt><dd>{complaint.assignmentLabel}</dd></div>
              <div><dt>Passenger</dt><dd>{complaint.passengerName}</dd></div>
              <div><dt>Driver</dt><dd>{complaint.driverDisplay}</dd></div>
              <div><dt>Assigned Officer</dt><dd>{complaint.assignedOfficerName}</dd></div>
            </dl>
            <div className='desk-action-row'>
              <button
                type='button'
                className='desk-row-select'
                onClick={() => setSelectedDemo({ kind: 'complaint', record: complaint })}
              >
                Open demo details
              </button>
            </div>
          </article>
        ))}

        {DEMO_EMERGENCIES.map((emergency) => (
          <article className='ps5-receipt-card' key={emergency.id} data-demo-case={emergency.id}>
            <div className='ps5-receipt-head'>
              <div>
                <p className='desk-eyebrow'>DEMO EMERGENCY ALERT · {emergency.id}</p>
                <h3>{emergency.reportType}</h3>
                <p className='ps5-receipt-subtitle'>{emergency.locationLabel}</p>
              </div>
              <div className='ps5-receipt-badges'>
                <span className='demo-mode-chip'>{emergency.demoLabel}</span>
                <span className='ps5-status-pill ps5-badge-danger'>{emergency.statusLabel}</span>
              </div>
            </div>
            <dl className='ps5-receipt-meta'>
              <div><dt>Reference</dt><dd>{emergency.id}</dd></div>
              <div><dt>Emergency type</dt><dd>{emergency.reportType}</dd></div>
              <div><dt>Alert status</dt><dd>{emergency.statusLabel}</dd></div>
              <div><dt>Reporter</dt><dd>{emergency.reporterName}</dd></div>
              <div><dt>Driver</dt><dd>{emergency.driverDisplay}</dd></div>
              <div><dt>Responder</dt><dd>{emergency.assignedResponderName}</dd></div>
            </dl>
            <div className='desk-action-row'>
              <button
                type='button'
                className='desk-row-select'
                onClick={() => setSelectedDemo({ kind: 'emergency', record: emergency })}
              >
                Open demo details
              </button>
            </div>
          </article>
        ))}
      </div>

      {selectedDemo && (
        <div className='ps5-case-detail' role='region' aria-label='Selected demo case details'>
          <div className='ps5-receipt-head'>
            <div>
              <span className='demo-mode-chip'>DEMO · Simulated record details (no database state)</span>
              <h3>
                {selectedDemo.kind === 'complaint'
                  ? `${selectedDemo.record.id} · ${selectedDemo.record.subject}`
                  : `${selectedDemo.record.id} · ${selectedDemo.record.reportType}`}
              </h3>
            </div>
            <button type='button' className='desk-refresh' onClick={() => setSelectedDemo(null)}>Close</button>
          </div>
          <p>{selectedDemo.record.description}</p>
          <p className='desk-help'>
            <strong>Simulated notes:</strong> {selectedDemo.record.notes.join(' ')}
          </p>
          <p className='desk-help'>Recorded: {selectedDemo.record.createdAtLabel}</p>
        </div>
      )}
    </section>
  )
}

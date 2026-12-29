export interface PoliceDemoRow {
  reference: string
  subject: string
  detail: string
}

export interface PoliceDemoSectionContent {
  title: string
  description: string
  action: string
  rows: PoliceDemoRow[]
  qrMode?: boolean
}

export const policeDemoSections: Record<string, PoliceDemoSectionContent> = {
  '': {
    title: 'Police activity summary',
    description: 'Illustrative task queue for a Traffic Police Officer. Counts and references below are demonstration samples, not district activity.',
    action: 'Add local overview note',
    rows: [
      { reference: 'DEMO-TASK-01', subject: 'Driver documents awaiting review', detail: 'Sample task · no real application' },
      { reference: 'DEMO-TASK-02', subject: 'Night permit review queue', detail: 'Sample task · no real decision' },
      { reference: 'DEMO-TASK-03', subject: 'Complaint triage', detail: 'Sample task · no real case action' },
    ],
  },
  drivers: {
    title: 'Driver records and document review',
    description: 'Sample driver registration, document expiry, and review information. No sample row represents a real person.',
    action: 'Add local driver review note',
    rows: [
      { reference: 'DEMO-D-014', subject: 'Sample driver registration', detail: 'License expiry 30 Jun 2027 · Sample review: awaiting' },
      { reference: 'DEMO-D-022', subject: 'Sample driver registration', detail: 'Identity document expiry 15 Feb 2028 · Sample review: needs follow-up' },
    ],
  },
  vehicles: {
    title: 'Vehicle registration and documents',
    description: 'Sample vehicle registration and document status. This screen does not approve or reject any real vehicle.',
    action: 'Add local vehicle review note',
    rows: [
      { reference: 'DEMO-KA-14-001', subject: 'Sample auto registration', detail: 'Insurance expiry 31 Mar 2027 · Sample review: awaiting' },
      { reference: 'DEMO-KA-14-002', subject: 'Sample auto registration', detail: 'Fitness certificate expiry 10 Aug 2027 · Sample review: documents noted' },
    ],
  },
  'night-permits': {
    title: 'Night permit applications',
    description: 'Sample permit applications show the requested window in Asia/Kolkata and an illustrative review state only.',
    action: 'Add local permit review note',
    rows: [
      { reference: 'DEMO-PERMIT-01', subject: 'Sample application · DEMO-KA-14-001', detail: 'Requested 22:00–06:00 IST · Sample status: submitted' },
      { reference: 'DEMO-PERMIT-02', subject: 'Sample application · DEMO-KA-14-002', detail: 'Requested 22:00–01:00 IST · Sample status: needs information' },
    ],
  },
  'qr-verification': {
    title: 'Opaque QR verification walkthrough',
    description: 'Enter any text to see a local simulated response. No credential is sent, decoded, or verified by a backend.',
    action: 'Add local QR walkthrough note',
    rows: [{ reference: 'DEMO-QR-ONLY', subject: 'Reserved demonstration marker', detail: 'Not a credential and cannot grant access' }],
    qrMode: true,
  },
  inspections: {
    title: 'Inspection records and outcomes',
    description: 'Illustrative inspection notes and outcomes. Local actions add walkthrough notes only; they do not create enforcement records.',
    action: 'Add local inspection walkthrough note',
    rows: [
      { reference: 'DEMO-INSP-08', subject: 'Sample vehicle document check', detail: 'Sample outcome: documents noted · no violation created' },
      { reference: 'DEMO-INSP-11', subject: 'Sample stand inspection', detail: 'Sample outcome: follow-up suggested · no enforcement action' },
    ],
  },
  complaints: {
    title: 'Complaints and emergency reports',
    description: 'Sample categories and statuses are for interface demonstration only. No complaint is submitted or escalated here.',
    action: 'Add local complaint triage note',
    rows: [
      { reference: 'DEMO-C-031', subject: 'Unsafe driving', detail: 'Sample complaint status: submitted' },
      { reference: 'DEMO-C-044', subject: 'Overcharging', detail: 'Sample complaint status: under review' },
      { reference: 'DEMO-E-005', subject: 'Emergency report', detail: 'Sample status: received · no responder implied' },
    ],
  },
}

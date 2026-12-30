export interface CaseAssigneeOption {
  id: string
  display_name: string
  email: string | null
  role: string
}

export interface EmergencyAuditNote {
  id: string
  actor_user_id: string | null
  actor_role: string | null
  action: string
  entity_id: string
  after_data: Record<string, unknown> | null
  created_at: string
}

export const UUID_CASE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function formatIstTimestamp(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return '—'
  const parsed = new Date(value)
  if (!Number.isFinite(parsed.getTime())) return String(value)
  return parsed.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export function resolveAssigneeLabel(
  userId: unknown,
  assigneeById: Map<string, CaseAssigneeOption>,
  unassignedLabel = 'Unassigned',
): string {
  if (typeof userId !== 'string' || !userId.trim()) return unassignedLabel
  const matched = assigneeById.get(userId.trim())
  if (!matched) return `Officer (${userId.slice(0, 8)})`
  return `${matched.display_name} (${matched.role})`
}

export function getCaseStatusBadgeClass(status: string): string {
  if (status === 'resolved') return 'ps5-badge-verified'
  if (status === 'rejected' || status === 'reported') return 'ps5-badge-danger'
  return 'ps5-badge-partial'
}

export interface DemoCaseComplaint {
  readonly id: 'PS5-DEMO-C001' | 'PS5-DEMO-C002'
  readonly demoLabel: 'DEMO'
  readonly isDemo: true
  readonly category: 'overcharging' | 'driver_behaviour'
  readonly categoryLabel: string
  readonly subject: string
  readonly description: string
  readonly expectedFareInr: number | null
  readonly status: 'submitted' | 'under_review'
  readonly assignmentLabel: string
  readonly passengerName: string
  readonly driverDisplay: string
  readonly assignedOfficerName: string
  readonly notes: readonly string[]
  readonly createdAtLabel: string
}

export interface DemoCaseEmergency {
  readonly id: 'PS5-DEMO-E001' | 'PS5-DEMO-E002'
  readonly demoLabel: 'DEMO'
  readonly isDemo: true
  readonly reportType: 'Accident' | 'Vehicle breakdown'
  readonly description: string
  readonly status: 'received'
  readonly statusLabel: 'Assigned' | 'Acknowledged'
  readonly reporterName: string
  readonly driverDisplay: string
  readonly assignedResponderName: string
  readonly locationLabel: string
  readonly notes: readonly string[]
  readonly createdAtLabel: string
}

export const DEMO_COMPLAINTS: readonly DemoCaseComplaint[] = [
  {
    id: 'PS5-DEMO-C001',
    demoLabel: 'DEMO',
    isDemo: true,
    category: 'overcharging',
    categoryLabel: 'Overcharging',
    subject: 'Overcharging above ₹160 expected fare (6 km daytime ride)',
    description: 'Simulated passenger report: driver requested ₹220 instead of the ₹160 approved base fare for a 6 km daytime journey.',
    expectedFareInr: 160,
    status: 'submitted',
    assignmentLabel: 'Assigned',
    passengerName: 'Meera Deshpande (Demo Passenger)',
    driverDisplay: 'Ramesh Gowda · KA14AB1234 (Demo Driver)',
    assignedOfficerName: 'SI Vikram Hegde (Demo Police)',
    notes: ['Simulated triage note: Assigned to Traffic Police for fare meter and receipt check. No real dispatch or notification triggered.'],
    createdAtLabel: '2026-12-30 · 09:15 AM IST (DEMO)',
  },
  {
    id: 'PS5-DEMO-C002',
    demoLabel: 'DEMO',
    isDemo: true,
    category: 'driver_behaviour',
    categoryLabel: 'Driver behaviour',
    subject: 'Driver behaviour complaint near Shivamogga Bus Stand',
    description: 'Simulated passenger report: passenger noted discourteous conduct and refusal to stop at the designated stand pickup bay.',
    expectedFareInr: null,
    status: 'under_review',
    assignmentLabel: 'Under review',
    passengerName: 'Arjun Bhat (Demo Passenger)',
    driverDisplay: 'Mahesh Naik · KA14EF4321 (Demo Driver)',
    assignedOfficerName: 'ASI Kavitha Rao (Demo Police)',
    notes: ['Simulated review note: Officer reviewing stand CCTV window and trip log. Local demonstration record only.'],
    createdAtLabel: '2026-12-30 · 08:40 AM IST (DEMO)',
  },
] as const

export const DEMO_EMERGENCIES: readonly DemoCaseEmergency[] = [
  {
    id: 'PS5-DEMO-E001',
    demoLabel: 'DEMO',
    isDemo: true,
    reportType: 'Accident',
    description: 'Simulated emergency alert: minor auto-rickshaw fender collision near BH Road junction; no real responder dispatched.',
    status: 'received',
    statusLabel: 'Assigned',
    reporterName: 'Priya Sharma (Demo Passenger)',
    driverDisplay: 'Suresh Shetty · KA14CD5678 (Demo Driver)',
    assignedResponderName: 'Inspector Kiran Gowda (Demo Police)',
    locationLabel: 'BH Road Junction, Shivamogga (13.9314, 75.5692)',
    notes: ['Simulated emergency log: Assigned to Inspector Kiran Gowda (Demo Police). Separate from live emergency_reports.'],
    createdAtLabel: '2026-12-30 · 09:25 AM IST (DEMO)',
  },
  {
    id: 'PS5-DEMO-E002',
    demoLabel: 'DEMO',
    isDemo: true,
    reportType: 'Vehicle breakdown',
    description: 'Simulated emergency alert: auto-rickshaw stalled near Alkola Circle due to mechanical breakdown; safety check acknowledged.',
    status: 'received',
    statusLabel: 'Acknowledged',
    reporterName: 'Rohan Kulkarni (Demo Passenger)',
    driverDisplay: 'Prakash Poojary · KA14GH7890 (Demo Driver)',
    assignedResponderName: 'Pending patrol assignment (Demo)',
    locationLabel: 'Alkola Circle, Shivamogga (13.9442, 75.5521)',
    notes: ['Simulated acknowledgement: Passenger safety check logged locally in demo mode only.'],
    createdAtLabel: '2026-12-30 · 09:05 AM IST (DEMO)',
  },
] as const

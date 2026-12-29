export interface RoleDemoSectionContent {
  title: string
  description: string
  rows: Array<[reference: string, item: string, sampleState: string]>
  action?: string
}

export const driverDemoSections: Record<string, RoleDemoSectionContent> = {
  '': {
    title: 'Driver dashboard overview',
    description: 'Illustrative driver workspace summary. Local availability and a shared demo request are shown in the workflow panels below.',
    rows: [['DEMO-D-001', 'Sample driver account', 'Illustrative only'], ['DEMO-KA-14-001', 'Sample assigned auto', 'Illustrative assignment'], ['DEMO-OFFER', 'Shared passenger demo request', 'Read from local shared state']],
    action: 'Add local dashboard note',
  },
  profile: {
    title: 'Driver profile and vehicle',
    description: 'Sample profile and assignment details only. No real person, vehicle registration, or profile update is represented.',
    rows: [['DEMO-D-001', 'Sample driver profile', 'Profile status: example only'], ['DEMO-KA-14-001', 'Sample auto assignment', 'Assignment history: illustrative']],
    action: 'Add local profile walkthrough note',
  },
  documents: {
    title: 'Driver and vehicle document status',
    description: 'Document types, sample expiry dates, and example review states. No private file or actual document is included.',
    rows: [['DEMO-DOC-01', 'Sample driving licence', 'Expiry 30 Jun 2027 · example pending'], ['DEMO-DOC-02', 'Sample vehicle insurance', 'Expiry 31 Mar 2027 · example pending']],
    action: 'Add local document walkthrough note',
  },
  availability: {
    title: 'Driver availability',
    description: 'The local toggle below affects only this browser demo. It does not request location or publish live availability.',
    rows: [['DEMO-PRESENCE', 'Local preview state', 'See demo-only toggle below']],
  },
  'ride-requests': {
    title: 'Incoming ride requests',
    description: 'A passenger-created local demo booking is shared with this inbox. Acceptance changes only the shared local demo status.',
    rows: [['DEMO-REQUEST', 'Passenger demo booking', 'See shared request below']],
  },
  rides: {
    title: 'Active rides and payment history',
    description: 'Pickup code steps use demo-only local state. No ride is started, completed, or paid by this preview.',
    rows: [['DEMO-RIDE', 'Shared demo booking', 'See workflow state below'], ['DEMO-PAY', 'Sample cash record', 'Pending · no payment success']],
  },
  'night-permit': {
    title: 'Night permit status',
    description: 'Permit sample is not approved. Real permit applications and decisions require the trusted backend and police authority.',
    rows: [['DEMO-PERMIT-01', 'Sample permit application', 'Submitted · not approved'], ['Window', '10:00 PM–6:00 AM Asia/Kolkata', 'Policy reference only']],
    action: 'Add local permit walkthrough note',
  },
}

export const passengerDemoSections: Record<string, RoleDemoSectionContent> = {
  '': {
    title: 'Passenger dashboard overview',
    description: 'Illustrative passenger workspace summary. A shared local booking appears here after it is created in Book a Ride.',
    rows: [['DEMO-BOOKING', 'Shared passenger demo booking', 'Read from local shared state'], ['DEMO-PAY', 'Payment state', 'No successful payment simulated']],
    action: 'Add local dashboard note',
  },
  book: {
    title: 'Book a ride · local walkthrough',
    description: 'Enter pickup and destination descriptions to create a shared local demo request. No route distance or fare is calculated.',
    rows: [['Route rule', 'Maximum actual road route 10 km', 'Trusted backend rule; not evaluated in demo']],
  },
  bookings: {
    title: 'Current booking and driver response',
    description: 'View the shared local demo booking and simulate separate passenger confirmation. This is not a real dispatch.',
    rows: [['DEMO-BOOKING', 'Shared local request', 'Current state is shown below']],
  },
  history: {
    title: 'Ride and payment history',
    description: 'There are no live history records in preview. Payment is never shown as successful and completion is not simulated.',
    rows: [['DEMO-HISTORY', 'Completed rides', 'No demo completion record'], ['DEMO-PAY-01', 'Sample cash payment', 'Pending · not collected']],
    action: 'Add local history walkthrough note',
  },
  complaints: {
    title: 'Complaints and emergency support',
    description: 'Sample case categories and statuses are illustrative. Local notes are not submitted complaints or emergency alerts.',
    rows: [['DEMO-C-001', 'Sample complaint · overcharging', 'Example status: under review'], ['DEMO-E-001', 'Sample emergency report', 'No responder or outcome implied']],
    action: 'Add local support walkthrough note',
  },
  profile: {
    title: 'Passenger profile',
    description: 'No real profile details are shown or changed in this preview.',
    rows: [['DEMO-P-001', 'Sample passenger profile', 'Illustrative reference only']],
    action: 'Add local profile walkthrough note',
  },
}

import { Link } from 'react-router-dom'

interface ModuleDefinition {
  title: string
  eyebrow: string
  description: string
  source: string
  availability: string
  boundary: string
}

const modules: Record<string, ModuleDefinition> = {
  users: {
    title: 'User management', eyebrow: 'Accounts and access',
    description: 'Review PS-5 account information and status within the permissions granted to administrators.',
    source: 'M1 · profiles and user_roles',
    availability: 'M1 RLS permits an authenticated user to read only their own profile and active role. It does not permit an administrator to enumerate other accounts.',
    boundary: 'Role assignment, replacement and revocation are not available in the client. They require a trusted, audited server operation and cross-device session invalidation.',
  },
  verification: {
    title: 'Driver and vehicle verification', eyebrow: 'Registration oversight',
    description: 'Review driver and vehicle registration status, document expiry and review history.',
    source: 'M2 and trusted verification operations',
    availability: 'The driver, vehicle, document and history schema is in repository migrations, but hosted deployment is not confirmed. No review queue is queried.',
    boundary: 'Police operational review remains distinct from administrator verification. Decisions must use the deployed trusted backend operation; the dashboard does not write verification fields directly.',
  },
  fares: {
    title: 'District fare policy', eyebrow: 'Fare governance',
    description: 'Approved fare design reference and policy activation status.',
    source: 'Approved fare design · M3 deployment unconfirmed',
    availability: 'No active fare-policy row has been verified in the hosted database. The values below describe the approved design, not a live policy read.',
    boundary: 'Policy changes require transport-authority approval before trusted activation. This page cannot propose, approve or activate a change until a deployed workflow is verified.',
  },
  stands: {
    title: 'Auto stands', eyebrow: 'District locations',
    description: 'Stand directory, location and operational status.',
    source: 'M3 · auto_stands',
    availability: 'The auto_stands table exists in migration source, but its deployment and administrator read/write policies are not confirmed.',
    boundary: 'Create, edit and status operations are not enabled without a verified deployed policy and trusted operation contract.',
  },
  rides: {
    title: 'Rides and payments', eyebrow: 'Service monitoring',
    description: 'Booking progress, fare snapshots and payment state are separate operational records.',
    source: 'M5–M6 and M10 · deployment unconfirmed',
    availability: 'Booking and payment records are not queried because hosted schema and RLS availability are unconfirmed.',
    boundary: 'UPI order creation remains blocked pending the approved pre-confirmation fare decision. Ride completion remains blocked pending completion authority and passenger acknowledgement policy. Payment success cannot be set by browser callbacks.',
  },
  cases: {
    title: 'Complaints and emergencies', eyebrow: 'Citizen services',
    description: 'Monitor case status while protecting passenger privacy and evidence access.',
    source: 'M8 · grievances and emergency_reports',
    availability: 'Citizen-service schema and admin oversight policies are in migration source, but hosted deployment is not confirmed.',
    boundary: 'Case escalation and evidence access are not enabled here. Police enforcement decisions remain with authorized traffic police.',
  },
  reports: {
    title: 'Reports', eyebrow: 'District insights',
    description: 'Operational reporting for authorized district administration.',
    source: 'No verified reporting contract',
    availability: 'No deployed reporting view or permitted aggregate query has been verified. Charts and totals are therefore omitted.',
    boundary: 'Reports will require an approved data scope and RLS-safe aggregate source before they can display operational information.',
  },
  'audit-logs': {
    title: 'Audit logs', eyebrow: 'Security and accountability',
    description: 'Review sensitive administrative and operational events.',
    source: 'M9 · audit_logs',
    availability: 'Audit schema and policies are in migration source, but their hosted deployment is not confirmed.',
    boundary: 'Audit records are immutable. This dashboard provides no edit or delete controls.',
  },
}

function FareDesignReference() {
  return <section className="fare-reference" aria-labelledby="fare-reference-title">
    <div className="fare-reference-heading"><div><p className="admin-card-kicker">Approved design values</p><h2 id="fare-reference-title">Fare reference</h2></div><span className="admin-status-chip">Live activation unverified</span></div>
    <div className="fare-rule-grid">
      <div><span>Base fare</span><strong>₹40.00</strong><small>First 1.5 km</small></div>
      <div><span>Thereafter</span><strong>Proportional</strong><small>Same per-kilometre rate</small></div>
      <div><span>Night surcharge</span><strong>30%</strong><small>Entire fare for night-start rides</small></div>
      <div><span>Route limit</span><strong>10 km</strong><small>Longer routes are rejected</small></div>
    </div>
    <p className="fare-time-rule">Night window: 10:00 PM inclusive to 6:00 AM exclusive, Asia/Kolkata. Daytime starts use daytime fare even if the ride crosses 10:00 PM. The trusted backend records ride start and the policy version.</p>
    <p className="fare-time-rule">Design examples: 10 km daytime ₹266.67 · nighttime ₹346.67. This reference does not confirm which policy is active in the hosted project.</p>
  </section>
}

export function AdminModulePage({ modulePath }: { modulePath: string }) {
  const module = modules[modulePath]
  if (!module) return <section className="admin-page"><p className="eyebrow">Admin console</p><h1>Module unavailable</h1><p className="page-description">This route does not have a configured admin module.</p><Link className="admin-back-link" to="/admin">Return to overview</Link></section>

  return <div className="admin-page">
    <div className="admin-page-heading"><div><p className="eyebrow">{module.eyebrow}</p><h1>{module.title}</h1><p className="page-description">{module.description}</p></div><span className="admin-status-chip"><span className="admin-status-dot" />Backend availability not confirmed</span></div>
    <section className="admin-module-card" role="status">
      <div className="admin-module-icon" aria-hidden="true">i</div>
      <div className="admin-module-copy"><p className="admin-card-kicker">Data source</p><h2>{module.source}</h2><p>{module.availability}</p></div>
    </section>
    <section className="admin-boundary-card"><div className="admin-boundary-icon" aria-hidden="true">◇</div><div><p className="admin-card-kicker">Permission boundary</p><p>{module.boundary}</p></div></section>
    {modulePath === 'fares' && <FareDesignReference />}
    {modulePath === 'users' && <div className="admin-action-note"><strong>Account actions unavailable</strong><span>There are no client-side role controls. Account status management requires a deployed trusted operation with audit logging.</span></div>}
    {modulePath === 'verification' && <div className="admin-action-note"><strong>Review controls unavailable</strong><span>No direct table writes are exposed. Police review authority and administrator verification remain separate.</span></div>}
    <Link className="admin-back-link" to="/admin">← Back to overview</Link>
  </div>
}

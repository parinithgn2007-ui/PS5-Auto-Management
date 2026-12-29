import { useAuth } from '../../auth/useAuth'

const metricCards = [
  ['Registered users', 'profiles', 'All-user listing is not exposed by M1 RLS'],
  ['Registered drivers', 'drivers', 'Driver data migration deployment is unconfirmed'],
  ['Verified drivers', 'drivers', 'Verification data is not confirmed available'],
  ['Pending verification', 'drivers', 'Verification data is not confirmed available'],
  ['Active drivers', 'drivers', 'Driver presence data is not confirmed available'],
  ['Registered vehicles', 'vehicles', 'Vehicle data migration deployment is unconfirmed'],
  ['Active rides', 'ride_bookings', 'Booking data migration deployment is unconfirmed'],
  ['Completed rides', 'ride_bookings', 'Booking data migration deployment is unconfirmed'],
  ['Pending complaints', 'grievances', 'Citizen service migration deployment is unconfirmed'],
  ['Emergency reports', 'emergency_reports', 'Citizen service migration deployment is unconfirmed'],
  ['Payment summary', 'ride_payments', 'Payment data migration deployment is unconfirmed'],
] as const

function UnavailableMetric({ label, source, reason }: { label: string; source: string; reason: string }) {
  return <article className="admin-metric-card" aria-label={`${label}: unavailable`}>
    <div className="admin-metric-top"><span className="admin-metric-mark" aria-hidden="true">—</span><span className="admin-source-tag">{source}</span></div>
    <p className="admin-metric-label">{label}</p><strong className="admin-metric-value">—</strong>
    <p className="admin-metric-note">Unavailable · {reason}</p>
  </article>
}

export function AdminDashboard() {
  const { profile, user } = useAuth()

  return <div className="admin-page">
    <div className="admin-page-heading">
      <div><p className="eyebrow">System administration · Shivamogga</p><h1>Overview</h1><p className="page-description">A verified administrative workspace for district operations and service oversight.</p></div>
      <span className="admin-live-pill"><span />Authenticated session</span>
    </div>

    <section className="admin-welcome-card" aria-label="Signed-in administrator">
      <div><p className="admin-card-kicker">Welcome back</p><h2>{profile?.display_name || 'Administrator'}</h2><p>Signed in with a database-verified <strong>admin</strong> role. Dashboard records remain subject to deployed schema, RLS and trusted backend permissions.</p></div>
      <div className="admin-welcome-account"><span className="admin-account-avatar">{(profile?.display_name || user?.email || 'A').slice(0, 1).toUpperCase()}</span><div><strong>Administrator account</strong><span>{user?.email || 'Verified PS-5 account'}</span></div></div>
    </section>

    <div className="admin-section-title"><div><h2>Service overview</h2><p>Operational totals appear when their authorized data sources are available.</p></div><span className="admin-source-tag">Live figures unavailable</span></div>
    <section className="admin-metric-grid" aria-label="Operational metrics">{metricCards.map(([label, source, reason]) => <UnavailableMetric key={label} label={label} source={source} reason={reason} />)}</section>

    <section className="admin-bottom-grid">
      <article className="admin-panel admin-chart-panel"><div className="admin-panel-heading"><div><h2>Ride activity</h2><p>Active and completed rides</p></div><span className="admin-panel-icon" aria-hidden="true">↗</span></div><div className="admin-chart-empty"><span className="admin-empty-symbol" aria-hidden="true">▥</span><strong>Ride activity is unavailable</strong><p>Booking data depends on later migrations. No sample series is displayed.</p></div></article>
      <article className="admin-panel admin-chart-panel"><div className="admin-panel-heading"><div><h2>Booking trends</h2><p>Request volume over time</p></div><span className="admin-panel-icon" aria-hidden="true">▤</span></div><div className="admin-chart-empty"><span className="admin-empty-symbol" aria-hidden="true">▥</span><strong>Booking trends are unavailable</strong><p>No deployed booking history source is confirmed.</p></div></article>
      <article className="admin-panel"><div className="admin-panel-heading"><div><h2>Recent system activity</h2><p>Administrative and operational events</p></div><span className="admin-source-tag">Audit source unavailable</span></div><div className="admin-activity-empty"><span aria-hidden="true">◷</span><div><strong>No activity feed available</strong><p>Audit log access depends on later migrations and deployed policies. M1 does not expose a district-wide event feed.</p></div></div></article>
    </section>

    <p className="admin-data-note"><strong>Data availability:</strong> M1 is reported as applied and supports this account’s profile and role check. Deployment of M2–M10 and Edge Functions is not confirmed, so this page does not query those tables or present estimated operational totals.</p>
  </div>
}

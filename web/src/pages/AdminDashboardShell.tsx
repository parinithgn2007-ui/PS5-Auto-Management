import { useAuth } from '../auth/useAuth'

export function AdminDashboardShell() {
  const { profile } = useAuth()

  return <section className="page-content">
    <p className="eyebrow">System Administrator</p>
    <h1>Admin dashboard</h1>
    <p className="page-description">PS-5 Auto Management System administration workspace for Shivamogga.</p>

    <div className="empty-state" aria-live="polite">
      <span className="empty-icon" aria-hidden="true">◌</span>
      <h2>Dashboard foundation</h2>
      <p>Live operational metrics will appear here when their authorized data connections are implemented. No placeholder statistics are shown.</p>
    </div>

    <section className="admin-session-card" aria-label="Signed-in administrator">
      <p className="eyebrow">Verified account</p>
      <h2>{profile?.display_name || 'Administrator'}</h2>
      <p>Your workspace is selected from your active database role. Administrative data remains subject to Supabase RLS and trusted backend permissions.</p>
    </section>
  </section>
}

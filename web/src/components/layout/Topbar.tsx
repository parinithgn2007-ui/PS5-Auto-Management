import { Link, useLocation } from 'react-router-dom'
import { roleConfig, type RoleKey } from '../../types/navigation'
import { useAuth } from '../../auth/useAuth'

interface TopbarProps { onMenuClick: () => void }

export function Topbar({ onMenuClick }: TopbarProps) {
  const location = useLocation()
  const { user, role: verifiedRole, profile, signOut } = useAuth()
  const preview = location.pathname.startsWith('/preview/')
  const activeRole = preview ? location.pathname.split('/')[2] as RoleKey : verifiedRole ?? 'passenger'
  const config = roleConfig[activeRole] ?? roleConfig.passenger
  const current = config.items.find((item) => `${preview ? '/preview' : ''}/${activeRole}${item.path ? `/${item.path}` : ''}` === location.pathname)
  const isAdmin = activeRole === 'admin' && !preview
  const displayName = profile?.display_name || user?.email || config.shortLabel

  return <header className={`topbar ${isAdmin ? 'admin-topbar' : ''}`}>
    <button className="menu-toggle" onClick={onMenuClick} aria-label="Open navigation">☰</button>
    <div className="breadcrumb"><span>{isAdmin ? 'Admin Console' : 'Workspace'}</span><span className="crumb-separator">/</span><strong>{current?.label ?? 'Dashboard'}</strong></div>
    <div className="topbar-actions">
      {preview ? <><span className="preview-badge">Development preview</span><Link className="preview-signin-link" to="/login">Sign in</Link></> : user && <>
        {isAdmin && <button className="admin-notifications" type="button" disabled title="Notification center is not connected to deployed notification data" aria-label="Notifications unavailable">Notifications <span>Not connected</span></button>}
        <span className="signed-in-label" title={user.email ?? undefined}>{displayName}</span>
        <button className="signout-button" onClick={() => void signOut()}>Sign out</button>
      </>}
      <span className="topbar-divider" />
      <div className="profile-badge" aria-label={config.label}>{displayName.slice(0, 1).toUpperCase()}</div>
    </div>
  </header>
}

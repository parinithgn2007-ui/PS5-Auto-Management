import { NavLink, useLocation } from 'react-router-dom'
import { roleConfig, roleNames, type RoleKey } from '../../types/navigation'

interface SidebarProps { open: boolean; onNavigate: () => void }

export function Sidebar({ open, onNavigate }: SidebarProps) {
  const location = useLocation()
  const preview = location.pathname.startsWith('/preview/')
  const role = (preview ? location.pathname.split('/')[2] : location.pathname.split('/')[1] || 'passenger') as RoleKey
  const config = roleConfig[role] ?? roleConfig.passenger
  const admin = role === 'admin' && !preview

  return <aside className={`sidebar ${admin ? 'admin-sidebar' : ''} ${open ? 'sidebar-open' : ''}`}>
    <div className="brand"><div className="brand-mark">PS</div><div><strong>PS-5</strong><span>Auto Management</span></div></div>
    {preview && <div className="role-preview"><span className="preview-dot" /><span>Development preview</span></div>}
    {admin && <div className="admin-identity"><span className="admin-identity-dot" />Authenticated administrator</div>}
    <label className="nav-caption">{admin ? 'ADMINISTRATION' : 'WORKSPACE'}</label>
    <nav className="side-nav" aria-label="Workspace navigation">
      {config.items.map((item, index) => <NavLink key={item.path || 'overview'} end={index === 0} to={`${preview ? '/preview' : ''}/${role}${item.path ? `/${item.path}` : ''}`} onClick={onNavigate} className={({ isActive }) => `nav-item ${isActive ? 'nav-item-active' : ''}`}>
        <span className="nav-symbol" aria-hidden="true">{index === 0 ? '◫' : '·'}</span>{item.label}
      </NavLink>)}
    </nav>
    <div className="sidebar-footer"><span className="location-pin" aria-hidden="true">⌖</span><div><strong>Shivamogga</strong><span>Karnataka, India</span></div></div>
    <div className="role-list-hidden" aria-hidden="true">{roleNames.join(',')}</div>
  </aside>
}

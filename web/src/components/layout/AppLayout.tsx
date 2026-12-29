import { useEffect, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { Sidebar } from './Sidebar'
import { Topbar } from './Topbar'

export function AppLayout() {
  const [menuOpen, setMenuOpen] = useState(false)
  const isAdmin = useLocation().pathname.startsWith('/admin')

  useEffect(() => {
    if (!menuOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [menuOpen])

  return <div className={`app-shell ${isAdmin ? 'admin-app-shell' : ''}`}><Sidebar open={menuOpen} onNavigate={() => setMenuOpen(false)} /><div className="workspace"><Topbar onMenuClick={() => setMenuOpen((open) => !open)} /><main className="main-content"><Outlet /></main></div>{menuOpen && <button className="mobile-scrim" aria-label="Close navigation" onClick={() => setMenuOpen(false)} />}</div>
}

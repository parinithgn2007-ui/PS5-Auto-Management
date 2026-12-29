import { Navigate, Outlet, useLocation } from 'react-router-dom'
import type { RoleKey } from '../../types/navigation'
import { useAuth } from '../../auth/useAuth'
import { AccessDenied, ConfigurationState, IdentityState, LoadingState } from './StateViews'

export function ProtectedRoute({ allowedRoles }: { allowedRoles?: RoleKey[] }) {
  const { user, role, loading, configurationError, identityIssue, identityError, refreshIdentity, signOut } = useAuth()
  const location = useLocation()
  if (loading) return <LoadingState />
  if (configurationError) return <ConfigurationState message={configurationError} />
  if (identityIssue === 'data_unavailable' && !user) {
    return <IdentityState issue={identityIssue} message={identityError} onRetry={() => void refreshIdentity()} onSignOut={() => void signOut()} />
  }
  if (!user) return <Navigate to="/login" state={{ from: location.pathname }} replace />
  if (identityIssue) return <IdentityState issue={identityIssue} message={identityError} onRetry={() => void refreshIdentity()} onSignOut={() => void signOut()} />
  if (!role) return <IdentityState issue="missing_role" message={null} onRetry={() => void refreshIdentity()} onSignOut={() => void signOut()} />
  if (allowedRoles && !allowedRoles.includes(role)) return <AccessDenied />
  return <Outlet />
}

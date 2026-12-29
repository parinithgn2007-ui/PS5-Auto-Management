import { Navigate } from 'react-router-dom'
import { useAuth } from '../../auth/useAuth'
import { ConfigurationState, IdentityState, LoadingState } from './StateViews'

export function HomeRoute() {
  const { user, role, loading, configurationError, identityIssue, identityError, refreshIdentity, signOut } = useAuth()
  if (loading) return <LoadingState />
  if (configurationError) return <ConfigurationState message={configurationError} />
  if (user && role) return <Navigate to={`/${role}`} replace />
  if (!user && identityIssue === 'data_unavailable') return <IdentityState issue={identityIssue} message={identityError} onRetry={() => void refreshIdentity()} onSignOut={() => void signOut()} />
  if (user && identityIssue) return <IdentityState issue={identityIssue} message={identityError} onRetry={() => void refreshIdentity()} onSignOut={() => void signOut()} />
  if (user) return <IdentityState issue="missing_role" message={null} onRetry={() => void refreshIdentity()} onSignOut={() => void signOut()} />
  return <Navigate to="/login" replace />
}

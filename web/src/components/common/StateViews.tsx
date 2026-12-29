export function LoadingState({ label = 'Checking your session…' }: { label?: string }) {
  return <main className="state-page"><div className="state-card"><span className="state-spinner" /><h1>{label}</h1><p>Please wait while the application checks your access.</p></div></main>
}

export function ConfigurationState({ message }: { message: string }) {
  return <main className="state-page"><div className="state-card"><div className="state-icon">!</div><p className="eyebrow">Configuration required</p><h1>Connect the Supabase project</h1><p>{message}</p><p className="state-note">Development preview pages remain available separately. They do not represent authentication or authorization.</p></div></main>
}

export function AccessDenied() {
  return <main className="state-page"><div className="state-card"><div className="state-icon">×</div><p className="eyebrow">Access denied</p><h1>This workspace is not assigned to your role</h1><p>Your verified database role does not allow access to this route. Sign out and use the workspace assigned to your account.</p></div></main>
}

export function IdentityState({
  issue,
  message,
  onRetry,
  onSignOut,
}: {
  issue: 'missing_profile' | 'missing_role' | 'inactive_account' | 'data_unavailable'
  message: string | null
  onRetry: () => void
  onSignOut: () => void
}) {
  const content = {
    missing_profile: {
      label: 'Profile unavailable',
      title: 'Your PS-5 profile has not been provisioned',
      description: 'Your Supabase account is signed in, but no matching profiles row was found. Contact the system administrator to complete account setup.',
    },
    missing_role: {
      label: 'Role assignment required',
      title: 'No active PS-5 role is assigned',
      description: 'This account does not have one active role in the protected database. Role assignment cannot be completed from the website.',
    },
    inactive_account: {
      label: 'Account unavailable',
      title: 'This PS-5 account is not active',
      description: 'The profile status does not allow access to a role workspace. Contact the system administrator for help.',
    },
    data_unavailable: {
      label: 'Account data unavailable',
      title: 'We could not verify your PS-5 access',
      description: message ?? 'The profile or active role could not be loaded from Supabase.',
    },
  }[issue]

  return <main className="state-page"><section className="state-card" role="alert">
    <div className="state-icon">!</div><p className="eyebrow">{content.label}</p><h1>{content.title}</h1><p>{content.description}</p>
    {issue === 'data_unavailable' && <p className="state-note">If the profile or role tables are missing, confirm that Migration 1 has been applied and that authenticated read policies are available. This screen does not grant or assume a role.</p>}
    <div className="state-actions"><button type="button" onClick={onRetry}>Retry access check</button><button type="button" className="state-secondary" onClick={onSignOut}>Sign out</button></div>
  </section></main>
}

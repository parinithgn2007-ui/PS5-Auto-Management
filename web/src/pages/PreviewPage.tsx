import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { roleConfig, roleNames, type RoleKey } from '../types/navigation'
import { RoleWorkspacePage } from './RoleWorkspacePage'

export function PreviewPage() {
  const { role: roleParam, section = '' } = useParams()
  const navigate = useNavigate()
  if (!roleParam || !roleNames.includes(roleParam as RoleKey)) return <Navigate to='/preview/passenger' replace />
  const role = roleParam as RoleKey
  if (section && !roleConfig[role].items.some((item) => item.path === section)) return <Navigate to={'/preview/' + role} replace />
  return <>
    <div className='preview-role-picker'><label htmlFor='preview-role'>Preview role</label><select id='preview-role' value={role} onChange={(event) => navigate('/preview/' + event.target.value)}>{roleNames.map((key) => <option key={key} value={key}>{roleConfig[key].shortLabel}</option>)}</select></div>
    <RoleWorkspacePage role={role} section={section} preview />
  </>
}


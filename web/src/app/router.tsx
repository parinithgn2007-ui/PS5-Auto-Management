import { createBrowserRouter, Navigate, type RouteObject } from 'react-router-dom'
import { AppLayout } from '../components/layout/AppLayout'
import { ProtectedRoute } from '../components/common/ProtectedRoute'
import { HomeRoute } from '../components/common/HomeRoute'
import { ForgotPasswordPage } from '../pages/ForgotPasswordPage'
import { LoginPage } from '../pages/LoginPage'
import { PreviewPage } from '../pages/PreviewPage'
import { RegisterPage } from '../pages/RegisterPage'
import { ResetPasswordPage } from '../pages/ResetPasswordPage'
import { RoleWorkspacePage } from '../pages/RoleWorkspacePage'
import { roleConfig, roleNames, type RoleKey } from '../types/navigation'

const roleRoutes: RouteObject[] = roleNames.map((role) => ({
  path: '/' + role,
  element: <ProtectedRoute allowedRoles={[role]} />,
  children: [{
    element: <AppLayout />,
    children: roleConfig[role].items.map((item, index) => ({
      index: index === 0,
      ...(index === 0 ? {} : { path: item.path }),
      element: <RoleWorkspacePage role={role as RoleKey} key={role} section={item.path} />,
    })),
  }],
}))

export const router = createBrowserRouter([
  { path: '/', element: <HomeRoute /> },
  { path: '/login', element: <LoginPage /> },
  { path: '/register', element: <RegisterPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  { path: '/preview/:role', element: <AppLayout />, children: [{ index: true, element: <PreviewPage /> }, { path: ':section', element: <PreviewPage /> }] },
  { children: roleRoutes },
  { path: '*', element: <Navigate to='/' replace /> },
])


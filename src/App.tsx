import { lazy, Suspense } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { Layout } from '@/components/Layout'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { PageLoading } from '@/components/ui/loading'
import { Button } from '@/components/ui/button'
import type { StaffRole } from '@/types/database'

// Pages are code-split so phones on slow connections only download what they open.
const DashboardPage = lazy(() => import('@/pages/DashboardPage').then(m => ({ default: m.DashboardPage })))
const AdmissionsPage = lazy(() => import('@/pages/AdmissionsPage').then(m => ({ default: m.AdmissionsPage })))
const ResidentsPage = lazy(() => import('@/pages/ResidentsPage').then(m => ({ default: m.ResidentsPage })))
const AttendancePage = lazy(() => import('@/pages/AttendancePage').then(m => ({ default: m.AttendancePage })))
const AttendanceKioskPage = lazy(() => import('@/pages/AttendanceKioskPage').then(m => ({ default: m.AttendanceKioskPage })))
const AccountsPage = lazy(() => import('@/pages/AccountsPage').then(m => ({ default: m.AccountsPage })))
const StorePage = lazy(() => import('@/pages/StorePage').then(m => ({ default: m.StorePage })))
const ReportsPage = lazy(() => import('@/pages/ReportsPage').then(m => ({ default: m.ReportsPage })))
const SettingsPage = lazy(() => import('@/pages/SettingsPage').then(m => ({ default: m.SettingsPage })))
const ApplyPage = lazy(() => import('@/pages/ApplyPage').then(m => ({ default: m.ApplyPage })))
const ApplyDonePage = lazy(() => import('@/pages/ApplyDonePage').then(m => ({ default: m.ApplyDonePage })))
const LoginPage = lazy(() => import('@/pages/LoginPage').then(m => ({ default: m.LoginPage })))
const ChangePasswordPage = lazy(() => import('@/pages/ChangePasswordPage').then(m => ({ default: m.ChangePasswordPage })))

const HOSTEL_ROLES: StaffRole[] = ['admin', 'staff']
const STORE_ROLES: StaffRole[] = ['admin', 'staff', 'store_staff']
const ADMIN_ROLES: StaffRole[] = ['admin']
/** The accounts department sees the accounts and the reports, and nothing else */
const ACCOUNTS_ROLES: StaffRole[] = ['admin', 'staff', 'accountant']
const REPORT_ROLES: StaffRole[] = ['admin', 'accountant']

/** Where each role lands after login or when it opens a page it may not use. */
function homeFor(role: StaffRole | undefined): string {
  if (role === 'store_staff') return '/store'
  if (role === 'accountant') return '/accounts'
  return '/dashboard'
}

function NoProfile() {
  const { signOut } = useAuth()
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-app p-6 text-center">
      <h1 className="text-xl font-semibold">Your account is not set up yet</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        You are signed in, but no staff role has been assigned to this account. Ask an admin to add you
        under Settings &rarr; Staff Accounts, then sign in again.
      </p>
      <Button variant="outline" onClick={() => signOut()}>Sign out</Button>
    </div>
  )
}

function ProtectedRoute({ children, allowedRoles }: { children: React.ReactNode; allowedRoles?: StaffRole[] }) {
  const { user, profile, loading, mustChangePassword } = useAuth()

  if (loading) return <PageLoading />
  if (!user) return <Navigate to="/login" replace />
  if (!profile) return <NoProfile />
  // A password set by someone else (or a known default) must be replaced before anything else
  if (mustChangePassword) return <ChangePasswordPage forced />
  if (allowedRoles && !allowedRoles.includes(profile.role)) {
    return <Navigate to={homeFor(profile.role)} replace />
  }
  return <>{children}</>
}

function Guard({ roles, children }: { roles: StaffRole[]; children: React.ReactNode }) {
  return <ProtectedRoute allowedRoles={roles}>{children}</ProtectedRoute>
}

export default function App() {
  const { user, profile, loading } = useAuth()

  if (loading) return <PageLoading />

  const home = user ? homeFor(profile?.role) : '/login'

  return (
    <ErrorBoundary>
      <Suspense fallback={<PageLoading />}>
        <Routes>
          {/* Public routes */}
          <Route path="/apply" element={<ApplyPage />} />
          <Route path="/apply/done" element={<ApplyDonePage />} />
          <Route path="/login" element={user ? <Navigate to={home} replace /> : <LoginPage />} />

          <Route path="/change-password" element={<ProtectedRoute><ChangePasswordPage /></ProtectedRoute>} />

          {/* Full-screen entrance kiosk (no sidebar) */}
          <Route
            path="/attendance/kiosk"
            element={<Guard roles={HOSTEL_ROLES}><AttendanceKioskPage /></Guard>}
          />

          {/* Staff routes inside the main layout */}
          <Route element={<ProtectedRoute><Layout /></ProtectedRoute>}>
            <Route path="/dashboard" element={<Guard roles={HOSTEL_ROLES}><DashboardPage /></Guard>} />

            <Route path="/admissions" element={<Guard roles={HOSTEL_ROLES}><AdmissionsPage /></Guard>} />
            <Route path="/residents" element={<Guard roles={HOSTEL_ROLES}><ResidentsPage /></Guard>} />
            <Route path="/attendance" element={<Guard roles={HOSTEL_ROLES}><AttendancePage /></Guard>} />
            <Route path="/accounts" element={<Guard roles={ACCOUNTS_ROLES}><AccountsPage /></Guard>} />

            <Route path="/store" element={<Guard roles={STORE_ROLES}><StorePage /></Guard>} />

            <Route path="/reports" element={<Guard roles={REPORT_ROLES}><ReportsPage /></Guard>} />
            <Route path="/settings" element={<Guard roles={ADMIN_ROLES}><SettingsPage /></Guard>} />

            {/* Old direct links keep working, but open inside their module so the tabs stay visible */}
            <Route path="/applications" element={<Navigate to="/admissions?tab=applications" replace />} />
            <Route path="/rooms" element={<Navigate to="/admissions?tab=rooms" replace />} />
            <Route path="/payments" element={<Navigate to="/accounts?tab=payments" replace />} />
            <Route path="/expenses" element={<Navigate to="/accounts?tab=expenses" replace />} />
            <Route path="/cash" element={<Navigate to="/accounts?tab=cash" replace />} />
            <Route path="/store/pos" element={<Navigate to="/store?tab=pos" replace />} />
            <Route path="/store/products" element={<Navigate to="/store?tab=products" replace />} />
            <Route path="/store/purchases" element={<Navigate to="/store?tab=purchases" replace />} />
            <Route path="/store/stock" element={<Navigate to="/store?tab=stock" replace />} />
          </Route>

          <Route path="/" element={<Navigate to={home} replace />} />
          <Route path="*" element={<Navigate to={home} replace />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  )
}

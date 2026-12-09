import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, Outlet } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { useDemoData } from '@/contexts/DemoDataContext'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { MythreeLogo } from '@/components/MythreeLogo'
import { PageLoading } from '@/components/ui/loading'
import type { StaffRole } from '@/types/database'
import type { LucideIcon } from 'lucide-react'
import {
  LayoutDashboard, BedDouble, Users, Clock,
  Landmark, Store, BarChart3, Settings,
  LogOut, Menu, X,
  ClipboardList, QrCode, CreditCard, Receipt, Wallet,
  ShoppingCart, Package, TruckIcon, ClipboardCheck, ListTree, BookOpenText, CalendarCheck,
  Tablet, UserCheck, UserMinus, AlertTriangle, KeyRound, HandCoins, Percent
} from 'lucide-react'

interface SubItem {
  path: string
  label: string
  icon?: LucideIcon
  /** When set, only these roles see the item */
  roles?: StaffRole[]
}

interface NavModule {
  id: string
  path: string
  label: string
  shortLabel: string
  icon: LucideIcon
  roles: StaffRole[]
  subPaths: string[]
  subItems?: SubItem[]
}

const navModules: NavModule[] = [
  {
    id: 'dashboard',
    path: '/dashboard',
    label: 'Dashboard',
    shortLabel: 'Home',
    icon: LayoutDashboard,
    roles: ['admin', 'staff'],
    subPaths: ['/dashboard'],
  },
  {
    id: 'admissions',
    path: '/admissions',
    label: 'Admissions & Rooms',
    shortLabel: 'Admissions',
    icon: BedDouble,
    roles: ['admin', 'staff'],
    subPaths: ['/admissions', '/applications', '/rooms'],
    subItems: [
      { path: '/admissions?tab=applications', label: 'New Admissions', icon: ClipboardList },
      { path: '/admissions?tab=rooms', label: 'Bed Board', icon: BedDouble },
      { path: '/admissions?tab=vacate', label: 'Vacate Resident', icon: UserMinus },
      { path: '/admissions?tab=qr', label: 'QR Public Form', icon: QrCode },
    ]
  },
  {
    id: 'residents',
    path: '/residents',
    label: 'Residents',
    shortLabel: 'Residents',
    icon: Users,
    roles: ['admin', 'staff'],
    subPaths: ['/residents'],
  },
  {
    id: 'attendance',
    path: '/attendance',
    label: 'Attendance (In/Out)',
    shortLabel: 'In/Out',
    icon: Clock,
    roles: ['admin', 'staff'],
    subPaths: ['/attendance'],
    subItems: [
      { path: '/attendance?tab=live', label: 'Who is In / Out', icon: UserCheck },
      { path: '/attendance?tab=log', label: 'Movement Log', icon: Clock },
      { path: '/attendance/kiosk', label: 'Entrance Kiosk', icon: Tablet },
    ]
  },
  {
    id: 'accounts',
    path: '/accounts',
    label: 'Accounts',
    shortLabel: 'Accounts',
    icon: Landmark,
    roles: ['admin', 'staff', 'accountant'],
    subPaths: ['/accounts', '/payments', '/expenses', '/cash'],
    subItems: [
      { path: '/accounts?tab=payments', label: 'Rent Collection', icon: CreditCard },
      { path: '/accounts?tab=expenses', label: 'Hostel Expenses', icon: Receipt },
      { path: '/accounts?tab=cash', label: 'Cash & Bank Book', icon: Wallet },
      { path: '/accounts?tab=capital', label: 'Capital & Loans', icon: HandCoins, roles: ['admin', 'accountant'] },
      { path: '/accounts?tab=gst', label: 'GST', icon: Percent, roles: ['admin', 'accountant'] },
      { path: '/accounts?tab=chart', label: 'Chart of Accounts', icon: ListTree, roles: ['admin', 'accountant'] },
      { path: '/accounts?tab=journal', label: 'Journal', icon: BookOpenText, roles: ['admin', 'accountant'] },
      { path: '/accounts?tab=books', label: 'Opening & Year-End', icon: CalendarCheck, roles: ['admin', 'accountant'] },
    ]
  },
  {
    id: 'store',
    path: '/store',
    label: 'Store',
    shortLabel: 'Store',
    icon: Store,
    roles: ['admin', 'staff', 'store_staff'],
    subPaths: ['/store'],
    subItems: [
      { path: '/store?tab=pos', label: 'Store POS & Orders', icon: ShoppingCart },
      { path: '/store?tab=products', label: 'Products Catalog', icon: Package },
      { path: '/store?tab=purchases', label: 'Purchases', icon: TruckIcon },
      { path: '/store?tab=stock', label: 'Stock & Audits', icon: ClipboardCheck },
    ]
  },
  {
    id: 'reports',
    path: '/reports',
    label: 'Reports',
    shortLabel: 'Reports',
    icon: BarChart3,
    roles: ['admin', 'accountant'],
    subPaths: ['/reports'],
  },
  {
    id: 'settings',
    path: '/settings',
    label: 'Settings',
    shortLabel: 'Settings',
    icon: Settings,
    roles: ['admin'],
    subPaths: ['/settings'],
  },
]

/** Modules pinned to the phone bottom bar, in order. The rest live behind "More". */
const BOTTOM_BAR_IDS = ['dashboard', 'admissions', 'residents', 'accounts', 'store']
const MAX_BOTTOM_ITEMS = 4

const ROLE_LABEL: Record<StaffRole, string> = {
  admin: 'Admin',
  staff: 'Staff',
  store_staff: 'Store Staff',
  accountant: 'Accounts',
}

export function Layout() {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const { profile, signOut } = useAuth()
  const { applications, isLoading, loadError, reload } = useDemoData()
  const location = useLocation()
  const navigate = useNavigate()

  const pendingVerificationCount = applications.filter(
    a => a.status === 'pending_approval' || a.status === 'submitted' || a.status === 'under_review'
  ).length

  const filteredModules = navModules.filter(m => profile && m.roles.includes(profile.role))
  const bottomModules = BOTTOM_BAR_IDS
    .map(id => filteredModules.find(m => m.id === id))
    .filter((m): m is NavModule => Boolean(m))
    .slice(0, MAX_BOTTOM_ITEMS)

  // Close the drawer whenever the route changes, and on Escape
  useEffect(() => {
    setSidebarOpen(false)
  }, [location.pathname, location.search])

  useEffect(() => {
    if (!sidebarOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSidebarOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sidebarOpen])

  const handleSignOut = async () => {
    await signOut()
    navigate('/login')
  }

  const isModuleActive = (module: NavModule) =>
    module.subPaths.some(sp => location.pathname === sp || location.pathname.startsWith(sp + '/'))

  const isSubItemActive = (module: NavModule, sub: SubItem) => {
    const [subPath, subQuery] = sub.path.split('?')
    if (location.pathname !== subPath) return false
    if (!subQuery) return true
    const wanted = new URLSearchParams(subQuery).get('tab')
    const current = new URLSearchParams(location.search).get('tab')
    // The first sub-item is the module's default tab
    return current ? current === wanted : module.subItems?.[0]?.path === sub.path
  }

  const activeModule = filteredModules.find(isModuleActive)
  const moreIsActive = Boolean(activeModule) && !bottomModules.some(m => m.id === activeModule?.id)

  return (
    <div className="min-h-screen bg-app">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      >
        Skip to content
      </a>

      {/* Mobile top bar (hidden in print) */}
      <header className="lg:hidden sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b bg-card/95 px-2 backdrop-blur no-print">
        <button
          type="button"
          onClick={() => setSidebarOpen(true)}
          aria-label="Open menu"
          aria-expanded={sidebarOpen}
          className="flex h-11 w-11 items-center justify-center rounded-lg text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Menu className="h-6 w-6" />
        </button>
        <Link to={filteredModules[0]?.path || '/dashboard'} className="flex items-center" aria-label="Go to home">
          <MythreeLogo variant="horizontal" size="sm" />
        </Link>
        <div
          className="mr-1 flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary select-none"
          title={profile?.name}
          aria-hidden="true"
        >
          {profile?.name?.charAt(0).toUpperCase() || 'U'}
        </div>
      </header>

      {/* Sidebar / drawer (hidden in print) */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r bg-card transition-transform duration-200 ease-in-out lg:w-64 lg:translate-x-0 no-print",
          sidebarOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        )}
        aria-label="Main navigation"
      >
        {/* Brand header */}
        <div className="flex h-16 shrink-0 items-center justify-between border-b px-4">
          <Link to={filteredModules[0]?.path || '/dashboard'} className="flex items-center gap-2">
            <MythreeLogo variant="horizontal" size="md" />
          </Link>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close menu"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Module navigation */}
        <nav className="flex-1 space-y-1 overflow-y-auto p-3">
          {filteredModules.map((module) => {
            const active = isModuleActive(module)
            const Icon = module.icon

            return (
              <div key={module.id}>
                <Link
                  to={module.path}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    "group flex min-h-[44px] items-center justify-between rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <Icon className="h-[18px] w-[18px] shrink-0" />
                    <span className="truncate">{module.label}</span>
                  </span>
                  {module.id === 'admissions' && pendingVerificationCount > 0 && (
                    <Badge
                      variant="destructive"
                      className="h-5 min-w-5 justify-center px-1.5 py-0 text-[11px]"
                      aria-label={`${pendingVerificationCount} applications waiting`}
                    >
                      {pendingVerificationCount}
                    </Badge>
                  )}
                </Link>

                {/* Sub-items for the active module */}
                {active && module.subItems && (
                  <div className="my-1 ml-5 space-y-0.5 border-l-2 border-primary/20 pl-3">
                    {module.subItems.filter(sub => !sub.roles || (profile && sub.roles.includes(profile.role))).map((sub) => {
                      const SubIcon = sub.icon
                      const subActive = isSubItemActive(module, sub)
                      return (
                        <Link
                          key={sub.path}
                          to={sub.path}
                          aria-current={subActive ? 'page' : undefined}
                          className={cn(
                            "flex min-h-[36px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition-colors",
                            subActive
                              ? "bg-primary/10 text-primary"
                              : "text-muted-foreground hover:bg-muted hover:text-foreground"
                          )}
                        >
                          {SubIcon && <SubIcon className="h-3.5 w-3.5 shrink-0 opacity-80" />}
                          <span className="truncate">{sub.label}</span>
                        </Link>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </nav>

        {/* User profile & sign out */}
        <div className="shrink-0 border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="mb-2 flex items-center gap-3 rounded-xl border bg-muted/40 p-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary select-none">
              {profile?.name?.charAt(0).toUpperCase() || 'U'}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold leading-tight text-foreground">{profile?.name || 'Staff'}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {profile ? ROLE_LABEL[profile.role] : 'Staff'}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Link
              to="/change-password"
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-input bg-background px-2 text-xs font-medium hover:bg-accent"
            >
              <KeyRound className="h-3.5 w-3.5" />
              Password
            </Link>
            <Button
              variant="outline"
              size="sm"
              className="text-xs text-destructive hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive"
              onClick={handleSignOut}
            >
              <LogOut className="h-3.5 w-3.5" />
              Log out
            </Button>
          </div>
        </div>
      </aside>

      {/* Backdrop for the mobile drawer */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden no-print"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Main content */}
      <main id="main-content" className="min-h-screen lg:ml-64 print:ml-0 print:min-h-0">
        {loadError && (
          <div role="alert" className="flex items-start gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-3 text-sm font-medium text-destructive no-print">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1">Could not load the latest data. {loadError}</span>
            <button type="button" onClick={() => { void reload() }} className="shrink-0 rounded px-2 font-semibold underline">Retry</button>
          </div>
        )}
        <div className="mx-auto max-w-7xl p-4 pb-24 md:p-6 md:pb-24 lg:p-8 print:max-w-none print:p-0">
          {isLoading ? <PageLoading /> : <Outlet />}
        </div>
      </main>

      {/* Phone bottom tab bar (hidden in print) */}
      <nav
        className="fixed inset-x-0 bottom-0 z-30 border-t bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden no-print"
        aria-label="Quick navigation"
      >
        <div className="mx-auto flex max-w-lg items-stretch">
          {bottomModules.map((module) => {
            const active = isModuleActive(module)
            const Icon = module.icon
            const showBadge = module.id === 'admissions' && pendingVerificationCount > 0
            return (
              <Link
                key={module.id}
                to={module.path}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  "relative flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:bg-muted",
                  active ? "text-primary" : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span className={cn("relative flex h-7 w-12 items-center justify-center rounded-full transition-colors", active && "bg-primary/10")}>
                  <Icon className="h-5 w-5" />
                  {showBadge && (
                    <span className="absolute -top-1 right-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground">
                      {pendingVerificationCount}
                    </span>
                  )}
                </span>
                <span className={cn(active && "font-semibold")}>{module.shortLabel}</span>
              </Link>
            )
          })}
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className={cn(
              "flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:bg-muted",
              moreIsActive ? "text-primary" : "text-muted-foreground hover:text-foreground"
            )}
          >
            <span className={cn("flex h-7 w-12 items-center justify-center rounded-full", moreIsActive && "bg-primary/10")}>
              <Menu className="h-5 w-5" />
            </span>
            <span className={cn(moreIsActive && "font-semibold")}>More</span>
          </button>
        </div>
      </nav>
    </div>
  )
}

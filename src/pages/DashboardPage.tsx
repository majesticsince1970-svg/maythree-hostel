import { useNavigate } from 'react-router-dom'
import { useDemoData } from '@/contexts/DemoDataContext'
import { useAuth } from '@/contexts/AuthContext'
import { StatCard } from '@/components/StatCard'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn, formatCurrency, todayIST, formatMonth, currentMonthIST, HOSTEL_TIME_ZONE } from '@/lib/utils'
import type { LucideIcon } from 'lucide-react'
import {
  Users, ClipboardList, IndianRupee,
  TrendingUp, AlertTriangle, ShoppingCart, Wallet, ArrowRight,
  UserCheck, Clock, ChevronRight, CreditCard, Tablet, CheckCircle2
} from 'lucide-react'

const LIST_LIMIT = 5

function greeting(): string {
  const hour = Number(new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: HOSTEL_TIME_ZONE }).format(new Date()))
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  return 'Good evening'
}

interface AttentionItemProps {
  icon: LucideIcon
  tone: 'red' | 'amber' | 'blue'
  title: string
  detail: string
  onClick: () => void
}

const ATTENTION_TONE: Record<AttentionItemProps['tone'], string> = {
  red: 'bg-red-100 text-red-700',
  amber: 'bg-amber-100 text-amber-700',
  blue: 'bg-blue-100 text-blue-700',
}

function AttentionItem({ icon: Icon, tone, title, detail, onClick }: AttentionItemProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-xl border bg-card p-3 text-left shadow-sm transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg", ATTENTION_TONE[tone])}>
        <Icon className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{detail}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
    </button>
  )
}

function SectionCard({ title, icon: Icon, iconClass, actionLabel, onAction, children }: {
  title: string
  icon: LucideIcon
  iconClass?: string
  actionLabel: string
  onAction: () => void
  children: React.ReactNode
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 border-b py-3 sm:py-3">
        <CardTitle className="flex items-center gap-2 text-base sm:text-base">
          <Icon className={cn("h-4 w-4 text-primary", iconClass)} /> {title}
        </CardTitle>
        <Button variant="ghost" size="sm" onClick={onAction} className="-mr-2 shrink-0 text-xs text-primary">
          {actionLabel} <ArrowRight className="h-3 w-3" />
        </Button>
      </CardHeader>
      <CardContent className="pt-4 sm:pt-4">{children}</CardContent>
    </Card>
  )
}

export function DashboardPage() {
  const navigate = useNavigate()
  const { profile, isAdmin } = useAuth()
  const {
    dashboardStats,
    applications,
    rentDueList,
    cashAccounts,
    products,
    expenses,
    attendanceStats,
    advancesHeld
  } = useDemoData()
  const s = dashboardStats

  const today = todayIST()
  const defaulters = rentDueList.filter(r => r.balance > 0).sort((a, b) => b.balance - a.balance)
  const totalOutstanding = defaulters.reduce((sum, d) => sum + d.balance, 0)
  const lowStockProducts = products.filter(p => p.is_active && (p.stock_on_hand || 0) <= p.reorder_level)
  const todaysExpenseTotal = expenses
    .filter(e => e.expense_date === today && e.status !== 'rejected')
    .reduce((sum, e) => sum + e.amount, 0)
  const pendingApps = applications.filter(
    a => a.status === 'pending_approval' || a.status === 'submitted' || a.status === 'under_review'
  )

  const occupancyRate = s.total_beds > 0 ? Math.round((s.occupied / s.total_beds) * 100) : 0
  const collectionRate = s.rent_due_this_month > 0
    ? Math.min(100, Math.round((s.rent_collected_this_month / s.rent_due_this_month) * 100))
    : 0
  const totalCash = cashAccounts.reduce((sum, a) => sum + (a.balance || 0), 0)
  const firstName = profile?.name?.split(' ')[0] || ''
  const todayLabel = new Intl.DateTimeFormat('en-IN', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: HOSTEL_TIME_ZONE,
  }).format(new Date())

  const bedSegments = [
    { label: 'Occupied', count: s.occupied, className: 'bg-primary' },
    { label: 'Reserved', count: s.reserved, className: 'bg-amber-400' },
    { label: 'Maintenance', count: s.maintenance, className: 'bg-slate-400' },
    { label: 'Vacant', count: s.vacant, className: 'bg-emerald-400' },
  ]

  const nothingNeedsAttention = pendingApps.length === 0 && defaulters.length === 0 && lowStockProducts.length === 0

  return (
    <div className="space-y-5">
      {/* Greeting + quick actions */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm text-muted-foreground">{todayLabel}</p>
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
            {greeting()}{firstName ? `, ${firstName}` : ''}
          </h1>
        </div>
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 scrollbar-none sm:mx-0 sm:px-0 sm:pb-0">
          <Button size="sm" className="shrink-0" onClick={() => navigate('/accounts?tab=payments')}>
            <CreditCard /> Collect rent
          </Button>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => navigate('/admissions?tab=applications')}>
            <ClipboardList /> Admissions
          </Button>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => navigate('/attendance?tab=live')}>
            <Clock /> In / Out
          </Button>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => navigate('/attendance/kiosk')}>
            <Tablet /> Kiosk
          </Button>
        </div>
      </div>

      {/* Needs attention */}
      <section aria-label="Needs attention">
        {nothingNeedsAttention ? (
          <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            Nothing needs your attention right now.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
            {pendingApps.length > 0 && (
              <AttentionItem
                icon={ClipboardList}
                tone="blue"
                title={`${pendingApps.length} application${pendingApps.length === 1 ? '' : 's'} to review`}
                detail={pendingApps.slice(0, 2).map(a => a.full_name).join(', ')}
                onClick={() => navigate('/admissions?tab=applications')}
              />
            )}
            {defaulters.length > 0 && (
              <AttentionItem
                icon={AlertTriangle}
                tone="red"
                title={`${formatCurrency(totalOutstanding)} outstanding`}
                detail={`${defaulters.length} resident${defaulters.length === 1 ? '' : 's'} with dues for ${formatMonth(currentMonthIST())}`}
                onClick={() => navigate('/accounts?tab=payments')}
              />
            )}
            {lowStockProducts.length > 0 && (
              <AttentionItem
                icon={ShoppingCart}
                tone="amber"
                title={`${lowStockProducts.length} store item${lowStockProducts.length === 1 ? '' : 's'} low on stock`}
                detail={lowStockProducts.slice(0, 3).map(p => p.name).join(', ')}
                onClick={() => navigate('/store?tab=stock')}
              />
            )}
          </div>
        )}
      </section>

      {/* Occupancy */}
      <Card>
        <CardContent className="p-4 sm:p-5">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-muted-foreground sm:text-sm">Occupancy</p>
              <p className="text-2xl font-bold tracking-tight sm:text-3xl">
                {occupancyRate}%
                <span className="ml-2 text-sm font-medium text-muted-foreground">
                  {s.occupied} of {s.total_beds} beds
                </span>
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => navigate('/admissions?tab=rooms')}>
              Bed board <ArrowRight />
            </Button>
          </div>
          <div
            className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-muted"
            role="img"
            aria-label={bedSegments.map(seg => `${seg.count} ${seg.label.toLowerCase()}`).join(', ')}
          >
            {s.total_beds > 0 && bedSegments.map(seg => seg.count > 0 && (
              <div key={seg.label} className={seg.className} style={{ width: `${(seg.count / s.total_beds) * 100}%` }} />
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {bedSegments.map(seg => (
              <span key={seg.label} className="inline-flex items-center gap-1.5">
                <span className={cn("h-2.5 w-2.5 rounded-full", seg.className)} />
                {seg.label} <span className="font-semibold text-foreground">{seg.count}</span>
              </span>
            ))}
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2">
            {s.admissions_possible.map((cat) => (
              <button
                type="button"
                key={cat.category}
                onClick={() => navigate('/admissions?tab=rooms')}
                className="rounded-lg border bg-muted/40 p-2.5 text-center transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="block text-lg font-bold text-primary sm:text-xl">{cat.count}</span>
                <span className="block text-[11px] font-medium leading-tight sm:text-xs">{cat.category}</span>
                <span className="block text-[10px] text-muted-foreground sm:text-[11px]">
                  {cat.count > 0 ? 'beds free' : 'full'}
                </span>
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* People */}
      <div className="grid grid-cols-3 gap-3">
        <StatCard
          onClick={() => navigate('/residents')}
          title="Residents"
          value={attendanceStats.totalResidents}
          icon={Users}
        />
        <StatCard
          onClick={() => navigate('/attendance?tab=live')}
          title="Inside now"
          value={attendanceStats.insideHostel}
          icon={UserCheck}
          iconColor="text-green-600"
        />
        <StatCard
          onClick={() => navigate('/attendance?tab=live')}
          title="Outside"
          value={attendanceStats.outsideHostel}
          icon={Clock}
          iconColor="text-amber-600"
        />
      </div>

      {/* Money */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Card className="lg:col-span-2 lg:self-start">
          <CardContent className="p-4 sm:p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs font-medium text-muted-foreground sm:text-sm">
                  Rent falling due in {formatMonth(currentMonthIST())} · collected so far
                </p>
                <p className="text-2xl font-bold tracking-tight sm:text-3xl">
                  {formatCurrency(s.rent_collected_this_month)}
                  <span className="ml-2 text-sm font-medium text-muted-foreground">
                    of {formatCurrency(s.rent_due_this_month)}
                  </span>
                </p>
              </div>
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-green-100 text-green-700">
                <IndianRupee className="h-5 w-5" />
              </span>
            </div>
            <div
              className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-valuenow={collectionRate}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Rent collected this month"
            >
              <div className="h-full rounded-full bg-green-500 transition-all" style={{ width: `${collectionRate}%` }} />
            </div>
            <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
              <span>{collectionRate}% collected</span>
              <button
                type="button"
                onClick={() => navigate('/accounts?tab=payments')}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                Rent collection <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          </CardContent>
        </Card>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-1">
          <StatCard
            onClick={() => navigate('/accounts?tab=expenses')}
            title="Today's expenses"
            value={formatCurrency(todaysExpenseTotal)}
            icon={Wallet}
            iconColor="text-red-600"
          />
          {isAdmin && (
            <StatCard
              onClick={() => navigate('/accounts?tab=cash')}
              title="Cash, bank & UPI"
              value={formatCurrency(totalCash)}
              icon={TrendingUp}
              iconColor="text-blue-600"
            />
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Pending admissions */}
        <SectionCard
          title="Pending admissions"
          icon={ClipboardList}
          actionLabel={`All (${pendingApps.length})`}
          onAction={() => navigate('/admissions?tab=applications')}
        >
          {pendingApps.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No applications waiting for review</p>
          ) : (
            <div className="space-y-2">
              {pendingApps.slice(0, LIST_LIMIT).map((app) => (
                <button
                  type="button"
                  key={app.id}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border bg-muted/40 p-3 text-left hover:border-primary/40"
                  onClick={() => navigate('/admissions?tab=applications')}
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold">{app.full_name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {app.ref_no}{app.preferred_ac === 'yes' ? ' · AC preferred' : ''}
                    </span>
                  </span>
                  <Badge variant="warning" className="shrink-0">New</Badge>
                </button>
              ))}
              {pendingApps.length > LIST_LIMIT && (
                <p className="pt-1 text-center text-xs text-muted-foreground">+{pendingApps.length - LIST_LIMIT} more</p>
              )}
            </div>
          )}
        </SectionCard>

        {/* Rent dues */}
        <SectionCard
          title="Outstanding dues"
          icon={AlertTriangle}
          iconClass="text-destructive"
          actionLabel="Collect"
          onAction={() => navigate('/accounts?tab=payments')}
        >
          {defaulters.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Everyone is paid up for this month</p>
          ) : (
            <div className="space-y-2">
              {defaulters.slice(0, LIST_LIMIT).map((d) => (
                <button
                  type="button"
                  key={d.resident_id}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50/60 p-3 text-left hover:border-red-300"
                  onClick={() => navigate('/accounts?tab=payments')}
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold">{d.resident_name}</span>
                    <span className="block text-xs text-muted-foreground">Room {d.room_no} · Bed {d.bed_label}</span>
                  </span>
                  <span className="shrink-0 text-sm font-bold text-destructive">{formatCurrency(d.balance)}</span>
                </button>
              ))}
              {defaulters.length > LIST_LIMIT && (
                <p className="pt-1 text-center text-xs text-muted-foreground">+{defaulters.length - LIST_LIMIT} more</p>
              )}
            </div>
          )}
        </SectionCard>

        {/* Cash position (money balances are for admins) */}
        {isAdmin && (
          <SectionCard
            title="Account balances"
            icon={Wallet}
            actionLabel="Cash book"
            onAction={() => navigate('/accounts?tab=cash')}
          >
            <div className="space-y-2">
              {cashAccounts.filter(ca => ca.is_active).map((ca) => (
                <div key={ca.id} className="flex items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2.5">
                  <p className="truncate text-sm font-medium">{ca.name}</p>
                  <p className="shrink-0 text-sm font-bold">{formatCurrency(ca.balance || 0)}</p>
                </div>
              ))}
              <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3 py-3">
                <p className="text-sm font-semibold">Total</p>
                <p className="text-lg font-bold text-primary">{formatCurrency(totalCash)}</p>
              </div>
              {advancesHeld > 0 && (
                <p className="text-xs text-muted-foreground">
                  Includes {formatCurrency(advancesHeld)} of refundable advances held for residents.
                </p>
              )}
            </div>
          </SectionCard>
        )}

        {/* Low stock */}
        <SectionCard
          title="Store low stock"
          icon={ShoppingCart}
          iconClass="text-amber-600"
          actionLabel="Stock"
          onAction={() => navigate('/store?tab=stock')}
        >
          {lowStockProducts.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">All store products are well stocked</p>
          ) : (
            <div className="space-y-2">
              {lowStockProducts.slice(0, LIST_LIMIT).map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border bg-muted/40 p-3 text-left hover:border-primary/40"
                  onClick={() => navigate('/store?tab=stock')}
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold">{p.name}</span>
                    <span className="block text-xs text-muted-foreground">Reorder at {p.reorder_level}</span>
                  </span>
                  <Badge variant={(p.stock_on_hand || 0) === 0 ? 'destructive' : 'warning'} className="shrink-0">
                    {(p.stock_on_hand || 0) === 0 ? 'Out of stock' : `${p.stock_on_hand} left`}
                  </Badge>
                </button>
              ))}
              {lowStockProducts.length > LIST_LIMIT && (
                <p className="pt-1 text-center text-xs text-muted-foreground">+{lowStockProducts.length - LIST_LIMIT} more</p>
              )}
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  )
}

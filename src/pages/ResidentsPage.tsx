import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useDemoData } from '@/contexts/DemoDataContext'
import { useAction } from '@/lib/useAction'
import { PageHeader } from '@/components/ModuleTabs'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/components/ui/toast'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { EmptyState } from '@/components/ui/loading'
import { formatCurrency, formatDate, formatMonth, todayIST } from '@/lib/utils'
import type { Payment, Resident, ResidentStatus } from '@/types/database'
import { Search, Eye, EyeOff, Phone, BedDouble, User, CalendarX, KeyRound, UserMinus, Users, CalendarClock, Trash2, ArrowRightLeft } from 'lucide-react'
import { CancelEntryDialog } from '@/components/CancelEntryDialog'
import { ChangeRentDialog, NoticeDialog, ChangeJoinDateDialog } from '@/components/ResidentAccountDialogs'
import { periodLabel, shortDate } from '@/lib/rentLedger'
import { TransferBedDialog } from '@/components/BedDialogs'
import { StoreAccountPaymentDialog } from '@/components/StoreAccountPaymentDialog'

type FilterTab = 'all' | 'active' | 'checked_out'

const statusBadgeVariant: Record<ResidentStatus, 'success' | 'warning' | 'destructive'> = {
  active: 'success',
  notice: 'warning',
  checked_out: 'destructive',
  vacated: 'destructive',
}

const statusLabel: Record<ResidentStatus, string> = {
  active: 'Active',
  notice: 'Notice',
  checked_out: 'Checked Out',
  vacated: 'Vacated',
}

export function ResidentsPage() {
  const navigate = useNavigate()
  const {
    residents, payments, rentDueList, resetResidentPin, markAdvanceReceived, setResidentNotice,
    cashAccounts, accountByKind, rentChangesFor, deletePayment, transfersFor,
  } = useDemoData()
  const { isAdmin } = useAuth()
  const { run, busy } = useAction()
  const { addToast } = useToast()
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [showPin, setShowPin] = useState(false)
  const [showRentDialog, setShowRentDialog] = useState(false)
  const [showNoticeDialog, setShowNoticeDialog] = useState(false)
  const [showStorePay, setShowStorePay] = useState(false)
  const [showJoinDateDialog, setShowJoinDateDialog] = useState(false)
  const [showTransferDialog, setShowTransferDialog] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Payment | null>(null)
  // Which account a late advance is received into; empty means Rent Cash
  const [advanceAccountId, setAdvanceAccountId] = useState('')
  // Read the live record so a PIN reset or status change shows immediately
  const selected = selectedId ? residents.find(r => r.id === selectedId) || null : null
  const setSelected = (resident: Resident | null) => {
    setShowPin(false) // never carry an unmasked PIN over to the next resident
    setSelectedId(resident ? resident.id : null)
  }
  const hasLeft = (r: Resident) => r.status === 'checked_out' || r.status === 'vacated'
  const [tab, setTab] = useState<FilterTab>('active')

  const tabFiltered = residents.filter((r) => {
    if (tab === 'active') return r.status === 'active' || r.status === 'notice'
    if (tab === 'checked_out') return r.status === 'checked_out' || r.status === 'vacated'
    return true
  })

  const filtered = tabFiltered.filter((r) => {
    if (!search) return true
    const q = search.toLowerCase()
    return (
      r.application?.full_name.toLowerCase().includes(q) ||
      r.bed?.room?.room_no?.toLowerCase().includes(q) ||
      r.application?.phone?.includes(q)
    )
  })

  const activeCount = residents.filter((r) => r.status === 'active' || r.status === 'notice').length
  const checkedOutCount = residents.filter((r) => r.status === 'checked_out' || r.status === 'vacated').length

  const getBalance = (residentId: string) => {
    const due = rentDueList.find((r) => r.resident_id === residentId)
    return due ? due.balance : 0
  }

  const getResidentPayments = (residentId: string) =>
    payments.filter((p) => p.resident_id === residentId).sort((a, b) => b.paid_on.localeCompare(a.paid_on))

  return (
    <div className="space-y-5">
      <PageHeader
        title="Residents"
        icon={Users}
        description={`${activeCount} staying now · ${checkedOutCount} checked out`}
        actions={
          <div className="relative w-full sm:w-72">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Search residents"
              placeholder="Search name, room, phone…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
        }
      />

      {/* Filter Tabs */}
      <Tabs value={tab} onValueChange={(v) => setTab(v as FilterTab)}>
        <TabsList>
          <TabsTrigger value="all">All ({residents.length})</TabsTrigger>
          <TabsTrigger value="active">Active ({activeCount})</TabsTrigger>
          <TabsTrigger value="checked_out">Checked Out ({checkedOutCount})</TabsTrigger>
        </TabsList>

        <TabsContent value={tab}>
          {filtered.length === 0 ? (
            <EmptyState
              icon={Users}
              title={search ? 'No match' : residents.length === 0 ? 'No residents yet' : 'Nobody in this list'}
              description={search
                ? `Nothing matches "${search}". Check the spelling or try the room number.`
                : residents.length === 0
                  ? 'Residents appear here once an application is approved and a bed is allocated under Admissions.'
                  : 'Switch tabs to see other residents.'}
            />
          ) : (
            <>
              {/* Desktop table */}
              <div className="hidden md:block">
                <Card>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name</TableHead>
                        <TableHead>Room</TableHead>
                        <TableHead>Phone</TableHead>
                        <TableHead>Rent</TableHead>
                        <TableHead>Balance</TableHead>
                        <TableHead>Status</TableHead>
                        {tab !== 'active' && <TableHead>Check-out</TableHead>}
                        <TableHead></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filtered.map((res) => {
                        const balance = getBalance(res.id)
                        return (
                          <TableRow key={res.id}>
                            <TableCell className="font-medium">{res.application?.full_name}</TableCell>
                            <TableCell>Room {res.bed?.room?.room_no || '—'} · Bed {res.bed?.bed_label}</TableCell>
                            <TableCell>{res.application?.phone}</TableCell>
                            <TableCell>{formatCurrency(res.monthly_rent)}</TableCell>
                            <TableCell>
                              {hasLeft(res) ? (
                                <span className="text-muted-foreground">—</span>
                              ) : balance > 0 ? (
                                <span className="text-destructive font-medium">{formatCurrency(balance)}</span>
                              ) : (
                                <span className="text-green-700">Paid</span>
                              )}
                            </TableCell>
                            <TableCell>
                              <Badge variant={statusBadgeVariant[res.status]}>
                                {statusLabel[res.status]}
                              </Badge>
                            </TableCell>
                            {tab !== 'active' && (
                              <TableCell>
                                {res.check_out_date ? formatDate(res.check_out_date) : '—'}
                              </TableCell>
                            )}
                            <TableCell>
                              <Button variant="ghost" size="icon" onClick={() => setSelected(res)} aria-label={`View ${res.application?.full_name || 'resident'}`}>
                                <Eye className="h-4 w-4" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                </Card>
              </div>

              {/* Mobile cards */}
              <div className="md:hidden space-y-3">
                {filtered.map((res) => {
                  const balance = getBalance(res.id)
                  return (
                    <Card key={res.id} className="cursor-pointer hover:shadow-md" onClick={() => setSelected(res)}>
                      <CardContent className="p-4">
                        <div className="flex items-start justify-between">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <p className="font-semibold">{res.application?.full_name}</p>
                              <Badge variant={statusBadgeVariant[res.status]} className="text-[10px] px-1.5 py-0">
                                {statusLabel[res.status]}
                              </Badge>
                            </div>
                            <div className="flex items-center gap-3 text-xs text-muted-foreground">
                              <span className="flex items-center gap-1">
                                <BedDouble className="h-3 w-3" />Room {res.bed?.room?.room_no || '—'}
                              </span>
                              <span className="flex items-center gap-1">
                                <Phone className="h-3 w-3" />{res.application?.phone}
                              </span>
                            </div>
                            {hasLeft(res) && res.check_out_date && (
                              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                                <CalendarX className="h-3 w-3" />
                                Checked out: {formatDate(res.check_out_date)}
                              </div>
                            )}
                          </div>
                          <div className="text-right">
                            <p className="text-sm font-medium">{formatCurrency(res.monthly_rent)}</p>
                            {!hasLeft(res) && balance > 0 && (
                              <p className="text-xs text-destructive">{formatCurrency(balance)} due</p>
                            )}
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  )
                })}
              </div>
            </>
          )}
        </TabsContent>
      </Tabs>

      {/* Resident Detail Dialog */}
      <Dialog open={!!selected} onClose={() => setSelected(null)}>
        {selected && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <User className="h-5 w-5" /> {selected.application?.full_name}
                <Badge variant={statusBadgeVariant[selected.status]} className="ml-2">
                  {statusLabel[selected.status]}
                </Badge>
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-x-6 gap-y-2">
                <div><p className="text-muted-foreground">Room</p><p className="font-medium">{selected.bed?.room?.room_no || '—'}</p></div>
                <div><p className="text-muted-foreground">Bed</p><p className="font-medium">{selected.bed?.bed_label}</p></div>
                {transfersFor(selected.id).length > 0 && (
                  <div className="col-span-2 rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                    <p className="font-medium text-foreground">Bed moves</p>
                    {transfersFor(selected.id).map(t => (
                      <p key={t.id}>
                        {formatDate(t.transferred_on)}: {t.from_label} → {t.to_label}
                        {t.new_rent !== t.old_rent ? ` · rent ${formatCurrency(t.old_rent)} → ${formatCurrency(t.new_rent)}` : ''}
                        {t.note ? ` · ${t.note}` : ''}
                        {t.transferred_by_name ? ` · by ${t.transferred_by_name}` : ''}
                      </p>
                    ))}
                  </div>
                )}
                <div><p className="text-muted-foreground">Phone</p><p className="font-medium">{selected.application?.phone}</p></div>
                <div>
                  <p className="text-muted-foreground">Joined on</p>
                  <p className="font-medium">
                    {formatDate(selected.check_in_date)}
                    {isAdmin && (selected.status === 'active' || selected.status === 'notice') && (
                      <Button type="button" variant="ghost" size="sm" className="ml-1 h-6 px-1.5 text-xs text-primary" onClick={() => setShowJoinDateDialog(true)}>
                        Change
                      </Button>
                    )}
                  </p>
                  {(() => {
                    const due = rentDueList.find(d => d.resident_id === selected.id)
                    if (!due) return null
                    return (
                      <p className="text-xs text-muted-foreground">
                        Rent due on day {due.due_day} of each month · {due.next_due_date < todayIST() ? 'unpaid since' : due.next_due_date === todayIST() ? 'due today,' : 'next due'} {shortDate(due.next_due_date, true)}
                      </p>
                    )
                  })()}
                </div>
                <div>
                  <p className="text-muted-foreground">Monthly Rent</p>
                  <p className="font-medium">
                    {formatCurrency(selected.monthly_rent)}
                    {isAdmin && (selected.status === 'active' || selected.status === 'notice') && (
                      <Button type="button" variant="ghost" size="sm" className="ml-1 h-6 px-1.5 text-xs text-primary" onClick={() => setShowRentDialog(true)}>
                        Change
                      </Button>
                    )}
                  </p>
                  {rentChangesFor(selected.id).length > 1 && (
                    <p className="text-xs text-muted-foreground">
                      {rentChangesFor(selected.id).map(c => `${formatCurrency(c.monthly_rent)} from ${formatMonth(c.effective_month)}`).join(' · ')}
                    </p>
                  )}
                </div>
                <div>
                  <p className="text-muted-foreground">Advance (deposit)</p>
                  <p className="font-medium">{selected.deposit_amount > 0 ? formatCurrency(selected.deposit_amount) : 'No advance taken'}</p>
                  {selected.advance_received === false && selected.deposit_amount > 0 && (selected.status === 'active' || selected.status === 'notice') && (
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <Badge variant="warning" className="text-[10px]">Not received yet</Badge>
                      <select
                        aria-label="Account the advance is received into"
                        value={advanceAccountId || accountByKind('rent_collection')?.id || ''}
                        onChange={(e) => setAdvanceAccountId(e.target.value)}
                        className="h-7 rounded-md border border-input bg-background px-1.5 text-xs"
                      >
                        {cashAccounts.filter(a => a.kind === 'rent_collection' || a.kind === 'bank' || a.kind === 'upi').map(a => (
                          <option key={a.id} value={a.id}>{a.name}</option>
                        ))}
                      </select>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        disabled={busy}
                        onClick={async () => {
                          const accountId = advanceAccountId || accountByKind('rent_collection')?.id
                          const accountName = cashAccounts.find(a => a.id === accountId)?.name || 'Rent Cash'
                          const result = await run(() => markAdvanceReceived(selected.id, accountId), 'Advance not recorded')
                          if (result.ok) addToast({ type: 'success', title: 'Advance recorded', description: `${formatCurrency(selected.deposit_amount)} added to ${accountName}.` })
                        }}
                      >
                        Mark as received
                      </Button>
                    </div>
                  )}
                </div>
                {/* S2: Mask entrance PIN behind Show tap, and hide for non-admin roles */}
                {isAdmin && (
                  <div>
                    <p className="text-muted-foreground">Entrance PIN</p>
                    <div className="flex items-center gap-2 mt-0.5">
                      <p className="font-mono font-bold text-primary flex items-center gap-1.5">
                        <KeyRound className="h-3.5 w-3.5" />
                        {!selected.pin ? 'Not set' : showPin ? selected.pin : '••••'}
                        {selected.pin_active === false && (
                          <Badge variant="destructive" className="text-[9px] px-1 py-0">Deactivated</Badge>
                        )}
                      </p>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground flex items-center gap-1"
                        onClick={() => setShowPin(!showPin)}
                      >
                        {showPin ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                        {showPin ? 'Hide' : 'Show'}
                      </Button>
                      {(selected.status === 'active' || selected.status === 'notice') && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-1.5 text-xs text-primary"
                          disabled={busy}
                          onClick={async () => {
                            const result = await run(() => resetResidentPin(selected.id), 'PIN not changed')
                            if (!result.ok) return
                            setShowPin(true)
                            addToast({ type: 'success', title: 'New PIN issued', description: `Give ${selected.application?.full_name || 'the resident'} her new PIN: ${result.value}` })
                          }}
                        >
                          New PIN
                        </Button>
                      )}
                    </div>
                  </div>
                )}
                {(selected.status === 'checked_out' || selected.status === 'vacated') && selected.check_out_date && (
                  <div>
                    <p className="text-muted-foreground">Check-out</p>
                    <p className="font-medium">{formatDate(selected.check_out_date)}</p>
                  </div>
                )}
              </div>

              {selected.status === 'notice' && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
                  <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" />
                  <p>
                    On notice{selected.notice_given_on ? ` since ${formatDate(selected.notice_given_on)}` : ''}
                    {selected.expected_checkout_date ? ` · expected to leave on ${formatDate(selected.expected_checkout_date)}` : ''}.
                    She keeps her bed until she is checked out.
                  </p>
                </div>
              )}

              {(() => {
                const due = rentDueList.find(d => d.resident_id === selected.id)
                if (!due || due.balance <= 0) return null
                return (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3">
                    <p className="font-semibold text-red-900">Owes {formatCurrency(due.balance)}</p>
                    <ul className="mt-1 space-y-0.5 text-xs text-red-900/80">
                      {due.months_owed.map(m => <li key={m.month}>{m.label}: {formatCurrency(m.balance)} rent unpaid</li>)}
                      {(due.store_dues || 0) > 0 && (
                        <li className="flex flex-wrap items-center gap-2">
                          Store account: {formatCurrency(due.store_dues || 0)}
                          <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => setShowStorePay(true)}>
                            Record store payment
                          </Button>
                        </li>
                      )}
                    </ul>
                  </div>
                )
              })()}

              <div className="border-t pt-3">
                <p className="font-semibold mb-2">Rent records</p>
                {getResidentPayments(selected.id).length === 0 ? (
                  <p className="text-muted-foreground">No payments recorded</p>
                ) : (
                  <div className="space-y-2">
                    {getResidentPayments(selected.id).map((pay) => (
                      <div key={pay.id} className="flex justify-between items-center p-2 bg-muted/50 rounded">
                        <div>
                          <p className="font-medium">{periodLabel(selected.check_in_date, pay.period_month)}</p>
                          <p className="text-xs text-muted-foreground">{formatDate(pay.paid_on)} · {pay.mode} · {pay.receipt_no}</p>
                        </div>
                        <div className="flex items-center gap-1">
                          <p className="font-semibold">{formatCurrency(pay.amount)}</p>
                          {isAdmin && !pay.checkout_receipt_no && (selected.status === 'active' || selected.status === 'notice') && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-destructive hover:bg-destructive/10"
                              onClick={() => setDeleteTarget(pay)}
                              aria-label={`Delete rent record ${pay.receipt_no}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-2 pt-2">
                <a
                  href={`tel:+91${selected.application?.phone}`}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-md border border-input bg-background text-sm font-medium hover:bg-accent"
                >
                  <Phone className="h-4 w-4" /> Call
                </a>
                <a
                  href={`https://wa.me/91${selected.application?.phone}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-md border border-input bg-background text-sm font-medium hover:bg-accent"
                >
                  WhatsApp
                </a>
                {(selected.status === 'active' || selected.status === 'notice') && (
                  <Button variant="outline" className="w-full" onClick={() => setShowTransferDialog(true)}>
                    <ArrowRightLeft className="h-4 w-4 mr-1.5" /> Move to another bed
                  </Button>
                )}
                {selected.status === 'active' && (
                  <Button variant="outline" className="w-full" onClick={() => setShowNoticeDialog(true)}>
                    <CalendarClock className="h-4 w-4 mr-1.5" /> Put on notice
                  </Button>
                )}
                {selected.status === 'notice' && (
                  <Button
                    variant="outline"
                    className="w-full"
                    disabled={busy}
                    onClick={async () => {
                      const result = await run(() => setResidentNotice(selected.id, false), 'Notice not changed')
                      if (result.ok) addToast({ type: 'success', title: 'Taken off notice', description: `${selected.application?.full_name || 'She'} is staying.` })
                    }}
                  >
                    <CalendarClock className="h-4 w-4 mr-1.5" /> Take off notice
                  </Button>
                )}
                {(selected.status === 'active' || selected.status === 'notice') && (
                  <Button
                    variant="destructive"
                    className="w-full mt-1"
                    onClick={() => {
                      const id = selected.id
                      setSelected(null)
                      navigate(`/admissions?tab=vacate&resident=${id}`)
                    }}
                  >
                    <UserMinus className="h-4 w-4 mr-1.5" />
                    Check out & settle
                  </Button>
                )}
              </div>
            </div>
          </>
        )}
      </Dialog>

      <CancelEntryDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        reasonRequired={false}
        title={deleteTarget ? `Delete rent record ${deleteTarget.receipt_no}?` : 'Delete rent record?'}
        description={deleteTarget ? (
          <>
            Are you sure you want to delete this record? This will recalculate the resident's balance:{' '}
            {formatCurrency(deleteTarget.amount)} for {formatMonth(deleteTarget.period_month)} will show as unpaid again, and any
            money this receipt put into an account is taken back out.
          </>
        ) : null}
        confirmLabel="Delete record"
        onConfirm={async (reason) => {
          if (!deleteTarget) return false
          const result = await run(() => deletePayment(deleteTarget.id, reason), 'Record not deleted')
          if (result.ok) addToast({ type: 'success', title: 'Rent record deleted', description: `${deleteTarget.receipt_no} no longer counts as rent paid. Her balance has been recalculated.` })
          return result.ok
        }}
      />

      {selected && (
        <>
          <ChangeRentDialog open={showRentDialog} onClose={() => setShowRentDialog(false)} resident={selected} />
          <NoticeDialog open={showNoticeDialog} onClose={() => setShowNoticeDialog(false)} resident={selected} />
          <ChangeJoinDateDialog open={showJoinDateDialog} onClose={() => setShowJoinDateDialog(false)} resident={selected} />
          <TransferBedDialog open={showTransferDialog} onClose={() => setShowTransferDialog(false)} resident={selected} />
          {showStorePay && (
            <StoreAccountPaymentDialog
              open
              onClose={() => setShowStorePay(false)}
              residentId={selected.id}
              residentName={selected.application?.full_name || 'This resident'}
            />
          )}
        </>
      )}
    </div>
  )
}

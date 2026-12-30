import { useState, useEffect, useMemo, useRef } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useDemoData } from '@/contexts/DemoDataContext'
import { useAuth } from '@/contexts/AuthContext'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { EmptyState } from '@/components/ui/loading'
import { useToast } from '@/components/ui/toast'
import { cn, formatCurrency, formatDate, formatMonth, todayIST, currentMonthIST } from '@/lib/utils'
import { BRAND } from '@/lib/brandConfig'
import { PrintTemplate } from '@/components/PrintTemplate'
import { printIsolatedReceipt } from '@/lib/printUtils'
import { numberToWordsINR } from '@/lib/numberToWords'
import {
  Plus, Phone, MessageCircle, Printer, Search, IndianRupee,
  Download, Banknote, CreditCard, Landmark, ShoppingBag, Trash2
} from 'lucide-react'
import type { Payment, RentBreakdownItem } from '@/types/database'
import { buildRentLedger, periodLabel, shortDate } from '@/lib/rentLedger'
import { CancelEntryDialog } from '@/components/CancelEntryDialog'
import { StoreAccountPaymentDialog } from '@/components/StoreAccountPaymentDialog'
import { exportToCsv } from '@/lib/csv'

const paymentSchema = z.object({
  resident_id: z.string().min(1, 'Select a resident'),
  period_month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose the month this rent is for'),
  amount: z
    .number({ invalid_type_error: 'Enter the amount received' })
    .positive('Amount must be more than ₹0')
    .max(1000000, 'Amount looks too large — check for an extra zero'),
  paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the payment date')
    .refine(d => d <= todayIST(), 'The payment date cannot be in the future'),
  mode: z.enum(['cash', 'UPI', 'bank']),
  reference: z.string().trim().max(60, 'Reference is too long').optional(),
}).superRefine((data, ctx) => {
  if (data.mode !== 'cash' && !data.reference) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['reference'],
      message: data.mode === 'UPI' ? 'Enter the UPI transaction ID' : 'Enter the bank UTR / reference number',
    })
  }
})

type PaymentFormData = z.infer<typeof paymentSchema>


export function PaymentsPage() {
  const {
    payments, deletedPayments, residents, rentDueList, sales, cashAccounts, addPayment, deletePayment,
    rentChangesFor, checkoutRentRule,
  } = useDemoData()
  const { profile, isAccounts, isAdmin } = useAuth()
  const { addToast } = useToast()
  const [tab, setTab] = useState('all')
  const [search, setSearch] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [receiptPayment, setReceiptPayment] = useState<Payment | null>(null)
  const receiptPrintRef = useRef<HTMLDivElement>(null)
  const [overpayment, setOverpayment] = useState<{ data: PaymentFormData; balance: number } | null>(null)
  const lastPrefillKey = useRef('')
  const [saving, setSaving] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Payment | null>(null)
  const [storePayFor, setStorePayFor] = useState<{ id: string; name: string } | null>(null)

  const currentMonth = currentMonthIST()

  const form = useForm<PaymentFormData>({
    resolver: zodResolver(paymentSchema),
    defaultValues: {
      resident_id: '',
      period_month: currentMonth,
      amount: 0,
      paid_on: todayIST(),
      mode: 'cash',
      reference: ''
    },
  })

  const watchMode = form.watch('mode')
  const watchResidentId = form.watch('resident_id')
  const watchPeriodMonth = form.watch('period_month')

  // The rent ledger row for one resident and rent period (named by the month it starts in): what
  // is due, what is paid and what is left. Same calculation as the dues list and the checkout.
  const monthRowFor = (residentId: string, month: string): RentBreakdownItem | undefined => {
    const res = residents.find(r => r.id === residentId)
    if (!res) return undefined
    const today = todayIST()
    return buildRentLedger({
      checkInDate: res.check_in_date,
      uptoDate: today < res.check_in_date ? res.check_in_date : today,
      leaving: false,
      // A period that has not started can be paid in advance: list up to it
      includeThroughMonth: month,
      monthlyRent: res.monthly_rent,
      rentChanges: rentChangesFor(residentId),
      rule: checkoutRentRule,
      payments: payments.filter(p => p.resident_id === residentId),
    }).find(row => row.month === month && row.rent_due > 0)
  }

  const balanceFor = (residentId: string, month: string): number => {
    const row = monthRowFor(residentId, month)
    return row ? Math.max(0, row.rent_due - row.amount_paid) : 0
  }

  // Pre-fill the amount with the balance due, but only when the resident or month is changed —
  // never while staff are typing a part payment (background data refreshes used to overwrite it).
  useEffect(() => {
    const key = `${watchResidentId}|${watchPeriodMonth}`
    if (!watchResidentId || !watchPeriodMonth || key === lastPrefillKey.current) return
    lastPrefillKey.current = key
    form.setValue('amount', balanceFor(watchResidentId, watchPeriodMonth))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchResidentId, watchPeriodMonth])

  const openPaymentForm = (residentId = '') => {
    lastPrefillKey.current = ''
    // Start with her oldest unpaid month, so arrears are cleared before the current month
    const oldestOwed = rentDueList.find(d => d.resident_id === residentId)?.months_owed[0]?.month
    form.reset({ resident_id: residentId, period_month: oldestOwed || currentMonthIST(), amount: 0, paid_on: todayIST(), mode: 'cash', reference: '' })
    setShowForm(true)
  }

  // Money received this month, by the day it came in, so these match the cash book.
  // Rent settled out of an advance at checkout brought in no new money and is counted apart.
  const receivedThisMonth = useMemo(
    () => payments.filter(p => p.paid_on.startsWith(currentMonth) && !p.checkout_receipt_no),
    [payments, currentMonth]
  )
  const sumByMode = (mode: Payment['mode']) => receivedThisMonth.filter(p => p.mode === mode).reduce((s, p) => s + p.amount, 0)
  const bankTotal = sumByMode('bank')
  const upiTotal = sumByMode('UPI')
  const rentCashTotal = sumByMode('cash')
  const settledAtCheckoutTotal = useMemo(
    () => payments.filter(p => p.paid_on.startsWith(currentMonth) && p.checkout_receipt_no).reduce((s, p) => s + p.amount, 0),
    [payments, currentMonth]
  )

  const storeSalesTotal = useMemo(() => sales
    .filter(s => s.payment_mode !== 'on_account' && s.sale_date.startsWith(currentMonth))
    .reduce((s, x) => s + x.total, 0), [sales, currentMonth])

  const storeAccountBalance = cashAccounts.find(a => a.kind === 'store_counter')?.balance || 0
  const rentAccountBalance = cashAccounts.find(a => a.kind === 'rent_collection')?.balance || 0

  const grandTotal = bankTotal + upiTotal + rentCashTotal

  const defaulters = rentDueList.filter(r => r.balance > 0)

  // Filter payments by search and active tab
  const activePayments = useMemo(() => {
    // Deleted receipts are kept for the record and listed only under their own admin tab
    let list = [...(tab === 'deleted' ? deletedPayments : payments)].sort((a, b) => b.paid_on.localeCompare(a.paid_on) || b.receipt_no.localeCompare(a.receipt_no))

    if (tab === 'bank') list = list.filter(p => p.mode === 'bank')
    else if (tab === 'upi') list = list.filter(p => p.mode === 'UPI')
    else if (tab === 'cash_rent') list = list.filter(p => p.mode === 'cash')

    if (search.trim()) {
      const q = search.toLowerCase()
      list = list.filter(p => {
        const res = residents.find(r => r.id === p.resident_id)
        return (
          p.receipt_no.toLowerCase().includes(q) ||
          (p.reference && p.reference.toLowerCase().includes(q)) ||
          (res?.application?.full_name && res.application.full_name.toLowerCase().includes(q)) ||
          (res?.bed?.room?.room_no && res.bed.room.room_no.includes(q))
        )
      })
    }

    return list
  }, [payments, deletedPayments, tab, search, residents])

  // Every store sale, however it was paid
  const storeSalesEntries = useMemo(() => {
    let list = [...sales]
    if (search.trim()) {
      const q = search.toLowerCase()
      list = list.filter(s => s.id.toLowerCase().includes(q) || s.sold_by.toLowerCase().includes(q))
    }
    return list.sort((a, b) => b.sale_date.localeCompare(a.sale_date))
  }, [sales, search])

  const savePayment = async (data: PaymentFormData) => {
    if (saving) return
    setSaving(true)
    try {
      const payment = await addPayment({
        resident_id: data.resident_id,
        period_month: data.period_month,
        amount: data.amount,
        mode: data.mode,
        reference: data.reference || null,
        // Everyone but an admin records money on the day it is entered; the database decides that day
        paid_on: isAdmin ? data.paid_on : null,
      })
      addToast({
        type: 'success',
        title: 'Payment recorded',
        description: `Receipt ${payment.receipt_no} for ${formatCurrency(payment.amount)}, dated ${formatDate(payment.paid_on)}.`
      })
      setOverpayment(null)
      setShowForm(false)
      // Show the receipt straight away so it can be printed or shown to the resident
      setReceiptPayment(payment)
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Payment not recorded',
        description: err instanceof Error ? err.message : 'Please try again.'
      })
    } finally {
      setSaving(false)
    }
  }

  const handleRecord = (data: PaymentFormData) => {
    const balance = balanceFor(data.resident_id, data.period_month)
    // Paying more than is due is usually an extra zero or the wrong month; ask before issuing the receipt
    if (data.amount > balance) {
      setOverpayment({ data, balance })
      return
    }
    return savePayment(data)
  }

  const handleExport = () => {
    if (tab === 'cash_store') {
      if (storeSalesEntries.length === 0) {
        addToast({ type: 'info', title: 'No store sales to export' })
        return
      }
      const data = storeSalesEntries.map(s => ({
        'Sale ID': s.id,
        'Date': s.sale_date,
        'Payment Mode': s.payment_mode === 'on_account' ? 'On resident account' : s.payment_mode === 'UPI' ? 'UPI' : 'Cash',
        'Sold By': s.sold_by,
        'Amount (INR)': s.total,
        'Items Count': s.items?.length || 0,
      }))
      exportToCsv(data, `store_sales_${todayIST()}`)
      addToast({ type: 'success', title: 'Export complete', description: 'Exported store sales to CSV.' })
      return
    }

    if (tab === 'defaulters') {
      if (defaulters.length === 0) {
        addToast({ type: 'info', title: 'No defaulters to export' })
        return
      }
      const data = defaulters.map(d => ({
        'Resident': d.resident_name,
        'Room': d.room_no,
        'Bed': d.bed_label,
        'Phone': d.phone,
        'Unpaid Months': d.months_owed.map(m => `${m.month}: ${m.balance}`).join('; '),
        'Rent Owed (all months)': d.rent_balance,
        'Of Which Earlier Months': d.arrears,
        'Store Account': d.store_dues || 0,
        'Total Pending': d.balance,
      }))
      exportToCsv(data, `rent_defaulters_${todayIST()}`)
      addToast({ type: 'success', title: 'Export complete', description: 'Exported rent defaulters list to CSV.' })
      return
    }

    if (activePayments.length === 0) {
      addToast({ type: 'info', title: 'No records to export' })
      return
    }

    const data = activePayments.map(p => {
      const res = residents.find(r => r.id === p.resident_id)
      return {
        'Receipt No': p.receipt_no,
        'Resident': res?.application?.full_name || '—',
        'Room': res?.bed?.room?.room_no || '—',
        'Bed': res?.bed?.bed_label || '—',
        'Period Month': p.period_month,
        'Amount (INR)': p.amount,
        'Mode': p.mode.toUpperCase(),
        'Reference No': p.reference || '—',
        'Paid Date': p.paid_on,
        'Received By': p.received_by,
        'Status': p.voided_at ? `DELETED: ${p.void_reason || ''}` : 'VALID',
      }
    })

    exportToCsv(data, `payments_${tab}_${todayIST()}`)
    addToast({ type: 'success', title: 'Export complete', description: `Exported ${activePayments.length} payment record(s) to CSV.` })
  }

  const renderPaymentTable = (list: Payment[]) => {
    if (list.length === 0) {
      return <EmptyState title="No payments found" description="No payment entries match the selected filter." />
    }
    return (
      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Receipt</TableHead>
              <TableHead>Resident</TableHead>
              <TableHead>Room</TableHead>
              <TableHead>Rent period</TableHead>
              <TableHead>Amount</TableHead>
              <TableHead>Channel / Mode</TableHead>
              <TableHead>Reference / Txn ID</TableHead>
              <TableHead>Paid On</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.map((pay) => {
              const res = residents.find(r => r.id === pay.resident_id)
              return (
                <TableRow key={pay.id} className={pay.voided_at ? 'opacity-60' : undefined}>
                  <TableCell className="font-mono font-bold text-xs">
                    {pay.receipt_no}
                    {pay.voided_at && <Badge variant="destructive" className="ml-2">Deleted</Badge>}
                  </TableCell>
                  <TableCell className="font-semibold text-foreground">{res?.application?.full_name || '—'}</TableCell>
                  <TableCell className="text-xs">Room {res?.bed?.room?.room_no || '—'} ({res?.bed?.bed_label || '—'})</TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{periodLabel(res?.check_in_date, pay.period_month)}</TableCell>
                  <TableCell className={cn('font-bold text-foreground', pay.voided_at && 'line-through')}>{formatCurrency(pay.amount)}</TableCell>
                  <TableCell>
                    <Badge variant={pay.mode === 'cash' ? 'success' : pay.mode === 'UPI' ? 'info' : 'default'}>
                      {pay.mode === 'UPI' ? 'UPI' : pay.mode === 'bank' ? 'Bank' : 'Cash'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-xs font-mono">
                    {pay.voided_at ? `${pay.void_reason || 'Deleted'}${pay.voided_by_name && !(pay.void_reason || '').includes(pay.voided_by_name) ? ` · ${pay.voided_by_name}` : ''}` : pay.reference || '—'}
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap">{formatDate(pay.paid_on)}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-primary hover:bg-primary/10"
                      onClick={() => setReceiptPayment(pay)}
                      aria-label={`View receipt ${pay.receipt_no}`}
                    >
                      <Printer className="h-4 w-4" />
                    </Button>
                    {isAccounts && !pay.voided_at && !pay.checkout_receipt_no && (res?.status === 'active' || res?.status === 'notice') && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-destructive hover:bg-destructive/10"
                        onClick={() => setDeleteTarget(pay)}
                        aria-label={`Delete receipt ${pay.receipt_no}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </Card>
    )
  }

  const ledgerCards = [
    { key: 'bank', label: 'Rent by bank', amount: bankTotal, note: `Received in ${formatMonth(currentMonth)}`, icon: Landmark, tone: 'bg-blue-100 text-blue-700', ring: 'ring-blue-500' },
    { key: 'upi', label: 'Rent by UPI', amount: upiTotal, note: `Received in ${formatMonth(currentMonth)}`, icon: CreditCard, tone: 'bg-purple-100 text-purple-700', ring: 'ring-purple-500' },
    { key: 'cash_rent', label: 'Rent in cash', amount: rentCashTotal, note: `Rent Cash holds ${formatCurrency(rentAccountBalance)}`, icon: Banknote, tone: 'bg-green-100 text-green-700', ring: 'ring-green-500' },
    { key: 'cash_store', label: 'Store sales', amount: storeSalesTotal, note: `Store Counter holds ${formatCurrency(storeAccountBalance)}`, icon: ShoppingBag, tone: 'bg-amber-100 text-amber-700', ring: 'ring-amber-500' },
  ]

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold">Rent collection</h2>
          <p className="text-sm text-muted-foreground">
            {formatCurrency(grandTotal)} rent received in {formatMonth(currentMonth)}
            {settledAtCheckoutTotal > 0 && ` · ${formatCurrency(settledAtCheckoutTotal)} more settled from advances at checkout`}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Button variant="outline" onClick={handleExport}>
            <Download /> Export CSV
          </Button>
          <Button onClick={() => openPaymentForm()}>
            <Plus /> Record payment
          </Button>
        </div>
      </div>

      {/* Mode-wise totals; tap one to see its ledger */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {ledgerCards.map((card) => {
          const Icon = card.icon
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => setTab(tab === card.key ? 'all' : card.key)}
              aria-pressed={tab === card.key}
              className={cn(
                "min-w-0 rounded-xl border bg-card p-3 text-left shadow-sm transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-4",
                tab === card.key && `ring-2 ${card.ring}`
              )}
            >
              <span className="flex items-center gap-2">
                <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", card.tone)}>
                  <Icon className="h-4 w-4" />
                </span>
                <span className="truncate text-xs font-medium text-muted-foreground">{card.label}</span>
              </span>
              <span className="mt-2 block truncate text-lg font-bold sm:text-xl">{formatCurrency(card.amount)}</span>
              <span className="block truncate text-[11px] text-muted-foreground">{card.note}</span>
            </button>
          )
        })}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <TabsList>
            <TabsTrigger value="all">All ({payments.length})</TabsTrigger>
            <TabsTrigger value="defaulters">Dues ({defaulters.length})</TabsTrigger>
            <TabsTrigger value="bank">Bank</TabsTrigger>
            <TabsTrigger value="upi">UPI</TabsTrigger>
            <TabsTrigger value="cash_rent">Rent cash</TabsTrigger>
            <TabsTrigger value="cash_store">Store sales</TabsTrigger>
            {isAccounts && deletedPayments.length > 0 && (
              <TabsTrigger value="deleted">Deleted ({deletedPayments.length})</TabsTrigger>
            )}
          </TabsList>
          {tab !== 'defaulters' && (
            <div className="relative w-full lg:w-72">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="Search payments"
                placeholder="Search receipt, resident, room…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
          )}
        </div>

        <TabsContent value="all" className="mt-4">{renderPaymentTable(activePayments)}</TabsContent>
        <TabsContent value="bank" className="mt-4">{renderPaymentTable(activePayments)}</TabsContent>
        <TabsContent value="upi" className="mt-4">{renderPaymentTable(activePayments)}</TabsContent>
        <TabsContent value="cash_rent" className="mt-4">{renderPaymentTable(activePayments)}</TabsContent>
        {isAccounts && (
          <TabsContent value="deleted" className="mt-4">
            <p className="mb-3 text-sm text-muted-foreground">
              Deleted receipts are kept here for the record. They do not count as rent paid, and any money they brought in was taken back out of the cash book.
            </p>
            {renderPaymentTable(activePayments)}
          </TabsContent>
        )}

        {/* Store Counter Cash Ledger */}
        <TabsContent value="cash_store" className="mt-4">
          {storeSalesEntries.length === 0 ? (
            <EmptyState title="No store sales yet" description="Sales billed at the store counter will appear here." />
          ) : (
            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Sale ID</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Payment Type</TableHead>
                    <TableHead>Handled By</TableHead>
                    <TableHead>Items Billed</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {storeSalesEntries.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell className="font-mono text-xs">{s.id}</TableCell>
                      <TableCell>{formatDate(s.sale_date)}</TableCell>
                      <TableCell>
                        <Badge variant={s.payment_mode === 'cash' ? 'success' : s.payment_mode === 'UPI' ? 'info' : 'warning'}>
                          {s.payment_mode === 'cash' ? 'Cash' : s.payment_mode === 'UPI' ? 'UPI' : 'On resident account'}
                        </Badge>
                      </TableCell>
                      <TableCell>{s.sold_by}</TableCell>
                      <TableCell>{s.items?.length || 0} product line(s)</TableCell>
                      <TableCell className="text-right font-bold text-foreground">{formatCurrency(s.total)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}
        </TabsContent>

        {/* Residents with money outstanding */}
        <TabsContent value="defaulters" className="mt-4">
          <div className="grid gap-3">
            {defaulters.length === 0 ? (
              <EmptyState title="No dues" description="Everyone is paid up to her next due date." />
            ) : (
              defaulters.map((d) => {
                const storeDues = d.store_dues || 0
                const rentBalance = d.rent_balance
                const pendingFor = d.months_owed.length === 1
                  ? `the rent period ${d.months_owed[0].label}`
                  : d.months_owed.length > 1
                    ? `${d.months_owed.length} rent periods (since ${shortDate(d.months_owed[0].due_date || d.next_due_date, true)})`
                    : 'your store account'
                return (
                  <Card key={d.resident_id} className="border-red-200">
                    <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-4">
                      <div className="min-w-0 space-y-1">
                        <p className="truncate font-semibold">{d.resident_name}</p>
                        <p className="text-sm text-muted-foreground">Room {d.room_no} · Bed {d.bed_label}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {rentBalance > 0 && (
                            <Badge variant="destructive">Rent {formatCurrency(rentBalance)}</Badge>
                          )}
                          {storeDues > 0 && (
                            <Badge variant="warning">Store account {formatCurrency(storeDues)}</Badge>
                          )}
                        </div>
                        {d.months_owed.length > 0 && (
                          <ul className="text-xs text-muted-foreground">
                            {d.months_owed.map(m => (
                              <li key={m.month}>
                                {m.label}: <span className={m.month < d.period_month ? 'font-semibold text-destructive' : 'font-medium text-foreground'}>{formatCurrency(m.balance)}</span> unpaid
                                {m.due_date && <span> · due since {shortDate(m.due_date)}</span>}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-2">
                        {rentBalance > 0 && (
                          <Button className="flex-1 sm:flex-none" onClick={() => openPaymentForm(d.resident_id)}>
                            <IndianRupee /> Collect rent
                          </Button>
                        )}
                        {storeDues > 0 && (
                          <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => setStorePayFor({ id: d.resident_id, name: d.resident_name })}>
                            <ShoppingBag /> Store payment
                          </Button>
                        )}
                        {d.phone && (
                          <>
                            <a
                              href={`tel:+91${d.phone}`}
                              aria-label={`Call ${d.resident_name}`}
                              className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-input bg-background hover:bg-accent"
                            >
                              <Phone className="h-4 w-4" />
                            </a>
                            <a
                              href={`https://wa.me/91${d.phone}?text=${encodeURIComponent(`Dear ${d.resident_name}, this is a reminder from ${BRAND.name}: ${formatCurrency(d.balance)} is pending for ${pendingFor}. Kindly pay at the office. Thank you.`)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Send WhatsApp reminder to ${d.resident_name}`}
                              className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-input bg-background text-green-700 hover:bg-accent"
                            >
                              <MessageCircle className="h-4 w-4" />
                            </a>
                          </>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                )
              })
            )}
          </div>
        </TabsContent>
      </Tabs>

      <CancelEntryDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        reasonRequired={false}
        title={deleteTarget ? `Delete receipt ${deleteTarget.receipt_no}?` : 'Delete receipt?'}
        description={deleteTarget ? (
          <>
            Are you sure you want to delete this record? This will recalculate the resident's balance:{' '}
            {formatCurrency(deleteTarget.amount)} for {formatMonth(deleteTarget.period_month)} will show as unpaid again, and any
            money this receipt put into an account is taken back out. The receipt is kept under “Deleted” for the record.
          </>
        ) : null}
        confirmLabel="Delete receipt"
        onConfirm={async (reason) => {
          if (!deleteTarget) return false
          try {
            await deletePayment(deleteTarget.id, reason)
            addToast({ type: 'success', title: 'Receipt deleted', description: `${deleteTarget.receipt_no} no longer counts as rent paid. Her balance has been recalculated.` })
            return true
          } catch (err) {
            addToast({ type: 'error', title: 'Receipt not deleted', description: err instanceof Error ? err.message : 'Please try again.' })
            return false
          }
        }}
      />

      {storePayFor && (
        <StoreAccountPaymentDialog
          open
          onClose={() => setStorePayFor(null)}
          residentId={storePayFor.id}
          residentName={storePayFor.name}
        />
      )}

      {/* Record Payment Dialog */}
      <Dialog open={showForm} onClose={() => setShowForm(false)}>
        <DialogHeader>
          <DialogTitle>Record rent payment</DialogTitle>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(handleRecord)} className="space-y-4" noValidate>
          <div>
            <Label htmlFor="pay-resident">Resident</Label>
            <select
              id="pay-resident"
              {...form.register('resident_id')}
              aria-invalid={!!form.formState.errors.resident_id}
              className="mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              <option value="">Select resident…</option>
              {residents
                .filter(r => r.status === 'active' || r.status === 'notice')
                .sort((a, b) => (a.application?.full_name || '').localeCompare(b.application?.full_name || ''))
                .map(r => (
                  <option key={r.id} value={r.id}>
                    {r.application?.full_name} — Room {r.bed?.room?.room_no || '—'}
                  </option>
                ))}
            </select>
            {form.formState.errors.resident_id && (
              <p className="mt-1 text-xs text-destructive" role="alert">{form.formState.errors.resident_id.message}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="pay-month">Rent period starting in</Label>
              <Input id="pay-month" type="month" {...form.register('period_month')} className="mt-1 h-11" />
              {(() => {
                const row = watchResidentId && watchPeriodMonth ? monthRowFor(watchResidentId, watchPeriodMonth) : undefined
                if (!row?.period_start || !row.period_end) return null
                return (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {shortDate(row.period_start)} – {shortDate(row.period_end, true)} · due {shortDate(row.period_start)}
                    {row.not_due_yet ? ' (paying in advance)' : ''}
                  </p>
                )
              })()}
              {form.formState.errors.period_month && (
                <p className="mt-1 text-xs text-destructive" role="alert">{form.formState.errors.period_month.message}</p>
              )}
            </div>
            <div>
              <Label htmlFor="pay-amount">Amount (₹)</Label>
              <Input
                id="pay-amount"
                type="number"
                inputMode="decimal"
                min={1}
                step="any"
                {...form.register('amount', { valueAsNumber: true })}
                className="mt-1 h-11"
                placeholder="e.g. 8000"
              />
              {form.formState.errors.amount && (
                <p className="mt-1 text-xs text-destructive" role="alert">{form.formState.errors.amount.message}</p>
              )}
            </div>
          </div>
          {watchResidentId && watchPeriodMonth && (
            <p className="-mt-2 text-xs text-muted-foreground">
              Balance due for this period: <span className="font-semibold text-foreground">{formatCurrency(balanceFor(watchResidentId, watchPeriodMonth))}</span>
            </p>
          )}

          <div>
            <Label htmlFor="pay-date">Payment date</Label>
            {isAdmin ? (
              <Input
                id="pay-date"
                type="date"
                max={todayIST()}
                {...form.register('paid_on')}
                aria-invalid={!!form.formState.errors.paid_on}
                className="mt-1 h-11"
              />
            ) : (
              <Input id="pay-date" type="date" value={todayIST()} readOnly disabled className="mt-1 h-11" />
            )}
            <p className="mt-1 text-xs text-muted-foreground">
              {isAdmin
                ? 'The day the money came in. The receipt, the cash book and the ledger all use this date.'
                : 'Always today. Only an admin can record a payment for an earlier date.'}
            </p>
            {form.formState.errors.paid_on && (
              <p className="mt-1 text-xs text-destructive" role="alert">{form.formState.errors.paid_on.message}</p>
            )}
          </div>

          <div>
            <Label>Paid by</Label>
            <div className="mt-1 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Payment mode">
              {([
                { value: 'cash', label: 'Cash', icon: Banknote },
                { value: 'UPI', label: 'UPI', icon: CreditCard },
                { value: 'bank', label: 'Bank', icon: Landmark },
              ] as const).map((option) => (
                <Button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={watchMode === option.value}
                  variant={watchMode === option.value ? 'default' : 'outline'}
                  className="h-11 w-full"
                  onClick={() => form.setValue('mode', option.value, { shouldValidate: form.formState.isSubmitted })}
                >
                  <option.icon /> {option.label}
                </Button>
              ))}
            </div>
          </div>

          <div>
            <Label htmlFor="pay-reference">
              {watchMode === 'bank' ? 'Bank UTR / reference number' : watchMode === 'UPI' ? 'UPI transaction ID' : 'Note (optional)'}
            </Label>
            <Input
              id="pay-reference"
              {...form.register('reference')}
              placeholder={watchMode === 'bank' ? 'e.g. UTR123456789' : watchMode === 'UPI' ? 'e.g. 412345678901' : 'Optional'}
              className="mt-1 h-11"
            />
            {form.formState.errors.reference && (
              <p className="mt-1 text-xs text-destructive" role="alert">{form.formState.errors.reference.message}</p>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" type="button" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save & show receipt'}</Button>
          </DialogFooter>
        </form>
      </Dialog>

      {/* Confirm before taking more than is due */}
      <Dialog open={!!overpayment} onClose={() => setOverpayment(null)}>
        {overpayment && (
          <>
            <DialogHeader>
              <DialogTitle>Amount is more than the balance due</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              You entered <span className="font-semibold text-foreground">{formatCurrency(overpayment.data.amount)}</span>, but only{' '}
              <span className="font-semibold text-foreground">{formatCurrency(overpayment.balance)}</span> is due for{' '}
              {formatMonth(overpayment.data.period_month)}. Check the amount and the month before recording it.
            </p>
            <DialogFooter>
              <Button variant="outline" type="button" onClick={() => setOverpayment(null)}>Go back and fix</Button>
              <Button type="button" disabled={saving} onClick={() => savePayment(overpayment.data)}>
                Record {formatCurrency(overpayment.data.amount)} anyway
              </Button>
            </DialogFooter>
          </>
        )}
      </Dialog>

      {/* Official Rent Receipt Dialog (A4 Printable) */}
      <Dialog open={!!receiptPayment} onClose={() => setReceiptPayment(null)} size="lg">
        {receiptPayment && (() => {
          const res = residents.find(r => r.id === receiptPayment.resident_id)
          // What was due for that month (the joining month may be part of a month)
          const monthlyRent = monthRowFor(receiptPayment.resident_id, receiptPayment.period_month)?.rent_due ?? res?.monthly_rent ?? 0
          // Balance as it stood right after this receipt (newest payments are first in the list),
          // so a reprint of a part-payment receipt never claims the month was paid in full.
          const receiptIndex = payments.findIndex(p => p.id === receiptPayment.id)
          const paidForMonth = payments
            .slice(receiptIndex === -1 ? 0 : receiptIndex)
            .filter(p => p.resident_id === receiptPayment.resident_id && p.period_month === receiptPayment.period_month)
            .reduce((s, p) => s + p.amount, 0)
          const remainingBal = Math.max(0, monthlyRent - paidForMonth)
          const isFullPaid = remainingBal === 0

          return (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2 no-print border-b pb-2 pr-10">
                <div>
                  <h3 className="font-bold text-sm text-primary">Rent Payment Voucher</h3>
                  <p className="text-[11px] text-muted-foreground">{receiptPayment.receipt_no}</p>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    className="h-8 text-xs bg-[#10375C] hover:bg-[#10375C]/90 text-white"
                    onClick={() => {
                      if (receiptPrintRef.current) {
                        printIsolatedReceipt(receiptPrintRef.current.innerHTML, `Rent-Receipt-${receiptPayment.receipt_no}`)
                      } else {
                        window.print()
                      }
                    }}
                  >
                    <Printer className="h-3.5 w-3.5 mr-1.5" /> Print A4 Receipt
                  </Button>
                </div>
              </div>

              {/* Printable Document Payload */}
              <div ref={receiptPrintRef} className="border rounded-xl overflow-hidden max-h-[75vh] overflow-y-auto">
                <PrintTemplate
                  documentTitle="OFFICIAL RENT PAYMENT VOUCHER"
                  referenceNo={receiptPayment.receipt_no}
                  date={formatDate(receiptPayment.paid_on)}
                  guestDetails={{
                    name: res?.application?.full_name || 'Resident',
                    phone: res?.application?.phone || '—',
                    roomBed: `Room ${res?.bed?.room?.room_no || '—'} · Bed ${res?.bed?.bed_label || 'A'}`,
                    admissionDate: res?.check_in_date ? formatDate(res.check_in_date) : undefined,
                    duration: `Rent for ${periodLabel(res?.check_in_date, receiptPayment.period_month)}`,
                  }}
                  signatoryName={profile?.name || 'Authorised Staff'}
                  declarationText={
                    isFullPaid
                      ? "Payment received in full and credited to resident ledger. This is a computer generated official acknowledgement."
                      : `Part-payment received and credited to resident ledger. Monthly Rent: ₹${monthlyRent.toLocaleString('en-IN')}, Total Paid for Month: ₹${paidForMonth.toLocaleString('en-IN')}, Balance Remaining: ₹${remainingBal.toLocaleString('en-IN')}.`
                  }
                  termsNote={`Mode of payment: ${receiptPayment.mode.toUpperCase()}${receiptPayment.reference ? ` · Ref: ${receiptPayment.reference}` : ''}`}
                >
                  <table className="w-full text-xs border border-neutral-300">
                    <thead>
                      <tr className="bg-[#10375C]/10 border-b border-neutral-300 text-neutral-900">
                        <th className="p-2.5 text-left font-bold w-12 text-center">S.No</th>
                        <th className="p-2.5 text-left font-bold">Particulars / Description</th>
                        <th className="p-2.5 text-left font-bold w-32">Billing Period</th>
                        <th className="p-2.5 text-right font-bold w-32">Amount (INR)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200">
                      <tr>
                        <td className="p-2.5 text-center font-mono">1</td>
                        <td className="p-2.5 font-medium">
                          Hostel Accommodation & Facilities Rent
                          <span className="block text-[10px] text-neutral-500 font-normal">
                            Room {res?.bed?.room?.room_no} (Bed {res?.bed?.bed_label})
                          </span>
                        </td>
                        <td className="p-2.5 text-neutral-700">{periodLabel(res?.check_in_date, receiptPayment.period_month)}</td>
                        <td className="p-2.5 text-right font-mono font-bold text-neutral-900">
                          {formatCurrency(receiptPayment.amount)}
                        </td>
                      </tr>
                      <tr className="bg-[#10375C]/10 border-t-2 border-neutral-900 font-bold text-sm">
                        <td colSpan={3} className="p-2.5 text-right text-neutral-900">
                          TOTAL AMOUNT RECEIVED:
                        </td>
                        <td className="p-2.5 text-right font-mono font-black text-[#10375C]">
                          {formatCurrency(receiptPayment.amount)}
                        </td>
                      </tr>
                    </tbody>
                  </table>

                  <div className="p-3 bg-neutral-100 rounded text-xs">
                    <span className="text-neutral-500 font-semibold block text-[10px] uppercase">Amount in Words:</span>
                    <p className="font-bold text-neutral-900 uppercase font-mono">
                      {numberToWordsINR(receiptPayment.amount)}
                    </p>
                  </div>
                </PrintTemplate>
              </div>
            </div>
          )
        })()}
      </Dialog>
    </div>
  )
}

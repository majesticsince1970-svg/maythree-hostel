import { useState, useMemo } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useDemoData } from '@/contexts/DemoDataContext'
import { useAction } from '@/lib/useAction'
import { useAuth } from '@/contexts/AuthContext'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { EmptyState } from '@/components/ui/loading'
import { useToast } from '@/components/ui/toast'
import { formatCurrency, formatDate, todayIST, currentMonthIST } from '@/lib/utils'
import { Plus, XCircle, Download, Search } from 'lucide-react'
import { CancelEntryDialog } from '@/components/CancelEntryDialog'
import type { Expense, ExpenseHead } from '@/types/database'
import { exportToCsv } from '@/lib/csv'

const expenseSchema = z.object({
  expense_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the date'),
  ledger_account_id: z.string().min(1, 'Choose an expense head'),
  vendor_id: z.string().optional(),
  description: z.string().trim().min(2, 'Say what the money was spent on'),
  amount: z.number({ invalid_type_error: 'Enter the amount' }).positive('Amount must be more than ₹0'),
  paid_from: z.string().min(1, 'Paid from is required'),
  bill_no: z.string().optional(),
})

type ExpenseFormData = z.infer<typeof expenseSchema>


export function ExpensesPage() {
  const { expenses, expenseHeads, reloadExpenseHeads, vendors, cashAccounts, addExpense, cancelExpense } = useDemoData()
  const { profile, isAccounts } = useAuth()
  const { addToast } = useToast()
  const [showForm, setShowForm] = useState(false)
  const [filterMonth, setFilterMonth] = useState(currentMonthIST())
  const [filterCategory, setFilterCategory] = useState('all')
  const [search, setSearch] = useState('')
  const [cancelTarget, setCancelTarget] = useState<Expense | null>(null)

  const form = useForm<ExpenseFormData>({
    resolver: zodResolver(expenseSchema),
    defaultValues: {
      expense_date: todayIST(),
      ledger_account_id: '',
      description: '',
      amount: 0,
      paid_from: 'petty_cash',
      bill_no: ''
    },
  })

  const filtered = useMemo(() => {
    return expenses
      .filter(e => !filterMonth || e.expense_date.startsWith(filterMonth))
      .filter(e => filterCategory === 'all' || e.ledger_account_id === filterCategory)
      .filter(e => !search || e.description.toLowerCase().includes(search.toLowerCase()) || (e.bill_no && e.bill_no.toLowerCase().includes(search.toLowerCase())))
      .sort((a, b) => b.expense_date.localeCompare(a.expense_date))
  }, [expenses, filterMonth, filterCategory, search])

  // Cancelled expenses stay in the list but never count towards a total
  const monthTotal = filtered.filter(e => e.status !== 'rejected').reduce((s, e) => s + e.amount, 0)
  const errors = form.formState.errors
  const { run } = useAction()

  const categoryTotals = useMemo(() => {
    return expenseHeads.map(c => ({
      category: c.name,
      total: expenses
        .filter(e => e.status !== 'rejected' && (!filterMonth || e.expense_date.startsWith(filterMonth)) && e.ledger_account_id === c.id)
        .reduce((s, e) => s + e.amount, 0),
    })).filter(c => c.total > 0).sort((a, b) => b.total - a.total)
  }, [expenses, expenseHeads, filterMonth])

  // Open heads grouped the way the Chart of Accounts groups them, in code order
  const headGroups = useMemo(() => {
    const groups = new Map<string, ExpenseHead[]>()
    for (const head of expenseHeads) {
      if (head.is_active) groups.set(head.subgroup, [...(groups.get(head.subgroup) || []), head])
    }
    return Array.from(groups, ([name, heads]) => ({ name, heads }))
  }, [expenseHeads])
  // Closed heads stay in the filter while old entries still use them
  const filterHeads = useMemo(() => {
    const used = new Set(expenses.map(e => e.ledger_account_id))
    return expenseHeads.filter(h => h.is_active || used.has(h.id))
  }, [expenseHeads, expenses])

  const watchPaidFrom = form.watch('paid_from')
  const paidFromAccount = cashAccounts.find(a => a.kind === watchPaidFrom)

  const openForm = () => {
    form.reset({ expense_date: todayIST(), ledger_account_id: '', description: '', amount: 0, paid_from: 'petty_cash', bill_no: '', vendor_id: '' })
    setShowForm(true)
    // A head may have been added on another device a moment ago
    void reloadExpenseHeads()
  }

  const handleSubmit = async (data: ExpenseFormData) => {
    if (data.expense_date > todayIST()) {
      form.setError('expense_date', { message: 'Date cannot be in the future' })
      return
    }
    try {
      await addExpense({
        expense_date: data.expense_date,
        ledger_account_id: data.ledger_account_id,
        vendor_id: data.vendor_id || null,
        description: data.description,
        amount: data.amount,
        paid_from: data.paid_from,
        bill_no: data.bill_no || null,
      })
    } catch (err) {
      // Most often: not enough money in the chosen account
      form.setError('amount', { message: err instanceof Error ? err.message : 'Could not record this expense' })
      return
    }
    addToast({ type: 'success', title: 'Expense recorded', description: `${formatCurrency(data.amount)} under ${expenseHeads.find(h => h.id === data.ledger_account_id)?.name}` })
    setShowForm(false)
  }

  const handleExport = () => {
    if (filtered.length === 0) {
      addToast({ type: 'info', title: 'No data to export' })
      return
    }
    const exportData = filtered.map(exp => ({
      'Date': exp.expense_date,
      'Expense Head': exp.head?.name || '—',
      'Description': exp.description,
      'Vendor': exp.vendor?.name || '—',
      'Amount (INR)': exp.amount,
      'Paid From': exp.paid_from.replace('_', ' ').toUpperCase(),
      'Bill No': exp.bill_no || '—',
      'Status': exp.status === 'rejected' ? 'CANCELLED' : 'RECORDED',
      'Cancel Reason': exp.cancel_reason || '',
    }))
    exportToCsv(exportData, `expenses_${filterMonth || 'all'}_${todayIST()}`)
    addToast({ type: 'success', title: 'Export generated', description: `Exported ${filtered.length} expense record(s) to CSV.` })
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold">Hostel expenses</h2>
          <p className="text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">{formatCurrency(monthTotal)}</span> across {filtered.length} {filtered.length === 1 ? 'entry' : 'entries'} in this view
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Button variant="outline" onClick={handleExport}>
            <Download /> Export CSV
          </Button>
          <Button onClick={openForm}>
            <Plus /> Add expense
          </Button>
        </div>
      </div>

      {/* Category breakdown pills */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {categoryTotals.slice(0, 5).map(ct => (
          <Card key={ct.category}>
            <CardContent className="p-4 text-center">
              <p className="text-xs text-muted-foreground truncate">{ct.category}</p>
              <p className="text-lg font-bold mt-0.5 text-primary">{formatCurrency(ct.total)}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3">
        <Input
          type="month"
          value={filterMonth}
          onChange={(e) => setFilterMonth(e.target.value)}
          className="w-auto"
        />
        <select
          value={filterCategory}
          onChange={(e) => setFilterCategory(e.target.value)}
          aria-label="Filter by expense head"
          className="flex h-10 max-w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        >
          <option value="all">All expense heads</option>
          {filterHeads.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
        </select>
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search description or bill number..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
      </div>

      {/* Expense list */}
      <Card>
        {filtered.length === 0 ? (
          <EmptyState title="No expenses found" description="No expense records match your current filters." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Expense head</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Vendor</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Paid From</TableHead>
                <TableHead>Status</TableHead>
                {isAccounts && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((exp) => (
                <TableRow key={exp.id} className={exp.status === 'rejected' ? 'opacity-60' : undefined}>
                  <TableCell className="whitespace-nowrap">{formatDate(exp.expense_date)}</TableCell>
                  <TableCell><Badge variant="outline">{exp.head?.name || '—'}</Badge></TableCell>
                  <TableCell className="font-medium">
                    {exp.description}
                    {exp.bill_no && <span className="block text-xs text-muted-foreground">Bill: {exp.bill_no}</span>}
                  </TableCell>
                  <TableCell>{exp.vendor?.name || '—'}</TableCell>
                  <TableCell className={`font-bold text-foreground ${exp.status === 'rejected' ? 'line-through' : ''}`}>{formatCurrency(exp.amount)}</TableCell>
                  <TableCell className="capitalize text-xs">{exp.paid_from.replace('_', ' ')}</TableCell>
                  <TableCell>
                    {exp.status === 'rejected' ? (
                      <div>
                        <Badge variant="destructive">Cancelled</Badge>
                        {exp.cancel_reason && <span className="mt-0.5 block max-w-[14rem] text-xs text-muted-foreground">{exp.cancel_reason}</span>}
                      </div>
                    ) : (
                      <Badge variant="success">Recorded</Badge>
                    )}
                  </TableCell>
                  {isAccounts && (
                    <TableCell className="text-right">
                      {exp.status !== 'rejected' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-destructive hover:bg-destructive/10"
                          onClick={() => setCancelTarget(exp)}
                          aria-label={`Cancel expense ${exp.description}`}
                        >
                          <XCircle className="h-4 w-4" /> Cancel
                        </Button>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <CancelEntryDialog
        open={!!cancelTarget}
        onClose={() => setCancelTarget(null)}
        title="Cancel this expense?"
        description={cancelTarget ? (
          <>
            {formatCurrency(cancelTarget.amount)} for “{cancelTarget.description}” will be marked as cancelled and the money put back
            into the account it was paid from. The entry stays in the list so the correction can be seen later.
          </>
        ) : null}
        confirmLabel="Cancel expense"
        onConfirm={async (reason) => {
          if (!cancelTarget) return false
          const result = await run(() => cancelExpense(cancelTarget.id, reason), 'Expense not cancelled')
          if (result.ok) addToast({ type: 'success', title: 'Expense cancelled', description: `${formatCurrency(cancelTarget.amount)} is back in the account.` })
          return result.ok
        }}
      />

      {/* Add Expense Dialog */}
      <Dialog open={showForm} onClose={() => setShowForm(false)}>
        <DialogHeader>
          <DialogTitle>Add Expense</DialogTitle>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="exp-date">Date</Label>
              <Input id="exp-date" type="date" max={todayIST()} {...form.register('expense_date')} className="mt-1 h-11" />
              {errors.expense_date && <p className="mt-1 text-xs text-destructive" role="alert">{errors.expense_date.message}</p>}
            </div>
            <div>
              <Label htmlFor="exp-head">Expense head</Label>
              <select id="exp-head" {...form.register('ledger_account_id')} aria-invalid={!!errors.ledger_account_id} className="mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
                <option value="">Select expense head…</option>
                {headGroups.map(g => (
                  <optgroup key={g.name} label={g.name}>
                    {g.heads.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
                  </optgroup>
                ))}
              </select>
              {errors.ledger_account_id && <p className="mt-1 text-xs text-destructive" role="alert">{errors.ledger_account_id.message}</p>}
            </div>
          </div>
          <div>
            <Label htmlFor="exp-description">What was it for?</Label>
            <Textarea id="exp-description" {...form.register('description')} placeholder="e.g. Vegetables from market" className="mt-1" />
            {errors.description && <p className="mt-1 text-xs text-destructive" role="alert">{errors.description.message}</p>}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="exp-amount">Amount (₹)</Label>
              <Input id="exp-amount" type="number" inputMode="decimal" min={1} step="any" {...form.register('amount', { valueAsNumber: true })} className="mt-1 h-11" placeholder="e.g. 2500" />
              {errors.amount && <p className="mt-1 text-xs text-destructive" role="alert">{errors.amount.message}</p>}
            </div>
            <div>
              <Label htmlFor="exp-paid-from">Paid from</Label>
              <select id="exp-paid-from" {...form.register('paid_from')} className="mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
                <option value="petty_cash">Petty Cash</option>
                {isAccounts && <option value="bank">Hostel Bank Account</option>}
                {isAccounts && <option value="upi">Hostel UPI Account</option>}
              </select>
              {paidFromAccount && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Available: <span className="font-semibold text-foreground">{formatCurrency(paidFromAccount.balance || 0)}</span>
                </p>
              )}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="exp-vendor">Vendor (optional)</Label>
              <select id="exp-vendor" {...form.register('vendor_id')} className="mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
                <option value="">None / direct purchase</option>
                {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </div>
            <div>
              <Label htmlFor="exp-bill">Bill / voucher no. (optional)</Label>
              <Input id="exp-bill" {...form.register('bill_no')} className="mt-1 h-11" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" type="button" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>{form.formState.isSubmitting ? 'Saving…' : 'Record expense'}</Button>
          </DialogFooter>
        </form>
      </Dialog>
    </div>
  )
}

import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { AlertTriangle, CalendarCheck, CheckCircle2, ChevronDown, ChevronUp, Loader2, Lock, LockOpen, RefreshCw, ScrollText } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Loading } from '@/components/ui/loading'
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useToast } from '@/components/ui/toast'
import { OpeningBalancesForm } from '@/components/ledger/OpeningBalancesForm'
import { useAuth } from '@/contexts/AuthContext'
import {
  useBooksStatus, useCloseFinancialYear, useLedgerAccounts, useOpeningBalances, usePostMissingToLedger,
  useReopenFinancialYear, useSetBooksLock, useTrialBalance,
} from '@/lib/useLedger'
import { financialYearOf, formatDrCr, sourceKindLabel, sumMoney, type FinancialYear } from '@/lib/ledger'
import { useAction } from '@/lib/useAction'
import { formatCurrency, formatDate } from '@/lib/utils'
import type { BooksStatus } from '@/types/ledger'

function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

function dayAfter(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

// ───────────────────────────── Books check ─────────────────────────────

function BooksCheckCard({ status }: { status: BooksStatus }) {
  const { addToast } = useToast()
  const { run, busy } = useAction()
  const postMissing = usePostMissingToLedger()
  const { data: accounts } = useLedgerAccounts()
  const suspenseId = accounts?.find(a => a.system_key === 'suspense')?.id
  const differences = status.cash_accounts.filter(a => sumMoney([a.cash_book, -a.ledger]) !== 0)
  const healthy = differences.length === 0 && status.unposted_count === 0 && status.suspense_balance === 0 && status.errors.length === 0

  const handlePost = () => run(async () => {
    const posted = await postMissing.mutateAsync(undefined)
    addToast({
      type: 'success',
      title: posted > 0 ? `${posted} voucher${posted === 1 ? '' : 's'} posted` : 'Nothing was missing',
      description: posted > 0 ? 'The ledger has been brought in line with the cash and bank book.' : 'The ledger already has every cash book line.',
    })
  }, 'Could not post the missing lines')

  return (
    <Card data-testid="books-check">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          {healthy ? <CheckCircle2 className="h-5 w-5 text-green-600" /> : <AlertTriangle className="h-5 w-5 text-amber-600" />}
          {healthy ? 'The ledger agrees with the cash and bank book' : 'The books need attention'}
        </CardTitle>
        <CardDescription>
          Books began {formatDate(status.start_date)} · financial year 1 April to 31 March · {status.voucher_count} voucher{status.voucher_count === 1 ? '' : 's'} posted
          {status.auto_post ? '' : ' · automatic posting is switched off'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="overflow-hidden rounded-lg border">
          <div className="hidden grid-cols-[minmax(0,1fr)_8rem_8rem] gap-x-4 border-b bg-muted/50 px-3 py-2 text-xs font-medium text-muted-foreground sm:grid">
            <span>Account</span><span className="text-right">Cash book</span><span className="text-right">Ledger</span>
          </div>
          <ul className="divide-y">
            {status.cash_accounts.map(a => {
              const same = sumMoney([a.cash_book, -a.ledger]) === 0
              return (
                <li key={a.cash_account_id} className="grid grid-cols-2 items-center gap-x-4 gap-y-0.5 px-3 py-2.5 text-sm sm:grid-cols-[minmax(0,1fr)_8rem_8rem]">
                  <span className="col-span-2 flex min-w-0 items-center gap-2 sm:col-span-1">
                    {same ? <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" /> : <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />}
                    <span className="font-medium sm:font-normal">{a.name}</span>
                  </span>
                  <span className="pl-6 tabular-nums sm:pl-0 sm:text-right">
                    <span className="text-xs text-muted-foreground sm:hidden">Cash book </span>{formatCurrency(a.cash_book)}
                  </span>
                  <span className={`text-right tabular-nums ${same ? '' : 'font-semibold text-amber-700'}`}>
                    <span className="text-xs font-normal text-muted-foreground sm:hidden">Ledger </span>{formatCurrency(a.ledger)}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>

        {(status.unposted_count > 0 || differences.length > 0) && (
          <div className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
            <span>
              {status.unposted_count > 0
                ? `${status.unposted_count} cash book line${status.unposted_count === 1 ? ' is' : 's are'} not in the ledger yet.`
                : 'A cash or bank account shows a different balance in the ledger.'}
              {' '}Posting the missing lines is safe to repeat.
            </span>
            <Button variant="outline" className="h-11 shrink-0 bg-background" onClick={handlePost} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />} Post missing lines
            </Button>
          </div>
        )}
        {status.suspense_balance !== 0 && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            Suspense holds {formatDrCr(status.suspense_balance)}: money the app could not match to an account. Move it to the right account with a journal voucher.
            {suspenseId && <> <Link className="font-medium underline" to={`/accounts?tab=chart&account=${suspenseId}`}>See the entries</Link></>}
          </p>
        )}
        {status.errors.length > 0 && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">
            <p className="font-medium">{status.errors.length} entr{status.errors.length === 1 ? 'y' : 'ies'} could not be posted automatically</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
              {status.errors.slice(0, 5).map((e, i) => (
                <li key={i}>{sourceKindLabel(e.kind)} on {formatDate(e.created_at)}: {e.error}</li>
              ))}
            </ul>
            <p className="mt-1 text-xs">Daily work was not held up. "Post missing lines" tries them again.</p>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

// ───────────────────────────── Opening balances ─────────────────────────────

function OpeningBalancesCard({ status }: { status: BooksStatus }) {
  const [open, setOpen] = useState(false)
  const { data, isLoading, error } = useOpeningBalances(open)
  return (
    <Card data-testid="opening-card">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <ScrollText className="h-5 w-5 text-primary" />
          Opening balances as at {formatDate(status.opening_date)}
          <Badge variant={status.opening_entered ? 'success' : 'warning'}>{status.opening_entered ? 'Entered' : 'Not entered yet'}</Badge>
        </CardTitle>
        <CardDescription>
          What the hostel owned and owed at the end of {formatDate(status.opening_date)}, the day before the books began: cash and bank balances,
          furniture and equipment, deposits paid, residents' advances held, loans and the owners' capital. You can come back and revise them until that period is locked.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Button variant={open ? 'outline' : 'default'} className="h-11" onClick={() => setOpen(o => !o)} aria-expanded={open}>
          {open ? <ChevronUp /> : <ChevronDown />}
          {open ? 'Hide the opening balance sheet' : status.opening_entered ? 'Review or revise opening balances' : 'Enter opening balances'}
        </Button>
        {open && isLoading && <Loading text="Loading the opening balances…" />}
        {open && error && <p className="text-sm text-destructive" role="alert">{error.message}</p>}
        {open && data && <OpeningBalancesForm data={data} onDone={() => setOpen(false)} />}
      </CardContent>
    </Card>
  )
}

// ───────────────────────────── Period lock ─────────────────────────────

const lockSchema = z.object({ locked_until: z.string().min(1, 'Choose a date') })
type LockFormData = z.infer<typeof lockSchema>

function PeriodLockCard({ status }: { status: BooksStatus }) {
  const { isAdmin } = useAuth()
  const { addToast } = useToast()
  const { run, busy } = useAction()
  const setLock = useSetBooksLock()
  const yesterday = dayBefore(status.today)
  const lastClosed = status.closed_years.length > 0 ? [...status.closed_years].sort().pop() as string : null
  const form = useForm<LockFormData>({ resolver: zodResolver(lockSchema), defaultValues: { locked_until: '' } })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting

  const save = async (data: LockFormData) => {
    if (data.locked_until >= status.today) { form.setError('locked_until', { message: 'Choose a date before today' }); return }
    if (data.locked_until < status.start_date) { form.setError('locked_until', { message: `The books start on ${formatDate(status.start_date)}; choose a later date` }); return }
    try {
      await setLock.mutateAsync(data.locked_until)
      addToast({ type: 'success', title: 'Accounts locked', description: `Nothing dated ${formatDate(data.locked_until)} or earlier can be added or changed.` })
      form.reset({ locked_until: '' })
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not lock the accounts' })
    }
  }

  const removeLock = () => run(async () => {
    await setLock.mutateAsync(lastClosed)
    addToast({
      type: 'success',
      title: lastClosed ? 'Lock moved back' : 'Lock removed',
      description: lastClosed ? `The accounts stay closed up to ${formatDate(lastClosed)}, the end of the last closed year.` : 'Entries can be dated any day since the books began.',
    })
  }, 'Could not remove the lock')

  const canUnlock = isAdmin && !!status.locked_until && status.locked_until !== lastClosed

  return (
    <Card data-testid="lock-card">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          {status.locked_until ? <Lock className="h-5 w-5 text-primary" /> : <LockOpen className="h-5 w-5 text-muted-foreground" />}
          Period lock
          <Badge variant={status.locked_until ? 'info' : 'secondary'}>
            {status.locked_until ? `Locked up to ${formatDate(status.locked_until)}` : 'Not locked'}
          </Badge>
        </CardTitle>
        <CardDescription>
          Lock a period once it has been checked (for example after filing GST for the month). Receipts, expenses and vouchers can then no longer be
          added, cancelled or changed on or before that date. Only an admin can move the lock back.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={form.handleSubmit(save)} className="flex flex-col gap-3 sm:flex-row sm:items-end" noValidate>
          <div className="sm:w-48">
            <Label htmlFor="lock-date">Lock everything up to</Label>
            <Input
              id="lock-date" type="date" className="mt-1 h-11" min={status.locked_until ? dayAfter(status.locked_until) : status.start_date} max={yesterday}
              aria-invalid={!!errors.locked_until} {...form.register('locked_until')}
            />
          </div>
          <Button type="submit" className="h-11" disabled={saving}>
            {saving ? <Loader2 className="animate-spin" /> : <Lock />} Lock the accounts
          </Button>
          {canUnlock && (
            <Button type="button" variant="outline" className="h-11" onClick={removeLock} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <LockOpen />} {lastClosed ? 'Move the lock back' : 'Remove the lock'}
            </Button>
          )}
        </form>
        {errors.locked_until && <p className="mt-1 text-xs text-destructive" role="alert">{errors.locked_until.message}</p>}
        {errors.root && <p className="mt-2 text-sm text-destructive" role="alert">{errors.root.message}</p>}
      </CardContent>
    </Card>
  )
}

// ───────────────────────────── Year-end ─────────────────────────────

/** Every financial year from the one the books began in up to the current one, newest first. */
function yearsSince(status: BooksStatus): FinancialYear[] {
  const years: FinancialYear[] = []
  let fy = financialYearOf(status.start_date, status.fy_start_month)
  const current = financialYearOf(status.today, status.fy_start_month)
  while (fy.from <= current.from && years.length < 50) {
    years.unshift(fy)
    fy = financialYearOf(dayAfter(fy.to), status.fy_start_month)
  }
  return years
}

function CloseYearDialog({ year, status, onClose }: { year: FinancialYear | null; status: BooksStatus; onClose: () => void }) {
  const { addToast } = useToast()
  const { run, busy } = useAction()
  const closeYear = useCloseFinancialYear()
  const { data: rows, isLoading } = useTrialBalance(year?.from ?? null, year?.to ?? null)
  // Profit for the year: everything in income and expense accounts up to the year end, as the closing entry will move it
  const profit = rows
    ? -sumMoney(rows.filter(r => r.account_type === 'income' || r.account_type === 'expense').map(r => sumMoney([r.opening, r.debit, -r.credit])))
    : null

  const confirm = () => run(async () => {
    if (!year) return
    const result = await closeYear.mutateAsync(year.to)
    addToast({
      type: 'success',
      title: `${result.label} closed`,
      description: result.voucher_no
        ? `${result.voucher_no}: ${result.profit >= 0 ? 'net profit' : 'net loss'} of ${formatCurrency(Math.abs(result.profit))} moved to Retained earnings. The accounts are locked up to ${formatDate(year.to)}.`
        : `There was no income or expense to move. The accounts are locked up to ${formatDate(year.to)}.`,
    })
    onClose()
  }, 'Could not close the year')

  return (
    <Dialog open={!!year} onClose={() => { if (!busy) onClose() }}>
      {year && (
        <>
          <DialogHeader>
            <DialogTitle>Close financial year {year.label}?</DialogTitle>
            <DialogDescription>
              {formatDate(year.from < status.start_date ? status.start_date : year.from)} to {formatDate(year.to)}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div className="rounded-lg border bg-muted/40 p-3">
              <p className="text-xs text-muted-foreground">{profit !== null && profit < 0 ? 'Net loss for the year' : 'Net profit for the year'}</p>
              <p className="text-xl font-bold tabular-nums" data-testid="close-year-profit">
                {isLoading || profit === null ? 'Working it out…' : formatCurrency(Math.abs(profit))}
              </p>
            </div>
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              <li>One closing voucher dated {formatDate(year.to)} brings every income and expense account back to zero and moves the profit or loss to Retained earnings.</li>
              <li>Assets, liabilities and equity carry forward to {formatDate(dayAfter(year.to))} unchanged.</li>
              <li>The accounts are locked up to {formatDate(year.to)}. An admin can reopen the year if something was missed.</li>
            </ul>
            <p className="text-muted-foreground">Post depreciation and any expenses not yet paid for the year before closing.</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11" onClick={onClose} disabled={busy}>Not yet</Button>
            <Button type="button" className="h-11" onClick={confirm} disabled={busy || isLoading}>
              {busy && <Loader2 className="animate-spin" />} Close the year
            </Button>
          </DialogFooter>
        </>
      )}
    </Dialog>
  )
}

function YearEndCard({ status }: { status: BooksStatus }) {
  const { isAdmin } = useAuth()
  const { addToast } = useToast()
  const { run, busy } = useAction()
  const reopenYear = useReopenFinancialYear()
  const [closing, setClosing] = useState<FinancialYear | null>(null)
  const [reopening, setReopening] = useState<FinancialYear | null>(null)
  const years = yearsSince(status)
  const lastClosed = status.closed_years.length > 0 ? [...status.closed_years].sort().pop() as string : null
  // Years are closed in order: the oldest one that has ended and is still open goes first
  const nextToClose = [...years].reverse().find(y => y.to < status.today && !status.closed_years.includes(y.to))

  const confirmReopen = () => run(async () => {
    if (!reopening) return
    await reopenYear.mutateAsync(reopening.to)
    addToast({ type: 'success', title: `FY ${reopening.label} reopened`, description: 'The closing voucher was reversed. Close the year again when the corrections are in.' })
    setReopening(null)
  }, 'Could not reopen the year')

  return (
    <Card data-testid="year-card">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <CalendarCheck className="h-5 w-5 text-primary" />
          Year-end closing
        </CardTitle>
        <CardDescription>
          The financial year runs 1 April to 31 March. Closing a year moves its net profit or loss to Retained earnings and carries the
          asset, liability and equity balances forward to 1 April.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-lg border">
          {years.map(year => {
            const closed = status.closed_years.includes(year.to)
            const ended = year.to < status.today
            const from = year.from < status.start_date ? status.start_date : year.from
            return (
              <li key={year.to} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    FY {year.label}
                    <Badge variant={closed ? 'success' : ended ? 'warning' : 'secondary'}>{closed ? 'Closed' : ended ? 'Ended, not closed' : 'In progress'}</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {formatDate(from)} to {formatDate(year.to)}
                    {!ended && ` · can be closed from ${formatDate(dayAfter(year.to))}`}
                  </p>
                </div>
                <div className="flex gap-2">
                  {!closed && ended && (
                    <Button className="h-11" onClick={() => setClosing(year)} disabled={nextToClose?.to !== year.to}>
                      Close the year
                    </Button>
                  )}
                  {closed && isAdmin && year.to === lastClosed && (
                    <Button variant="outline" className="h-11" onClick={() => setReopening(year)}>Reopen</Button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      </CardContent>

      <CloseYearDialog year={closing} status={status} onClose={() => setClosing(null)} />
      <Dialog open={!!reopening} onClose={() => { if (!busy) setReopening(null) }}>
        {reopening && (
          <>
            <DialogHeader>
              <DialogTitle>Reopen financial year {reopening.label}?</DialogTitle>
              <DialogDescription>
                The closing voucher is reversed, so income and expenses for the year show again, and the lock moves back so entries can be
                added or corrected. Close the year again afterwards.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" className="h-11" onClick={() => setReopening(null)} disabled={busy}>Keep it closed</Button>
              <Button type="button" variant="destructive" className="h-11" onClick={confirmReopen} disabled={busy}>
                {busy && <Loader2 className="animate-spin" />} Reopen the year
              </Button>
            </DialogFooter>
          </>
        )}
      </Dialog>
    </Card>
  )
}

// ───────────────────────────── Page ─────────────────────────────

/** Opening balances, the period lock, year-end closing and the check that the books agree. */
export function BooksPage() {
  const { data: status, isLoading, error } = useBooksStatus()
  if (isLoading) return <Card><CardContent className="p-8"><Loading text="Loading the books…" /></CardContent></Card>
  if (error || !status) {
    return <Card><CardContent className="p-4"><p className="text-sm text-destructive" role="alert">{error?.message || 'The books could not be loaded.'}</p></CardContent></Card>
  }
  return (
    <div className="space-y-4">
      <BooksCheckCard status={status} />
      <OpeningBalancesCard status={status} />
      <PeriodLockCard status={status} />
      <YearEndCard status={status} />
    </div>
  )
}

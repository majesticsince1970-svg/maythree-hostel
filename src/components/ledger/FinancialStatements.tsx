import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, Download, Printer } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Loading } from '@/components/ui/loading'
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useToast } from '@/components/ui/toast'
import { LedgerPrintSheet, type PrintRow } from '@/components/ledger/LedgerPrintSheet'
import { useBooksDates, useTrialBalance } from '@/lib/useLedger'
import {
  ACCOUNT_TYPES, ACCOUNT_TYPE_LABEL, closingBalance, financialYearOf, formatDrCr, sumMoney, type FinancialYear,
} from '@/lib/ledger'
import { exportToCsv } from '@/lib/csv'
import { printIsolatedReceipt } from '@/lib/printUtils'
import { cn, formatCurrency, formatDate } from '@/lib/utils'
import type { LedgerAccountType, TrialBalanceRow } from '@/types/ledger'

type Statement = 'pl' | 'bs' | 'tb'

const STATEMENT_LABEL: Record<Statement, string> = { pl: 'Profit & Loss', bs: 'Balance Sheet', tb: 'Trial Balance' }

const selectClass =
  'mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

interface Line {
  id: string
  code: string
  name: string
  amount: number
}

interface Group {
  name: string
  lines: Line[]
  total: number
}

/**
 * Accounts of one type gathered into their groups. `amountOf` gives each account's figure with the
 * sign the statement shows it in; accounts at zero are left out unless `keepZero` is set.
 */
function groupsFor(rows: TrialBalanceRow[], type: LedgerAccountType, amountOf: (row: TrialBalanceRow) => number, keepZero: boolean): Group[] {
  const groups: Group[] = []
  rows.filter(r => r.account_type === type).forEach(row => {
    const amount = amountOf(row)
    if (amount === 0 && !keepZero) return
    let group = groups.find(g => g.name === row.subgroup)
    if (!group) { group = { name: row.subgroup, lines: [], total: 0 }; groups.push(group) }
    group.lines.push({ id: row.account_id, code: row.code, name: row.name, amount })
  })
  groups.forEach(g => { g.total = sumMoney(g.lines.map(l => l.amount)) })
  return groups
}

const totalOf = (groups: Group[]) => sumMoney(groups.map(g => g.total))

/** A statement section on screen: groups of accounts with a total for each group and for the section. */
function Section({ title, groups, totalLabel, total, extra, emptyText }: {
  title: string
  groups: Group[]
  totalLabel: string
  total: number
  /** Lines that are worked out rather than read from one account (profit for the year). */
  extra?: { label: string; amount: number; hint?: string }[]
  emptyText: string
}) {
  const shownExtra = (extra ?? []).filter(e => e.amount !== 0)
  return (
    <section aria-label={title} className="overflow-hidden rounded-lg border">
      <h3 className="border-b bg-muted/60 px-3 py-2 text-sm font-semibold uppercase tracking-wide">{title}</h3>
      {groups.length === 0 && shownExtra.length === 0 && <p className="px-3 py-3 text-sm text-muted-foreground">{emptyText}</p>}
      {groups.map(group => (
        <div key={group.name} className="border-b last:border-b-0">
          <p className="px-3 pt-2.5 text-xs font-semibold text-muted-foreground">{group.name}</p>
          <ul>
            {group.lines.map(line => (
              <li key={line.id} className="flex items-baseline justify-between gap-3 px-3 py-1.5 text-sm">
                <Link to={`/accounts?tab=chart&account=${line.id}`} className="min-w-0 underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none">
                  <span className="font-mono text-xs text-muted-foreground">{line.code}</span> {line.name}
                </Link>
                <span className="shrink-0 whitespace-nowrap tabular-nums">{formatCurrency(line.amount)}</span>
              </li>
            ))}
          </ul>
          {group.lines.length > 1 && (
            <p className="flex items-baseline justify-between gap-3 border-t border-dashed px-3 py-1.5 text-sm font-semibold" data-testid={`statement-total-${group.name}`}>
              <span>Total {group.name}</span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">{formatCurrency(group.total)}</span>
            </p>
          )}
        </div>
      ))}
      {shownExtra.map(e => (
        <div key={e.label} className="flex items-baseline justify-between gap-3 border-b px-3 py-2 text-sm">
          <span>
            {e.label}
            {e.hint && <span className="block text-xs text-muted-foreground">{e.hint}</span>}
          </span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">{formatCurrency(e.amount)}</span>
        </div>
      ))}
      <p className="flex items-baseline justify-between gap-3 bg-muted/60 px-3 py-2.5 text-sm font-bold" data-testid={`statement-${totalLabel}`}>
        <span>{totalLabel}</span>
        <span className="shrink-0 whitespace-nowrap tabular-nums">{formatCurrency(total)}</span>
      </p>
    </section>
  )
}

function sectionPrintRows(title: string, groups: Group[], totalLabel: string, total: number, extra: { label: string; amount: number }[] = []): PrintRow[] {
  const out: PrintRow[] = [{ cells: [title], kind: 'heading' }]
  groups.forEach(group => {
    out.push({ cells: [group.name, ''], kind: 'total', indent: 1 })
    group.lines.forEach(l => out.push({ cells: [`${l.code} · ${l.name}`, formatCurrency(l.amount)], indent: 2 }))
    if (group.lines.length > 1) out.push({ cells: [`Total ${group.name}`, formatCurrency(group.total)], kind: 'total', indent: 1 })
  })
  extra.filter(e => e.amount !== 0).forEach(e => out.push({ cells: [e.label, formatCurrency(e.amount)], indent: 1 }))
  out.push({ cells: [totalLabel, formatCurrency(total)], kind: 'total' })
  return out
}

function sectionCsvRows(title: string, groups: Group[], totalLabel: string, total: number, extra: { label: string; amount: number }[] = []): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  groups.forEach(group => {
    group.lines.forEach(l => out.push({ Section: title, Group: group.name, Code: l.code, Account: l.name, Amount: l.amount }))
    if (group.lines.length > 1) out.push({ Section: title, Group: group.name, Code: '', Account: `Total ${group.name}`, Amount: group.total })
  })
  extra.filter(e => e.amount !== 0).forEach(e => out.push({ Section: title, Group: '', Code: '', Account: e.label, Amount: e.amount }))
  out.push({ Section: title, Group: '', Code: '', Account: totalLabel, Amount: total })
  return out
}

/** Trial balance, profit and loss and balance sheet, read from the general ledger. */
export function FinancialStatements() {
  const dates = useBooksDates()
  const { addToast } = useToast()
  const printRef = useRef<HTMLDivElement>(null)
  const [statement, setStatement] = useState<Statement>('pl')
  const [yearKey, setYearKey] = useState('current')
  const [custom, setCustom] = useState<{ from: string; to: string }>({ from: '', to: '' })
  const [showZero, setShowZero] = useState(false)

  // Financial years since the books began, newest first
  const years = useMemo(() => {
    const list: FinancialYear[] = []
    let fy = financialYearOf(dates.start, dates.startMonth)
    const current = financialYearOf(dates.today, dates.startMonth)
    while (fy.from <= current.from && list.length < 50) {
      list.unshift(fy)
      const next = new Date(`${fy.to}T00:00:00Z`)
      next.setUTCDate(next.getUTCDate() + 1)
      fy = financialYearOf(next.toISOString().slice(0, 10), dates.startMonth)
    }
    return list
  }, [dates.start, dates.today, dates.startMonth])

  const chosenYear = yearKey === 'custom' ? null : years.find(y => y.to === yearKey) || years[0]
  const range = chosenYear
    ? { from: chosenYear.from, to: chosenYear.to > dates.today ? dates.today : chosenYear.to }
    : custom
  // A balance sheet is a picture of one day; the profit shown inside it is for that day's financial year
  const asAtYear = financialYearOf(range.to || dates.today, dates.startMonth)
  const from = statement === 'bs' ? asAtYear.from : range.from
  const to = range.to
  const invalid = !!from && !!to && from > to
  const { data, isLoading, error, isFetching } = useTrialBalance(from || null, to || null)
  const rows = useMemo(() => data ?? [], [data])

  const setDate = (side: 'from' | 'to', value: string) => {
    if (!value) return
    setCustom({ from: side === 'from' ? value : range.from, to: side === 'to' ? value : range.to })
    setYearKey('custom')
  }

  // ── Profit and loss: what was earned and spent in the period (year-end closing entries left out)
  const income = useMemo(() => groupsFor(rows, 'income', r => sumMoney([r.credit, -r.debit]), showZero), [rows, showZero])
  const expenses = useMemo(() => groupsFor(rows, 'expense', r => sumMoney([r.debit, -r.credit]), showZero), [rows, showZero])
  const totalIncome = totalOf(income)
  const totalExpenses = totalOf(expenses)
  const netProfit = sumMoney([totalIncome, -totalExpenses])

  // ── Balance sheet: what is held on the day
  const assets = useMemo(() => groupsFor(rows, 'asset', closingBalance, showZero), [rows, showZero])
  const liabilities = useMemo(() => groupsFor(rows, 'liability', r => -closingBalance(r), showZero), [rows, showZero])
  const equity = useMemo(() => groupsFor(rows, 'equity', r => -closingBalance(r), showZero), [rows, showZero])
  const profitAccounts = rows.filter(r => r.account_type === 'income' || r.account_type === 'expense')
  // Profit that has not been moved to retained earnings by a year-end closing yet
  const profitThisYear = -sumMoney(profitAccounts.map(r => sumMoney([r.debit, -r.credit, r.closing_debit, -r.closing_credit])))
  const profitEarlier = -sumMoney(profitAccounts.map(r => r.opening))
  const equityExtra = [
    { label: `${profitThisYear < 0 ? 'Loss' : 'Profit'} for FY ${asAtYear.label} so far`, amount: profitThisYear, hint: 'Moves to Retained earnings when the year is closed' },
    { label: 'Profit of earlier years not yet closed', amount: profitEarlier, hint: 'Close those years under Accounts → Opening & Year-End' },
  ]
  const totalAssets = totalOf(assets)
  const totalLiabilities = totalOf(liabilities)
  const totalEquity = sumMoney([totalOf(equity), profitThisYear, profitEarlier])
  const balanceGap = sumMoney([totalAssets, -totalLiabilities, -totalEquity])

  // ── Trial balance: every account with what it started with, its movement and where it stands
  const trial = useMemo(() => rows
    .map(r => {
      const debit = sumMoney([r.debit, r.closing_debit])
      const credit = sumMoney([r.credit, r.closing_credit])
      return { row: r, debit, credit, closing: closingBalance(r) }
    })
    .filter(t => showZero || t.row.opening !== 0 || t.debit !== 0 || t.credit !== 0), [rows, showZero])
  const trialTotals = {
    openingDr: sumMoney(trial.map(t => Math.max(t.row.opening, 0))),
    openingCr: sumMoney(trial.map(t => Math.max(-t.row.opening, 0))),
    debit: sumMoney(trial.map(t => t.debit)),
    credit: sumMoney(trial.map(t => t.credit)),
    closingDr: sumMoney(trial.map(t => Math.max(t.closing, 0))),
    closingCr: sumMoney(trial.map(t => Math.max(-t.closing, 0))),
  }
  const trialBalanced = trialTotals.closingDr === trialTotals.closingCr

  const periodText = statement === 'bs' ? `As at ${formatDate(to)}` : `${formatDate(from)} to ${formatDate(to)}`
  const title = STATEMENT_LABEL[statement]

  const printRows: PrintRow[] = statement === 'pl'
    ? [
      ...sectionPrintRows('Income', income, 'Total income', totalIncome),
      ...sectionPrintRows('Expenses', expenses, 'Total expenses', totalExpenses),
      { cells: [netProfit < 0 ? 'Net loss' : 'Net profit', formatCurrency(Math.abs(netProfit))], kind: 'total' },
    ]
    : statement === 'bs'
      ? [
        ...sectionPrintRows('Assets', assets, 'Total assets', totalAssets),
        ...sectionPrintRows('Liabilities', liabilities, 'Total liabilities', totalLiabilities),
        ...sectionPrintRows('Equity', equity, 'Total equity', totalEquity, equityExtra),
        { cells: ['Total liabilities and equity', formatCurrency(sumMoney([totalLiabilities, totalEquity]))], kind: 'total' },
      ]
      : [
        ...ACCOUNT_TYPES.flatMap((type): PrintRow[] => {
          const list = trial.filter(t => t.row.account_type === type)
          if (list.length === 0) return []
          return [
            { cells: [ACCOUNT_TYPE_LABEL[type]], kind: 'heading' },
            ...list.map((t): PrintRow => ({
              cells: [
                `${t.row.code} · ${t.row.name}`, t.row.opening ? formatDrCr(t.row.opening) : '', t.debit ? formatCurrency(t.debit) : '', t.credit ? formatCurrency(t.credit) : '',
                t.closing > 0 ? formatCurrency(t.closing) : '', t.closing < 0 ? formatCurrency(-t.closing) : '',
              ],
            })),
          ]
        }),
        {
          cells: ['Total', '', formatCurrency(trialTotals.debit), formatCurrency(trialTotals.credit), formatCurrency(trialTotals.closingDr), formatCurrency(trialTotals.closingCr)],
          kind: 'total',
        },
      ]
  const printColumns = statement === 'tb'
    ? [
      { label: 'Account' }, { label: 'Opening', align: 'right' as const, width: '15%' }, { label: 'Debit', align: 'right' as const, width: '13%' },
      { label: 'Credit', align: 'right' as const, width: '13%' }, { label: 'Closing Dr', align: 'right' as const, width: '14%' }, { label: 'Closing Cr', align: 'right' as const, width: '14%' },
    ]
    : [{ label: 'Particulars' }, { label: 'Amount', align: 'right' as const, width: '26%' }]

  const handleExport = () => {
    const out: Record<string, unknown>[] = statement === 'pl'
      ? [
        ...sectionCsvRows('Income', income, 'Total income', totalIncome),
        ...sectionCsvRows('Expenses', expenses, 'Total expenses', totalExpenses),
        { Section: 'Result', Group: '', Code: '', Account: netProfit < 0 ? 'Net loss' : 'Net profit', Amount: netProfit },
      ]
      : statement === 'bs'
        ? [
          ...sectionCsvRows('Assets', assets, 'Total assets', totalAssets),
          ...sectionCsvRows('Liabilities', liabilities, 'Total liabilities', totalLiabilities),
          ...sectionCsvRows('Equity', equity, 'Total equity', totalEquity, equityExtra),
          { Section: 'Result', Group: '', Code: '', Account: 'Total liabilities and equity', Amount: sumMoney([totalLiabilities, totalEquity]) },
        ]
        : [
          ...trial.map(t => ({
            Code: t.row.code, Account: t.row.name, Type: ACCOUNT_TYPE_LABEL[t.row.account_type], Group: t.row.subgroup,
            'Opening Dr': t.row.opening > 0 ? t.row.opening : '', 'Opening Cr': t.row.opening < 0 ? -t.row.opening : '',
            Debit: t.debit || '', Credit: t.credit || '',
            'Closing Dr': t.closing > 0 ? t.closing : '', 'Closing Cr': t.closing < 0 ? -t.closing : '',
          })),
          {
            Code: '', Account: 'Total', Type: '', Group: '', 'Opening Dr': trialTotals.openingDr, 'Opening Cr': trialTotals.openingCr,
            Debit: trialTotals.debit, Credit: trialTotals.credit, 'Closing Dr': trialTotals.closingDr, 'Closing Cr': trialTotals.closingCr,
          },
        ]
    const name = statement === 'pl' ? `profit_and_loss_${from}_to_${to}` : statement === 'bs' ? `balance_sheet_${to}` : `trial_balance_${from}_to_${to}`
    if (!exportToCsv(out, name)) addToast({ type: 'error', title: 'Nothing to export', description: 'There are no figures for this period.' })
  }

  return (
    <div className="space-y-4">
      <div role="group" aria-label="Which statement to show" className="flex gap-1 rounded-lg border bg-card p-1 sm:w-fit">
        {(Object.keys(STATEMENT_LABEL) as Statement[]).map(s => (
          <button
            key={s} type="button" aria-pressed={statement === s} onClick={() => setStatement(s)}
            className={cn(
              'h-10 flex-1 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-none sm:px-4',
              statement === s ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {STATEMENT_LABEL[s]}
          </button>
        ))}
      </div>

      <Card>
        <CardContent className="flex flex-col gap-3 p-4 xl:flex-row xl:items-end xl:justify-between">
          <div className={cn('grid gap-3', statement === 'bs' ? 'sm:grid-cols-[minmax(0,16rem)_minmax(0,10rem)]' : 'sm:grid-cols-[minmax(0,16rem)_repeat(2,minmax(0,10rem))]')}>
            <div>
              <Label htmlFor="statement-year">Financial year</Label>
              <select id="statement-year" className={selectClass} value={chosenYear ? chosenYear.to : 'custom'} onChange={(e) => {
                if (e.target.value === 'custom') { setCustom(range); setYearKey('custom') } else setYearKey(e.target.value)
              }}>
                {years.map(y => (
                  <option key={y.to} value={y.to}>FY {y.label} · Apr {y.from.slice(0, 4)} – Mar {y.to.slice(0, 4)}</option>
                ))}
                <option value="custom">Other dates</option>
              </select>
            </div>
            <div className={cn('grid gap-3 sm:contents', statement === 'bs' ? 'grid-cols-1' : 'grid-cols-2')}>
              {statement !== 'bs' && (
                <div>
                  <Label htmlFor="statement-from">From</Label>
                  <Input id="statement-from" type="date" className="mt-1 h-11" value={range.from} max={dates.today} aria-invalid={invalid} onChange={(e) => setDate('from', e.target.value)} />
                </div>
              )}
              <div>
                <Label htmlFor="statement-to">{statement === 'bs' ? 'As at' : 'To'}</Label>
                <Input id="statement-to" type="date" className="mt-1 h-11" value={range.to} max={dates.today} aria-invalid={invalid} onChange={(e) => setDate('to', e.target.value)} />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 xl:flex-nowrap">
            <label className="flex h-11 w-full items-center gap-2 whitespace-nowrap rounded-md border px-3 text-sm sm:w-auto">
              <input type="checkbox" className="h-4 w-4 rounded border-input" checked={showZero} onChange={(e) => setShowZero(e.target.checked)} />
              Show accounts at zero
            </label>
            <Button variant="outline" className="h-11" onClick={handleExport} disabled={rows.length === 0}>
              <Download /> Export
            </Button>
            <Button variant="outline" className="h-11" disabled={rows.length === 0} onClick={() => { if (printRef.current) printIsolatedReceipt(printRef.current.innerHTML, title.replace(/ /g, '-')) }}>
              <Printer /> Print
            </Button>
          </div>
        </CardContent>
      </Card>
      {invalid && <p className="text-sm text-destructive" role="alert">The "from" date is after the "to" date.</p>}

      <Card data-testid={`statement-${statement}`}>
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-baseline justify-between gap-2 text-base">
            <span>{title} · {periodText}</span>
            {isFetching && !isLoading && <span className="text-xs font-normal text-muted-foreground">Updating…</span>}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {statement === 'pl' && 'Rent and other income are counted when the money is received. Tap an account to see its entries.'}
            {statement === 'bs' && 'What the hostel owns, what it owes and the owners\' stake on this day. Tap an account to see its entries.'}
            {statement === 'tb' && 'Every account with its balance. Total debit balances must equal total credit balances.'}
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          {isLoading && <Loading text="Working out the figures…" />}
          {error && <p className="text-sm text-destructive" role="alert">{error.message}</p>}

          {!isLoading && !error && statement === 'pl' && (
            <>
              <Section title="Income" groups={income} totalLabel="Total income" total={totalIncome} emptyText="No income in this period." />
              <Section title="Expenses" groups={expenses} totalLabel="Total expenses" total={totalExpenses} emptyText="No expenses in this period." />
              <div
                className={cn('flex items-baseline justify-between gap-3 rounded-lg border-2 px-3 py-3 text-base font-bold', netProfit < 0 ? 'border-red-200 bg-red-50 text-red-900' : 'border-green-200 bg-green-50 text-green-900')}
                data-testid="statement-net-profit"
              >
                <span>{netProfit < 0 ? 'Net loss' : 'Net profit'}</span>
                <span className="tabular-nums">{formatCurrency(Math.abs(netProfit))}</span>
              </div>
            </>
          )}

          {!isLoading && !error && statement === 'bs' && (
            <>
              <Section title="Assets" groups={assets} totalLabel="Total assets" total={totalAssets} emptyText="No assets on this date." />
              <Section title="Liabilities" groups={liabilities} totalLabel="Total liabilities" total={totalLiabilities} emptyText="No liabilities on this date." />
              <Section title="Equity" groups={equity} totalLabel="Total equity" total={totalEquity} extra={equityExtra} emptyText="No equity on this date." />
              <div className="flex items-baseline justify-between gap-3 rounded-lg border-2 border-primary/30 bg-primary/5 px-3 py-3 text-base font-bold" data-testid="statement-liabilities-equity">
                <span>Total liabilities and equity</span>
                <span className="tabular-nums">{formatCurrency(sumMoney([totalLiabilities, totalEquity]))}</span>
              </div>
              <p className={cn('flex items-center gap-2 text-sm', balanceGap === 0 ? 'text-green-700' : 'text-amber-700')} data-testid="statement-balance-check">
                {balanceGap === 0 ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
                {balanceGap === 0
                  ? 'The balance sheet balances: assets equal liabilities plus equity.'
                  : `Assets and liabilities plus equity differ by ${formatCurrency(Math.abs(balanceGap))}. Check Accounts → Opening & Year-End.`}
              </p>
            </>
          )}

          {!isLoading && !error && statement === 'tb' && (
            <>
              {trial.length === 0 && <p className="text-sm text-muted-foreground">Nothing has been posted up to this date.</p>}
              {trial.length > 0 && (
                <>
                  <div className="hidden md:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Account</TableHead>
                          <TableHead className="w-36 text-right">Opening</TableHead>
                          <TableHead className="w-32 text-right">Debit</TableHead>
                          <TableHead className="w-32 text-right">Credit</TableHead>
                          <TableHead className="w-32 text-right">Closing Dr</TableHead>
                          <TableHead className="w-32 text-right">Closing Cr</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {ACCOUNT_TYPES.flatMap(type => {
                          const list = trial.filter(t => t.row.account_type === type)
                          if (list.length === 0) return []
                          return [
                            <TableRow key={type} className="bg-muted/50 hover:bg-muted/50">
                              <TableCell colSpan={6} className="py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{ACCOUNT_TYPE_LABEL[type]}</TableCell>
                            </TableRow>,
                            ...list.map(t => (
                              <TableRow key={t.row.account_id}>
                                <TableCell className="py-2">
                                  <Link to={`/accounts?tab=chart&account=${t.row.account_id}`} className="underline-offset-2 hover:underline">
                                    <span className="font-mono text-xs text-muted-foreground">{t.row.code}</span> {t.row.name}
                                  </Link>
                                </TableCell>
                                <TableCell className="whitespace-nowrap py-2 text-right tabular-nums text-muted-foreground">{t.row.opening ? formatDrCr(t.row.opening) : ''}</TableCell>
                                <TableCell className="py-2 text-right tabular-nums">{t.debit ? formatCurrency(t.debit) : ''}</TableCell>
                                <TableCell className="py-2 text-right tabular-nums">{t.credit ? formatCurrency(t.credit) : ''}</TableCell>
                                <TableCell className="py-2 text-right font-medium tabular-nums">{t.closing > 0 ? formatCurrency(t.closing) : ''}</TableCell>
                                <TableCell className="py-2 text-right font-medium tabular-nums">{t.closing < 0 ? formatCurrency(-t.closing) : ''}</TableCell>
                              </TableRow>
                            )),
                          ]
                        })}
                      </TableBody>
                      <TableFooter>
                        <TableRow>
                          <TableCell className="py-3">Total</TableCell>
                          <TableCell className="py-3" />
                          <TableCell className="py-3 text-right tabular-nums">{formatCurrency(trialTotals.debit)}</TableCell>
                          <TableCell className="py-3 text-right tabular-nums">{formatCurrency(trialTotals.credit)}</TableCell>
                          <TableCell className="py-3 text-right tabular-nums">{formatCurrency(trialTotals.closingDr)}</TableCell>
                          <TableCell className="py-3 text-right tabular-nums">{formatCurrency(trialTotals.closingCr)}</TableCell>
                        </TableRow>
                      </TableFooter>
                    </Table>
                  </div>

                  <div className="space-y-3 md:hidden">
                    {ACCOUNT_TYPES.map(type => {
                      const list = trial.filter(t => t.row.account_type === type)
                      if (list.length === 0) return null
                      return (
                        <section key={type} aria-label={ACCOUNT_TYPE_LABEL[type]} className="overflow-hidden rounded-lg border">
                          <h3 className="border-b bg-muted/60 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{ACCOUNT_TYPE_LABEL[type]}</h3>
                          <ul className="divide-y">
                            {list.map(t => (
                              <li key={t.row.account_id} className="px-3 py-2.5">
                                <div className="flex items-baseline justify-between gap-3 text-sm">
                                  <Link to={`/accounts?tab=chart&account=${t.row.account_id}`} className="min-w-0 font-medium">
                                    <span className="font-mono text-xs text-muted-foreground">{t.row.code}</span> {t.row.name}
                                  </Link>
                                  <span className="shrink-0 whitespace-nowrap font-semibold tabular-nums">{formatDrCr(t.closing)}</span>
                                </div>
                                <p className="mt-0.5 text-xs text-muted-foreground">
                                  Opening {formatDrCr(t.row.opening)} · Dr {formatCurrency(t.debit)} · Cr {formatCurrency(t.credit)}
                                </p>
                              </li>
                            ))}
                          </ul>
                        </section>
                      )
                    })}
                    <div className="rounded-lg border bg-muted/50 p-3 text-sm font-semibold">
                      <p className="flex justify-between gap-3"><span>Total debit balances</span><span className="tabular-nums">{formatCurrency(trialTotals.closingDr)}</span></p>
                      <p className="mt-1 flex justify-between gap-3"><span>Total credit balances</span><span className="tabular-nums">{formatCurrency(trialTotals.closingCr)}</span></p>
                    </div>
                  </div>

                  <p className={cn('flex items-center gap-2 text-sm', trialBalanced ? 'text-green-700' : 'text-amber-700')} data-testid="statement-trial-check">
                    {trialBalanced ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
                    {trialBalanced
                      ? `The trial balance agrees: ${formatCurrency(trialTotals.closingDr)} on each side.`
                      : `Debit and credit balances differ by ${formatCurrency(Math.abs(sumMoney([trialTotals.closingDr, -trialTotals.closingCr])))}.`}
                  </p>
                </>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <LedgerPrintSheet ref={printRef} title={title} subtitle={periodText} columns={printColumns} rows={printRows} footnote={`Printed ${formatDate(dates.today)} from the general ledger. Income is recorded when received.`} />
    </div>
  )
}

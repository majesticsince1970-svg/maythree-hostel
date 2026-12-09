import { useMemo, useRef, useState } from 'react'
import { ArrowLeft, Download, Printer } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { EmptyState, Loading } from '@/components/ui/loading'
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useToast } from '@/components/ui/toast'
import { PeriodPicker } from '@/components/ledger/PeriodPicker'
import { LedgerPrintSheet, type PrintRow } from '@/components/ledger/LedgerPrintSheet'
import { useAccountLedger, useBooksDates } from '@/lib/useLedger'
import { ACCOUNT_TYPE_SINGULAR, VOUCHER_TYPE_LABEL, formatDrCr, resolvePeriod, sourceKindLabel, sumMoney, type PeriodState } from '@/lib/ledger'
import { exportToCsv } from '@/lib/csv'
import { printIsolatedReceipt } from '@/lib/printUtils'
import { formatCurrency, formatDate } from '@/lib/utils'
import type { AccountLedgerLine } from '@/types/ledger'

/** Rows drawn at first; a busy cash account can have thousands of lines in a year. */
const FIRST_PAGE = 300

interface AccountLedgerViewProps {
  accountId: string
  onBack: () => void
  onOpenVoucher: (entryId: string) => void
}

function particulars(line: AccountLedgerLine): string {
  return line.note && line.note !== line.narration ? `${line.narration} — ${line.note}` : line.narration
}

function tag(line: AccountLedgerLine): string {
  if (line.entry_type === 'system') return sourceKindLabel(line.source_kind) || 'Automatic'
  return VOUCHER_TYPE_LABEL[line.entry_type]
}

/** One account's ledger: every line in a period with the balance after it. */
export function AccountLedgerView({ accountId, onBack, onOpenVoucher }: AccountLedgerViewProps) {
  const dates = useBooksDates()
  const { addToast } = useToast()
  const [period, setPeriod] = useState<PeriodState>({ preset: 'this_fy', from: '', to: '' })
  const [showAll, setShowAll] = useState(false)
  const printRef = useRef<HTMLDivElement>(null)
  const range = resolvePeriod(period, dates)
  const { data, isLoading, error, isFetching } = useAccountLedger(accountId, range.from, range.to)

  const rows = useMemo(() => {
    let balance = data?.opening ?? 0
    return (data?.lines ?? []).map(line => {
      balance = sumMoney([balance, line.debit, -line.credit])
      return { line, balance }
    })
  }, [data])

  const account = data?.account
  const opening = data?.opening ?? 0
  const totalDebit = sumMoney(rows.map(r => r.line.debit))
  const totalCredit = sumMoney(rows.map(r => r.line.credit))
  const closing = rows.length > 0 ? rows[rows.length - 1].balance : opening
  const shown = showAll ? rows : rows.slice(0, FIRST_PAGE)
  const periodText = `${formatDate(range.from)} to ${formatDate(range.to)}`

  const handleExport = () => {
    if (!account) return
    const out: Record<string, unknown>[] = [
      { Date: range.from, Voucher: '', Type: '', Particulars: 'Opening balance', Debit: '', Credit: '', Balance: opening },
      ...rows.map(({ line, balance }) => ({
        Date: line.entry_date, Voucher: line.voucher_no, Type: tag(line), Particulars: particulars(line),
        Debit: line.debit || '', Credit: line.credit || '', Balance: balance,
      })),
      { Date: range.to, Voucher: '', Type: '', Particulars: 'Closing balance', Debit: totalDebit, Credit: totalCredit, Balance: closing },
    ]
    exportToCsv(out, `ledger_${account.code}_${range.from}_to_${range.to}`)
    addToast({ type: 'success', title: 'Ledger exported', description: 'Balances are debit-positive: a minus sign means a credit balance.' })
  }

  const printRows: PrintRow[] = [
    { cells: [formatDate(range.from), '', 'Opening balance', '', '', formatDrCr(opening)], kind: 'total' },
    ...rows.map(({ line, balance }): PrintRow => ({
      cells: [
        formatDate(line.entry_date), line.voucher_no, particulars(line),
        line.debit ? formatCurrency(line.debit) : '', line.credit ? formatCurrency(line.credit) : '', formatDrCr(balance),
      ],
    })),
    { cells: [formatDate(range.to), '', 'Closing balance', formatCurrency(totalDebit), formatCurrency(totalCredit), formatDrCr(closing)], kind: 'total' },
  ]

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <Button variant="ghost" size="sm" className="-ml-2 mb-1 h-10" onClick={onBack}>
            <ArrowLeft /> Chart of accounts
          </Button>
          <h2 className="text-lg font-semibold leading-snug sm:text-xl">
            {account ? <><span className="font-mono text-muted-foreground">{account.code}</span> · {account.name}</> : 'Account ledger'}
          </h2>
          {account && (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <Badge variant="secondary">{ACCOUNT_TYPE_SINGULAR[account.account_type]}</Badge>
              <Badge variant="outline">{account.subgroup}</Badge>
              {!account.is_active && <Badge variant="warning">Closed</Badge>}
            </div>
          )}
          {account?.note && <p className="mt-1 text-sm text-muted-foreground">{account.note}</p>}
        </div>
        <div className="flex flex-wrap gap-2 no-print">
          <Button variant="outline" className="h-11" onClick={handleExport} disabled={!account}>
            <Download /> Export
          </Button>
          <Button
            variant="outline" className="h-11" disabled={!account}
            onClick={() => { if (printRef.current) printIsolatedReceipt(printRef.current.innerHTML, `Ledger-${account?.code}`) }}
          >
            <Printer /> Print
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="p-4">
          <PeriodPicker id="ledger-period" value={period} onChange={(next) => { setPeriod(next); setShowAll(false) }} dates={dates} />
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: 'Opening balance', value: formatDrCr(opening) },
          { label: 'Debits', value: formatCurrency(totalDebit) },
          { label: 'Credits', value: formatCurrency(totalCredit) },
          { label: 'Closing balance', value: formatDrCr(closing), strong: true },
        ].map(item => (
          <Card key={item.label} className={item.strong ? 'border-primary/40 bg-primary/5' : undefined}>
            <CardContent className="p-3 sm:p-4">
              <p className="text-xs font-medium text-muted-foreground">{item.label}</p>
              <p className="mt-0.5 text-base font-bold tabular-nums sm:text-lg" data-testid={`ledger-${item.label.toLowerCase().replace(/ /g, '-')}`}>{item.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center justify-between gap-2 text-base">
            <span>Entries · {periodText}</span>
            {isFetching && !isLoading && <span className="text-xs font-normal text-muted-foreground">Updating…</span>}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0 sm:p-0">
          {isLoading && <div className="p-8"><Loading text="Loading the ledger…" /></div>}
          {error && <p className="p-4 text-sm text-destructive" role="alert">{error.message}</p>}
          {!isLoading && !error && rows.length === 0 && (
            <div className="p-4">
              <EmptyState
                title="No entries in this period"
                description={opening !== 0 ? `The balance stays at ${formatDrCr(opening)}. Choose a wider period to see earlier entries.` : 'Nothing has been posted to this account in the period chosen.'}
              />
            </div>
          )}
          {!isLoading && !error && rows.length > 0 && (
            <>
              {/* Desktop: a classic ledger table */}
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-28">Date</TableHead>
                      <TableHead className="w-28">Voucher</TableHead>
                      <TableHead>Particulars</TableHead>
                      <TableHead className="w-32 text-right">Debit</TableHead>
                      <TableHead className="w-32 text-right">Credit</TableHead>
                      <TableHead className="w-36 text-right">Balance</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableCell className="py-2.5">{formatDate(range.from)}</TableCell>
                      <TableCell className="py-2.5" />
                      <TableCell className="py-2.5 font-medium">Opening balance</TableCell>
                      <TableCell className="py-2.5" />
                      <TableCell className="py-2.5" />
                      <TableCell className="py-2.5 text-right font-medium tabular-nums">{formatDrCr(opening)}</TableCell>
                    </TableRow>
                    {shown.map(({ line, balance }) => (
                      <TableRow
                        key={line.line_id} className="cursor-pointer" tabIndex={0} role="button"
                        aria-label={`Open voucher ${line.voucher_no}`}
                        onClick={() => onOpenVoucher(line.entry_id)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenVoucher(line.entry_id) } }}
                      >
                        <TableCell className="whitespace-nowrap py-2.5">{formatDate(line.entry_date)}</TableCell>
                        <TableCell className="whitespace-nowrap py-2.5 font-mono text-xs text-primary">{line.voucher_no}</TableCell>
                        <TableCell className="py-2.5">
                          <span className="block">{particulars(line)}</span>
                          <span className="text-xs text-muted-foreground">
                            {tag(line)}{line.is_reversal ? ' · reversal' : ''}{line.reversed ? ' · reversed' : ''}
                          </span>
                        </TableCell>
                        <TableCell className="py-2.5 text-right tabular-nums">{line.debit ? formatCurrency(line.debit) : ''}</TableCell>
                        <TableCell className="py-2.5 text-right tabular-nums">{line.credit ? formatCurrency(line.credit) : ''}</TableCell>
                        <TableCell className="whitespace-nowrap py-2.5 text-right tabular-nums">{formatDrCr(balance)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                  <TableFooter>
                    <TableRow>
                      <TableCell className="py-3">{formatDate(range.to)}</TableCell>
                      <TableCell className="py-3" />
                      <TableCell className="py-3">Closing balance</TableCell>
                      <TableCell className="py-3 text-right tabular-nums">{formatCurrency(totalDebit)}</TableCell>
                      <TableCell className="py-3 text-right tabular-nums">{formatCurrency(totalCredit)}</TableCell>
                      <TableCell className="whitespace-nowrap py-3 text-right tabular-nums">{formatDrCr(closing)}</TableCell>
                    </TableRow>
                  </TableFooter>
                </Table>
              </div>

              {/* Phone: one card per line */}
              <ul className="divide-y md:hidden">
                <li className="flex items-center justify-between gap-3 bg-muted/40 px-4 py-2.5 text-sm">
                  <span className="font-medium">Opening balance</span>
                  <span className="font-medium tabular-nums">{formatDrCr(opening)}</span>
                </li>
                {shown.map(({ line, balance }) => (
                  <li key={line.line_id}>
                    <button
                      type="button" onClick={() => onOpenVoucher(line.entry_id)}
                      className="block w-full px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
                    >
                      <span className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                        <span>{formatDate(line.entry_date)} · <span className="font-mono text-primary">{line.voucher_no}</span></span>
                        <span>{tag(line)}{line.is_reversal ? ' · reversal' : ''}{line.reversed ? ' · reversed' : ''}</span>
                      </span>
                      <span className="mt-0.5 block text-sm">{particulars(line)}</span>
                      <span className="mt-1 flex items-baseline justify-between gap-3 text-sm">
                        <span className={line.debit ? 'font-semibold text-green-700' : 'font-semibold text-red-700'}>
                          {line.debit ? `Dr ${formatCurrency(line.debit)}` : `Cr ${formatCurrency(line.credit)}`}
                        </span>
                        <span className="text-xs text-muted-foreground">Balance <span className="font-medium tabular-nums text-foreground">{formatDrCr(balance)}</span></span>
                      </span>
                    </button>
                  </li>
                ))}
                <li className="flex items-center justify-between gap-3 bg-muted/40 px-4 py-3 text-sm font-semibold">
                  <span>Closing balance</span>
                  <span className="tabular-nums">{formatDrCr(closing)}</span>
                </li>
              </ul>

              {!showAll && rows.length > FIRST_PAGE && (
                <div className="border-t p-3 text-center">
                  <Button variant="outline" className="h-11" onClick={() => setShowAll(true)}>
                    Show all {rows.length} entries
                  </Button>
                  <p className="mt-1 text-xs text-muted-foreground">Showing the first {FIRST_PAGE}. The totals above cover every entry.</p>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {account && (
        <LedgerPrintSheet
          ref={printRef}
          title={`Ledger: ${account.code} · ${account.name}`}
          subtitle={`${ACCOUNT_TYPE_SINGULAR[account.account_type]} · ${account.subgroup} · ${periodText}`}
          columns={[
            { label: 'Date', width: '14%' }, { label: 'Voucher', width: '12%' }, { label: 'Particulars' },
            { label: 'Debit', align: 'right', width: '13%' }, { label: 'Credit', align: 'right', width: '13%' }, { label: 'Balance', align: 'right', width: '16%' },
          ]}
          rows={printRows}
        />
      )}
    </div>
  )
}

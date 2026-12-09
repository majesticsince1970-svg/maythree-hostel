import { useMemo, useState } from 'react'
import { BookOpenText, Download, Plus, Search } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { EmptyState, Loading } from '@/components/ui/loading'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useToast } from '@/components/ui/toast'
import { PeriodPicker } from '@/components/ledger/PeriodPicker'
import { VoucherDialog } from '@/components/ledger/VoucherDialog'
import { VoucherFormDialog } from '@/components/ledger/VoucherFormDialog'
import { useBooksDates, useLedgerAccounts, useVouchers } from '@/lib/useLedger'
import { VOUCHER_TYPE_LABEL, resolvePeriod, sourceKindLabel, sumMoney, type PeriodState } from '@/lib/ledger'
import { exportToCsv } from '@/lib/csv'
import { cn, formatCurrency, formatDate } from '@/lib/utils'
import type { VoucherSummary } from '@/types/ledger'

type Kind = 'all' | 'manual' | 'auto'

const KIND_LABEL: Record<Kind, string> = { all: 'All', manual: 'Entered by hand', auto: 'Automatic' }

/** The list is cut off here by the server; a narrower period shows the rest. */
const SERVER_LIMIT = 1000

function typeText(v: VoucherSummary): string {
  if (v.entry_type === 'system') return sourceKindLabel(v.source_kind) || 'Automatic'
  return VOUCHER_TYPE_LABEL[v.entry_type]
}

function StatusBadges({ v }: { v: VoucherSummary }) {
  return (
    <>
      {v.reversed_by_id && <Badge variant="warning" className="px-1.5 py-0 text-[10px]">Reversed</Badge>}
      {v.reverses_id && <Badge variant="outline" className="px-1.5 py-0 text-[10px]">Reversal</Badge>}
    </>
  )
}

/** The journal: every voucher in the books, entered by hand or posted by the app. */
export function JournalPage() {
  const dates = useBooksDates()
  const { addToast } = useToast()
  const [period, setPeriod] = useState<PeriodState>({ preset: 'this_fy', from: '', to: '' })
  const [kind, setKind] = useState<Kind>('all')
  const [search, setSearch] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [voucherId, setVoucherId] = useState<string | null>(null)
  const range = resolvePeriod(period, dates)
  const { data, isLoading, error, isFetching } = useVouchers(range.from, range.to, kind)
  const { data: accounts } = useLedgerAccounts()

  const vouchers = useMemo(() => {
    const term = search.trim().toLowerCase()
    const list = data ?? []
    if (!term) return list
    return list.filter(v =>
      v.voucher_no.toLowerCase().includes(term) || v.narration.toLowerCase().includes(term)
      || (v.source_ref || '').toLowerCase().includes(term) || typeText(v).toLowerCase().includes(term))
  }, [data, search])
  const total = sumMoney(vouchers.map(v => v.total))

  const handleExport = () => {
    const out = vouchers.map(v => ({
      Voucher: v.voucher_no,
      Date: v.entry_date,
      Type: typeText(v),
      Narration: v.narration,
      Reference: v.source_ref || '',
      Amount: v.total,
      'Posted by': v.posted_by_name || '',
      Status: v.reversed_by_id ? 'Reversed' : v.reverses_id ? 'Reversal' : 'Posted',
    }))
    if (!exportToCsv(out, `journal_${range.from}_to_${range.to}`)) {
      addToast({ type: 'error', title: 'Nothing to export', description: 'There are no vouchers in this period.' })
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <PeriodPicker id="journal-period" value={period} onChange={setPeriod} dates={dates} className="lg:flex-1" />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="h-11" onClick={handleExport} disabled={vouchers.length === 0}>
            <Download /> Export
          </Button>
          <Button className="h-11" onClick={() => setFormOpen(true)} disabled={!accounts}>
            <Plus /> New voucher
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div role="group" aria-label="Which vouchers to show" className="flex gap-1 rounded-lg border bg-card p-1">
          {(Object.keys(KIND_LABEL) as Kind[]).map(k => (
            <button
              key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
              className={cn(
                'h-10 flex-1 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-none',
                kind === k ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <div className="sm:w-72">
          <Label htmlFor="journal-search" className="sr-only">Find a voucher</Label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input id="journal-search" className="h-11 pl-9" placeholder="Voucher no, narration or receipt no" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex flex-wrap items-baseline justify-between gap-2 text-base">
            <span>{vouchers.length} voucher{vouchers.length === 1 ? '' : 's'} · {formatDate(range.from)} to {formatDate(range.to)}</span>
            <span className="text-sm font-normal text-muted-foreground">
              {isFetching && !isLoading ? 'Updating… ' : ''}Total {formatCurrency(total)}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0 sm:p-0">
          {isLoading && <div className="p-8"><Loading text="Loading the journal…" /></div>}
          {error && <p className="p-4 text-sm text-destructive" role="alert">{error.message}</p>}
          {!isLoading && !error && vouchers.length === 0 && (
            <div className="p-4">
              <EmptyState
                icon={BookOpenText}
                title={search ? 'No vouchers match' : kind === 'manual' ? 'No vouchers entered by hand yet' : 'No vouchers in this period'}
                description={search
                  ? 'Try a different voucher number or word, or clear the search box.'
                  : kind === 'manual'
                    ? 'Rent, expenses, store sales and the rest are posted automatically. Use a journal voucher for depreciation, expenses not yet paid, and corrections.'
                    : 'Choose a wider period to see earlier vouchers.'}
                action={kind === 'manual' && !search ? <Button className="h-11" onClick={() => setFormOpen(true)} disabled={!accounts}><Plus /> New voucher</Button> : undefined}
              />
            </div>
          )}
          {!isLoading && !error && vouchers.length > 0 && (
            <>
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-28">Date</TableHead>
                      <TableHead className="w-28">Voucher</TableHead>
                      <TableHead className="w-44">Type</TableHead>
                      <TableHead>Narration</TableHead>
                      <TableHead className="w-32 text-right">Amount</TableHead>
                      <TableHead className="w-36">Posted by</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {vouchers.map(v => (
                      <TableRow
                        key={v.id} className="cursor-pointer" tabIndex={0} role="button" aria-label={`Open voucher ${v.voucher_no}`}
                        onClick={() => setVoucherId(v.id)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setVoucherId(v.id) } }}
                      >
                        <TableCell className="whitespace-nowrap py-2.5">{formatDate(v.entry_date)}</TableCell>
                        <TableCell className="whitespace-nowrap py-2.5 font-mono text-xs text-primary">{v.voucher_no}</TableCell>
                        <TableCell className="py-2.5">
                          <span className="flex flex-wrap items-center gap-1.5">
                            {typeText(v)} <StatusBadges v={v} />
                          </span>
                        </TableCell>
                        <TableCell className="py-2.5">{v.narration}</TableCell>
                        <TableCell className="py-2.5 text-right font-medium tabular-nums">{formatCurrency(v.total)}</TableCell>
                        <TableCell className="py-2.5 text-muted-foreground">{v.posted_by_name || '—'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <ul className="divide-y md:hidden">
                {vouchers.map(v => (
                  <li key={v.id}>
                    <button
                      type="button" onClick={() => setVoucherId(v.id)}
                      className="block w-full px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
                    >
                      <span className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                        <span>{formatDate(v.entry_date)} · <span className="font-mono text-primary">{v.voucher_no}</span></span>
                        <span className="flex items-center gap-1.5">{typeText(v)} <StatusBadges v={v} /></span>
                      </span>
                      <span className="mt-0.5 flex items-start justify-between gap-3">
                        <span className="min-w-0 text-sm">{v.narration}</span>
                        <span className="shrink-0 text-sm font-semibold tabular-nums">{formatCurrency(v.total)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {(data?.length ?? 0) >= SERVER_LIMIT && (
                <p className="border-t p-3 text-center text-xs text-muted-foreground">
                  Showing the latest {SERVER_LIMIT} vouchers. Choose a shorter period to see earlier ones.
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <VoucherFormDialog
        open={formOpen}
        onClose={() => setFormOpen(false)}
        accounts={accounts ?? []}
        today={dates.today}
        booksStart={dates.start}
        lockedUntil={dates.status?.locked_until ?? null}
        onPosted={setVoucherId}
      />
      <VoucherDialog entryId={voucherId} onClose={() => setVoucherId(null)} onOpenVoucher={setVoucherId} />
    </div>
  )
}

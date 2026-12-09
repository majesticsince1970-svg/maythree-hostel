import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Banknote, ChevronRight, Download, Landmark, Lock, Pencil, Plus, Search, TrendingDown, TrendingUp } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { EmptyState, Loading } from '@/components/ui/loading'
import { StatCard } from '@/components/StatCard'
import { useToast } from '@/components/ui/toast'
import { AccountFormDialog } from '@/components/ledger/AccountFormDialog'
import { AccountLedgerView } from '@/components/ledger/AccountLedgerView'
import { VoucherDialog } from '@/components/ledger/VoucherDialog'
import { useBooksDates, useTrialBalance } from '@/lib/useLedger'
import {
  ACCOUNT_TYPES, ACCOUNT_TYPE_HINT, ACCOUNT_TYPE_LABEL, displayBalance, financialYearOf, formatDrCr, isBalanceSheetType, sumMoney,
} from '@/lib/ledger'
import { exportToCsv } from '@/lib/csv'
import { formatCurrency, formatDate } from '@/lib/utils'
import type { LedgerAccountType, TrialBalanceRow } from '@/types/ledger'

interface GroupBlock {
  name: string
  accounts: TrialBalanceRow[]
  total: number
}

interface TypeBlock {
  type: LedgerAccountType
  groups: GroupBlock[]
  total: number
  count: number
}

const CASH_IN_HAND = 'Cash in Hand'
const CASH_AT_BANK = 'Cash at Bank'

/** Accounts → type → group, keeping the order of the account codes. */
function buildBlocks(rows: TrialBalanceRow[]): TypeBlock[] {
  return ACCOUNT_TYPES.map(type => {
    const groups: GroupBlock[] = []
    rows.filter(r => r.account_type === type).forEach(row => {
      let group = groups.find(g => g.name === row.subgroup)
      if (!group) { group = { name: row.subgroup, accounts: [], total: 0 }; groups.push(group) }
      group.accounts.push(row)
    })
    groups.forEach(g => { g.total = sumMoney(g.accounts.map(displayBalance)) })
    return { type, groups, total: sumMoney(groups.map(g => g.total)), count: groups.reduce((n, g) => n + g.accounts.length, 0) }
  })
}

export function ChartOfAccountsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const dates = useBooksDates()
  const { addToast } = useToast()
  const [asAt, setAsAt] = useState('')
  const [search, setSearch] = useState('')
  const [showClosed, setShowClosed] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<TrialBalanceRow | null>(null)
  const [addIn, setAddIn] = useState<{ type: LedgerAccountType; group?: string }>({ type: 'expense' })
  const [voucherId, setVoucherId] = useState<string | null>(null)

  const date = asAt || dates.today
  const fy = financialYearOf(date, dates.startMonth)
  const { data, isLoading, error, isFetching } = useTrialBalance(fy.from, date)
  const rows = useMemo(() => data ?? [], [data])

  const accountId = searchParams.get('account')
  const openAccount = (id: string | null) => {
    const next = new URLSearchParams(searchParams)
    if (id) next.set('account', id)
    else next.delete('account')
    setSearchParams(next)
  }

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    return rows.filter(r =>
      (showClosed || r.is_active || displayBalance(r) !== 0)
      && (!term || r.name.toLowerCase().includes(term) || r.code.includes(term) || r.subgroup.toLowerCase().includes(term)))
  }, [rows, search, showClosed])
  const blocks = useMemo(() => buildBlocks(visible), [visible])

  // Headline figures always come from every account, whatever the search box says
  const groupTotal = (name: string) => sumMoney(rows.filter(r => r.subgroup === name).map(displayBalance))
  const typeTotal = (type: LedgerAccountType) => sumMoney(rows.filter(r => r.account_type === type).map(displayBalance))
  const closedCount = rows.filter(r => !r.is_active).length

  if (accountId) {
    return (
      <>
        <AccountLedgerView accountId={accountId} onBack={() => openAccount(null)} onOpenVoucher={setVoucherId} />
        <VoucherDialog entryId={voucherId} onClose={() => setVoucherId(null)} onOpenVoucher={setVoucherId} />
      </>
    )
  }

  const startAdd = (type: LedgerAccountType, group?: string) => {
    setEditing(null)
    setAddIn({ type, group })
    setFormOpen(true)
  }

  const handleExport = () => {
    const out = rows.map(r => ({
      Code: r.code,
      Account: r.name,
      Type: ACCOUNT_TYPE_LABEL[r.account_type],
      Group: r.subgroup,
      Debit: displayBalance(r) > 0 ? displayBalance(r) : '',
      Credit: displayBalance(r) < 0 ? -displayBalance(r) : '',
      Status: r.is_active ? 'In use' : 'Closed',
      Note: r.note || '',
    }))
    if (exportToCsv(out, `chart_of_accounts_${date}`)) {
      addToast({ type: 'success', title: 'Chart of accounts exported', description: `Balances as at ${formatDate(date)}.` })
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="grid gap-3 sm:grid-cols-[11rem_minmax(0,18rem)]">
          <div>
            <Label htmlFor="chart-as-at">Balances as at</Label>
            <Input id="chart-as-at" type="date" className="mt-1 h-11" value={date} max={dates.today} onChange={(e) => setAsAt(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="chart-search">Find an account</Label>
            <div className="relative mt-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input id="chart-search" className="h-11 pl-9" placeholder="Name, code or group" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {closedCount > 0 && (
            <label className="flex h-11 items-center gap-2 rounded-md border px-3 text-sm">
              <input type="checkbox" className="h-4 w-4 rounded border-input" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
              Show closed ({closedCount})
            </label>
          )}
          <Button variant="outline" className="h-11" onClick={handleExport} disabled={rows.length === 0}>
            <Download /> Export
          </Button>
          <Button className="h-11" onClick={() => startAdd('expense')} disabled={rows.length === 0}>
            <Plus /> Add account
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard title="Total Cash in Hand" value={formatCurrency(groupTotal(CASH_IN_HAND))} subtitle="Rent cash, petty cash, store counter" icon={Banknote} iconColor="text-green-600" />
        <StatCard title="Total Cash at Bank" value={formatCurrency(groupTotal(CASH_AT_BANK))} subtitle="Bank and UPI accounts" icon={Landmark} iconColor="text-blue-600" />
        <StatCard title={`Income · FY ${fy.label}`} value={formatCurrency(-typeTotal('income'))} subtitle={`1 Apr to ${formatDate(date)}`} icon={TrendingUp} iconColor="text-primary" />
        <StatCard title={`Expenses · FY ${fy.label}`} value={formatCurrency(typeTotal('expense'))} subtitle={`1 Apr to ${formatDate(date)}`} icon={TrendingDown} iconColor="text-orange-600" />
      </div>

      <p className="text-xs text-muted-foreground">
        Assets, liabilities and equity show what they hold on {formatDate(date)}. Income and expenses show the total for financial year {fy.label} so far.
        Dr is a debit balance, Cr a credit balance. Tap an account to see its entries.
        {isFetching && !isLoading ? ' Updating…' : ''}
      </p>

      {isLoading && <Card><CardContent className="p-8"><Loading text="Loading the chart of accounts…" /></CardContent></Card>}
      {error && <Card><CardContent className="p-4"><p className="text-sm text-destructive" role="alert">{error.message}</p></CardContent></Card>}
      {!isLoading && !error && visible.length === 0 && (
        <EmptyState icon={Search} title="No accounts match" description="Try a different name or code, or clear the search box." />
      )}

      {!isLoading && !error && blocks.filter(b => b.count > 0).map(block => (
        <Card key={block.type} data-testid={`chart-${block.type}`}>
          <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-3">
            <div className="min-w-0">
              <CardTitle className="text-base">{ACCOUNT_TYPE_LABEL[block.type]}</CardTitle>
              <p className="mt-0.5 hidden text-xs text-muted-foreground sm:block">{ACCOUNT_TYPE_HINT[block.type]}</p>
            </div>
            <div className="shrink-0 text-right">
              <p className="whitespace-nowrap text-base font-bold tabular-nums">{formatDrCr(block.total)}</p>
              <p className="text-xs text-muted-foreground">{isBalanceSheetType(block.type) ? `Total ${ACCOUNT_TYPE_LABEL[block.type].toLowerCase()}` : `FY ${fy.label} so far`}</p>
            </div>
          </CardHeader>
          <CardContent className="space-y-3 p-3 pt-0 sm:p-6 sm:pt-0">
            {block.groups.map(group => (
              <section key={group.name} className="overflow-hidden rounded-lg border" aria-label={group.name}>
                <div className="flex items-center justify-between gap-2 border-b bg-muted/50 px-3 py-2">
                  <h3 className="text-sm font-semibold">{group.name}</h3>
                  <Button
                    variant="ghost" size="sm" className="h-9 px-2 text-xs text-muted-foreground"
                    onClick={() => startAdd(block.type, group.name)} aria-label={`Add an account to ${group.name}`}
                  >
                    <Plus /> Add
                  </Button>
                </div>
                <ul className="divide-y">
                  {group.accounts.map(account => (
                    <li key={account.account_id} className="flex items-stretch">
                      <button
                        type="button" onClick={() => openAccount(account.account_id)}
                        className="flex min-w-0 flex-1 items-center gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
                      >
                        <span className="hidden w-12 shrink-0 font-mono text-xs text-muted-foreground sm:block">{account.code}</span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium">
                            <span className="break-words">{account.name}</span>
                            {account.is_system && <Lock className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="Used by the app's automatic entries" />}
                            {!account.is_active && <Badge variant="warning" className="px-1.5 py-0 text-[10px]">Closed</Badge>}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground sm:hidden">
                            <span className="font-mono">{account.code}</span>{account.note ? ` · ${account.note}` : ''}
                          </span>
                          {account.note && <span className="hidden truncate text-xs text-muted-foreground sm:block">{account.note}</span>}
                        </span>
                        <span className="shrink-0 whitespace-nowrap text-right text-sm font-semibold tabular-nums">{formatDrCr(displayBalance(account))}</span>
                        <ChevronRight className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" />
                      </button>
                      <button
                        type="button" onClick={() => { setEditing(account); setFormOpen(true) }}
                        aria-label={`Edit ${account.name}`}
                        className="flex w-11 shrink-0 items-center justify-center border-l text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:outline-none"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ul>
                {group.accounts.length > 1 && (
                  <div className="flex items-center justify-between gap-3 border-t bg-muted/30 px-3 py-2.5 text-sm font-semibold" data-testid={`group-total-${group.name}`}>
                    <span>Total {group.name}</span>
                    <span className="shrink-0 whitespace-nowrap pr-11 tabular-nums sm:pr-[4.5rem]">{formatDrCr(group.total)}</span>
                  </div>
                )}
              </section>
            ))}
          </CardContent>
        </Card>
      ))}

      <AccountFormDialog
        open={formOpen}
        onClose={() => setFormOpen(false)}
        account={editing}
        rows={rows}
        defaultType={addIn.type}
        defaultGroup={addIn.group}
      />
    </div>
  )
}

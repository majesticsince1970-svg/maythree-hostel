import { useEffect, useMemo } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Loader2, Lock, Scale } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useToast } from '@/components/ui/toast'
import { useSaveOpeningBalances } from '@/lib/useLedger'
import { ACCOUNT_TYPE_LABEL, formatDrCr, sumMoney } from '@/lib/ledger'
import { formatCurrency, formatDate } from '@/lib/utils'
import type { LedgerAccountType, OpeningBalanceAccount, OpeningBalances } from '@/types/ledger'

const amountField = z.string().trim().refine(
  v => v === '' || (/^\d+(\.\d{1,2})?$/.test(v) && Number(v) <= 1_000_000_000),
  'Enter an amount like 25000 or 25000.50',
)

const openingSchema = z.object({
  rows: z.array(z.object({ account_id: z.string(), debit: amountField, credit: amountField })),
}).superRefine((data, ctx) => {
  data.rows.forEach((row, i) => {
    if ((Number(row.debit) || 0) > 0 && (Number(row.credit) || 0) > 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['rows', i, 'credit'], message: 'Enter a debit or a credit, not both' })
    }
  })
})

type OpeningFormData = z.infer<typeof openingSchema>

const text = (n: number) => (n === 0 ? '' : String(n))

const BALANCE_SHEET_TYPES: LedgerAccountType[] = ['asset', 'liability', 'equity']

interface OpeningBalancesFormProps {
  data: OpeningBalances
  onDone: () => void
}

/**
 * Opening balance template: one row per asset, liability and equity account. Whatever is left
 * over goes to Opening balance equity, so the opening position always balances.
 */
export function OpeningBalancesForm({ data, onDone }: OpeningBalancesFormProps) {
  const { addToast } = useToast()
  const saveOpening = useSaveOpeningBalances()
  // Opening balance equity is the balancing figure, so it is worked out rather than typed
  const accounts = useMemo(() => data.accounts.filter(a => a.system_key !== 'opening_equity'), [data.accounts])
  const defaults = (): OpeningFormData => ({
    rows: accounts.map(a => ({ account_id: a.id, debit: a.opening > 0 ? text(a.opening) : '', credit: a.opening < 0 ? text(-a.opening) : '' })),
  })
  const form = useForm<OpeningFormData>({ resolver: zodResolver(openingSchema), defaultValues: defaults() })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting
  const rows = form.watch('rows')

  useEffect(() => {
    form.reset(defaults())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  const target = (i: number) => sumMoney([Number(rows[i]?.debit) || 0, -(Number(rows[i]?.credit) || 0)])
  const totalDebit = sumMoney(rows.map(r => Number(r.debit) || 0))
  const totalCredit = sumMoney(rows.map(r => Number(r.credit) || 0))
  const balancing = sumMoney([totalCredit, -totalDebit]) // debit-positive figure for Opening balance equity
  const changed = accounts.map((a, i) => ({ a, i })).filter(({ a, i }) => target(i) !== a.opening)
  const locked = !data.can_edit

  const applySuggestion = (i: number, suggested: number) => {
    form.setValue(`rows.${i}.debit`, suggested > 0 ? text(suggested) : '', { shouldDirty: true })
    form.setValue(`rows.${i}.credit`, suggested < 0 ? text(-suggested) : '', { shouldDirty: true })
  }

  const save = async () => {
    try {
      const voucher = await saveOpening.mutateAsync(changed.map(({ a, i }) => ({
        account_id: a.id, debit: Math.max(target(i), 0), credit: Math.max(-target(i), 0),
      })))
      addToast({
        type: 'success',
        title: 'Opening balances saved',
        description: `${voucher?.voucher_no || 'A voucher'} dated ${formatDate(data.opening_date)} holds the ${changed.length === 1 ? 'change' : `${changed.length} changes`}.`,
      })
      onDone()
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not save the opening balances' })
    }
  }

  const groups = useMemo(() => {
    const out: { type: LedgerAccountType; subgroup: string; items: { account: OpeningBalanceAccount; index: number }[] }[] = []
    BALANCE_SHEET_TYPES.forEach(type => {
      accounts.forEach((account, index) => {
        if (account.account_type !== type) return
        let group = out.find(g => g.type === type && g.subgroup === account.subgroup)
        if (!group) { group = { type, subgroup: account.subgroup, items: [] }; out.push(group) }
        group.items.push({ account, index })
      })
    })
    return out
  }, [accounts])

  return (
    <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
      {locked && (
        <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" />
          Opening balances can no longer be changed because the accounts are closed for a later date. An admin can remove the lock below.
        </p>
      )}

      <div className="hidden grid-cols-[minmax(0,1fr)_9rem_9rem] gap-3 px-3 text-xs font-medium text-muted-foreground md:grid">
        <span>Account</span><span className="text-right">Debit (₹)</span><span className="text-right">Credit (₹)</span>
      </div>

      {BALANCE_SHEET_TYPES.map(type => (
        <section key={type} aria-label={ACCOUNT_TYPE_LABEL[type]} className="space-y-2">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{ACCOUNT_TYPE_LABEL[type]}</h3>
          {groups.filter(g => g.type === type).map(group => (
            <div key={group.subgroup} className="overflow-hidden rounded-lg border">
              <div className="border-b bg-muted/50 px-3 py-2 text-sm font-semibold">{group.subgroup}</div>
              <ul className="divide-y">
                {group.items.map(({ account, index }) => {
                  const rowError = errors.rows?.[index]
                  const message = rowError?.debit?.message || rowError?.credit?.message
                  const suggested = account.suggested
                  const offer = suggested !== null && suggested !== 0 && suggested !== target(index) && !(account.is_cash && suggested < 0)
                  return (
                    <li key={account.id} className="grid grid-cols-2 gap-x-3 gap-y-2 px-3 py-3 md:grid-cols-[minmax(0,1fr)_9rem_9rem] md:items-center" data-testid="opening-row">
                      <div className="col-span-2 min-w-0 md:col-span-1">
                        <p className="text-sm font-medium">
                          <span className="font-mono text-xs text-muted-foreground">{account.code}</span> {account.name}
                        </p>
                        {account.is_cash && <p className="text-xs text-muted-foreground">Also sets this account's opening balance in the cash and bank book.</p>}
                        {offer && (
                          <p className="text-xs text-muted-foreground">
                            The app's records show {formatDrCr(suggested)}.{' '}
                            {!locked && (
                              <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => applySuggestion(index, suggested)}>
                                Use this figure
                              </button>
                            )}
                          </p>
                        )}
                        {message && <p className="text-xs text-destructive" role="alert">{message}</p>}
                      </div>
                      <div>
                        <label htmlFor={`opening-${index}-debit`} className="text-xs text-muted-foreground md:sr-only">Debit (₹)<span className="sr-only"> — {account.name}</span></label>
                        <Input
                          id={`opening-${index}-debit`} inputMode="decimal" placeholder="0" disabled={locked}
                          className="h-11 text-right tabular-nums" aria-invalid={!!rowError?.debit}
                          {...form.register(`rows.${index}.debit`, { onChange: (e) => { if (e.target.value) form.setValue(`rows.${index}.credit`, '') } })}
                        />
                      </div>
                      <div>
                        <label htmlFor={`opening-${index}-credit`} className="text-xs text-muted-foreground md:sr-only">Credit (₹)<span className="sr-only"> — {account.name}</span></label>
                        <Input
                          id={`opening-${index}-credit`} inputMode="decimal" placeholder={account.is_cash ? '—' : '0'} disabled={locked || account.is_cash}
                          className="h-11 text-right tabular-nums" aria-invalid={!!rowError?.credit}
                          {...form.register(`rows.${index}.credit`, { onChange: (e) => { if (e.target.value) form.setValue(`rows.${index}.debit`, '') } })}
                        />
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
        </section>
      ))}

      <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm" data-testid="opening-totals">
        <div className="flex items-center justify-between gap-3">
          <span>Total debits entered</span><span className="font-semibold tabular-nums">{formatCurrency(totalDebit)}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span>Total credits entered</span><span className="font-semibold tabular-nums">{formatCurrency(totalCredit)}</span>
        </div>
        <div className="flex items-start justify-between gap-3 border-t pt-2">
          <span className="flex items-start gap-2">
            <Scale className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>
              <span className="font-medium">Opening balance equity (balancing figure)</span>
              <span className="block text-xs text-muted-foreground">
                Worked out for you so the two sides agree. It is the owners' stake that has not been entered as capital above.
              </span>
            </span>
          </span>
          <span className="shrink-0 whitespace-nowrap font-semibold tabular-nums">{formatDrCr(balancing)}</span>
        </div>
      </div>

      {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
        <p className="text-xs text-muted-foreground sm:mr-auto">
          {changed.length === 0 ? 'Nothing has been changed yet.' : `${changed.length} account${changed.length === 1 ? '' : 's'} changed. Saving posts one voucher dated ${formatDate(data.opening_date)}.`}
        </p>
        <Button type="button" variant="outline" className="h-11" onClick={onDone} disabled={saving}>Close</Button>
        <Button type="submit" className="h-11" disabled={saving || locked || changed.length === 0}>
          {saving && <Loader2 className="animate-spin" />}
          Save opening balances
        </Button>
      </div>
    </form>
  )
}

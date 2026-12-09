import { useEffect, useMemo } from 'react'
import { useFieldArray, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { CheckCircle2, Loader2, Plus, Scale, Trash2 } from 'lucide-react'
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/components/ui/toast'
import { usePostJournalVoucher } from '@/lib/useLedger'
import { ACCOUNT_TYPES, ACCOUNT_TYPE_LABEL, VOUCHER_TYPE_LABEL, sumMoney } from '@/lib/ledger'
import { cn, formatCurrency, formatDate } from '@/lib/utils'
import type { LedgerAccount, ManualVoucherType } from '@/types/ledger'

const selectClass =
  'flex h-11 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** Money typed into a line: blank counts as nothing, anything else must be a positive amount to the paisa. */
const amountField = z.string().trim().refine(
  v => v === '' || (/^\d+(\.\d{1,2})?$/.test(v) && Number(v) <= 1_000_000_000),
  'Enter an amount like 1500 or 1500.50',
)

const lineSchema = z.object({
  account_id: z.string(),
  debit: amountField,
  credit: amountField,
  note: z.string().trim().max(120, 'Keep the note under 120 characters'),
})

const voucherSchema = z.object({
  entry_date: z.string().min(1, 'Choose the voucher date'),
  entry_type: z.enum(['journal', 'depreciation', 'accrual', 'reclassification']),
  narration: z.string().trim().min(3, 'Write what this voucher is for').max(300, 'Keep the narration under 300 characters'),
  lines: z.array(lineSchema),
}).superRefine((data, ctx) => {
  let used = 0
  let debit = 0
  let credit = 0
  data.lines.forEach((line, i) => {
    const d = Number(line.debit) || 0
    const c = Number(line.credit) || 0
    const blank = !line.account_id && d === 0 && c === 0
    if (blank) return
    used += 1
    if (!line.account_id) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i, 'account_id'], message: 'Choose an account' })
    if (d > 0 && c > 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i, 'credit'], message: 'A line is a debit or a credit, not both' })
    if (d === 0 && c === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i, 'debit'], message: 'Enter a debit or a credit amount' })
    debit += Math.round(d * 100)
    credit += Math.round(c * 100)
  })
  if (used < 2) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: 'A voucher needs at least two lines: one debit and one credit' })
  else if (debit !== credit) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: 'Total debits and total credits must be equal' })
})

type VoucherFormData = z.infer<typeof voucherSchema>

const blankLine = () => ({ account_id: '', debit: '', credit: '', note: '' })

interface Template {
  label: string
  type: ManualVoucherType
  narration: string
  /** system_key of the account to debit and to credit, where the chart has one. */
  debitKey?: string
  creditKey?: string
  hint: string
}

/** Starting points for the entries an accountant makes most often. Amounts are always typed in. */
const TEMPLATES: Template[] = [
  { label: 'Blank voucher', type: 'journal', narration: '', hint: 'Any entry between two or more accounts.' },
  {
    label: 'Depreciation', type: 'depreciation', narration: 'Depreciation on furniture and equipment for ',
    debitKey: 'depreciation', creditKey: 'accum_depreciation',
    hint: 'Debit Depreciation (an expense), credit Accumulated depreciation. No money moves.',
  },
  {
    label: 'Expense not yet paid (accrual)', type: 'accrual', narration: 'Expense due but not yet paid: ',
    creditKey: 'expenses_payable',
    hint: 'Debit the expense account, credit Expenses payable. When it is paid later, debit Expenses payable and credit the cash or bank account.',
  },
  {
    label: 'Move between accounts (reclassification)', type: 'reclassification', narration: 'Moved to the correct account: ',
    hint: 'Credit the account the amount was wrongly put in and debit the account it belongs to.',
  },
]

interface VoucherFormDialogProps {
  open: boolean
  onClose: () => void
  /** The chart of accounts, for the account pickers. */
  accounts: LedgerAccount[]
  today: string
  booksStart: string
  lockedUntil: string | null
  onPosted?: (entryId: string) => void
}

/** New journal voucher. Save stays off until total debits equal total credits. */
export function VoucherFormDialog({ open, onClose, accounts, today, booksStart, lockedUntil, onPosted }: VoucherFormDialogProps) {
  const { addToast } = useToast()
  const postVoucher = usePostJournalVoucher()
  const defaults = (): VoucherFormData => ({ entry_date: today, entry_type: 'journal', narration: '', lines: [blankLine(), blankLine()] })
  const form = useForm<VoucherFormData>({ resolver: zodResolver(voucherSchema), defaultValues: defaults() })
  const { fields, append, remove, replace } = useFieldArray({ control: form.control, name: 'lines' })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting
  const lines = form.watch('lines')
  const type = form.watch('entry_type')

  useEffect(() => {
    if (open) form.reset(defaults())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const active = useMemo(() => accounts.filter(a => a.is_active), [accounts])
  const byId = useMemo(() => new Map(accounts.map(a => [a.id, a])), [accounts])
  const accountIdForKey = (key: string) => accounts.find(a => a.system_key === key)?.id
  const totalDebit = sumMoney(lines.map(l => Number(l.debit) || 0))
  const totalCredit = sumMoney(lines.map(l => Number(l.credit) || 0))
  const difference = sumMoney([totalDebit, -totalCredit])
  const usedLines = lines.filter(l => l.account_id && ((Number(l.debit) || 0) > 0 || (Number(l.credit) || 0) > 0)).length
  const balanced = difference === 0 && totalDebit > 0 && usedLines >= 2
  const cashLines = lines.filter(l => byId.get(l.account_id)?.cash_account_id && ((Number(l.debit) || 0) > 0 || (Number(l.credit) || 0) > 0))
  const earliest = lockedUntil && lockedUntil >= booksStart ? nextDay(lockedUntil) : booksStart
  const template = TEMPLATES.find(t => t.type === type && t.label !== 'Blank voucher')

  const applyTemplate = (label: string) => {
    const chosen = TEMPLATES.find(t => t.label === label)
    if (!chosen) return
    form.setValue('entry_type', chosen.type)
    form.setValue('narration', chosen.narration)
    replace([
      { ...blankLine(), account_id: (chosen.debitKey && accountIdForKey(chosen.debitKey)) || '' },
      { ...blankLine(), account_id: (chosen.creditKey && accountIdForKey(chosen.creditKey)) || '' },
    ])
    form.clearErrors()
  }

  /** Puts the amount still missing on this line, on whichever side balances the voucher. */
  const fillDifference = (index: number) => {
    const others = lines.filter((_, i) => i !== index)
    const gap = sumMoney([...others.map(l => Number(l.debit) || 0), ...others.map(l => -(Number(l.credit) || 0))])
    if (gap === 0) return
    form.setValue(`lines.${index}.debit`, gap < 0 ? String(-gap) : '', { shouldDirty: true })
    form.setValue(`lines.${index}.credit`, gap > 0 ? String(gap) : '', { shouldDirty: true })
    form.clearErrors('lines')
  }

  const save = async (data: VoucherFormData) => {
    if (data.entry_date > today) { form.setError('entry_date', { message: 'The date cannot be in the future' }); return }
    if (data.entry_date < earliest) {
      form.setError('entry_date', {
        message: earliest === booksStart
          ? `The books start on ${formatDate(booksStart)}. Use a date on or after that.`
          : `The accounts are closed up to ${formatDate(lockedUntil)}. Use a later date.`,
      })
      return
    }
    const used = data.lines.filter(l => l.account_id && ((Number(l.debit) || 0) > 0 || (Number(l.credit) || 0) > 0))
    try {
      const posted = await postVoucher.mutateAsync({
        entryDate: data.entry_date, entryType: data.entry_type, narration: data.narration,
        lines: used.map(l => ({ account_id: l.account_id, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, note: l.note || null })),
      })
      addToast({
        type: 'success',
        title: `${posted.voucher_no} posted`,
        description: `${VOUCHER_TYPE_LABEL[data.entry_type]} voucher for ${formatCurrency(totalDebit)}, dated ${formatDate(data.entry_date)}.`,
      })
      onClose()
      onPosted?.(posted.id)
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not post the voucher' })
    }
  }

  const lineErrors = Array.isArray(errors.lines) ? errors.lines : []
  const listError = (errors.lines as { message?: string; root?: { message?: string } } | undefined)
  const listMessage = listError?.root?.message || (Array.isArray(errors.lines) ? undefined : listError?.message)

  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose() }} size="xl">
      <DialogHeader>
        <DialogTitle>New journal voucher</DialogTitle>
        <DialogDescription>
          Every voucher has equal debits and credits. Once posted it cannot be edited or deleted — a mistake is corrected by reversing it.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_11rem]">
          <div>
            <Label htmlFor="voucher-template">Start from</Label>
            <select
              id="voucher-template" className={cn(selectClass, 'mt-1')}
              value={TEMPLATES.find(t => t.type === type && (type !== 'journal'))?.label || 'Blank voucher'}
              onChange={(e) => applyTemplate(e.target.value)}
            >
              {TEMPLATES.map(t => <option key={t.label} value={t.label}>{t.label}</option>)}
            </select>
          </div>
          <div>
            <Label htmlFor="voucher-date">Voucher date</Label>
            <Input id="voucher-date" type="date" min={earliest} max={today} className="mt-1 h-11" aria-invalid={!!errors.entry_date} {...form.register('entry_date')} />
          </div>
        </div>
        {template && <p className="-mt-2 text-xs text-muted-foreground">{template.hint}</p>}
        {errors.entry_date && <p className="-mt-2 text-xs text-destructive" role="alert">{errors.entry_date.message}</p>}

        <div>
          <Label htmlFor="voucher-narration">Narration</Label>
          <Textarea
            id="voucher-narration" rows={2} className="mt-1" placeholder="What this entry is for, e.g. Depreciation on furniture for FY 2026-27"
            aria-invalid={!!errors.narration} {...form.register('narration')}
          />
          {errors.narration && <p className="mt-1 text-xs text-destructive" role="alert">{errors.narration.message}</p>}
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Lines</legend>
          <div className="hidden grid-cols-[minmax(0,1.6fr)_8rem_8rem_minmax(0,1fr)_2.75rem] gap-2 px-1 text-xs font-medium text-muted-foreground md:grid">
            <span>Account</span><span className="text-right">Debit (₹)</span><span className="text-right">Credit (₹)</span><span>Line note (optional)</span><span />
          </div>
          {fields.map((field, index) => {
            const lineError = lineErrors[index] as Record<string, { message?: string } | undefined> | undefined
            const picked = byId.get(lines[index]?.account_id || '')
            const message = lineError?.account_id?.message || lineError?.debit?.message || lineError?.credit?.message || lineError?.note?.message
            return (
              <div key={field.id} className="rounded-lg border p-3 md:border-0 md:p-0" data-testid="voucher-line">
                <div className="grid grid-cols-2 gap-2 md:grid-cols-[minmax(0,1.6fr)_8rem_8rem_minmax(0,1fr)_2.75rem]">
                  <div className="col-span-2 md:col-span-1">
                    <Label htmlFor={`line-${index}-account`} className="md:sr-only">Account {index + 1}</Label>
                    <select
                      id={`line-${index}-account`} className={cn(selectClass, 'mt-1 md:mt-0')} aria-invalid={!!lineError?.account_id}
                      {...form.register(`lines.${index}.account_id`)}
                    >
                      <option value="">Choose an account</option>
                      {ACCOUNT_TYPES.map(t => (
                        <optgroup key={t} label={ACCOUNT_TYPE_LABEL[t]}>
                          {active.filter(a => a.account_type === t).map(a => (
                            <option key={a.id} value={a.id}>{a.code} · {a.name}</option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                  <div>
                    <Label htmlFor={`line-${index}-debit`} className="md:sr-only">Debit (₹)</Label>
                    <Input
                      id={`line-${index}-debit`} inputMode="decimal" placeholder="0" className="mt-1 h-11 text-right tabular-nums md:mt-0"
                      aria-invalid={!!lineError?.debit}
                      {...form.register(`lines.${index}.debit`, {
                        onChange: (e) => { if (e.target.value) form.setValue(`lines.${index}.credit`, '') },
                      })}
                    />
                  </div>
                  <div>
                    <Label htmlFor={`line-${index}-credit`} className="md:sr-only">Credit (₹)</Label>
                    <Input
                      id={`line-${index}-credit`} inputMode="decimal" placeholder="0" className="mt-1 h-11 text-right tabular-nums md:mt-0"
                      aria-invalid={!!lineError?.credit}
                      {...form.register(`lines.${index}.credit`, {
                        onChange: (e) => { if (e.target.value) form.setValue(`lines.${index}.debit`, '') },
                      })}
                    />
                  </div>
                  <div className="col-span-2 flex gap-2 md:col-span-1 md:contents">
                    <div className="min-w-0 flex-1">
                      <Label htmlFor={`line-${index}-note`} className="sr-only">Note for line {index + 1}</Label>
                      <Input id={`line-${index}-note`} placeholder="Line note (optional)" className="h-11" {...form.register(`lines.${index}.note`)} />
                    </div>
                    <Button
                      type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0 text-muted-foreground"
                      aria-label={`Remove line ${index + 1}`} disabled={fields.length <= 2} onClick={() => remove(index)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                  <span className={message ? 'text-destructive' : 'text-muted-foreground'} role={message ? 'alert' : undefined}>
                    {message || (picked?.cash_account_id ? 'This line also goes into the cash and bank book.' : '')}
                  </span>
                  {difference !== 0 && !(Number(lines[index]?.debit) || Number(lines[index]?.credit)) && (
                    <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => fillDifference(index)}>
                      Put the difference here ({formatCurrency(Math.abs(difference))} {difference > 0 ? 'Cr' : 'Dr'})
                    </button>
                  )}
                </div>
              </div>
            )
          })}
          <Button type="button" variant="outline" className="h-11" onClick={() => append(blankLine())} disabled={fields.length >= 100}>
            <Plus /> Add a line
          </Button>
        </fieldset>

        <div
          className={cn(
            'flex flex-col gap-2 rounded-lg border p-3 text-sm sm:flex-row sm:items-center sm:justify-between',
            balanced ? 'border-green-200 bg-green-50 text-green-900' : 'border-amber-200 bg-amber-50 text-amber-900',
          )}
          aria-live="polite" data-testid="voucher-totals"
        >
          <span className="flex items-center gap-2 font-medium">
            {balanced ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <Scale className="h-4 w-4 shrink-0" />}
            {balanced
              ? 'Balanced: debits equal credits'
              : difference === 0
                ? 'Enter at least one debit line and one credit line'
                : `Not balanced: ${difference > 0 ? 'debits are' : 'credits are'} ${formatCurrency(Math.abs(difference))} more`}
          </span>
          <span className="tabular-nums">
            Debits <span className="font-semibold">{formatCurrency(totalDebit)}</span> · Credits <span className="font-semibold">{formatCurrency(totalCredit)}</span>
          </span>
        </div>
        {cashLines.length > 0 && (
          <p className="text-xs text-muted-foreground">
            This voucher moves real money: a debit to a cash or bank account adds to it and a credit takes from it. For everyday receipts and
            payments use Rent Collection, Expenses or the Cash &amp; Bank Book instead.
          </p>
        )}
        {listMessage && <p className="text-sm text-destructive" role="alert">{listMessage}</p>}
        {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}

        <DialogFooter>
          <Button type="button" variant="outline" className="h-11" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" className="h-11" disabled={saving || !balanced}>
            {saving && <Loader2 className="animate-spin" />}
            Post voucher
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

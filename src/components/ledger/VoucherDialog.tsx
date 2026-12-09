import { useEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Loader2, Printer, Undo2 } from 'lucide-react'
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Loading } from '@/components/ui/loading'
import { useToast } from '@/components/ui/toast'
import { LedgerPrintSheet, type PrintRow } from '@/components/ledger/LedgerPrintSheet'
import { useBooksDates, useReverseJournalVoucher, useVoucher } from '@/lib/useLedger'
import { MANUAL_VOUCHER_TYPES, VOUCHER_TYPE_LABEL, sourceKindLabel, sumMoney } from '@/lib/ledger'
import { printIsolatedReceipt } from '@/lib/printUtils'
import { formatCurrency, formatDate } from '@/lib/utils'
import type { ManualVoucherType, Voucher } from '@/types/ledger'

const reverseSchema = z.object({
  reason: z.string().trim().min(3, 'Say why this voucher is being reversed').max(200, 'Keep the reason under 200 characters'),
  date: z.string().min(1, 'Choose the reversal date'),
})
type ReverseFormData = z.infer<typeof reverseSchema>

/** A voucher entered by hand that has not been reversed (and is not itself a reversal) can be reversed. */
function canReverse(v: Voucher): boolean {
  return MANUAL_VOUCHER_TYPES.includes(v.entry_type as ManualVoucherType) && !v.source_kind && !v.reverses_id && !v.reversed_by_id
}

interface VoucherDialogProps {
  entryId: string | null
  onClose: () => void
  /** Lets the reader jump to the voucher this one reverses, or the one that reversed it. */
  onOpenVoucher?: (entryId: string) => void
}

/** One voucher with its lines. Vouchers are never edited: a manual one can be reversed from here. */
export function VoucherDialog({ entryId, onClose, onOpenVoucher }: VoucherDialogProps) {
  const { data: voucher, isLoading, error } = useVoucher(entryId)
  const dates = useBooksDates()
  const { addToast } = useToast()
  const reverse = useReverseJournalVoucher()
  const [reversing, setReversing] = useState(false)
  const printRef = useRef<HTMLDivElement>(null)
  const form = useForm<ReverseFormData>({ resolver: zodResolver(reverseSchema), defaultValues: { reason: '', date: dates.today } })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting

  useEffect(() => {
    setReversing(false)
    form.reset({ reason: '', date: dates.today })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryId])

  const totalDebit = sumMoney((voucher?.lines ?? []).map(l => l.debit))
  const totalCredit = sumMoney((voucher?.lines ?? []).map(l => l.credit))
  const touchesCash = (voucher?.lines ?? []).some(l => l.is_cash)

  const submitReverse = async (data: ReverseFormData) => {
    if (!voucher) return
    if (data.date > dates.today) { form.setError('date', { message: 'The date cannot be in the future' }); return }
    if (data.date < voucher.entry_date) {
      form.setError('date', { message: `The reversal cannot be dated before the voucher (${formatDate(voucher.entry_date)})` })
      return
    }
    try {
      const created = await reverse.mutateAsync({ entryId: voucher.id, reason: data.reason, date: data.date })
      addToast({
        type: 'success',
        title: `${voucher.voucher_no} reversed`,
        description: `${created.voucher_no} was posted with the debits and credits swapped.`,
      })
      setReversing(false)
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not reverse the voucher' })
    }
  }

  const printRows: PrintRow[] = voucher ? [
    ...voucher.lines.map((l): PrintRow => ({
      cells: [`${l.code} · ${l.name}${l.note ? ` — ${l.note}` : ''}`, l.debit ? formatCurrency(l.debit) : '', l.credit ? formatCurrency(l.credit) : ''],
    })),
    { cells: ['Total', formatCurrency(totalDebit), formatCurrency(totalCredit)], kind: 'total' },
  ] : []

  return (
    <Dialog open={!!entryId} onClose={() => { if (!saving) onClose() }} size="lg">
      {isLoading && <div className="p-8"><Loading text="Loading the voucher…" /></div>}
      {error && (
        <>
          <DialogHeader><DialogTitle>Voucher</DialogTitle></DialogHeader>
          <p className="text-sm text-destructive" role="alert">{error.message}</p>
        </>
      )}
      {voucher && (
        <div className="space-y-4">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <span className="font-mono">{voucher.voucher_no}</span>
              <Badge variant={voucher.entry_type === 'system' ? 'secondary' : 'info'}>{VOUCHER_TYPE_LABEL[voucher.entry_type]}</Badge>
              {voucher.reversed_by_id && <Badge variant="warning">Reversed</Badge>}
              {voucher.reverses_id && <Badge variant="outline">Reversal</Badge>}
            </DialogTitle>
            <DialogDescription>
              {formatDate(voucher.entry_date)}
              {voucher.posted_by_name ? ` · posted by ${voucher.posted_by_name}` : ''}
              {voucher.source_kind ? ` · ${sourceKindLabel(voucher.source_kind)}` : ''}
              {voucher.source_ref ? ` ${voucher.source_ref}` : ''}
            </DialogDescription>
          </DialogHeader>

          <p className="rounded-lg bg-muted/50 p-3 text-sm">{voucher.narration}</p>

          {(voucher.reverses_no || voucher.reversed_by_no) && (
            <p className="text-sm text-muted-foreground">
              {voucher.reverses_no && voucher.reverses_id && (
                <>This voucher reverses{' '}
                  <button type="button" className="font-mono font-medium text-primary underline-offset-2 hover:underline" onClick={() => onOpenVoucher?.(voucher.reverses_id as string)}>
                    {voucher.reverses_no}
                  </button>.{' '}
                </>
              )}
              {voucher.reversed_by_no && voucher.reversed_by_id && (
                <>It was reversed by{' '}
                  <button type="button" className="font-mono font-medium text-primary underline-offset-2 hover:underline" onClick={() => onOpenVoucher?.(voucher.reversed_by_id as string)}>
                    {voucher.reversed_by_no}
                  </button>
                  {voucher.reversal_reason ? `: ${voucher.reversal_reason}` : '.'}
                </>
              )}
            </p>
          )}

          <div className="overflow-hidden rounded-lg border">
            <div className="hidden grid-cols-[minmax(0,1fr)_7.5rem_7.5rem] gap-3 border-b bg-muted/50 px-3 py-2 text-xs font-medium text-muted-foreground sm:grid">
              <span>Account</span><span className="text-right">Debit</span><span className="text-right">Credit</span>
            </div>
            <ul className="divide-y">
              {voucher.lines.map(l => (
                <li key={l.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 px-3 py-2.5 text-sm sm:grid-cols-[minmax(0,1fr)_7.5rem_7.5rem]">
                  <span className={l.credit ? 'sm:pl-6' : undefined}>
                    <span className="font-mono text-xs text-muted-foreground">{l.code}</span> {l.name}
                    {l.note && <span className="block text-xs text-muted-foreground">{l.note}</span>}
                  </span>
                  <span className="text-right font-medium tabular-nums sm:hidden">
                    {l.debit ? `Dr ${formatCurrency(l.debit)}` : `Cr ${formatCurrency(l.credit)}`}
                  </span>
                  <span className="hidden text-right tabular-nums sm:block">{l.debit ? formatCurrency(l.debit) : ''}</span>
                  <span className="hidden text-right tabular-nums sm:block">{l.credit ? formatCurrency(l.credit) : ''}</span>
                </li>
              ))}
            </ul>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-t bg-muted/50 px-3 py-2.5 text-sm font-semibold sm:grid-cols-[minmax(0,1fr)_7.5rem_7.5rem]">
              <span>Total</span>
              <span className="text-right tabular-nums sm:hidden">{formatCurrency(totalDebit)} each side</span>
              <span className="hidden text-right tabular-nums sm:block">{formatCurrency(totalDebit)}</span>
              <span className="hidden text-right tabular-nums sm:block">{formatCurrency(totalCredit)}</span>
            </div>
          </div>

          {reversing ? (
            <form onSubmit={form.handleSubmit(submitReverse)} className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3" noValidate>
              <p className="text-sm text-amber-900">
                A second voucher with the debits and credits swapped will be posted. Both stay in the books.
                {touchesCash ? ' The money is also put back in the cash and bank book.' : ''}
              </p>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_11rem]">
                <div>
                  <Label htmlFor="reverse-reason">Reason</Label>
                  <Input id="reverse-reason" className="mt-1 h-11 bg-background" aria-invalid={!!errors.reason} {...form.register('reason')} />
                  {errors.reason && <p className="mt-1 text-xs text-destructive" role="alert">{errors.reason.message}</p>}
                </div>
                <div>
                  <Label htmlFor="reverse-date">Reversal date</Label>
                  <Input id="reverse-date" type="date" min={voucher.entry_date} max={dates.today} className="mt-1 h-11 bg-background" aria-invalid={!!errors.date} {...form.register('date')} />
                  {errors.date && <p className="mt-1 text-xs text-destructive" role="alert">{errors.date.message}</p>}
                </div>
              </div>
              {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button type="button" variant="outline" className="h-11" onClick={() => setReversing(false)} disabled={saving}>Keep the voucher</Button>
                <Button type="submit" variant="destructive" className="h-11" disabled={saving}>
                  {saving && <Loader2 className="animate-spin" />}
                  Reverse {voucher.voucher_no}
                </Button>
              </div>
            </form>
          ) : (
            <DialogFooter>
              {canReverse(voucher) && (
                <Button type="button" variant="outline" className="h-11" onClick={() => setReversing(true)}>
                  <Undo2 /> Reverse
                </Button>
              )}
              <Button
                type="button" variant="outline" className="h-11"
                onClick={() => { if (printRef.current) printIsolatedReceipt(printRef.current.innerHTML, `Voucher-${voucher.voucher_no}`) }}
              >
                <Printer /> Print
              </Button>
              <Button type="button" className="h-11" onClick={onClose}>Close</Button>
            </DialogFooter>
          )}
          {!reversing && voucher.entry_type === 'system' && (
            <p className="text-xs text-muted-foreground">
              The app posted this voucher by itself. To undo it, cancel the receipt, expense or entry it came from; the reversal is then posted automatically.
            </p>
          )}

          <LedgerPrintSheet
            ref={printRef}
            title={`${VOUCHER_TYPE_LABEL[voucher.entry_type]} voucher ${voucher.voucher_no}`}
            subtitle={`${formatDate(voucher.entry_date)}${voucher.posted_by_name ? ` · posted by ${voucher.posted_by_name}` : ''} · ${voucher.narration}`}
            columns={[{ label: 'Account' }, { label: 'Debit', align: 'right', width: '20%' }, { label: 'Credit', align: 'right', width: '20%' }]}
            rows={printRows}
          />
        </div>
      )}
    </Dialog>
  )
}

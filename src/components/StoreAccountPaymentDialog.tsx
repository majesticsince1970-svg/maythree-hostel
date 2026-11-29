import { useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useDemoData } from '@/contexts/DemoDataContext'
import { Dialog, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useToast } from '@/components/ui/toast'
import { formatCurrency } from '@/lib/utils'
import { Loader2 } from 'lucide-react'

const schema = z.object({
  amount: z.number({ invalid_type_error: 'Enter the amount received' }).positive('Amount must be more than ₹0'),
  mode: z.enum(['cash', 'UPI']),
  reference: z.string().trim().max(60, 'Reference is too long').optional(),
}).superRefine((data, ctx) => {
  if (data.mode === 'UPI' && !data.reference) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reference'], message: 'Enter the UPI transaction ID' })
  }
})

type FormData = z.infer<typeof schema>

interface StoreAccountPaymentDialogProps {
  open: boolean
  onClose: () => void
  residentId: string
  residentName: string
}

/** Records money a resident pays towards store purchases that were billed to her account. */
export function StoreAccountPaymentDialog({ open, onClose, residentId, residentName }: StoreAccountPaymentDialogProps) {
  const { storeDueFor, settleStoreAccount } = useDemoData()
  const { addToast } = useToast()
  const due = storeDueFor(residentId)
  const form = useForm<FormData>({ resolver: zodResolver(schema), defaultValues: { amount: 0, mode: 'cash', reference: '' } })
  const mode = form.watch('mode')
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting

  // Start from the full amount owed each time the dialog is opened
  useEffect(() => {
    if (open) form.reset({ amount: due, mode: 'cash', reference: '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, residentId])

  const save = async (data: FormData) => {
    if (data.amount > due) {
      form.setError('amount', { message: `She owes the store ${formatCurrency(due)}; enter that or less` })
      return
    }
    try {
      const left = await settleStoreAccount(residentId, data.amount, data.mode, data.reference || null)
      addToast({
        type: 'success',
        title: 'Store payment recorded',
        description: left > 0
          ? `${formatCurrency(data.amount)} received. ${formatCurrency(left)} still on her store account.`
          : `${formatCurrency(data.amount)} received. Her store account is clear.`,
      })
      onClose()
    } catch (err) {
      form.setError('amount', { message: err instanceof Error ? err.message : 'Could not record this payment' })
    }
  }

  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>Store account payment</DialogTitle>
        <DialogDescription>
          {residentName} owes the store {formatCurrency(due)} for purchases billed to her account.
          Cash goes into the Store Counter; UPI goes into the hostel UPI account.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div>
          <Label htmlFor="store-pay-amount">Amount received (₹)</Label>
          <Input
            id="store-pay-amount"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0"
            className="mt-1 h-11"
            aria-invalid={!!errors.amount}
            {...form.register('amount', { valueAsNumber: true })}
          />
          {errors.amount && <p className="mt-1 text-xs text-destructive" role="alert">{errors.amount.message}</p>}
        </div>
        <div>
          <Label htmlFor="store-pay-mode">Paid by</Label>
          <select
            id="store-pay-mode"
            className="mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            {...form.register('mode')}
          >
            <option value="cash">Cash</option>
            <option value="UPI">UPI</option>
          </select>
        </div>
        {mode === 'UPI' && (
          <div>
            <Label htmlFor="store-pay-reference">UPI transaction ID</Label>
            <Input id="store-pay-reference" className="mt-1 h-11" aria-invalid={!!errors.reference} {...form.register('reference')} />
            {errors.reference && <p className="mt-1 text-xs text-destructive" role="alert">{errors.reference.message}</p>}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Record payment
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

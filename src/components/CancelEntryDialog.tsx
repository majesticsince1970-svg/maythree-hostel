import { useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Dialog, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Loader2 } from 'lucide-react'

const requiredSchema = z.object({
  reason: z.string().trim().min(3, 'Say why this is being cancelled').max(200, 'Keep the reason short'),
})
const optionalSchema = z.object({
  reason: z.string().trim().max(200, 'Keep the reason short'),
})
type FormData = z.infer<typeof requiredSchema>

interface CancelEntryDialogProps {
  open: boolean
  onClose: () => void
  /** e.g. "Cancel receipt RCT-0012?" */
  title: string
  /** What cancelling will do, in plain words */
  description: React.ReactNode
  confirmLabel: string
  /** Defaults to true. When false the reason box may be left empty. */
  reasonRequired?: boolean
  /** Resolves to true when the entry was cancelled (the dialog then closes) */
  onConfirm: (reason: string) => Promise<boolean>
}

/**
 * Cancelling a receipt, an expense or a sale never deletes it: the entry stays on record marked
 * as cancelled, with the reason, and a matching entry puts the money (and stock) back.
 */
export function CancelEntryDialog({ open, onClose, title, description, confirmLabel, onConfirm, reasonRequired = true }: CancelEntryDialogProps) {
  const form = useForm<FormData>({ resolver: zodResolver(reasonRequired ? requiredSchema : optionalSchema), defaultValues: { reason: '' } })
  const busy = form.formState.isSubmitting
  const error = form.formState.errors.reason

  useEffect(() => {
    if (open) form.reset({ reason: '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const submit = async (data: FormData) => {
    if (await onConfirm(data.reason)) onClose()
  }

  return (
    <Dialog open={open} onClose={() => { if (!busy) onClose() }}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(submit)} className="space-y-4" noValidate>
        <div>
          <Label htmlFor="cancel-reason">{reasonRequired ? 'Reason' : 'Reason (optional)'}</Label>
          <Textarea
            id="cancel-reason"
            rows={2}
            maxLength={200}
            placeholder="e.g. Entered twice, wrong resident, wrong amount"
            className="mt-1"
            aria-invalid={!!error}
            {...form.register('reason')}
          />
          {error && <p className="mt-1 text-xs text-destructive" role="alert">{error.message}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Keep it</Button>
          <Button type="submit" variant="destructive" disabled={busy}>
            {busy && <Loader2 className="animate-spin" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

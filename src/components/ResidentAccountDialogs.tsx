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
import { formatCurrency, formatDate, formatMonth, currentMonthIST, todayIST } from '@/lib/utils'
import type { Resident } from '@/types/database'
import { Loader2 } from 'lucide-react'

const rentSchema = z.object({
  monthly_rent: z
    .number({ invalid_type_error: 'Enter the new monthly rent' })
    .positive('Rent must be more than ₹0')
    .max(1000000, 'Rent looks too large — check for an extra zero'),
  effective_month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose the month the new rent starts from'),
})
type RentFormData = z.infer<typeof rentSchema>

interface ResidentDialogProps {
  open: boolean
  onClose: () => void
  resident: Resident
}

/** Change a resident's rent from a chosen month. Earlier months keep the rent they had. */
export function ChangeRentDialog({ open, onClose, resident }: ResidentDialogProps) {
  const { changeResidentRent, rentChangesFor } = useDemoData()
  const { addToast } = useToast()
  const thisMonth = currentMonthIST()
  const joinMonth = resident.check_in_date.slice(0, 7)
  const changes = rentChangesFor(resident.id)
  const lastChange = changes.length > 0 ? changes[changes.length - 1].effective_month : null
  const earliest = lastChange && lastChange > joinMonth ? lastChange : joinMonth
  const form = useForm<RentFormData>({
    resolver: zodResolver(rentSchema),
    defaultValues: { monthly_rent: resident.monthly_rent, effective_month: thisMonth },
  })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting

  useEffect(() => {
    if (open) form.reset({ monthly_rent: resident.monthly_rent, effective_month: thisMonth })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, resident.id])

  const save = async (data: RentFormData) => {
    if (data.effective_month > thisMonth) {
      form.setError('effective_month', { message: 'The new rent can start from this month at the latest' })
      return
    }
    if (data.effective_month < earliest) {
      form.setError('effective_month', { message: `Choose ${formatMonth(earliest)} or later` })
      return
    }
    try {
      await changeResidentRent(resident.id, data.monthly_rent, data.effective_month)
      addToast({
        type: 'success',
        title: 'Rent changed',
        description: `${formatCurrency(data.monthly_rent)} a month from ${formatMonth(data.effective_month)}.`,
      })
      onClose()
    } catch (err) {
      form.setError('monthly_rent', { message: err instanceof Error ? err.message : 'Could not change the rent' })
    }
  }

  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>Change monthly rent</DialogTitle>
        <DialogDescription>
          {resident.application?.full_name || 'This resident'} pays {formatCurrency(resident.monthly_rent)} a month now.
          Months before the one you choose keep their old rent; dues are worked out again from the new rent.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div>
          <Label htmlFor="rent-new">New monthly rent (₹)</Label>
          <Input
            id="rent-new"
            type="number"
            inputMode="numeric"
            min="0"
            className="mt-1 h-11"
            aria-invalid={!!errors.monthly_rent}
            {...form.register('monthly_rent', { valueAsNumber: true })}
          />
          {errors.monthly_rent && <p className="mt-1 text-xs text-destructive" role="alert">{errors.monthly_rent.message}</p>}
        </div>
        <div>
          <Label htmlFor="rent-from">Starts from</Label>
          <Input
            id="rent-from"
            type="month"
            min={earliest}
            max={thisMonth}
            className="mt-1 h-11"
            aria-invalid={!!errors.effective_month}
            {...form.register('effective_month')}
          />
          {errors.effective_month && <p className="mt-1 text-xs text-destructive" role="alert">{errors.effective_month.message}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Save new rent
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

const noticeSchema = z.object({
  expected_date: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, 'Choose a date').optional(),
})
type NoticeFormData = z.infer<typeof noticeSchema>

/** Record that a resident has said she is leaving. Her bed stays hers until she is checked out. */
export function NoticeDialog({ open, onClose, resident }: ResidentDialogProps) {
  const { setResidentNotice } = useDemoData()
  const { addToast } = useToast()
  const form = useForm<NoticeFormData>({ resolver: zodResolver(noticeSchema), defaultValues: { expected_date: '' } })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting

  useEffect(() => {
    if (open) form.reset({ expected_date: resident.expected_checkout_date || '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, resident.id])

  const save = async (data: NoticeFormData) => {
    if (data.expected_date && data.expected_date < todayIST()) {
      form.setError('expected_date', { message: 'The leaving date cannot be in the past' })
      return
    }
    try {
      await setResidentNotice(resident.id, true, data.expected_date || null)
      addToast({
        type: 'success',
        title: 'Marked as on notice',
        description: data.expected_date ? `Expected to leave on ${formatDate(data.expected_date)}.` : 'Her bed stays hers until she is checked out.',
      })
      onClose()
    } catch (err) {
      form.setError('expected_date', { message: err instanceof Error ? err.message : 'Could not save the notice' })
    }
  }

  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>Put on notice</DialogTitle>
        <DialogDescription>
          Use this when {resident.application?.full_name || 'the resident'} has told you she is leaving. She keeps her bed and
          still owes rent until you check her out.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div>
          <Label htmlFor="notice-date">Expected leaving date (optional)</Label>
          <Input
            id="notice-date"
            type="date"
            min={todayIST()}
            className="mt-1 h-11"
            aria-invalid={!!errors.expected_date}
            {...form.register('expected_date')}
          />
          {errors.expected_date && <p className="mt-1 text-xs text-destructive" role="alert">{errors.expected_date.message}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Put on notice
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

const joinDateSchema = z.object({
  join_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the joining date'),
  reason: z.string().trim().max(200, 'Keep the reason short').optional(),
})
type JoinDateFormData = z.infer<typeof joinDateSchema>

/**
 * Correct a resident's joining date (admin). Her rent periods and due day follow the new date;
 * rent already recorded stays against the month it was recorded for.
 */
export function ChangeJoinDateDialog({ open, onClose, resident }: ResidentDialogProps) {
  const { changeJoinDate } = useDemoData()
  const { addToast } = useToast()
  const form = useForm<JoinDateFormData>({
    resolver: zodResolver(joinDateSchema),
    defaultValues: { join_date: resident.check_in_date, reason: '' },
  })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting

  useEffect(() => {
    if (open) form.reset({ join_date: resident.check_in_date, reason: '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, resident.id])

  const save = async (data: JoinDateFormData) => {
    if (data.join_date > todayIST()) {
      form.setError('join_date', { message: 'The joining date cannot be in the future' })
      return
    }
    if (data.join_date === resident.check_in_date) {
      onClose()
      return
    }
    try {
      await changeJoinDate(resident.id, data.join_date, data.reason || null)
      addToast({
        type: 'success',
        title: 'Joining date changed',
        description: `Joined on ${formatDate(data.join_date)}. Rent is now due on day ${Number(data.join_date.slice(8, 10))} of each month, and her dues have been worked out again.`,
      })
      onClose()
    } catch (err) {
      form.setError('join_date', { message: err instanceof Error ? err.message : 'Could not change the joining date' })
    }
  }

  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>Change joining date</DialogTitle>
        <DialogDescription>
          {resident.application?.full_name || 'This resident'} is recorded as joining on {formatDate(resident.check_in_date)}.
          Her rent is due on the same day of every month, so changing this moves her due date and her dues are worked out again.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div>
          <Label htmlFor="join-date-new">Joining date</Label>
          <Input
            id="join-date-new"
            type="date"
            max={todayIST()}
            className="mt-1 h-11"
            aria-invalid={!!errors.join_date}
            {...form.register('join_date')}
          />
          {errors.join_date && <p className="mt-1 text-xs text-destructive" role="alert">{errors.join_date.message}</p>}
        </div>
        <div>
          <Label htmlFor="join-date-reason">Reason (optional)</Label>
          <Input id="join-date-reason" className="mt-1 h-11" placeholder="e.g. Entered wrongly in the register" {...form.register('reason')} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Save joining date
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

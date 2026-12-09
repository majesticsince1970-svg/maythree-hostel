import { useEffect, useMemo } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useDemoData } from '@/contexts/DemoDataContext'
import { Dialog, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useToast } from '@/components/ui/toast'
import { formatCurrency, formatDate, todayIST, currentMonthIST } from '@/lib/utils'
import { periodLabel, periodStart } from '@/lib/rentLedger'
import type { Application, Resident } from '@/types/database'
import { Loader2 } from 'lucide-react'

const selectClass = 'mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

function addDaysISO(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

interface BedOption {
  id: string
  label: string
  rent: number
}

/** Vacant beds grouped the way the Bed Board shows them: Floor 2, Floor 3, then each flat. */
function useVacantBedGroups(): { group: string; beds: BedOption[] }[] {
  const { beds, rooms, flats, usualRentForBed } = useDemoData()
  return useMemo(() => {
    const groups = new Map<string, BedOption[]>()
    const sorted = [...rooms].sort((a, b) => a.room_no.localeCompare(b.room_no, undefined, { numeric: true }))
    for (const room of sorted) {
      const flat = room.flat_id ? flats.find(f => f.id === room.flat_id) : undefined
      const group = flat ? `Flat ${flat.code}` : `Floor ${room.floor}`
      const vacant = beds
        .filter(b => b.room_id === room.id && b.status === 'available')
        .sort((a, b) => a.bed_label.localeCompare(b.bed_label))
      for (const bed of vacant) {
        const rent = usualRentForBed(bed.id)
        const option = { id: bed.id, label: `Room ${room.room_no} · Bed ${bed.bed_label} — ${formatCurrency(rent)}`, rent }
        groups.set(group, [...(groups.get(group) || []), option])
      }
    }
    return [...groups.entries()].map(([group, list]) => ({ group, beds: list }))
  }, [beds, rooms, flats, usualRentForBed])
}

// ───────────────────────────── Reserve a bed ─────────────────────────────

const reserveSchema = z.object({
  bed_id: z.string().min(1, 'Choose the bed to hold'),
  application_id: z.string(),
  guest_name: z.string().trim().max(80, 'Keep the name short'),
  guest_phone: z.string().trim(),
  expected_join_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the date she will join'),
  note: z.string().trim().max(200, 'Keep the note short').optional(),
}).superRefine((data, ctx) => {
  if (!data.application_id) {
    if (data.guest_name.length < 2) ctx.addIssue({ code: 'custom', path: ['guest_name'], message: 'Enter her name' })
    if (!/^[6-9]\d{9}$/.test(data.guest_phone)) ctx.addIssue({ code: 'custom', path: ['guest_phone'], message: 'Enter a 10-digit mobile number' })
  }
})
type ReserveFormData = z.infer<typeof reserveSchema>

interface ReserveBedDialogProps {
  open: boolean
  onClose: () => void
  /** When opened from a bed on the Bed Board */
  bedId?: string | null
  /** When opened from an application */
  application?: Application | null
}

/** Hold a vacant bed for someone who will join on a later date. */
export function ReserveBedDialog({ open, onClose, bedId, application }: ReserveBedDialogProps) {
  const { applications, residents, beds, rooms, bedReservations, reserveBed } = useDemoData()
  const { addToast } = useToast()
  const groups = useVacantBedGroups()
  const today = todayIST()
  const latest = addDaysISO(today, 120)
  const defaults: ReserveFormData = {
    bed_id: bedId || '', application_id: application?.id || '', guest_name: '', guest_phone: '',
    expected_join_date: addDaysISO(today, 5), note: '',
  }
  const form = useForm<ReserveFormData>({ resolver: zodResolver(reserveSchema), defaultValues: defaults })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting
  const applicationId = form.watch('application_id')

  useEffect(() => {
    if (open) form.reset(defaults)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bedId, application?.id])

  // Applicants who are not yet admitted and do not already have a bed held
  const waiting = useMemo(() => {
    const admitted = new Set(residents.filter(r => r.status === 'active' || r.status === 'notice').map(r => r.application_id))
    const holding = new Set(bedReservations.map(r => r.application_id).filter(Boolean))
    return applications.filter(a => a.status !== 'rejected' && !admitted.has(a.id) && !holding.has(a.id))
  }, [applications, residents, bedReservations])

  const fixedBed = bedId ? beds.find(b => b.id === bedId) : undefined
  const fixedRoom = fixedBed ? rooms.find(r => r.id === fixedBed.room_id) : undefined

  const save = async (data: ReserveFormData) => {
    if (data.expected_join_date < today) {
      form.setError('expected_join_date', { message: 'The joining date cannot be in the past' })
      return
    }
    if (data.expected_join_date > latest) {
      form.setError('expected_join_date', { message: 'A bed can be held for up to four months' })
      return
    }
    try {
      await reserveBed({
        bedId: data.bed_id,
        applicationId: data.application_id || null,
        guestName: data.application_id ? null : data.guest_name,
        guestPhone: data.application_id ? null : data.guest_phone,
        expectedJoinDate: data.expected_join_date,
        note: data.note || null,
      })
      const name = data.application_id ? applications.find(a => a.id === data.application_id)?.full_name : data.guest_name
      addToast({
        type: 'success',
        title: 'Bed reserved',
        description: `Held for ${name || 'her'} until she joins on ${formatDate(data.expected_join_date)}. It will not be offered to anyone else.`,
      })
      onClose()
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not reserve the bed' })
    }
  }

  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>Reserve a bed</DialogTitle>
        <DialogDescription>
          Hold a vacant bed for someone who will join on a later date. Her rent starts from the day she actually joins.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div>
          <Label htmlFor="reserve-bed">Bed</Label>
          {fixedBed ? (
            <p id="reserve-bed" className="mt-1 rounded-md border bg-muted/40 px-3 py-2.5 text-sm font-medium">
              Room {fixedRoom?.room_no || '—'} · Bed {fixedBed.bed_label}
            </p>
          ) : (
            <select id="reserve-bed" className={selectClass} aria-invalid={!!errors.bed_id} {...form.register('bed_id')}>
              <option value="">Choose a vacant bed</option>
              {groups.map(g => (
                <optgroup key={g.group} label={g.group}>
                  {g.beds.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
                </optgroup>
              ))}
            </select>
          )}
          {errors.bed_id && <p className="mt-1 text-xs text-destructive" role="alert">{errors.bed_id.message}</p>}
        </div>

        {application ? (
          <div>
            <Label>Reserved for</Label>
            <p className="mt-1 rounded-md border bg-muted/40 px-3 py-2.5 text-sm font-medium">{application.full_name} · {application.phone}</p>
          </div>
        ) : (
          <>
            <div>
              <Label htmlFor="reserve-application">Reserved for</Label>
              <select id="reserve-application" className={selectClass} {...form.register('application_id')}>
                <option value="">Someone who has not filled the application yet</option>
                {waiting.map(a => <option key={a.id} value={a.id}>{a.full_name} · {a.phone}</option>)}
              </select>
            </div>
            {!applicationId && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="reserve-name">Name</Label>
                  <Input id="reserve-name" className="mt-1 h-11" aria-invalid={!!errors.guest_name} {...form.register('guest_name')} />
                  {errors.guest_name && <p className="mt-1 text-xs text-destructive" role="alert">{errors.guest_name.message}</p>}
                </div>
                <div>
                  <Label htmlFor="reserve-phone">Mobile number</Label>
                  <Input id="reserve-phone" inputMode="numeric" maxLength={10} className="mt-1 h-11" aria-invalid={!!errors.guest_phone} {...form.register('guest_phone')} />
                  {errors.guest_phone && <p className="mt-1 text-xs text-destructive" role="alert">{errors.guest_phone.message}</p>}
                </div>
              </div>
            )}
          </>
        )}

        <div>
          <Label htmlFor="reserve-date">She will join on</Label>
          <Input id="reserve-date" type="date" min={today} max={latest} className="mt-1 h-11" aria-invalid={!!errors.expected_join_date} {...form.register('expected_join_date')} />
          {errors.expected_join_date && <p className="mt-1 text-xs text-destructive" role="alert">{errors.expected_join_date.message}</p>}
        </div>
        <div>
          <Label htmlFor="reserve-note">Note (optional)</Label>
          <Input id="reserve-note" className="mt-1 h-11" placeholder="e.g. Coming after her exams" {...form.register('note')} />
        </div>
        {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Reserve bed
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

// ───────────────────────────── Move to another bed ─────────────────────────────

const transferSchema = z.object({
  new_bed_id: z.string().min(1, 'Choose the bed she is moving to'),
  monthly_rent: z
    .number({ invalid_type_error: 'Enter the monthly rent' })
    .positive('Rent must be more than ₹0')
    .max(1000000, 'Rent looks too large — check for an extra zero'),
  note: z.string().trim().max(200, 'Keep the note short').optional(),
})
type TransferFormData = z.infer<typeof transferSchema>

interface TransferBedDialogProps {
  open: boolean
  onClose: () => void
  resident: Resident
}

/** The rent period a resident is in today, keyed by the month it starts in. */
function currentPeriodKey(checkInDate: string): string {
  const today = todayIST()
  const thisMonth = currentMonthIST()
  if (periodStart(checkInDate, thisMonth) <= today) return thisMonth
  const [y, m] = thisMonth.split('-').map(Number)
  const previous = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
  const joinMonth = checkInDate.slice(0, 7)
  return previous < joinMonth ? joinMonth : previous
}

/** Move a resident to another vacant bed. Joining date, due day and past receipts stay as they are. */
export function TransferBedDialog({ open, onClose, resident }: TransferBedDialogProps) {
  const { transferResident, usualRentForBed } = useDemoData()
  const { addToast } = useToast()
  const groups = useVacantBedGroups()
  const form = useForm<TransferFormData>({
    resolver: zodResolver(transferSchema),
    defaultValues: { new_bed_id: '', monthly_rent: resident.monthly_rent, note: '' },
  })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting
  const newBedId = form.watch('new_bed_id')
  const rent = form.watch('monthly_rent')
  const usual = newBedId ? usualRentForBed(newBedId) : 0
  const currentBed = `Room ${resident.bed?.room?.room_no || '—'} · Bed ${resident.bed?.bed_label || '—'}`
  const period = periodLabel(resident.check_in_date, currentPeriodKey(resident.check_in_date))

  useEffect(() => {
    if (open) form.reset({ new_bed_id: '', monthly_rent: resident.monthly_rent, note: '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, resident.id])

  const save = async (data: TransferFormData) => {
    try {
      const changed = data.monthly_rent !== resident.monthly_rent
      await transferResident(resident.id, data.new_bed_id, changed ? data.monthly_rent : null, data.note || null)
      const label = groups.flatMap(g => g.beds).find(b => b.id === data.new_bed_id)?.label.split(' — ')[0] || 'the new bed'
      addToast({
        type: 'success',
        title: 'Moved to the new bed',
        description: changed
          ? `${resident.application?.full_name || 'She'} is now in ${label}. Rent is ${formatCurrency(data.monthly_rent)} from the period ${period}.`
          : `${resident.application?.full_name || 'She'} is now in ${label}. Her rent stays ${formatCurrency(resident.monthly_rent)}.`,
      })
      onClose()
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not move her to the new bed' })
    }
  }

  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>Move to another bed</DialogTitle>
        <DialogDescription>
          {resident.application?.full_name || 'This resident'} is in {currentBed}. Her joining date, rent due day and past receipts stay the same; only the bed changes.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div>
          <Label htmlFor="transfer-bed">Move to</Label>
          <select
            id="transfer-bed"
            className={selectClass}
            aria-invalid={!!errors.new_bed_id}
            {...form.register('new_bed_id', {
              // The new bed's usual rent is offered straight away; it can still be edited below
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
                const next = e.target.value ? usualRentForBed(e.target.value) : 0
                if (next > 0) form.setValue('monthly_rent', next, { shouldValidate: true })
              },
            })}
          >
            <option value="">Choose a vacant bed</option>
            {groups.map(g => (
              <optgroup key={g.group} label={g.group}>
                {g.beds.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
              </optgroup>
            ))}
          </select>
          {groups.length === 0 && <p className="mt-1 text-xs text-muted-foreground">There are no vacant beds right now.</p>}
          {errors.new_bed_id && <p className="mt-1 text-xs text-destructive" role="alert">{errors.new_bed_id.message}</p>}
        </div>
        <div>
          <Label htmlFor="transfer-rent">Monthly rent after the move (₹)</Label>
          <Input
            id="transfer-rent"
            type="number"
            inputMode="numeric"
            min={1}
            className="mt-1 h-11"
            aria-invalid={!!errors.monthly_rent}
            {...form.register('monthly_rent', { valueAsNumber: true })}
          />
          {errors.monthly_rent && <p className="mt-1 text-xs text-destructive" role="alert">{errors.monthly_rent.message}</p>}
          <p className="mt-1 text-xs text-muted-foreground">
            {rent === resident.monthly_rent
              ? `Her rent stays ${formatCurrency(resident.monthly_rent)}.`
              : `Changes from ${formatCurrency(resident.monthly_rent)}. The new rent applies from her current rent period (${period}); earlier periods keep the old rent.`}
            {usual > 0 && rent !== usual && (
              <>
                {' '}This bed&rsquo;s usual rent is {formatCurrency(usual)}.{' '}
                <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => form.setValue('monthly_rent', usual, { shouldValidate: true })}>
                  Use {formatCurrency(usual)}
                </button>
              </>
            )}
            {newBedId && rent !== resident.monthly_rent && (
              <>
                {' '}
                <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => form.setValue('monthly_rent', resident.monthly_rent, { shouldValidate: true })}>
                  Keep {formatCurrency(resident.monthly_rent)}
                </button>
              </>
            )}
          </p>
        </div>
        <div>
          <Label htmlFor="transfer-note">Reason (optional)</Label>
          <Input id="transfer-note" className="mt-1 h-11" placeholder="e.g. Asked for a single room" {...form.register('note')} />
        </div>
        {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Move resident
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

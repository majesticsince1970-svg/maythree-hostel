import { useEffect, useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useDemoData } from '@/contexts/DemoDataContext'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useToast } from '@/components/ui/toast'
import { CancelEntryDialog } from '@/components/CancelEntryDialog'
import { useAction } from '@/lib/useAction'
import { exportToCsv } from '@/lib/csv'
import { cn, formatCurrency, formatDate, todayIST } from '@/lib/utils'
import type { CapitalEntry, CapitalEntryKind, CapitalParty, CapitalPartyType } from '@/types/database'
import { Download, HandCoins, Landmark, Loader2, Plus, UserPlus, Wallet } from 'lucide-react'

const selectClass = 'mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

const KIND_LABEL: Record<CapitalEntryKind, string> = {
  contribution: 'Capital put in',
  withdrawal: 'Capital taken out',
  loan_received: 'Loan received',
  loan_repaid: 'Loan repaid',
}
const MONEY_IN: Record<CapitalEntryKind, boolean> = { contribution: true, withdrawal: false, loan_received: true, loan_repaid: false }
const KINDS_FOR: Record<CapitalPartyType, CapitalEntryKind[]> = {
  owner: ['contribution', 'withdrawal'],
  lender: ['loan_received', 'loan_repaid'],
}

// ───────────────────────────── Add an owner or lender ─────────────────────────────

const partySchema = z.object({
  name: z.string().trim().min(2, 'Enter the name').max(80, 'Keep the name short'),
  party_type: z.enum(['owner', 'lender']),
  phone: z.string().trim().refine(v => v === '' || /^[6-9]\d{9}$/.test(v), 'Enter a 10-digit mobile number'),
  note: z.string().trim().max(200, 'Keep the note short'),
})
type PartyFormData = z.infer<typeof partySchema>

function PartyDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { saveCapitalParty } = useDemoData()
  const { addToast } = useToast()
  const defaults: PartyFormData = { name: '', party_type: 'owner', phone: '', note: '' }
  const form = useForm<PartyFormData>({ resolver: zodResolver(partySchema), defaultValues: defaults })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting

  useEffect(() => {
    if (open) form.reset(defaults)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const save = async (data: PartyFormData) => {
    try {
      await saveCapitalParty({ name: data.name, partyType: data.party_type, phone: data.phone || null, note: data.note || null })
      addToast({ type: 'success', title: 'Added', description: `${data.name} is on the list. You can now record entries against the name.` })
      onClose()
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not save' })
    }
  }

  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>Add an owner or lender</DialogTitle>
        <DialogDescription>
          Owners and partners put capital into the hostel and take it out. Lenders are banks or people the hostel borrows from.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div>
          <Label htmlFor="party-type">This is</Label>
          <select id="party-type" className={selectClass} {...form.register('party_type')}>
            <option value="owner">An owner / partner</option>
            <option value="lender">A lender (bank or person)</option>
          </select>
        </div>
        <div>
          <Label htmlFor="party-name">Name</Label>
          <Input id="party-name" className="mt-1 h-11" aria-invalid={!!errors.name} {...form.register('name')} />
          {errors.name && <p className="mt-1 text-xs text-destructive" role="alert">{errors.name.message}</p>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="party-phone">Mobile number (optional)</Label>
            <Input id="party-phone" inputMode="numeric" maxLength={10} className="mt-1 h-11" aria-invalid={!!errors.phone} {...form.register('phone')} />
            {errors.phone && <p className="mt-1 text-xs text-destructive" role="alert">{errors.phone.message}</p>}
          </div>
          <div>
            <Label htmlFor="party-note">Note (optional)</Label>
            <Input id="party-note" className="mt-1 h-11" placeholder="e.g. 50% partner" {...form.register('note')} />
          </div>
        </div>
        {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Add to list
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

// ───────────────────────────── Record capital or a loan ─────────────────────────────

const entrySchema = z.object({
  party_id: z.string().min(1, 'Choose who this is for'),
  kind: z.enum(['contribution', 'withdrawal', 'loan_received', 'loan_repaid']),
  entry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the date'),
  amount: z
    .number({ invalid_type_error: 'Enter the amount' })
    .positive('Amount must be more than ₹0')
    .max(100000000, 'Amount looks too large — check for an extra zero'),
  account_id: z.string().min(1, 'Choose the cash or bank account'),
  reference: z.string().trim().max(80, 'Keep the reference short'),
  note: z.string().trim().max(200, 'Keep the note short'),
})
type EntryFormData = z.infer<typeof entrySchema>

function EntryDialog({ open, onClose, party }: { open: boolean; onClose: () => void; party: CapitalParty | null }) {
  const { capitalParties, cashAccounts, recordCapitalEntry, accountByKind } = useDemoData()
  const { addToast } = useToast()
  const today = todayIST()
  const bankId = accountByKind('bank')?.id || ''
  const defaults = (): EntryFormData => ({
    party_id: party?.id || '',
    kind: party ? KINDS_FOR[party.party_type][0] : 'contribution',
    entry_date: today,
    amount: Number.NaN,
    account_id: bankId,
    reference: '',
    note: '',
  })
  const form = useForm<EntryFormData>({ resolver: zodResolver(entrySchema), defaultValues: defaults() })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting
  const partyId = form.watch('party_id')
  const kind = form.watch('kind')
  const accountId = form.watch('account_id')
  const chosen = capitalParties.find(p => p.id === partyId)
  const kinds = chosen ? KINDS_FOR[chosen.party_type] : (['contribution', 'withdrawal', 'loan_received', 'loan_repaid'] as CapitalEntryKind[])
  const account = cashAccounts.find(a => a.id === accountId)

  useEffect(() => {
    if (open) form.reset(defaults())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, party?.id])

  // Keep the kind of entry in step with the person chosen: capital for owners, loans for lenders
  useEffect(() => {
    if (chosen && !KINDS_FOR[chosen.party_type].includes(kind)) form.setValue('kind', KINDS_FOR[chosen.party_type][0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen?.id])

  const save = async (data: EntryFormData) => {
    if (data.entry_date > today) {
      form.setError('entry_date', { message: 'The date cannot be in the future' })
      return
    }
    try {
      const entry = await recordCapitalEntry({
        partyId: data.party_id, kind: data.kind, entryDate: data.entry_date, amount: data.amount,
        accountId: data.account_id, reference: data.reference || null, note: data.note || null,
      })
      addToast({
        type: 'success',
        title: `${KIND_LABEL[data.kind]} recorded`,
        description: `${entry.entry_no}: ${formatCurrency(data.amount)} ${MONEY_IN[data.kind] ? 'added to' : 'paid from'} ${account?.name || 'the account'}. It is in the cash book.`,
      })
      onClose()
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not record the entry' })
    }
  }

  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>Record capital or a loan</DialogTitle>
        <DialogDescription>
          The money moves through the account you choose, so the cash and bank book stays in step. Loan interest is recorded as an expense, not here.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div>
          <Label htmlFor="entry-party">Owner or lender</Label>
          <select id="entry-party" className={selectClass} aria-invalid={!!errors.party_id} {...form.register('party_id')}>
            <option value="">Choose a name</option>
            <optgroup label="Owners / partners">
              {capitalParties.filter(p => p.party_type === 'owner').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </optgroup>
            <optgroup label="Lenders">
              {capitalParties.filter(p => p.party_type === 'lender').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </optgroup>
          </select>
          {errors.party_id && <p className="mt-1 text-xs text-destructive" role="alert">{errors.party_id.message}</p>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="entry-kind">What happened</Label>
            <select id="entry-kind" className={selectClass} {...form.register('kind')}>
              {kinds.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
          </div>
          <div>
            <Label htmlFor="entry-date">Date</Label>
            <Input id="entry-date" type="date" max={today} className="mt-1 h-11" aria-invalid={!!errors.entry_date} {...form.register('entry_date')} />
            {errors.entry_date && <p className="mt-1 text-xs text-destructive" role="alert">{errors.entry_date.message}</p>}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="entry-amount">Amount (₹)</Label>
            <Input id="entry-amount" type="number" inputMode="numeric" min={1} className="mt-1 h-11" aria-invalid={!!errors.amount} {...form.register('amount', { valueAsNumber: true })} />
            {errors.amount && <p className="mt-1 text-xs text-destructive" role="alert">{errors.amount.message}</p>}
          </div>
          <div>
            <Label htmlFor="entry-account">{MONEY_IN[kind] ? 'Received into' : 'Paid from'}</Label>
            <select id="entry-account" className={selectClass} aria-invalid={!!errors.account_id} {...form.register('account_id')}>
              <option value="">Choose an account</option>
              {cashAccounts.map(a => <option key={a.id} value={a.id}>{a.name} — {formatCurrency(a.balance || 0)}</option>)}
            </select>
            {errors.account_id && <p className="mt-1 text-xs text-destructive" role="alert">{errors.account_id.message}</p>}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="entry-reference">Cheque / transfer reference (optional)</Label>
            <Input id="entry-reference" className="mt-1 h-11" {...form.register('reference')} />
          </div>
          <div>
            <Label htmlFor="entry-note">Note (optional)</Label>
            <Input id="entry-note" className="mt-1 h-11" {...form.register('note')} />
          </div>
        </div>
        {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Save entry
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

// ───────────────────────────── Page ─────────────────────────────

export function CapitalPage() {
  const { capitalParties, capitalEntries, cashAccounts, cancelCapitalEntry, advancesHeld } = useDemoData()
  const { addToast } = useToast()
  const { run } = useAction()
  const [showParty, setShowParty] = useState(false)
  const [showEntry, setShowEntry] = useState(false)
  const [entryParty, setEntryParty] = useState<CapitalParty | null>(null)
  const [partyFilter, setPartyFilter] = useState('all')
  const [cancelTarget, setCancelTarget] = useState<CapitalEntry | null>(null)

  const partyById = useMemo(() => new Map(capitalParties.map(p => [p.id, p])), [capitalParties])
  const accountName = (id: string) => cashAccounts.find(a => a.id === id)?.name || '—'
  const live = useMemo(() => capitalEntries.filter(e => !e.cancelled_at), [capitalEntries])
  const sumOf = (kind: CapitalEntryKind, partyId?: string) =>
    live.filter(e => e.kind === kind && (!partyId || e.party_id === partyId)).reduce((sum, e) => sum + e.amount, 0)

  const capitalIn = sumOf('contribution')
  const capitalOut = sumOf('withdrawal')
  const loansIn = sumOf('loan_received')
  const loansRepaid = sumOf('loan_repaid')
  const cashInHand = cashAccounts.reduce((sum, a) => sum + (a.balance || 0), 0)
  const owners = capitalParties.filter(p => p.party_type === 'owner')
  const lenders = capitalParties.filter(p => p.party_type === 'lender')
  const shown = capitalEntries.filter(e => partyFilter === 'all' || e.party_id === partyFilter)

  const openEntry = (party: CapitalParty | null) => { setEntryParty(party); setShowEntry(true) }

  const handleExport = () => {
    const rows = shown.map(e => ({
      'Entry no': e.entry_no,
      Date: e.entry_date,
      Name: partyById.get(e.party_id)?.name || '',
      Type: KIND_LABEL[e.kind],
      'Money in': MONEY_IN[e.kind] ? e.amount : '',
      'Money out': MONEY_IN[e.kind] ? '' : e.amount,
      Account: accountName(e.account_id),
      Reference: e.reference || '',
      Note: e.note || '',
      'Recorded by': e.recorded_by_name || '',
      Status: e.cancelled_at ? `Cancelled: ${e.cancel_reason || ''}` : 'Recorded',
    }))
    if (!exportToCsv(rows, `capital_and_loans_${todayIST()}`)) {
      addToast({ type: 'error', title: 'Nothing to export', description: 'There are no entries yet.' })
    }
  }

  const partyList = (title: string, list: CapitalParty[], type: CapitalPartyType) => (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {list.length === 0 && (
          <p className="py-3 text-sm text-muted-foreground">
            {type === 'owner' ? 'No owners added yet. Add each owner or partner to record the capital they put in.' : 'No lenders added yet. Add a bank or person when the hostel takes a loan.'}
          </p>
        )}
        {list.map(p => {
          const first = type === 'owner' ? sumOf('contribution', p.id) : sumOf('loan_received', p.id)
          const second = type === 'owner' ? sumOf('withdrawal', p.id) : sumOf('loan_repaid', p.id)
          return (
            <div key={p.id} className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="font-medium">{p.name}</p>
                <p className="text-xs text-muted-foreground">
                  {type === 'owner' ? `Put in ${formatCurrency(first)} · taken out ${formatCurrency(second)}` : `Borrowed ${formatCurrency(first)} · repaid ${formatCurrency(second)}`}
                  {p.note ? ` · ${p.note}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <div className="text-right">
                  <p className="text-xs text-muted-foreground">{type === 'owner' ? 'Capital balance' : 'Still owed'}</p>
                  <p className="font-semibold">{formatCurrency(first - second)}</p>
                </div>
                <Button variant="outline" size="sm" onClick={() => openEntry(p)}>
                  <Plus className="h-4 w-4" /> Entry
                </Button>
              </div>
            </div>
          )
        })}
      </CardContent>
    </Card>
  )

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold">Capital &amp; loans</h2>
          <p className="text-sm text-muted-foreground">Money the owners put in or take out, and loans taken and repaid. Every entry also appears in the cash &amp; bank book.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={handleExport}>
            <Download className="h-4 w-4 mr-1.5" /> Export Excel
          </Button>
          <Button variant="outline" size="sm" onClick={() => setShowParty(true)}>
            <UserPlus className="h-4 w-4 mr-1.5" /> Add owner / lender
          </Button>
          <Button size="sm" onClick={() => openEntry(null)} disabled={capitalParties.length === 0}>
            <Plus className="h-4 w-4 mr-1.5" /> Record entry
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card>
          <CardContent className="p-4">
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><HandCoins className="h-3.5 w-3.5" /> Owners&rsquo; capital</p>
            <p className="mt-1 text-xl font-bold">{formatCurrency(capitalIn - capitalOut)}</p>
            <p className="text-xs text-muted-foreground">Put in {formatCurrency(capitalIn)} · taken out {formatCurrency(capitalOut)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Landmark className="h-3.5 w-3.5" /> Loans still owed</p>
            <p className="mt-1 text-xl font-bold">{formatCurrency(loansIn - loansRepaid)}</p>
            <p className="text-xs text-muted-foreground">Borrowed {formatCurrency(loansIn)} · repaid {formatCurrency(loansRepaid)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Wallet className="h-3.5 w-3.5" /> Cash &amp; bank in hand</p>
            <p className="mt-1 text-xl font-bold">{formatCurrency(cashInHand)}</p>
            <p className="text-xs text-muted-foreground">All accounts together, today</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Residents&rsquo; advances held</p>
            <p className="mt-1 text-xl font-bold">{formatCurrency(advancesHeld)}</p>
            <p className="text-xs text-muted-foreground">Refundable when they check out</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {partyList('Owners / partners', owners, 'owner')}
        {partyList('Lenders', lenders, 'lender')}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-col gap-2 text-base sm:flex-row sm:items-center sm:justify-between">
            <span>Entries ({shown.length})</span>
            <select aria-label="Show entries for" value={partyFilter} onChange={e => setPartyFilter(e.target.value)} className="flex h-10 rounded-md border border-input bg-background px-3 py-1 text-sm font-normal">
              <option value="all">Everyone</option>
              {capitalParties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {shown.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No capital or loan entries yet. Add an owner or lender, then record the money they put in.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>No.</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>Entry</TableHead>
                    <TableHead>Account</TableHead>
                    <TableHead className="text-right">Money in</TableHead>
                    <TableHead className="text-right">Money out</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map(e => (
                    <TableRow key={e.id} className={cn(e.cancelled_at && 'text-muted-foreground')}>
                      <TableCell className="whitespace-nowrap">{formatDate(e.entry_date)}</TableCell>
                      <TableCell className="whitespace-nowrap font-medium">{e.entry_no}</TableCell>
                      <TableCell>{partyById.get(e.party_id)?.name || '—'}</TableCell>
                      <TableCell>
                        <span className={cn(e.cancelled_at && 'line-through')}>{KIND_LABEL[e.kind]}</span>
                        {(e.reference || e.note) && <p className="text-xs text-muted-foreground">{[e.reference, e.note].filter(Boolean).join(' · ')}</p>}
                        {e.cancelled_at && (
                          <div className="text-xs">
                            <Badge variant="destructive" className="mr-1 text-[10px]">Cancelled</Badge>
                            {e.cancel_reason}{e.cancelled_by_name ? ` · by ${e.cancelled_by_name}` : ''}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{accountName(e.account_id)}</TableCell>
                      <TableCell className={cn('text-right whitespace-nowrap', e.cancelled_at && 'line-through')}>{MONEY_IN[e.kind] ? formatCurrency(e.amount) : ''}</TableCell>
                      <TableCell className={cn('text-right whitespace-nowrap', e.cancelled_at && 'line-through')}>{MONEY_IN[e.kind] ? '' : formatCurrency(e.amount)}</TableCell>
                      <TableCell className="text-right">
                        {!e.cancelled_at && (
                          <Button variant="ghost" size="sm" className="text-destructive" aria-label={`Cancel entry ${e.entry_no}`} onClick={() => setCancelTarget(e)}>
                            Cancel
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <PartyDialog open={showParty} onClose={() => setShowParty(false)} />
      <EntryDialog open={showEntry} onClose={() => setShowEntry(false)} party={entryParty} />
      <CancelEntryDialog
        open={!!cancelTarget}
        onClose={() => setCancelTarget(null)}
        title={cancelTarget ? `Cancel entry ${cancelTarget.entry_no}?` : 'Cancel entry?'}
        description={cancelTarget ? (
          `${KIND_LABEL[cancelTarget.kind]} of ${formatCurrency(cancelTarget.amount)} for ${partyById.get(cancelTarget.party_id)?.name || 'this name'}. ` +
          `The entry stays on record marked as cancelled, and ${formatCurrency(cancelTarget.amount)} is ${MONEY_IN[cancelTarget.kind] ? 'taken back out of' : 'put back into'} ${accountName(cancelTarget.account_id)}.`
        ) : ''}
        confirmLabel="Cancel entry"
        onConfirm={async (reason) => {
          if (!cancelTarget) return false
          const target = cancelTarget
          const result = await run(() => cancelCapitalEntry(target.id, reason), 'Entry not cancelled')
          if (result.ok) addToast({ type: 'success', title: 'Entry cancelled', description: `${target.entry_no} is cancelled and the cash book is corrected.` })
          return result.ok
        }}
      />
    </div>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Loader2, Lock } from 'lucide-react'
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useToast } from '@/components/ui/toast'
import { useSaveLedgerAccount } from '@/lib/useLedger'
import { ACCOUNT_TYPES, ACCOUNT_TYPE_DIGIT, ACCOUNT_TYPE_HINT, ACCOUNT_TYPE_LABEL, ACCOUNT_TYPE_SINGULAR } from '@/lib/ledger'
import type { LedgerAccountType, TrialBalanceRow } from '@/types/ledger'

const selectClass =
  'mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60'

const NEW_GROUP = '__new__'

const accountSchema = z.object({
  account_type: z.enum(['asset', 'liability', 'equity', 'income', 'expense']),
  subgroup: z.string().trim().min(2, 'Choose a group, or type a new one').max(60, 'Keep the group name under 60 characters'),
  code: z.string().trim().regex(/^[0-9]{4,6}$/, 'The code is 4 to 6 digits'),
  name: z.string().trim().min(2, 'Enter the account name').max(80, 'Keep the name under 80 characters'),
  note: z.string().trim().max(200, 'Keep the note under 200 characters'),
  is_active: z.boolean(),
}).superRefine((data, ctx) => {
  const digit = ACCOUNT_TYPE_DIGIT[data.account_type]
  if (/^[0-9]/.test(data.code) && data.code[0] !== digit) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['code'],
      message: `Codes for ${ACCOUNT_TYPE_SINGULAR[data.account_type].toLowerCase()} accounts start with ${digit}`,
    })
  }
})

type AccountFormData = z.infer<typeof accountSchema>

/** Groups already used for a type, in chart order. */
function groupsOf(rows: TrialBalanceRow[], type: LedgerAccountType): string[] {
  const seen: string[] = []
  rows.filter(r => r.account_type === type).forEach(r => { if (!seen.includes(r.subgroup)) seen.push(r.subgroup) })
  return seen
}

/** The next free code: ten after the last account in the group, or the start of a new block of a hundred. */
function suggestAccountCode(rows: TrialBalanceRow[], type: LedgerAccountType, subgroup: string): string {
  const used = new Set(rows.map(r => r.code))
  const digit = ACCOUNT_TYPE_DIGIT[type]
  const inType = rows.filter(r => r.account_type === type && r.code.length === 4).map(r => Number(r.code))
  const inGroup = rows.filter(r => r.account_type === type && r.subgroup === subgroup && r.code.length === 4).map(r => Number(r.code))
  const fits = (n: number) => String(n).length === 4 && String(n)[0] === digit && !used.has(String(n))
  if (inGroup.length > 0) {
    // Stay inside the group's own block of a hundred where there is room (1610, 1690 → 1620)
    const block = Math.floor(Math.min(...inGroup) / 100) * 100
    const last = Math.max(...inGroup)
    for (let n = last + 10; n < Math.floor(last / 100) * 100 + 100; n += 10) if (fits(n)) return String(n)
    for (let n = block + 10; n < block + 100; n += 10) if (fits(n)) return String(n)
    for (let n = block + 1; n < block + 100; n += 1) if (fits(n)) return String(n)
  }
  // A new group starts a new block of a hundred after the last one in use
  const start = inType.length > 0 ? (Math.floor(Math.max(...inType) / 100) + 1) * 100 + 10 : Number(digit) * 1000 + 110
  for (let n = start; String(n)[0] === digit && String(n).length === 4; n += 100) if (fits(n)) return String(n)
  for (let n = Number(digit) * 1000 + 10; n < (Number(digit) + 1) * 1000; n += 10) if (fits(n)) return String(n)
  for (let n = Number(digit) * 1000 + 1; n < (Number(digit) + 1) * 1000; n += 1) if (fits(n)) return String(n)
  return ''
}

interface AccountFormDialogProps {
  open: boolean
  onClose: () => void
  /** The account being edited, or null to add one. */
  account: TrialBalanceRow | null
  /** Every account in the chart: used for the list of groups and to suggest a free code. */
  rows: TrialBalanceRow[]
  defaultType?: LedgerAccountType
  defaultGroup?: string
}

export function AccountFormDialog({ open, onClose, account, rows, defaultType = 'expense', defaultGroup }: AccountFormDialogProps) {
  const { addToast } = useToast()
  const saveAccount = useSaveLedgerAccount()
  const [typedGroup, setTypedGroup] = useState(false)
  const fixed = !!account?.is_system

  const defaults = (): AccountFormData => {
    if (account) {
      return {
        account_type: account.account_type, subgroup: account.subgroup, code: account.code, name: account.name,
        note: account.note || '', is_active: account.is_active,
      }
    }
    const group = defaultGroup || groupsOf(rows, defaultType)[0] || ''
    return { account_type: defaultType, subgroup: group, code: suggestAccountCode(rows, defaultType, group), name: '', note: '', is_active: true }
  }
  const form = useForm<AccountFormData>({ resolver: zodResolver(accountSchema), defaultValues: defaults() })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting
  const type = form.watch('account_type')
  const subgroup = form.watch('subgroup')
  const groups = useMemo(() => groupsOf(rows, type), [rows, type])

  useEffect(() => {
    if (open) {
      form.reset(defaults())
      setTypedGroup(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, account?.account_id])

  // While adding, keep offering a free code that fits the type and group until the user types their own
  const suggestCode = (nextType: LedgerAccountType, nextGroup: string) => {
    if (account || form.formState.dirtyFields.code) return
    form.setValue('code', suggestAccountCode(rows, nextType, nextGroup), { shouldValidate: form.formState.isSubmitted })
  }

  const changeType = (next: LedgerAccountType) => {
    const first = groupsOf(rows, next)[0] || ''
    form.setValue('account_type', next, { shouldDirty: true })
    form.setValue('subgroup', first, { shouldDirty: true, shouldValidate: form.formState.isSubmitted })
    setTypedGroup(first === '')
    suggestCode(next, first)
  }

  const changeGroup = (next: string) => {
    if (next === NEW_GROUP) {
      setTypedGroup(true)
      form.setValue('subgroup', '', { shouldDirty: true })
      suggestCode(type, '')
      return
    }
    setTypedGroup(false)
    form.setValue('subgroup', next, { shouldDirty: true, shouldValidate: form.formState.isSubmitted })
    suggestCode(type, next)
  }

  const save = async (data: AccountFormData) => {
    try {
      const saved = await saveAccount.mutateAsync({
        id: account?.account_id ?? null, code: data.code, name: data.name, accountType: data.account_type,
        subgroup: data.subgroup, note: data.note || null, isActive: data.is_active,
      })
      addToast({
        type: 'success',
        title: account ? 'Account updated' : 'Account added',
        description: `${saved.code} · ${saved.name} is in ${saved.subgroup}.`,
      })
      onClose()
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not save the account' })
    }
  }

  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>{account ? `Edit ${account.code} · ${account.name}` : 'Add an account'}</DialogTitle>
        <DialogDescription>
          {account
            ? 'Entries already posted to this account stay as they are.'
            : 'A new account can be used in journal vouchers and opening balances straight away.'}
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        {fixed && (
          <p className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              The app posts to this account by itself, so its code, name and type are fixed.
              {account?.is_cash ? ' Only the note can be changed here.' : ' You can move it to another group or change the note.'}
            </span>
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="account-type">Type</Label>
            <select
              id="account-type" className={selectClass} disabled={fixed} value={type}
              onChange={(e) => changeType(e.target.value as LedgerAccountType)}
            >
              {ACCOUNT_TYPES.map(t => <option key={t} value={t}>{ACCOUNT_TYPE_LABEL[t]}</option>)}
            </select>
          </div>
          <div>
            <Label htmlFor="account-group">Group</Label>
            <select
              id="account-group" className={selectClass} disabled={!!account?.is_cash} aria-invalid={!!errors.subgroup && !typedGroup}
              value={typedGroup ? NEW_GROUP : subgroup}
              onChange={(e) => changeGroup(e.target.value)}
            >
              {!typedGroup && subgroup === '' && <option value="">Choose a group</option>}
              {groups.map(g => <option key={g} value={g}>{g}</option>)}
              <option value={NEW_GROUP}>+ New group…</option>
            </select>
          </div>
        </div>
        <p className="-mt-2 text-xs text-muted-foreground">{ACCOUNT_TYPE_HINT[type]}.</p>
        {typedGroup && (
          <div>
            <Label htmlFor="account-new-group">Name of the new group</Label>
            <Input id="account-new-group" className="mt-1 h-11" placeholder="e.g. Prepaid Expenses" aria-invalid={!!errors.subgroup} {...form.register('subgroup')} />
          </div>
        )}
        {errors.subgroup && <p className="-mt-2 text-xs text-destructive" role="alert">{errors.subgroup.message}</p>}
        <div className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)]">
          <div>
            <Label htmlFor="account-code">Code</Label>
            <Input
              id="account-code" inputMode="numeric" maxLength={6} className="mt-1 h-11 font-mono" disabled={fixed}
              aria-invalid={!!errors.code} {...form.register('code')}
            />
          </div>
          <div>
            <Label htmlFor="account-name">Account name</Label>
            <Input
              id="account-name" className="mt-1 h-11" disabled={fixed} placeholder="e.g. Security deposit with KSEB"
              aria-invalid={!!errors.name} {...form.register('name')}
            />
          </div>
        </div>
        {errors.code && <p className="-mt-2 text-xs text-destructive" role="alert">{errors.code.message}</p>}
        {errors.name && <p className="-mt-2 text-xs text-destructive" role="alert">{errors.name.message}</p>}
        <div>
          <Label htmlFor="account-note">Note (optional)</Label>
          <Input id="account-note" className="mt-1 h-11" placeholder="What this account is used for" aria-invalid={!!errors.note} {...form.register('note')} />
          {errors.note && <p className="mt-1 text-xs text-destructive" role="alert">{errors.note.message}</p>}
        </div>
        {account && !fixed && (
          <label className="flex items-start gap-3 rounded-lg border p-3 text-sm">
            <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 rounded border-input" {...form.register('is_active')} />
            <span>
              <span className="font-medium">Account is in use</span>
              <span className="block text-xs text-muted-foreground">
                Untick to close it. A closed account keeps its history but cannot be used in new vouchers. Its balance must be zero first.
              </span>
            </span>
          </label>
        )}
        {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            {account ? 'Save changes' : 'Add account'}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

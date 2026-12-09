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
import { exportToCsv } from '@/lib/csv'
import { cn, currentMonthIST, formatCurrency, formatDate, formatMonth } from '@/lib/utils'
import type { Product, Vendor } from '@/types/database'
import { AlertTriangle, Download, FileText, Loader2, Pencil, Settings2, ShoppingBag } from 'lucide-react'

const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/
const MAX_RATE = 40
const r2 = (n: number) => Math.round(n * 100) / 100
const upper = (v: unknown) => String(v ?? '').trim().toUpperCase()
const rateLabel = (rate: number) => `${Number.isInteger(rate) ? rate : rate.toFixed(2)}%`

function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}

/** One line of money earned: a rent receipt or one item on a store bill. Amounts include GST. */
interface OutwardLine {
  date: string
  docNo: string
  kind: 'Rent' | 'Store sale'
  party: string
  code: string
  description: string
  qty: number
  rate: number
  total: number
  gst: number
  taxable: number
}

/** A supplier's bill: an expense or a store stock purchase. */
interface InwardBill {
  type: 'expense' | 'purchase'
  id: string
  date: string
  supplier: string
  billNo: string
  description: string
  total: number
  gst: number
  rate: number | null
  isIgst: boolean
  itc: boolean
  gstin: string
}

type View = 'return' | 'bills' | 'setup'

// ───────────────────────────── GST on a supplier's bill ─────────────────────────────

const billSchema = z.object({
  gst_amount: z.number({ invalid_type_error: 'Enter the GST amount (0 if the bill has none)' }).min(0, 'GST cannot be negative'),
  gst_rate: z.string().trim().refine(v => v === '' || (Number(v) >= 0 && Number(v) <= MAX_RATE), `Rate must be between 0 and ${MAX_RATE}`),
  is_igst: z.boolean(),
  itc_eligible: z.boolean(),
  supplier_gstin: z.string().refine(v => v === '' || GSTIN_PATTERN.test(v), 'The GSTIN has 15 characters, e.g. 32ABCDE1234F1Z5'),
})
type BillFormData = z.infer<typeof billSchema>

function BillGstDialog({ bill, onClose }: { bill: InwardBill | null; onClose: () => void }) {
  const { setBillGst } = useDemoData()
  const { addToast } = useToast()
  const form = useForm<BillFormData>({
    resolver: zodResolver(billSchema),
    defaultValues: { gst_amount: 0, gst_rate: '', is_igst: false, itc_eligible: false, supplier_gstin: '' },
  })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting
  const rate = form.watch('gst_rate')

  useEffect(() => {
    if (bill) {
      form.reset({
        gst_amount: bill.gst,
        gst_rate: bill.rate === null ? '' : String(bill.rate),
        is_igst: bill.isIgst,
        itc_eligible: bill.itc,
        supplier_gstin: bill.gstin,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bill?.id])

  const fromRate = () => {
    if (!bill || rate === '' || !(Number(rate) > 0)) return
    form.setValue('gst_amount', r2(bill.total - (bill.total * 100) / (100 + Number(rate))), { shouldValidate: true })
  }

  const save = async (data: BillFormData) => {
    if (!bill) return
    if (data.gst_amount >= bill.total) {
      form.setError('gst_amount', { message: `GST must be less than the bill total of ${formatCurrency(bill.total)}` })
      return
    }
    if (data.itc_eligible && (!data.supplier_gstin || data.gst_amount <= 0)) {
      form.setError('itc_eligible', { message: "Input credit needs the supplier's GSTIN and the GST amount from the bill" })
      return
    }
    try {
      await setBillGst({
        billType: bill.type, billId: bill.id, gstAmount: data.gst_amount,
        gstRate: data.gst_rate === '' ? null : Number(data.gst_rate),
        isIgst: data.is_igst, itcEligible: data.itc_eligible, supplierGstin: data.supplier_gstin || null,
      })
      addToast({ type: 'success', title: 'GST details saved', description: `${bill.supplier}: GST ${formatCurrency(data.gst_amount)}${data.itc_eligible ? ', counted as input credit' : ''}.` })
      onClose()
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not save the GST details' })
    }
  }

  return (
    <Dialog open={!!bill} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>GST on this bill</DialogTitle>
        <DialogDescription>
          {bill ? `${bill.supplier} · ${formatDate(bill.date)} · bill total ${formatCurrency(bill.total)}. Copy the GST from the supplier's bill. The amount paid does not change.` : ''}
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="bill-gst-rate">GST rate % (optional)</Label>
            <Input id="bill-gst-rate" type="number" inputMode="decimal" min={0} max={MAX_RATE} step="0.01" className="mt-1 h-11" placeholder="e.g. 5 or 18" {...form.register('gst_rate')} />
            {errors.gst_rate && <p className="mt-1 text-xs text-destructive" role="alert">{errors.gst_rate.message}</p>}
          </div>
          <div>
            <Label htmlFor="bill-gst-amount">GST amount on the bill (₹)</Label>
            <Input id="bill-gst-amount" type="number" inputMode="decimal" min={0} step="0.01" className="mt-1 h-11" aria-invalid={!!errors.gst_amount} {...form.register('gst_amount', { valueAsNumber: true })} />
            {errors.gst_amount && <p className="mt-1 text-xs text-destructive" role="alert">{errors.gst_amount.message}</p>}
            {rate !== '' && Number(rate) > 0 && (
              <button type="button" className="mt-1 text-xs font-medium text-primary underline-offset-2 hover:underline" onClick={fromRate}>
                Work it out from the rate
              </button>
            )}
          </div>
        </div>
        <div>
          <Label htmlFor="bill-gstin">Supplier&rsquo;s GSTIN</Label>
          <Input id="bill-gstin" maxLength={15} className="mt-1 h-11 uppercase" placeholder="15 characters" aria-invalid={!!errors.supplier_gstin} {...form.register('supplier_gstin', { setValueAs: upper })} />
          {errors.supplier_gstin && <p className="mt-1 text-xs text-destructive" role="alert">{errors.supplier_gstin.message}</p>}
        </div>
        <label className="flex items-start gap-3 rounded-lg border p-3 text-sm">
          <input type="checkbox" className="mt-0.5 h-5 w-5 rounded border-input" {...form.register('is_igst')} />
          <span>
            <span className="font-medium">Supplier is in another state (IGST)</span>
            <span className="block text-xs text-muted-foreground">Leave unticked for a local supplier — the GST is split equally into CGST and SGST.</span>
          </span>
        </label>
        <label className="flex items-start gap-3 rounded-lg border p-3 text-sm">
          <input id="bill-itc" type="checkbox" className="mt-0.5 h-5 w-5 rounded border-input" {...form.register('itc_eligible')} />
          <span>
            <span className="font-medium">Claim this GST as input credit</span>
            <span className="block text-xs text-muted-foreground">Tick only when the bill is in the hostel&rsquo;s name with its GSTIN, and your tax adviser agrees credit is allowed on it.</span>
          </span>
        </label>
        {errors.itc_eligible && <p className="text-xs text-destructive" role="alert">{errors.itc_eligible.message}</p>}
        {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Save GST details
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

// ───────────────────────────── Setup dialogs ─────────────────────────────

const itemSchema = z.object({
  hsn_code: z.string().trim().refine(v => v === '' || /^\d{4,8}$/.test(v), 'The HSN code is 4 to 8 digits'),
  gst_rate: z.number({ invalid_type_error: 'Enter the rate (0 if none)' }).min(0, 'Rate cannot be negative').max(MAX_RATE, `Rate cannot be more than ${MAX_RATE}`),
})
type ItemFormData = z.infer<typeof itemSchema>

function ItemGstDialog({ product, onClose }: { product: Product | null; onClose: () => void }) {
  const { setProductGst } = useDemoData()
  const { addToast } = useToast()
  const form = useForm<ItemFormData>({ resolver: zodResolver(itemSchema), defaultValues: { hsn_code: '', gst_rate: 0 } })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting

  useEffect(() => {
    if (product) form.reset({ hsn_code: product.hsn_code || '', gst_rate: Number(product.gst_rate) || 0 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product?.id])

  const save = async (data: ItemFormData) => {
    if (!product) return
    try {
      await setProductGst(product.id, data.hsn_code || null, data.gst_rate)
      addToast({ type: 'success', title: 'Saved', description: `${product.name}: GST ${rateLabel(data.gst_rate)} on bills from now on.` })
      onClose()
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not save' })
    }
  }

  return (
    <Dialog open={!!product} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>GST for {product?.name}</DialogTitle>
        <DialogDescription>The selling price stays the same and is treated as including GST. Bills already made are not changed.</DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="item-hsn">HSN code</Label>
            <Input id="item-hsn" inputMode="numeric" maxLength={8} className="mt-1 h-11" aria-invalid={!!errors.hsn_code} {...form.register('hsn_code')} />
            {errors.hsn_code && <p className="mt-1 text-xs text-destructive" role="alert">{errors.hsn_code.message}</p>}
          </div>
          <div>
            <Label htmlFor="item-rate">GST rate %</Label>
            <Input id="item-rate" type="number" inputMode="decimal" min={0} max={MAX_RATE} step="0.01" className="mt-1 h-11" aria-invalid={!!errors.gst_rate} {...form.register('gst_rate', { valueAsNumber: true })} />
            {errors.gst_rate && <p className="mt-1 text-xs text-destructive" role="alert">{errors.gst_rate.message}</p>}
          </div>
        </div>
        {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving && <Loader2 className="animate-spin" />}Save</Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

const vendorSchema = z.object({
  gstin: z.string().refine(v => v === '' || GSTIN_PATTERN.test(v), 'The GSTIN has 15 characters, e.g. 32ABCDE1234F1Z5'),
})
type VendorFormData = z.infer<typeof vendorSchema>

function VendorGstinDialog({ vendor, onClose }: { vendor: Vendor | null; onClose: () => void }) {
  const { setVendorGstin } = useDemoData()
  const { addToast } = useToast()
  const form = useForm<VendorFormData>({ resolver: zodResolver(vendorSchema), defaultValues: { gstin: '' } })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting

  useEffect(() => {
    if (vendor) form.reset({ gstin: vendor.gstin || '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vendor?.id])

  const save = async (data: VendorFormData) => {
    if (!vendor) return
    try {
      await setVendorGstin(vendor.id, data.gstin || null)
      addToast({ type: 'success', title: 'Saved', description: data.gstin ? `${vendor.name}: GSTIN ${data.gstin}.` : `${vendor.name}: GSTIN removed.` })
      onClose()
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not save' })
    }
  }

  return (
    <Dialog open={!!vendor} onClose={() => { if (!saving) onClose() }}>
      <DialogHeader>
        <DialogTitle>GSTIN of {vendor?.name}</DialogTitle>
        <DialogDescription>It is filled in automatically when you enter GST on this supplier&rsquo;s bills. Leave empty if the supplier is not registered.</DialogDescription>
      </DialogHeader>
      <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
        <div>
          <Label htmlFor="vendor-gstin">GSTIN</Label>
          <Input id="vendor-gstin" maxLength={15} className="mt-1 h-11 uppercase" aria-invalid={!!errors.gstin} {...form.register('gstin', { setValueAs: upper })} />
          {errors.gstin && <p className="mt-1 text-xs text-destructive" role="alert">{errors.gstin.message}</p>}
        </div>
        {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving && <Loader2 className="animate-spin" />}Save</Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

// ───────────────────────────── Hostel's own GST registration ─────────────────────────────

const settingsSchema = z.object({
  registered: z.boolean(),
  gstin: z.string(),
  legal_name: z.string().trim().max(120, 'Keep the name short'),
  rent_gst_rate: z.number({ invalid_type_error: 'Enter the rate (0 if rent is exempt)' }).min(0, 'Rate cannot be negative').max(MAX_RATE, `Rate cannot be more than ${MAX_RATE}`),
  rent_sac: z.string().trim().regex(/^\d{4,8}$/, 'The SAC code is 4 to 8 digits'),
}).superRefine((data, ctx) => {
  if (data.registered && !GSTIN_PATTERN.test(data.gstin)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['gstin'], message: "Enter the hostel's 15-character GSTIN exactly as on the registration certificate" })
  } else if (data.gstin !== '' && !GSTIN_PATTERN.test(data.gstin)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['gstin'], message: 'The GSTIN has 15 characters, e.g. 32ABCDE1234F1Z5' })
  }
})
type SettingsFormData = z.infer<typeof settingsSchema>

function GstSettingsCard() {
  const { gstSettings, saveGstSettings } = useDemoData()
  const { addToast } = useToast()
  const values = (): SettingsFormData => ({
    registered: gstSettings.registered,
    gstin: gstSettings.gstin || '',
    legal_name: gstSettings.legal_name || '',
    rent_gst_rate: gstSettings.rent_gst_rate,
    rent_sac: gstSettings.rent_sac,
  })
  const form = useForm<SettingsFormData>({ resolver: zodResolver(settingsSchema), defaultValues: values() })
  const errors = form.formState.errors
  const saving = form.formState.isSubmitting
  const registered = form.watch('registered')

  useEffect(() => {
    form.reset(values())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gstSettings.registered, gstSettings.gstin, gstSettings.legal_name, gstSettings.rent_gst_rate, gstSettings.rent_sac])

  const save = async (data: SettingsFormData) => {
    try {
      await saveGstSettings({
        registered: data.registered, gstin: data.gstin || null, legal_name: data.legal_name || null,
        rent_gst_rate: data.rent_gst_rate, rent_sac: data.rent_sac,
      })
      addToast({
        type: 'success',
        title: 'GST details saved',
        description: data.registered
          ? `Rent receipts from now on record GST at ${rateLabel(data.rent_gst_rate)}. Earlier receipts are not changed.`
          : 'GST is switched off. Receipts are recorded without GST.',
      })
    } catch (err) {
      form.setError('root', { message: err instanceof Error ? err.message : 'Could not save the GST details' })
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Hostel&rsquo;s GST registration</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={form.handleSubmit(save)} className="space-y-4" noValidate>
          <label className="flex items-start gap-3 rounded-lg border p-3 text-sm">
            <input id="gst-registered" type="checkbox" className="mt-0.5 h-5 w-5 rounded border-input" {...form.register('registered')} />
            <span>
              <span className="font-medium">The hostel is registered for GST</span>
              <span className="block text-xs text-muted-foreground">
                When ticked, every new rent receipt and store bill records the GST inside the amount collected. Residents pay the same amount as before.
              </span>
            </span>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="gst-gstin">GSTIN</Label>
              <Input id="gst-gstin" maxLength={15} className="mt-1 h-11 uppercase" placeholder="15 characters" aria-invalid={!!errors.gstin} {...form.register('gstin', { setValueAs: upper })} />
              {errors.gstin && <p className="mt-1 text-xs text-destructive" role="alert">{errors.gstin.message}</p>}
            </div>
            <div>
              <Label htmlFor="gst-legal-name">Legal name on the registration</Label>
              <Input id="gst-legal-name" className="mt-1 h-11" {...form.register('legal_name')} />
              {errors.legal_name && <p className="mt-1 text-xs text-destructive" role="alert">{errors.legal_name.message}</p>}
            </div>
            <div>
              <Label htmlFor="gst-rent-rate">GST rate on rent %</Label>
              <Input id="gst-rent-rate" type="number" inputMode="decimal" min={0} max={MAX_RATE} step="0.01" className="mt-1 h-11" aria-invalid={!!errors.rent_gst_rate} {...form.register('rent_gst_rate', { valueAsNumber: true })} />
              {errors.rent_gst_rate && <p className="mt-1 text-xs text-destructive" role="alert">{errors.rent_gst_rate.message}</p>}
              <p className="mt-1 text-xs text-muted-foreground">Enter 0 if your tax adviser confirms the hostel&rsquo;s rent is exempt. Rent then shows under exempt supplies.</p>
            </div>
            <div>
              <Label htmlFor="gst-rent-sac">SAC code for rent</Label>
              <Input id="gst-rent-sac" inputMode="numeric" maxLength={8} className="mt-1 h-11" aria-invalid={!!errors.rent_sac} {...form.register('rent_sac')} />
              {errors.rent_sac && <p className="mt-1 text-xs text-destructive" role="alert">{errors.rent_sac.message}</p>}
              <p className="mt-1 text-xs text-muted-foreground">9963 is accommodation services.</p>
            </div>
          </div>
          {!registered && gstSettings.registered && (
            <p className="rounded-md bg-amber-50 p-3 text-xs text-amber-900">Saving with the box unticked stops GST being recorded on new receipts.</p>
          )}
          {errors.root && <p className="text-sm text-destructive" role="alert">{errors.root.message}</p>}
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Save GST details
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}

// ───────────────────────────── Page ─────────────────────────────

export function GstPage() {
  const {
    gstSettings, payments, deletedPayments, sales, cancelledSales, expenses, stockPurchases,
    residents, vacatedResidents, products, vendors,
  } = useDemoData()
  const { addToast } = useToast()
  const thisMonth = currentMonthIST()
  const [from, setFrom] = useState(thisMonth)
  const [to, setTo] = useState(thisMonth)
  const [view, setView] = useState<View>('return')
  const [billTarget, setBillTarget] = useState<InwardBill | null>(null)
  const [itemTarget, setItemTarget] = useState<Product | null>(null)
  const [vendorTarget, setVendorTarget] = useState<Vendor | null>(null)

  const periodOk = /^\d{4}-\d{2}$/.test(from) && /^\d{4}-\d{2}$/.test(to) && from <= to
  const inPeriod = (date: string) => periodOk && date.slice(0, 7) >= from && date.slice(0, 7) <= to
  const periodLabel = !periodOk ? 'Choose the period' : from === to ? formatMonth(from) : `${formatMonth(from)} to ${formatMonth(to)}`
  const fileStamp = from === to ? from : `${from}_to_${to}`

  const nameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const v of vacatedResidents) map.set(v.resident_id, v.resident_name)
    for (const r of residents) if (r.application?.full_name) map.set(r.id, r.application.full_name)
    return map
  }, [residents, vacatedResidents])

  // Money earned in the period: rent on the date it was received, store bills on the date of sale
  const outward = useMemo<OutwardLine[]>(() => {
    const lines: OutwardLine[] = []
    for (const p of payments) {
      if (!inPeriod(p.paid_on)) continue
      const gst = Number(p.gst_amount) || 0
      lines.push({
        date: p.paid_on, docNo: p.receipt_no, kind: 'Rent', party: nameById.get(p.resident_id) || 'Resident',
        code: p.sac_code || gstSettings.rent_sac, description: 'Hostel accommodation', qty: 1,
        rate: Number(p.gst_rate) || 0, total: p.amount, gst, taxable: r2(p.amount - gst),
      })
    }
    for (const s of sales) {
      if (!inPeriod(s.sale_date)) continue
      for (const item of s.items || []) {
        const total = r2(item.qty * item.unit_price)
        const gst = Number(item.gst_amount) || 0
        lines.push({
          date: s.sale_date, docNo: `S-${s.id.slice(0, 8).toUpperCase()}`, kind: 'Store sale',
          party: s.resident_id ? nameById.get(s.resident_id) || 'Resident' : 'Counter sale',
          code: item.hsn_code || '', description: item.product?.name || 'Store item', qty: item.qty,
          rate: Number(item.gst_rate) || 0, total, gst, taxable: r2(total - gst),
        })
      }
    }
    return lines.sort((a, b) => a.date.localeCompare(b.date) || a.docNo.localeCompare(b.docNo))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payments, sales, nameById, gstSettings.rent_sac, from, to])

  // Supplier bills in the period: expenses and store stock purchases
  const inward = useMemo<InwardBill[]>(() => {
    const bills: InwardBill[] = []
    for (const e of expenses) {
      if (e.cancelled_at || e.status === 'rejected' || !inPeriod(e.expense_date)) continue
      bills.push({
        type: 'expense', id: e.id, date: e.expense_date, supplier: e.vendor?.name || e.category?.name || 'Expense',
        billNo: e.bill_no || '', description: e.description, total: e.amount, gst: Number(e.gst_amount) || 0,
        rate: e.gst_rate ?? null, isIgst: e.is_igst === true, itc: e.itc_eligible === true,
        gstin: e.supplier_gstin || e.vendor?.gstin || '',
      })
    }
    for (const p of stockPurchases) {
      if (!inPeriod(p.purchase_date)) continue
      const total = r2((p.items || []).reduce((sum, i) => sum + i.qty * i.unit_cost, 0))
      bills.push({
        type: 'purchase', id: p.id, date: p.purchase_date, supplier: p.vendor?.name || 'Store supplier',
        billNo: p.invoice_no || '', description: `Store stock (${(p.items || []).length} item${(p.items || []).length === 1 ? '' : 's'})`,
        total, gst: Number(p.gst_amount) || 0, rate: p.gst_rate ?? null, isIgst: p.is_igst === true, itc: p.itc_eligible === true,
        gstin: p.supplier_gstin || p.vendor?.gstin || '',
      })
    }
    return bills.sort((a, b) => a.date.localeCompare(b.date))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenses, stockPurchases, from, to])

  const figures = useMemo(() => {
    const taxed = outward.filter(l => l.gst > 0)
    const untaxed = outward.filter(l => l.gst <= 0)
    const taxableValue = r2(taxed.reduce((s, l) => s + l.taxable, 0))
    const outputGst = r2(taxed.reduce((s, l) => s + l.gst, 0))
    const exemptValue = r2(untaxed.reduce((s, l) => s + l.total, 0))
    const credit = inward.filter(b => b.itc && b.gst > 0)
    const itcIgst = r2(credit.filter(b => b.isIgst).reduce((s, b) => s + b.gst, 0))
    const itcLocal = r2(credit.filter(b => !b.isIgst).reduce((s, b) => s + b.gst, 0))
    const itcTotal = r2(itcIgst + itcLocal)
    const gstOnBills = r2(inward.reduce((s, b) => s + b.gst, 0))

    const byRate = new Map<number, { taxable: number; gst: number }>()
    for (const l of taxed) {
      const row = byRate.get(l.rate) || { taxable: 0, gst: 0 }
      row.taxable += l.taxable
      row.gst += l.gst
      byRate.set(l.rate, row)
    }
    const byCode = new Map<string, { code: string; description: string; rate: number; qty: number; total: number; taxable: number; gst: number }>()
    for (const l of outward) {
      const description = l.kind === 'Rent' ? l.description : l.code ? 'Store goods' : `${l.description} (no HSN code)`
      const key = `${l.code}|${l.rate}|${l.code ? '' : description}`
      const row = byCode.get(key) || { code: l.code, description, rate: l.rate, qty: 0, total: 0, taxable: 0, gst: 0 }
      row.qty += l.qty
      row.total += l.total
      row.taxable += l.taxable
      row.gst += l.gst
      byCode.set(key, row)
    }
    return {
      taxableValue, outputGst, exemptValue, itcIgst, itcLocal, itcTotal, gstOnBills,
      net: r2(outputGst - itcTotal),
      byRate: [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([rate, v]) => ({ rate, taxable: r2(v.taxable), gst: r2(v.gst) })),
      byCode: [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code) || a.rate - b.rate),
    }
  }, [outward, inward])

  const documents = useMemo(() => {
    const receipts = payments.filter(p => inPeriod(p.paid_on)).map(p => p.receipt_no).sort()
    const cancelledReceipts = deletedPayments.filter(p => inPeriod(p.paid_on))
    // Receipts of this period that were cancelled only after it ended: a filed return may need adjusting
    const cancelledLater = cancelledReceipts.filter(p => (p.voided_at || '').slice(0, 7) > to)
    return {
      receiptCount: receipts.length,
      firstReceipt: receipts[0] || '',
      lastReceipt: receipts[receipts.length - 1] || '',
      cancelledReceipts: cancelledReceipts.length,
      cancelledLaterCount: cancelledLater.length,
      cancelledLaterAmount: cancelledLater.reduce((s, p) => s + p.amount, 0),
      storeBills: sales.filter(s => inPeriod(s.sale_date)).length,
      cancelledStoreBills: cancelledSales.filter(s => inPeriod(s.sale_date)).length,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payments, deletedPayments, sales, cancelledSales, from, to])

  const billsMissingGst = inward.filter(b => b.gst <= 0 && b.gstin).length
  const itemsWithoutHsn = products.filter(p => p.is_active && !p.hsn_code).length

  const nothing = () => addToast({ type: 'error', title: 'Nothing to export', description: `There are no entries for ${periodLabel}.` })

  const exportSales = () => {
    const rows = outward.map(l => ({
      Date: l.date, 'Document no': l.docNo, Type: l.kind, Customer: l.party, 'HSN / SAC': l.code, Description: l.description,
      Quantity: l.qty, 'GST rate %': l.rate, 'Taxable value': l.taxable, CGST: r2(l.gst / 2), SGST: r2(l.gst - r2(l.gst / 2)), IGST: 0, 'Total collected': l.total,
    }))
    if (!exportToCsv(rows, `gst_sales_register_${fileStamp}`)) nothing()
  }
  const exportPurchases = () => {
    const rows = inward.map(b => ({
      Date: b.date, Type: b.type === 'expense' ? 'Expense' : 'Store purchase', Supplier: b.supplier, 'Supplier GSTIN': b.gstin, 'Bill no': b.billNo,
      Description: b.description, 'GST rate %': b.rate ?? '', 'Taxable value': r2(b.total - b.gst),
      CGST: b.isIgst ? 0 : r2(b.gst / 2), SGST: b.isIgst ? 0 : r2(b.gst - r2(b.gst / 2)), IGST: b.isIgst ? b.gst : 0,
      'Bill total': b.total, 'Input credit claimed': b.itc ? 'Yes' : 'No',
    }))
    if (!exportToCsv(rows, `gst_purchase_register_${fileStamp}`)) nothing()
  }
  const exportSummary = () => {
    const half = r2(figures.outputGst / 2)
    const rows: Record<string, unknown>[] = [
      { Section: 'Period', Item: periodLabel, 'Taxable value': '', IGST: '', CGST: '', SGST: '' },
      { Section: 'GSTIN', Item: gstSettings.gstin || 'Not registered', 'Taxable value': '', IGST: '', CGST: '', SGST: '' },
      { Section: 'GSTR-3B 3.1(a)', Item: 'Outward taxable supplies', 'Taxable value': figures.taxableValue, IGST: 0, CGST: half, SGST: r2(figures.outputGst - half) },
      { Section: 'GSTR-3B 3.1(c)', Item: 'Nil rated / exempt / not taxed', 'Taxable value': figures.exemptValue, IGST: '', CGST: '', SGST: '' },
      { Section: 'GSTR-3B 4(A)(5)', Item: 'Input credit claimed', 'Taxable value': '', IGST: figures.itcIgst, CGST: r2(figures.itcLocal / 2), SGST: r2(figures.itcLocal - r2(figures.itcLocal / 2)) },
      { Section: 'Net', Item: figures.net >= 0 ? 'GST payable for the period' : 'Credit carried forward', 'Taxable value': Math.abs(figures.net), IGST: '', CGST: '', SGST: '' },
      ...figures.byRate.map(r => ({ Section: 'GSTR-1 B2C by rate', Item: rateLabel(r.rate), 'Taxable value': r.taxable, IGST: 0, CGST: r2(r.gst / 2), SGST: r2(r.gst - r2(r.gst / 2)) })),
      ...figures.byCode.map(r => ({ Section: 'GSTR-1 HSN / SAC summary', Item: `${r.code || 'No code'} — ${r.description} @ ${rateLabel(r.rate)} (qty ${r.qty})`, 'Taxable value': r2(r.taxable), IGST: 0, CGST: r2(r.gst / 2), SGST: r2(r.gst - r2(r.gst / 2)) })),
      { Section: 'GSTR-1 documents', Item: `Rent receipts ${documents.firstReceipt} to ${documents.lastReceipt}: ${documents.receiptCount} issued, ${documents.cancelledReceipts} cancelled`, 'Taxable value': '', IGST: '', CGST: '', SGST: '' },
      { Section: 'GSTR-1 documents', Item: `Store bills: ${documents.storeBills} issued, ${documents.cancelledStoreBills} cancelled`, 'Taxable value': '', IGST: '', CGST: '', SGST: '' },
    ]
    exportToCsv(rows, `gst_return_summary_${fileStamp}`)
  }

  const split = (gst: number) => formatCurrency(r2(gst / 2))
  const views: { value: View; label: string; icon: typeof FileText }[] = [
    { value: 'return', label: 'Return figures', icon: FileText },
    { value: 'bills', label: `Purchase bills (${inward.length})`, icon: ShoppingBag },
    { value: 'setup', label: 'GST setup', icon: Settings2 },
  ]

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 className="text-lg font-semibold">GST</h2>
          <p className="text-sm text-muted-foreground">Figures for GSTR-1 and GSTR-3B, worked out from the rent receipts, store bills, expenses and purchases already entered.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <Label htmlFor="gst-from" className="text-xs">From</Label>
            <Input id="gst-from" type="month" value={from} max={thisMonth} onChange={e => setFrom(e.target.value)} className="mt-1 h-10 w-40" />
          </div>
          <div>
            <Label htmlFor="gst-to" className="text-xs">To</Label>
            <Input id="gst-to" type="month" value={to} max={thisMonth} onChange={e => setTo(e.target.value)} className="mt-1 h-10 w-40" />
          </div>
          <Button variant="outline" size="sm" className="h-10" onClick={() => { const last = previousMonth(thisMonth); setFrom(last); setTo(last) }}>Last month</Button>
          <Button variant="outline" size="sm" className="h-10" onClick={() => { setFrom(thisMonth); setTo(thisMonth) }}>This month</Button>
        </div>
      </div>

      {!periodOk && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900" role="alert">The &ldquo;From&rdquo; month must not be after the &ldquo;To&rdquo; month.</p>}

      {!gstSettings.registered && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <p className="font-medium">GST is switched off</p>
            <p>Receipts and bills are being recorded without GST. When the hostel has a GSTIN, enter it under GST setup and every new receipt will carry its GST automatically.</p>
            <Button variant="outline" size="sm" className="mt-2 bg-white" onClick={() => setView('setup')}>Open GST setup</Button>
          </div>
        </div>
      )}

      <div role="tablist" aria-label="GST sections" className="flex gap-1.5 overflow-x-auto pb-1">
        {views.map(v => (
          <button
            key={v.value}
            type="button"
            role="tab"
            aria-selected={view === v.value}
            onClick={() => setView(v.value)}
            className={cn(
              'inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              view === v.value ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-card text-muted-foreground hover:bg-muted',
            )}
          >
            <v.icon className="h-4 w-4" />
            {v.label}
          </button>
        ))}
      </div>

      {view === 'return' && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">Taxable sales</p>
                <p className="mt-1 text-xl font-bold">{formatCurrency(figures.taxableValue)}</p>
                <p className="text-xs text-muted-foreground">Plus {formatCurrency(figures.exemptValue)} exempt / not taxed</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">GST collected</p>
                <p className="mt-1 text-xl font-bold">{formatCurrency(figures.outputGst)}</p>
                <p className="text-xs text-muted-foreground">CGST {split(figures.outputGst)} + SGST {split(figures.outputGst)}</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">Input credit</p>
                <p className="mt-1 text-xl font-bold">{formatCurrency(figures.itcTotal)}</p>
                <p className="text-xs text-muted-foreground">Out of {formatCurrency(figures.gstOnBills)} GST on bills</p>
              </CardContent>
            </Card>
            <Card className={cn(figures.net > 0 && 'border-primary')}>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">{figures.net >= 0 ? 'GST to pay' : 'Credit carried forward'}</p>
                <p className="mt-1 text-xl font-bold">{formatCurrency(Math.abs(figures.net))}</p>
                <p className="text-xs text-muted-foreground">{periodLabel}</p>
              </CardContent>
            </Card>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={exportSummary}><Download className="h-4 w-4 mr-1.5" /> Return summary</Button>
            <Button variant="outline" size="sm" onClick={exportSales}><Download className="h-4 w-4 mr-1.5" /> Sales register</Button>
            <Button variant="outline" size="sm" onClick={exportPurchases}><Download className="h-4 w-4 mr-1.5" /> Purchase register</Button>
          </div>

          {documents.cancelledLaterCount > 0 && (
            <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">
              {documents.cancelledLaterCount} receipt{documents.cancelledLaterCount === 1 ? '' : 's'} of this period ({formatCurrency(documents.cancelledLaterAmount)}) {documents.cancelledLaterCount === 1 ? 'was' : 'were'} cancelled after it ended and {documents.cancelledLaterCount === 1 ? 'is' : 'are'} left out here. If the return for this period was already filed, adjust it in the next one.
            </p>
          )}

          <Card>
            <CardHeader><CardTitle className="text-base">For GSTR-3B — {periodLabel}</CardTitle></CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Table</TableHead>
                      <TableHead>What it is</TableHead>
                      <TableHead className="text-right">Taxable value</TableHead>
                      <TableHead className="text-right">IGST</TableHead>
                      <TableHead className="text-right">CGST</TableHead>
                      <TableHead className="text-right">SGST</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableCell className="whitespace-nowrap font-medium">3.1 (a)</TableCell>
                      <TableCell>Outward taxable supplies (rent and store sales with GST)</TableCell>
                      <TableCell className="text-right whitespace-nowrap">{formatCurrency(figures.taxableValue)}</TableCell>
                      <TableCell className="text-right">{formatCurrency(0)}</TableCell>
                      <TableCell className="text-right whitespace-nowrap">{split(figures.outputGst)}</TableCell>
                      <TableCell className="text-right whitespace-nowrap">{formatCurrency(r2(figures.outputGst - r2(figures.outputGst / 2)))}</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="whitespace-nowrap font-medium">3.1 (c)</TableCell>
                      <TableCell>Nil rated, exempt or not taxed</TableCell>
                      <TableCell className="text-right whitespace-nowrap">{formatCurrency(figures.exemptValue)}</TableCell>
                      <TableCell className="text-right">—</TableCell>
                      <TableCell className="text-right">—</TableCell>
                      <TableCell className="text-right">—</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="whitespace-nowrap font-medium">4 (A)(5)</TableCell>
                      <TableCell>Input credit on purchase and expense bills</TableCell>
                      <TableCell className="text-right">—</TableCell>
                      <TableCell className="text-right whitespace-nowrap">{formatCurrency(figures.itcIgst)}</TableCell>
                      <TableCell className="text-right whitespace-nowrap">{split(figures.itcLocal)}</TableCell>
                      <TableCell className="text-right whitespace-nowrap">{formatCurrency(r2(figures.itcLocal - r2(figures.itcLocal / 2)))}</TableCell>
                    </TableRow>
                    <TableRow className="font-semibold">
                      <TableCell />
                      <TableCell>{figures.net >= 0 ? 'GST to pay for the period' : 'Credit carried forward'}</TableCell>
                      <TableCell className="text-right whitespace-nowrap" colSpan={4}>{formatCurrency(Math.abs(figures.net))}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
              <p className="mt-3 text-xs text-muted-foreground">
                Before any credit balance brought forward from earlier periods. All customers are residents billed at the hostel, so sales are within the state (CGST + SGST).
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">For GSTR-1 — sales to residents (B2C) by rate</CardTitle></CardHeader>
            <CardContent>
              {figures.byRate.length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">No sales with GST in {periodLabel}.</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>GST rate</TableHead>
                        <TableHead className="text-right">Taxable value</TableHead>
                        <TableHead className="text-right">CGST</TableHead>
                        <TableHead className="text-right">SGST</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {figures.byRate.map(r => (
                        <TableRow key={r.rate}>
                          <TableCell className="font-medium">{rateLabel(r.rate)}</TableCell>
                          <TableCell className="text-right whitespace-nowrap">{formatCurrency(r.taxable)}</TableCell>
                          <TableCell className="text-right whitespace-nowrap">{split(r.gst)}</TableCell>
                          <TableCell className="text-right whitespace-nowrap">{formatCurrency(r2(r.gst - r2(r.gst / 2)))}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">For GSTR-1 — HSN / SAC summary</CardTitle></CardHeader>
            <CardContent>
              {figures.byCode.length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">Nothing was collected in {periodLabel}.</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>HSN / SAC</TableHead>
                        <TableHead>Description</TableHead>
                        <TableHead className="text-right">Rate</TableHead>
                        <TableHead className="text-right">Qty</TableHead>
                        <TableHead className="text-right">Total value</TableHead>
                        <TableHead className="text-right">Taxable value</TableHead>
                        <TableHead className="text-right">GST</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {figures.byCode.map(r => (
                        <TableRow key={`${r.code}-${r.rate}-${r.description}`}>
                          <TableCell className="font-medium">{r.code || <Badge variant="outline" className="text-[10px]">No code</Badge>}</TableCell>
                          <TableCell>{r.description}</TableCell>
                          <TableCell className="text-right">{rateLabel(r.rate)}</TableCell>
                          <TableCell className="text-right">{r.qty}</TableCell>
                          <TableCell className="text-right whitespace-nowrap">{formatCurrency(r2(r.total))}</TableCell>
                          <TableCell className="text-right whitespace-nowrap">{formatCurrency(r2(r.taxable))}</TableCell>
                          <TableCell className="text-right whitespace-nowrap">{formatCurrency(r2(r.gst))}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">For GSTR-1 — documents issued</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-sm">
              <p>
                <span className="font-medium">Rent receipts:</span>{' '}
                {documents.receiptCount === 0 ? 'none' : `${documents.receiptCount} issued (${documents.firstReceipt} to ${documents.lastReceipt})`}
                {documents.cancelledReceipts > 0 ? `, ${documents.cancelledReceipts} cancelled` : ''}
              </p>
              <p>
                <span className="font-medium">Store bills:</span>{' '}
                {documents.storeBills === 0 ? 'none' : `${documents.storeBills} issued`}
                {documents.cancelledStoreBills > 0 ? `, ${documents.cancelledStoreBills} cancelled` : ''}
              </p>
              <p className="pt-1 text-xs text-muted-foreground">Cancelled receipts and bills are left out of every figure on this page. The sales register download lists each document.</p>
            </CardContent>
          </Card>
        </>
      )}

      {view === 'bills' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-col gap-2 text-base sm:flex-row sm:items-center sm:justify-between">
              <span>Expense and purchase bills — {periodLabel}</span>
              <Button variant="outline" size="sm" onClick={exportPurchases}><Download className="h-4 w-4 mr-1.5" /> Purchase register</Button>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="mb-3 text-sm text-muted-foreground">
              Enter the GST printed on each supplier&rsquo;s bill. Only bills ticked for input credit reduce the GST to pay.
              {billsMissingGst > 0 ? ` ${billsMissingGst} bill${billsMissingGst === 1 ? '' : 's'} from registered suppliers still ${billsMissingGst === 1 ? 'has' : 'have'} no GST entered.` : ''}
            </p>
            {inward.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No expenses or store purchases in {periodLabel}.</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Supplier</TableHead>
                      <TableHead>Bill</TableHead>
                      <TableHead className="text-right">Bill total</TableHead>
                      <TableHead className="text-right">GST</TableHead>
                      <TableHead>Input credit</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {inward.map(b => (
                      <TableRow key={`${b.type}-${b.id}`}>
                        <TableCell className="whitespace-nowrap">{formatDate(b.date)}</TableCell>
                        <TableCell>
                          <p className="font-medium">{b.supplier}</p>
                          <p className="text-xs text-muted-foreground">{b.gstin || 'No GSTIN'}</p>
                        </TableCell>
                        <TableCell>
                          <p>{b.description}</p>
                          <p className="text-xs text-muted-foreground">{b.type === 'expense' ? 'Expense' : 'Store purchase'}{b.billNo ? ` · bill ${b.billNo}` : ''}</p>
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">{formatCurrency(b.total)}</TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          {b.gst > 0 ? formatCurrency(b.gst) : '—'}
                          {b.gst > 0 && <p className="text-xs text-muted-foreground">{b.isIgst ? 'IGST' : 'CGST + SGST'}{b.rate !== null ? ` · ${rateLabel(b.rate)}` : ''}</p>}
                        </TableCell>
                        <TableCell>{b.itc ? <Badge className="text-[10px]">Claimed</Badge> : <span className="text-xs text-muted-foreground">Not claimed</span>}</TableCell>
                        <TableCell className="text-right">
                          <Button variant="outline" size="sm" aria-label={`GST details for ${b.supplier} bill of ${formatDate(b.date)}`} onClick={() => setBillTarget(b)}>
                            <Pencil className="h-3.5 w-3.5 mr-1" /> GST details
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {view === 'setup' && (
        <>
          <GstSettingsCard />

          <Card>
            <CardHeader><CardTitle className="text-base">Store items — HSN code and GST rate</CardTitle></CardHeader>
            <CardContent>
              <p className="mb-3 text-sm text-muted-foreground">
                Each store bill records GST at the item&rsquo;s rate on the day of sale.
                {itemsWithoutHsn > 0 ? ` ${itemsWithoutHsn} item${itemsWithoutHsn === 1 ? '' : 's'} still ${itemsWithoutHsn === 1 ? 'has' : 'have'} no HSN code.` : ''}
              </p>
              {products.length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">No store items yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Item</TableHead>
                        <TableHead>HSN code</TableHead>
                        <TableHead className="text-right">GST rate</TableHead>
                        <TableHead className="text-right">Selling price</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {products.filter(p => p.is_active).map(p => (
                        <TableRow key={p.id}>
                          <TableCell className="font-medium">{p.name}</TableCell>
                          <TableCell>{p.hsn_code || <span className="text-xs text-muted-foreground">Not set</span>}</TableCell>
                          <TableCell className="text-right">{rateLabel(Number(p.gst_rate) || 0)}</TableCell>
                          <TableCell className="text-right whitespace-nowrap">{formatCurrency(p.selling_price)}</TableCell>
                          <TableCell className="text-right">
                            <Button variant="outline" size="sm" aria-label={`Edit GST for ${p.name}`} onClick={() => setItemTarget(p)}>
                              <Pencil className="h-3.5 w-3.5 mr-1" /> Edit
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Suppliers — GSTIN</CardTitle></CardHeader>
            <CardContent>
              {vendors.length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">No suppliers yet. Suppliers are added while recording an expense or a store purchase.</p>
              ) : (
                <div className="space-y-2">
                  {vendors.map(v => (
                    <div key={v.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
                      <div className="min-w-0">
                        <p className="font-medium">{v.name}</p>
                        <p className="text-xs text-muted-foreground">{v.gstin || 'No GSTIN entered'}</p>
                      </div>
                      <Button variant="outline" size="sm" aria-label={`Edit GSTIN of ${v.name}`} onClick={() => setVendorTarget(v)}>
                        <Pencil className="h-3.5 w-3.5 mr-1" /> Edit
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <BillGstDialog bill={billTarget} onClose={() => setBillTarget(null)} />
      <ItemGstDialog product={itemTarget} onClose={() => setItemTarget(null)} />
      <VendorGstinDialog vendor={vendorTarget} onClose={() => setVendorTarget(null)} />
    </div>
  )
}

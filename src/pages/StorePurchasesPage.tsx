import { useState } from 'react'
import { useDemoData } from '@/contexts/DemoDataContext'
import { useAction } from '@/lib/useAction'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { useToast } from '@/components/ui/toast'
import { formatCurrency, formatDate, todayIST, normalizeIndianMobile } from '@/lib/utils'
import { Plus, TruckIcon, Trash2, Package } from 'lucide-react'
import type { Product } from '@/types/database'

interface PurchaseItem {
  product: Product
  qty: number
  unitCost: number
}

const PAID_FROM_OPTIONS = [
  { value: 'bank', label: 'Hostel Bank Account' },
  { value: 'upi', label: 'Hostel UPI Account' },
  { value: 'petty_cash', label: 'Petty Cash' },
  { value: 'store_counter', label: 'Store Counter cash' },
] as const

export function StorePurchasesPage() {
  const { products, vendors, stockPurchases, cashAccounts, recordPurchase, addVendor } = useDemoData()
  const { addToast } = useToast()
  const [showForm, setShowForm] = useState(false)
  const [purchaseDate, setPurchaseDate] = useState(todayIST())
  const [vendorId, setVendorId] = useState('')
  const [invoiceNo, setInvoiceNo] = useState('')
  const [paidFrom, setPaidFrom] = useState('bank')
  const [items, setItems] = useState<PurchaseItem[]>([])
  const [selectedProductId, setSelectedProductId] = useState('')
  const [itemQty, setItemQty] = useState('')
  const [itemCost, setItemCost] = useState('')
  const [itemError, setItemError] = useState('')
  const [formError, setFormError] = useState('')
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [saving, setSaving] = useState(false)
  const { run } = useAction()

  // L14: Simple vendor management
  const [showAddVendor, setShowAddVendor] = useState(false)
  const [newVendorName, setNewVendorName] = useState('')
  const [newVendorPhone, setNewVendorPhone] = useState('')

  const paidFromAccount = cashAccounts.find(a => a.kind === paidFrom)
  const available = paidFromAccount?.balance || 0

  const handleCreateVendor = async () => {
    const name = newVendorName.trim()
    if (!name) {
      addToast({ type: 'error', title: 'Enter the vendor name' })
      return
    }
    const phoneInput = newVendorPhone.trim()
    const phone = phoneInput ? normalizeIndianMobile(phoneInput) : null
    if (phoneInput && !phone) {
      addToast({ type: 'error', title: 'Check the phone number', description: 'Enter a 10-digit Indian mobile number, or leave it blank.' })
      return
    }
    if (vendors.some(v => v.name.trim().toLowerCase() === name.toLowerCase())) {
      addToast({ type: 'error', title: 'Vendor already exists', description: `${name} is already in the list.` })
      return
    }
    const result = await run(() => addVendor({ name, phone: phone || undefined }), 'Vendor not added')
    if (!result.ok) return
    const created = result.value
    setVendorId(created.id)
    setShowAddVendor(false)
    setNewVendorName('')
    setNewVendorPhone('')
    addToast({ type: 'success', title: 'Vendor added', description: `${created.name} added to suppliers.` })
  }

  const addItem = () => {
    const product = products.find(p => p.id === selectedProductId)
    const qty = Number(itemQty)
    const cost = Number(itemCost)
    if (!product) { setItemError('Choose a product.'); return }
    if (!Number.isInteger(qty) || qty < 1) { setItemError('Quantity must be a whole number, 1 or more.'); return }
    if (itemCost.trim() === '' || !Number.isFinite(cost) || cost < 0) { setItemError('Enter the cost per unit (₹0 or more).'); return }
    if (items.some(i => i.product.id === product.id)) { setItemError(`${product.name} is already in this purchase. Remove it first to change it.`); return }
    setItems(prev => [...prev, { product, qty, unitCost: cost }])
    setSelectedProductId('')
    setItemQty('')
    setItemCost('')
    setItemError('')
    setFormError('')
  }

  const removeItem = (productId: string) => {
    setItems(prev => prev.filter(i => i.product.id !== productId))
  }

  const total = items.reduce((s, i) => s + i.qty * i.unitCost, 0)
  const shortBy = total - available

  const handleSubmit = async () => {
    if (items.length === 0 || saving) return
    if (!purchaseDate || purchaseDate > todayIST()) {
      setFormError('Choose a purchase date that is today or earlier.')
      return
    }
    setSaving(true)
    try {
      await recordPurchase(
        vendorId || null,
        invoiceNo.trim(),
        paidFrom,
        items.map(i => ({ productId: i.product.id, qty: i.qty, unitCost: i.unitCost })),
        purchaseDate
      )
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not record this purchase.')
      return
    } finally {
      setSaving(false)
    }

    addToast({ type: 'success', title: 'Purchase recorded', description: `${items.length} item${items.length === 1 ? '' : 's'}, total ${formatCurrency(total)}. Stock updated.` })
    resetForm()
  }

  const resetForm = () => {
    setShowForm(false)
    setConfirmDiscard(false)
    setItems([])
    setVendorId('')
    setInvoiceNo('')
    setPurchaseDate(todayIST())
    setPaidFrom('bank')
    setSelectedProductId('')
    setItemQty('')
    setItemCost('')
    setItemError('')
    setFormError('')
    setShowAddVendor(false)
  }

  // A stray tap outside the sheet must not throw away a half-entered purchase
  const requestClose = () => {
    if (items.length > 0) setConfirmDiscard(true)
    else resetForm()
  }

  // Build display list from reactive stockPurchases state
  const purchaseList = [...stockPurchases]
    .sort((a, b) => b.purchase_date.localeCompare(a.purchase_date))
    .map(p => {
      const itemCount = p.items?.length || 0
      const purchaseTotal = p.items?.reduce((s, i) => s + i.qty * i.unit_cost, 0) || 0
      const matchedVendor = p.vendor || vendors.find(v => v.id === p.vendor_id)
      return {
        id: p.id,
        date: p.purchase_date,
        vendor: matchedVendor ? (matchedVendor.phone ? `${matchedVendor.name} (${matchedVendor.phone})` : matchedVendor.name) : 'Unknown Vendor',
        invoice: p.invoice_no || '—',
        items: itemCount,
        total: purchaseTotal,
      }
    })

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold">Supplier purchases</h2>
          <p className="text-sm text-muted-foreground">Record goods received; stock and accounts update automatically</p>
        </div>
        <Button onClick={() => { setPurchaseDate(todayIST()); setShowForm(true) }}>
          <Plus /> New purchase
        </Button>
      </div>

      {/* Purchase list */}
      <div className="grid gap-4">
        {purchaseList.length === 0 ? (
          <Card>
            <CardContent className="p-6 text-center text-sm text-muted-foreground">
              No purchases recorded yet. Click &quot;New Purchase&quot; to add one.
            </CardContent>
          </Card>
        ) : (
          purchaseList.map(p => (
            <Card key={p.id}>
              <CardContent className="p-4 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-primary/10 rounded-full">
                    <TruckIcon className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="font-semibold">{p.vendor}</p>
                    <p className="text-sm text-muted-foreground">{formatDate(p.date)} · {p.invoice} · {p.items} items</p>
                  </div>
                </div>
                <p className="font-bold text-lg">{formatCurrency(p.total)}</p>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      {/* New Purchase Dialog */}
      <Dialog open={showForm} onClose={requestClose}>
        <DialogHeader>
          <DialogTitle>Record stock purchase</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="pur-date">Purchase date</Label>
              <Input id="pur-date" type="date" max={todayIST()} value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} className="mt-1 h-11" />
            </div>
            <div>
              <Label htmlFor="pur-invoice">Invoice no. (optional)</Label>
              <Input id="pur-invoice" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="e.g. INV-1042" className="mt-1 h-11" />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <Label htmlFor="pur-vendor">Vendor (optional)</Label>
              <button
                type="button"
                onClick={() => setShowAddVendor(!showAddVendor)}
                className="rounded px-1 py-1 text-xs font-semibold text-primary hover:underline"
              >
                {showAddVendor ? 'Cancel' : '+ New vendor'}
              </button>
            </div>
            {showAddVendor ? (
              <div className="mt-1 space-y-2 rounded-lg border bg-muted/40 p-3">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Input
                    aria-label="Vendor name"
                    placeholder="Vendor name"
                    value={newVendorName}
                    onChange={e => setNewVendorName(e.target.value)}
                  />
                  <Input
                    aria-label="Vendor phone (optional)"
                    type="tel"
                    inputMode="numeric"
                    maxLength={14}
                    placeholder="Phone (optional)"
                    value={newVendorPhone}
                    onChange={e => setNewVendorPhone(e.target.value)}
                  />
                </div>
                <Button type="button" size="sm" className="w-full" onClick={handleCreateVendor}>
                  Save vendor
                </Button>
              </div>
            ) : (
              <select id="pur-vendor" value={vendorId} onChange={(e) => setVendorId(e.target.value)} className="mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
                <option value="">Select vendor…</option>
                {vendors.map(v => <option key={v.id} value={v.id}>{v.name} {v.phone ? `(${v.phone})` : ''}</option>)}
              </select>
            )}
          </div>

          <div>
            <Label htmlFor="pur-paid-from">Paid from</Label>
            <select id="pur-paid-from" value={paidFrom} onChange={(e) => { setPaidFrom(e.target.value); setFormError('') }} className="mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
              {PAID_FROM_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <p className="mt-1 text-xs text-muted-foreground">
              Available: <span className="font-semibold text-foreground">{formatCurrency(available)}</span>
            </p>
          </div>

          {/* Add item */}
          <div className="border-t pt-4">
            <p className="mb-2 text-sm font-semibold">Items received</p>
            <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
              <div>
                <Label htmlFor="pur-product" className="text-xs">Product</Label>
                <select
                  id="pur-product"
                  value={selectedProductId}
                  onChange={(e) => {
                    setSelectedProductId(e.target.value)
                    setItemError('')
                    const p = products.find(x => x.id === e.target.value)
                    if (p) setItemCost(String(p.cost_price))
                  }}
                  className="mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                >
                  <option value="">Choose product…</option>
                  {products.filter(p => p.is_active).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                <div>
                  <Label htmlFor="pur-qty" className="text-xs">Quantity</Label>
                  <Input id="pur-qty" type="number" inputMode="numeric" value={itemQty} onChange={(e) => { setItemQty(e.target.value); setItemError('') }} min={1} step={1} className="mt-1 h-11" />
                </div>
                <div>
                  <Label htmlFor="pur-cost" className="text-xs">Cost per unit (₹)</Label>
                  <Input id="pur-cost" type="number" inputMode="decimal" value={itemCost} onChange={(e) => { setItemCost(e.target.value); setItemError('') }} min={0} step="any" className="mt-1 h-11" />
                </div>
                <Button type="button" variant="secondary" onClick={addItem} className="h-11">
                  <Plus /> Add
                </Button>
              </div>
              {itemError && <p className="text-xs text-destructive" role="alert">{itemError}</p>}
            </div>
          </div>

          {/* Items list */}
          {items.length > 0 && (
            <div className="space-y-2">
              {items.map((item) => (
                <div key={item.product.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 p-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <Package className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{item.product.name}</p>
                      <p className="text-xs text-muted-foreground">{item.qty} × {formatCurrency(item.unitCost)}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <p className="text-sm font-bold">{formatCurrency(item.qty * item.unitCost)}</p>
                    <Button variant="ghost" size="icon" className="text-destructive" onClick={() => removeItem(item.product.id)} aria-label={`Remove ${item.product.name}`}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
              <div className="flex justify-between rounded-lg border border-primary/20 bg-primary/5 p-3">
                <span className="font-semibold">Total ({items.length} item{items.length === 1 ? '' : 's'})</span>
                <span className="font-bold text-primary">{formatCurrency(total)}</span>
              </div>
            </div>
          )}

          {items.length > 0 && shortBy > 0 && !formError && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
              {paidFromAccount?.name || 'This account'} is short by {formatCurrency(shortBy)}. Top it up in Accounts → Cash & Bank Book, or choose another account.
            </p>
          )}
          {formError && (
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{formError}</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={requestClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={items.length === 0 || shortBy > 0 || saving}>
            {saving ? 'Saving…' : `Record purchase · ${formatCurrency(total)}`}
          </Button>
        </DialogFooter>
      </Dialog>

      <Dialog open={confirmDiscard} onClose={() => setConfirmDiscard(false)}>
        <DialogHeader>
          <DialogTitle>Discard this purchase?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {items.length} item{items.length === 1 ? '' : 's'} worth {formatCurrency(total)} have not been saved.
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirmDiscard(false)}>Keep editing</Button>
          <Button variant="destructive" onClick={resetForm}>Discard</Button>
        </DialogFooter>
      </Dialog>
    </div>
  )
}

import { useState, useRef } from 'react'
import { useDemoData } from '@/contexts/DemoDataContext'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { useToast } from '@/components/ui/toast'
import { formatCurrency, formatDate } from '@/lib/utils'
import { BRAND } from '@/lib/brandConfig'
import { PrintTemplate } from '@/components/PrintTemplate'
import { printIsolatedReceipt } from '@/lib/printUtils'
import {
  Search, Plus, Minus, Trash2, ShoppingCart, CreditCard,
  Banknote, Printer, Sparkles, User, Receipt, CheckCircle2
} from 'lucide-react'
import type { Product, Sale, SalePaymentMode } from '@/types/database'
import { useAuth } from '@/contexts/AuthContext'
import { CancelEntryDialog } from '@/components/CancelEntryDialog'

interface CartItem {
  product: Product
  qty: number
}

interface CompletedSaleReceipt {
  id: string
  date: string
  residentName?: string
  items: CartItem[]
  total: number
  mode: SalePaymentMode
}

export function StorePOSPage() {
  const { products, residents, sales, recordSale, cancelSale } = useDemoData()
  const { isAdmin } = useAuth()
  const { addToast } = useToast()
  const [cancelTarget, setCancelTarget] = useState<Sale | null>(null)
  const [search, setSearch] = useState('')
  const [cart, setCart] = useState<CartItem[]>([])
  const [paymentMode, setPaymentMode] = useState<SalePaymentMode>('cash')
  const [selectedResidentId, setSelectedResidentId] = useState<string>('')
  const [showReceipt, setShowReceipt] = useState(false)
  const [completedReceipt, setCompletedReceipt] = useState<CompletedSaleReceipt | null>(null)
  const posPrintRef = useRef<HTMLDivElement>(null)

  const magicTumbler = products.find(p => p.name.toLowerCase().includes('magic tumbler'))

  const filteredProducts = products.filter(p =>
    p.is_active && (
      !search ||
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p.category || 'General').toLowerCase().includes(search.toLowerCase()) ||
      p.barcode?.includes(search)
    )
  )

  const categories = Array.from(new Set(products.map(p => p.category || 'General')))

  const addToCart = (product: Product) => {
    const stock = product.stock_on_hand ?? 0
    if (stock <= 0) {
      addToast({ type: 'error', title: 'Out of Stock', description: `${product.name} is currently out of stock.` })
      return
    }

    setCart(prev => {
      const existing = prev.find(i => i.product.id === product.id)
      if (existing) {
        if (existing.qty >= stock) {
          addToast({ type: 'error', title: 'Stock Limit Reached', description: `Only ${stock} unit(s) available in stock.` })
          return prev
        }
        return prev.map(i => i.product.id === product.id ? { ...i, qty: i.qty + 1 } : i)
      }
      return [...prev, { product, qty: 1 }]
    })
  }

  const updateQty = (productId: string, delta: number) => {
    setCart(prev => {
      return prev
        .map(i => {
          if (i.product.id === productId) {
            const currentStock = products.find(p => p.id === productId)?.stock_on_hand ?? i.product.stock_on_hand ?? 0
            const nextQty = i.qty + delta
            if (nextQty > currentStock) {
              addToast({ type: 'error', title: 'Stock Limit Reached', description: `Maximum available is ${currentStock}.` })
              return i
            }
            return { ...i, qty: Math.max(0, nextQty) }
          }
          return i
        })
        .filter(i => i.qty > 0)
    })
  }

  const removeItem = (productId: string) => {
    setCart(prev => prev.filter(i => i.product.id !== productId))
  }

  const total = cart.reduce((s, i) => s + i.product.selling_price * i.qty, 0)
  const [placing, setPlacing] = useState(false)

  const handleCheckout = async () => {
    if (cart.length === 0 || placing) return

    // H3: Block Account (credit) payment for Walk-in Guest
    if (paymentMode === 'on_account' && !selectedResidentId) {
      addToast({
        type: 'error',
        title: 'Resident Required',
        description: 'Account (Credit) billing is not allowed for Walk-in Guests. Please select a resident or choose Cash/UPI.'
      })
      return
    }

    for (const item of cart) {
      const liveProduct = products.find(p => p.id === item.product.id)
      const liveStock = liveProduct?.stock_on_hand ?? 0
      if (item.qty > liveStock) {
        addToast({
          type: 'error',
          title: 'Insufficient Stock',
          description: `Only ${liveStock} units of ${item.product.name} remaining.`
        })
        return
      }
    }

    const salePayload = cart.map(i => ({
      productId: i.product.id,
      qty: i.qty,
      unitPrice: i.product.selling_price
    }))

    const resident = residents.find(r => r.id === selectedResidentId)
    let sale
    setPlacing(true)
    try {
      sale = await recordSale(salePayload, paymentMode, selectedResidentId || null)
    } catch (err) {
      addToast({ type: 'error', title: 'Order not placed', description: err instanceof Error ? err.message : 'Please try again.' })
      return
    } finally {
      setPlacing(false)
    }

    setCompletedReceipt({
      id: sale.id,
      date: sale.sale_date,
      residentName: resident?.application?.full_name || 'Walk-in Guest',
      items: [...cart],
      total,
      mode: paymentMode
    })

    addToast({
      type: 'success',
      title: 'Order Placed Successfully!',
      description: `Billed ${formatCurrency(total)} (${paymentMode === 'on_account' ? 'resident account' : paymentMode === 'UPI' ? 'UPI' : 'cash'}). Stock updated.`
    })

    setCart([])
    setSelectedResidentId('')
    setPaymentMode('cash')
    setShowReceipt(true)
  }

  const activeResidents = residents.filter(r => r.status === 'active' || r.status === 'notice')

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Point of sale</h2>
          <p className="text-sm text-muted-foreground">Bill hostel residents or walk-ins, track real-time inventory</p>
        </div>
        <Badge variant="outline" className="text-base px-3 py-1.5 bg-primary/5 self-start sm:self-auto">
          <ShoppingCart className="h-4 w-4 mr-2 text-primary" />
          {cart.reduce((s, i) => s + i.qty, 0)} items · {formatCurrency(total)}
        </Badge>
      </div>

      {/* Featured Magic Tumbler Order Banner */}
      {magicTumbler && (
        <Card className="border-primary/40 bg-gradient-to-r from-primary/10 via-primary/5 to-background shadow-sm">
          <CardContent className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="h-12 w-12 rounded-xl bg-primary text-primary-foreground flex items-center justify-center shadow-md">
                <Sparkles className="h-6 w-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-foreground">Magic Tumbler</h3>
                  <Badge variant="success" className="text-xs">Featured Item</Badge>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Hostel special thermal tumbler · Price: <span className="font-bold text-foreground">{formatCurrency(magicTumbler.selling_price)}</span> ·
                  <span className={`ml-1 font-semibold ${(magicTumbler.stock_on_hand ?? 0) === 0 ? 'text-rose-600 dark:text-rose-400 font-bold' : 'text-green-700 dark:text-green-400'}`}>
                    {magicTumbler.stock_on_hand ?? 0} in stock
                  </span>
                </p>
              </div>
            </div>
            <Button
              onClick={() => addToCart(magicTumbler)}
              className="font-semibold shadow-sm sm:w-auto w-full"
            >
              <Plus className="h-4 w-4 mr-1.5" /> Order Magic Tumbler
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Products Catalog */}
        <div className="lg:col-span-2 space-y-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search products by name, category, or barcode..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>

          {categories.map(cat => {
            const catProducts = filteredProducts.filter(p => (p.category || 'General') === cat)
            if (catProducts.length === 0) return null
            return (
              <div key={cat} className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{cat}</h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                  {catProducts.map(product => {
                    const stock = product.stock_on_hand ?? 0
                    const isOutOfStock = stock <= 0
                    const isLowStock = stock > 0 && stock <= product.reorder_level

                    return (
                      <button
                        key={product.id}
                        onClick={() => {
                          if (isOutOfStock) {
                            addToast({ type: 'error', title: 'Out of Stock', description: `${product.name} is currently out of stock.` })
                          } else {
                            addToCart(product)
                          }
                        }}
                        className={`p-3 border rounded-xl text-left transition-all ${
                          isOutOfStock
                            ? 'opacity-60 bg-muted/40 border-muted hover:border-destructive/40'
                            : 'hover:border-primary hover:bg-primary/5 hover:shadow-sm bg-card'
                        }`}
                      >
                        <p className="font-semibold text-sm truncate" title={product.name}>{product.name}</p>
                        <p className="text-xs text-muted-foreground">{product.unit}</p>
                        <div className="flex items-center justify-between mt-2 pt-1 border-t border-border/50">
                          <p className="font-bold text-sm text-primary">{formatCurrency(product.selling_price)}</p>
                          <Badge
                            variant={isOutOfStock ? 'destructive' : isLowStock ? 'warning' : 'outline'}
                            className="text-[10px] px-1.5 py-0"
                          >
                            {isOutOfStock ? '0 left' : `${stock} left`}
                          </Badge>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>

        {/* Current Order / Cart */}
        <div className="lg:col-span-1 scroll-mt-20" id="current-order">
          <Card className="sticky top-4 shadow-sm border-2">
            <CardHeader className="pb-3 border-b">
              <CardTitle className="text-lg flex items-center justify-between">
                <span>Current Order</span>
                {cart.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => setCart([])} className="h-7 text-xs text-destructive">
                    Clear
                  </Button>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 pt-4">
              {/* Resident Selector */}
              <div>
                <label className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5 mb-1.5">
                  <User className="h-3.5 w-3.5" /> Customer / Resident
                </label>
                <select
                  value={selectedResidentId}
                  onChange={(e) => setSelectedResidentId(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm"
                >
                  <option value="">Walk-in Guest</option>
                  {activeResidents.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.application?.full_name} (Room {r.bed?.room?.room_no || '—'})
                    </option>
                  ))}
                </select>
              </div>

              {cart.length === 0 ? (
                <div className="text-center py-10 text-muted-foreground">
                  <ShoppingCart className="h-10 w-10 mx-auto mb-2 opacity-30" />
                  <p className="text-sm font-medium">No items in order</p>
                  <p className="text-xs">Click items or order Magic Tumbler above</p>
                </div>
              ) : (
                <>
                  <div className="space-y-2 max-h-[32vh] overflow-y-auto pr-1">
                    {cart.map((item) => (
                      <div key={item.product.id} className="flex items-center justify-between p-2.5 bg-muted/40 rounded-lg border">
                        <div className="flex-1 min-w-0 mr-2">
                          <p className="text-sm font-semibold truncate">{item.product.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {formatCurrency(item.product.selling_price)} each
                          </p>
                        </div>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-6 w-6 rounded-md"
                            onClick={() => updateQty(item.product.id, -1)}
                          >
                            <Minus className="h-3 w-3" />
                          </Button>
                          <span className="w-6 text-center text-sm font-bold">{item.qty}</span>
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-6 w-6 rounded-md"
                            onClick={() => updateQty(item.product.id, 1)}
                          >
                            <Plus className="h-3 w-3" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 text-destructive hover:bg-destructive/10"
                            onClick={() => removeItem(item.product.id)}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </div>
                        <p className="font-bold text-sm w-16 text-right text-primary">
                          {formatCurrency(item.product.selling_price * item.qty)}
                        </p>
                      </div>
                    ))}
                  </div>

                  <div className="border-t pt-3 space-y-3">
                    <div className="flex justify-between items-center text-lg font-bold">
                      <span>Total Payable</span>
                      <span className="text-2xl text-primary">{formatCurrency(total)}</span>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5">
                      <Button
                        type="button"
                        variant={paymentMode === 'cash' ? 'default' : 'outline'}
                        size="sm"
                        className="text-xs"
                        onClick={() => setPaymentMode('cash')}
                      >
                        <Banknote className="h-3.5 w-3.5 mr-1" /> Cash
                      </Button>
                      <Button
                        type="button"
                        variant={paymentMode === 'UPI' ? 'default' : 'outline'}
                        size="sm"
                        className="text-xs"
                        onClick={() => setPaymentMode('UPI')}
                      >
                        <CreditCard className="h-3.5 w-3.5 mr-1" /> UPI
                      </Button>
                      <Button
                        type="button"
                        variant={paymentMode === 'on_account' ? 'default' : 'outline'}
                        size="sm"
                        className="text-xs"
                        disabled={!selectedResidentId}
                        title={!selectedResidentId ? 'Select an active resident first to charge to their account' : 'Charge to resident monthly account'}
                        onClick={() => {
                          if (!selectedResidentId) {
                            addToast({ type: 'error', title: 'Resident Required', description: 'Credit (Account) payment requires selecting a registered resident.' })
                            return
                          }
                          setPaymentMode('on_account')
                        }}
                      >
                        <Receipt className="h-3.5 w-3.5 mr-1" /> Account
                      </Button>
                    </div>

                    <Button
                      className="w-full py-5 text-base font-bold shadow-md"
                      disabled={placing}
                      onClick={handleCheckout}
                    >
                      Place Order · {formatCurrency(total)}
                    </Button>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Recent Orders Section */}
      <Card>
        <CardHeader className="pb-3 border-b flex flex-row items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <Receipt className="h-4 w-4 text-primary" /> Recent Store Orders
          </CardTitle>
          <Badge variant="outline">{sales.length} orders recorded</Badge>
        </CardHeader>
        <CardContent className="pt-4">
          {sales.length === 0 ? (
            <p className="text-center py-6 text-sm text-muted-foreground">No orders completed yet</p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {sales.slice(0, 10).map((sale) => {
                const resident = residents.find(r => r.id === sale.resident_id)
                const itemsCount = sale.items?.reduce((s, i) => s + i.qty, 0) || 1
                return (
                  <div
                    key={sale.id}
                    className="flex items-center justify-between p-3 bg-muted/40 rounded-lg border text-sm"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-foreground">Order #{sale.id.slice(-6)}</span>
                        <Badge variant="outline" className="text-[10px]">
                          {sale.payment_mode === 'on_account' ? 'On resident account' : sale.payment_mode === 'UPI' ? 'UPI' : 'Cash'}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {formatDate(sale.sale_date)} · Customer: {resident?.application?.full_name || 'Walk-in'} · {itemsCount} item(s)
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-bold text-primary">{formatCurrency(sale.total)}</span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 text-xs"
                        onClick={() => {
                          setCompletedReceipt({
                            id: sale.id,
                            date: sale.sale_date,
                            residentName: resident?.application?.full_name || 'Walk-in Guest',
                            items: (sale.items || []).map(i => ({
                              product: i.product || products.find(p => p.id === i.product_id) || {
                                id: i.product_id,
                                name: 'Store Item',
                                category: 'General',
                                unit: 'piece',
                                barcode: null,
                                cost_price: i.unit_cost,
                                selling_price: i.unit_price,
                                reorder_level: 10,
                                is_active: true
                              },
                              qty: i.qty
                            })),
                            total: sale.total,
                            mode: sale.payment_mode
                          })
                          setShowReceipt(true)
                        }}
                      >
                        Receipt
                      </Button>
                      {isAdmin && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 text-xs text-destructive hover:bg-destructive/10"
                          onClick={() => setCancelTarget(sale)}
                          aria-label={`Cancel order ${sale.id.slice(-6)}`}
                        >
                          Cancel
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Itemized Sale Receipt Modal (A4 Printable) */}
      <Dialog open={showReceipt} onClose={() => setShowReceipt(false)}>
        {completedReceipt && (
          <div className="space-y-4">
            <div className="flex items-center justify-between no-print border-b pb-2">
              <div>
                <h3 className="font-bold text-sm text-primary">Store POS Sale Voucher</h3>
                <p className="text-[11px] text-muted-foreground">Order #{completedReceipt.id.slice(-8)}</p>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  className="h-8 text-xs bg-[#10375C] hover:bg-[#10375C]/90 text-white font-semibold"
                  onClick={() => {
                    if (posPrintRef.current) {
                      printIsolatedReceipt(posPrintRef.current.innerHTML, `Store-Receipt-${completedReceipt.id.slice(-8)}`)
                    } else {
                      window.print()
                    }
                  }}
                >
                  <Printer className="h-3.5 w-3.5 mr-1.5" /> Print A4 Receipt
                </Button>
                <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setShowReceipt(false)}>
                  Close
                </Button>
              </div>
            </div>

            {/* Isolated Printable Payload */}
            <div ref={posPrintRef} className="border rounded-xl overflow-hidden max-h-[75vh] overflow-y-auto">
              <PrintTemplate
                documentTitle="STORE CASH RECEIPT"
                referenceNo={`ORD-${completedReceipt.id.slice(-8)}`}
                date={completedReceipt.date}
                guestDetails={{
                  name: completedReceipt.residentName || 'Walk-in Customer',
                }}
                signatoryName="Store Incharge"
                declarationText="Goods sold are inspected and delivered in satisfactory condition. Keep this receipt for any store queries."
                termsNote={`Payment Mode: ${completedReceipt.mode.toUpperCase()}`}
                customerSignatureLabel="Customer Signature"
                customerSignatureSubtext="Received items in good order"
              >
                <table className="w-full text-xs border border-neutral-300">
                  <thead>
                    <tr className="bg-[#10375C]/10 border-b border-neutral-300 text-neutral-900">
                      <th className="p-2.5 text-center font-bold w-12">S.No</th>
                      <th className="p-2.5 text-left font-bold">Item Description</th>
                      <th className="p-2.5 text-center font-bold w-20">Qty</th>
                      <th className="p-2.5 text-right font-bold w-28">Rate</th>
                      <th className="p-2.5 text-right font-bold w-28">Total (INR)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {completedReceipt.items.map((it, idx) => (
                      <tr key={idx}>
                        <td className="p-2.5 text-center font-mono">{idx + 1}</td>
                        <td className="p-2.5 font-medium text-neutral-900">
                          {it.product.name}
                          <span className="block text-[10px] text-neutral-500 font-normal">
                            Category: {it.product.category || 'General'}
                          </span>
                        </td>
                        <td className="p-2.5 text-center font-mono">{it.qty}</td>
                        <td className="p-2.5 text-right font-mono text-neutral-700">
                          {formatCurrency(it.product.selling_price)}
                        </td>
                        <td className="p-2.5 text-right font-mono font-bold text-neutral-900">
                          {formatCurrency(it.qty * it.product.selling_price)}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-[#10375C]/10 border-t-2 border-neutral-900 font-bold text-sm">
                      <td colSpan={4} className="p-2.5 text-right text-neutral-900">
                        {completedReceipt.mode === 'on_account' ? 'CHARGED TO RESIDENT ACCOUNT:' : 'TOTAL AMOUNT PAID:'}
                      </td>
                      <td className="p-2.5 text-right font-mono font-black text-[#10375C]">
                        {formatCurrency(completedReceipt.total)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </PrintTemplate>
            </div>
          </div>
        )}
      </Dialog>

      {cart.length > 0 && (
        <a
          href="#current-order"
          className="fixed inset-x-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-20 flex h-12 items-center justify-between rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-lg lg:hidden no-print"
        >
          <span>{cart.reduce((s, i) => s + i.qty, 0)} item{cart.reduce((s, i) => s + i.qty, 0) === 1 ? '' : 's'} · {formatCurrency(total)}</span>
          <span>View order ↓</span>
        </a>
      )}
      <CancelEntryDialog
        open={!!cancelTarget}
        onClose={() => setCancelTarget(null)}
        title={cancelTarget ? `Cancel order #${cancelTarget.id.slice(-6)}?` : 'Cancel order?'}
        description={cancelTarget ? (
          <>
            The {formatCurrency(cancelTarget.total)} sale will be marked as cancelled, its items put back into stock
            {cancelTarget.payment_mode === 'on_account'
              ? ' and the amount taken off the resident’s store account.'
              : ' and the money taken back out of the account it went into.'}
          </>
        ) : null}
        confirmLabel="Cancel sale"
        onConfirm={async (reason) => {
          if (!cancelTarget) return false
          try {
            await cancelSale(cancelTarget.id, reason)
            addToast({ type: 'success', title: 'Sale cancelled', description: 'Stock and money have been put back.' })
            return true
          } catch (err) {
            addToast({ type: 'error', title: 'Sale not cancelled', description: err instanceof Error ? err.message : 'Please try again.' })
            return false
          }
        }}
      />
    </div>
  )
}

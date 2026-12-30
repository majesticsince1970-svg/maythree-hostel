import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import * as api from '@/lib/api'
import { numberToWordsINR } from '@/lib/numberToWords'
import { currentMonthIST, todayIST, HOSTEL_TIME_ZONE } from '@/lib/utils'
import { buildRentLedger, ledgerOwed, nextDueDate, type RentChange } from '@/lib/rentLedger'
import type {
  Application, Bed, Room, RoomType, Flat, Resident, Payment,
  ExpenseHead, Expense, CashAccount, CashTransaction, CashAccountKind,
  Product, Vendor, Sale, SaleItem, StockMovement, StockPurchase, StockCount,
  DashboardStats, RentDueView, ApplicationStatus, BedStatus, StaffProfile, SalePaymentMode,
  VacatedResident, SettlementType, PaymentMode, RentBreakdownItem, DeductionItem, CheckoutReceipt,
  AttendanceMovement, Document as ApplicantDocument, StaffRole, StoreAccountPayment, BedReservation, BedTransfer,
  CapitalParty, CapitalEntry, CapitalEntryKind, CapitalPartyType, GstSettings,
} from '@/types/database'

/**
 * Hostel data for signed-in staff.
 *
 * The database is the single source of truth: this provider loads it with react-query, keeps it
 * fresh (live updates, refetch on focus, periodic refresh) and exposes one async function per
 * operation. Nothing is kept in browser storage, so every device shows the same records.
 *
 * (The file and hook keep their original names so the screens did not have to be renamed.)
 */

export interface VacateResidentParams {
  residentId: string
  vacateDate: string
  reason?: string
  notes?: string
  pendingDues: number
  depositAmount: number
  deductions: number
  deductionReason?: string
  deductionsBreakdown?: DeductionItem[]
  rentBreakdown?: RentBreakdownItem[]
  settlementAmount: number
  settlementType: SettlementType
  accountId: string
  paymentMode?: PaymentMode
  advanceStatus?: 'Returned' | 'Adjusted'
  processedBy?: string
}

type DataGroup = 'core' | 'money' | 'store' | 'attendance' | 'ledger'

/** Which part of the cache a changed table belongs to (used for live updates). */
const TABLE_GROUP: Record<string, DataGroup> = {
  room_types: 'core', flats: 'core', rooms: 'core', beds: 'core', applications: 'core', documents: 'core',
  residents: 'core', staff_profiles: 'core', app_settings: 'core', bed_reservations: 'core', bed_transfers: 'core',
  payments: 'money', expenses: 'money', vendors: 'money', cash_accounts: 'money', cash_transactions: 'money',
  vacated_residents: 'money', checkout_receipts: 'money', store_account_payments: 'money', resident_rent_changes: 'money',
  capital_parties: 'money', capital_entries: 'money',
  products: 'store', sales: 'store', sale_items: 'store', stock_movements: 'store', stock_purchases: 'store',
  stock_purchase_items: 'store', stock_counts: 'store',
  attendance_movements: 'attendance',
  // The books are read on demand by the accounts screens (src/lib/useLedger.ts)
  ledger_accounts: 'ledger', journal_entries: 'ledger',
}

const EMPTY_CORE: api.CoreData = {
  roomTypes: [], flats: [], rooms: [], beds: [], applications: [], documentIndex: [], residents: [],
  staff: [], settings: [], residentDirectory: [], bedReservations: [], bedTransfers: [],
}
const EMPTY_MONEY: api.MoneyData = {
  payments: [], vendors: [], expenses: [], cashAccounts: [], balances: [],
  cashTransactions: [], vacatedResidents: [], checkoutReceipts: [], storeAccountPayments: [], rentChanges: [],
  capitalParties: [], capitalEntries: [],
}
const EMPTY_STORE: api.StoreData = {
  products: [], stockLevels: [], sales: [], saleItems: [], stockMovements: [], stockPurchases: [],
  stockPurchaseItems: [], stockCounts: [],
}
const EMPTY_ATTENDANCE: api.AttendanceRow[] = []
const EMPTY_HEADS: ExpenseHead[] = []

export type ResidentWithAdvance = Resident & { advance_received?: boolean }

interface DemoDataContextType {
  isDemoMode: boolean
  /** True until the first load of the hostel's data has finished. */
  isLoading: boolean
  /** Set when the data could not be loaded (for example, no internet). */
  loadError: string | null
  reload: () => Promise<void>
  // Read
  roomTypes: RoomType[]
  flats: Flat[]
  rooms: Room[]
  beds: Bed[]
  applications: Application[]
  residents: ResidentWithAdvance[]
  payments: Payment[]
  /** Expense accounts from the Chart of Accounts, in code order, closed ones included */
  expenseHeads: ExpenseHead[]
  /** Reads the expense heads again from the database */
  reloadExpenseHeads: () => Promise<void>
  vendors: Vendor[]
  expenses: Expense[]
  cashAccounts: CashAccount[]
  cashTransactions: CashTransaction[]
  products: Product[]
  sales: Sale[]
  stockMovements: StockMovement[]
  stockPurchases: StockPurchase[]
  stockCounts: StockCount[]
  staffList: StaffProfile[]
  acRooms: Set<string>
  acRentPerHead: number
  vacatedResidents: VacatedResident[]
  checkoutReceipts: CheckoutReceipt[]
  checkoutRentRule: 'per_day' | 'full_month'
  setCheckoutRentRule: (rule: 'per_day' | 'full_month') => Promise<void>
  /** When true an admission is refused without an advance; when false the advance is optional */
  requireAdvanceOnAdmission: boolean
  setRequireAdvanceOnAdmission: (required: boolean) => Promise<void>
  accountByKind: (kind: CashAccountKind) => CashAccount | undefined
  // Attendance
  attendanceLogs: AttendanceMovement[]
  attendanceStats: { totalResidents: number; insideHostel: number; outsideHostel: number }
  recordAttendanceMovement: (residentId: string, direction: 'IN' | 'OUT', note?: string, recordedBy?: string) => Promise<void>
  getResidentAttendanceStatus: (residentId: string) => { status: 'IN' | 'OUT'; lastTime: string; note?: string }
  // Computed
  dashboardStats: DashboardStats
  rentDueList: RentDueView[]
  /** Rent receipts an admin deleted. They are kept for the record; `payments` never includes them. */
  deletedPayments: Payment[]
  /** Store sales an admin cancelled. `sales` never includes these. */
  cancelledSales: Sale[]
  storeAccountPayments: StoreAccountPayment[]
  /** What a resident still owes the store for purchases billed to her account */
  storeDueFor: (residentId: string) => number
  /** Rent changes recorded for a resident after admission (empty when her rent never changed) */
  rentChangesFor: (residentId: string) => RentChange[]
  /** Refundable advances currently held for residents who are staying */
  advancesHeld: number
  // Applications
  refreshApplications: () => Promise<void>
  loadApplicationDocuments: (applicationId: string) => Promise<void>
  updateApplicationStatus: (id: string, status: ApplicationStatus, note?: string) => Promise<void>
  updateApplicationDetails: (id: string, details: Partial<Application>) => Promise<void>
  // Beds and residents
  allocateBed: (
    applicationId: string, bedId: string, checkInDate: string, depositAmount: number,
    monthlyRent: number, advanceReceived?: boolean, advanceAccountId?: string
  ) => Promise<void>
  vacateResident: (params: VacateResidentParams) => Promise<{ receipt: CheckoutReceipt }>
  resetResidentPin: (residentId: string) => Promise<string>
  markAdvanceReceived: (residentId: string, accountId?: string) => Promise<void>
  changeResidentRent: (residentId: string, newRent: number, effectiveMonth: string) => Promise<void>
  /** Admin only: correct a joining date; her rent periods and due day follow it */
  changeJoinDate: (residentId: string, joinDate: string, reason?: string | null) => Promise<void>
  // Capital, loans and GST (accounts department)
  capitalParties: CapitalParty[]
  capitalEntries: CapitalEntry[]
  saveCapitalParty: (args: { id?: string | null; name: string; partyType: CapitalPartyType; phone?: string | null; note?: string | null }) => Promise<void>
  recordCapitalEntry: (args: {
    partyId: string; kind: CapitalEntryKind; entryDate: string; amount: number; accountId: string
    reference?: string | null; note?: string | null
  }) => Promise<CapitalEntry>
  cancelCapitalEntry: (entryId: string, reason: string) => Promise<void>
  gstSettings: GstSettings
  saveGstSettings: (settings: GstSettings) => Promise<void>
  setProductGst: (productId: string, hsnCode: string | null, gstRate: number) => Promise<void>
  setVendorGstin: (vendorId: string, gstin: string | null) => Promise<void>
  setBillGst: (args: {
    billType: 'expense' | 'purchase'; billId: string; gstAmount: number; gstRate: number | null
    isIgst: boolean; itcEligible: boolean; supplierGstin: string | null
  }) => Promise<void>
  /** Beds held for people who will join later (active only) */
  bedReservations: BedReservation[]
  reservationForBed: (bedId: string) => BedReservation | undefined
  reserveBed: (args: {
    bedId: string; applicationId?: string | null; guestName?: string | null; guestPhone?: string | null
    expectedJoinDate: string; note?: string | null
  }) => Promise<void>
  cancelBedReservation: (reservationId: string, reason?: string | null) => Promise<void>
  /** Past moves of a resident between beds, newest first */
  transfersFor: (residentId: string) => BedTransfer[]
  bedTransfers: BedTransfer[]
  transferResident: (residentId: string, newBedId: string, newRent?: number | null, note?: string | null) => Promise<void>
  /** The usual monthly rent for a bed: its room type's rate, or the AC rate for an AC room */
  usualRentForBed: (bedId: string) => number
  setResidentNotice: (residentId: string, onNotice: boolean, expectedDate?: string | null) => Promise<void>
  updateBedStatus: (bedId: string, status: BedStatus) => Promise<void>
  // Money
  addPayment: (payment: { resident_id: string; period_month: string; amount: number; mode: PaymentMode; reference: string | null; paid_on: string | null }) => Promise<Payment>
  addExpense: (expense: {
    expense_date: string; ledger_account_id: string; vendor_id: string | null; description: string
    amount: number; paid_from: string; bill_no: string | null
  }) => Promise<void>
  /** Admin only: delete a rent receipt. Her dues are worked out again and any money it brought in is reversed. */
  deletePayment: (paymentId: string, reason?: string | null) => Promise<void>
  cancelExpense: (expenseId: string, reason: string) => Promise<void>
  settleStoreAccount: (residentId: string, amount: number, mode: 'cash' | 'UPI', reference?: string | null) => Promise<number>
  topUpCash: (targetAccountId: string, amount: number, sourceAccountId?: string, note?: string) => Promise<void>
  recordCashCount: (accountId: string, countedAmount: number, note?: string) => Promise<number>
  // Store
  addProduct: (product: Omit<Product, 'id'>) => Promise<Product>
  updateProduct: (id: string, changes: Partial<Product>) => Promise<void>
  addVendor: (vendor: { name: string; phone?: string }) => Promise<Vendor>
  recordSale: (items: { productId: string; qty: number; unitPrice: number }[], paymentMode: SalePaymentMode, residentId?: string | null) => Promise<Sale>
  recordPurchase: (vendorId: string | null, invoiceNo: string, paidFrom: string, items: { productId: string; qty: number; unitCost: number }[], purchasedOn?: string) => Promise<void>
  recordStockAdjustment: (productId: string, countedQty: number, reason: string) => Promise<void>
  recordDamageExpiry: (productId: string, qty: number, type: 'damage' | 'expiry', reason: string) => Promise<void>
  cancelSale: (saleId: string, reason: string) => Promise<void>
  // Settings
  updateRoomType: (id: string, changes: Partial<RoomType>) => Promise<void>
  updateRoomConfig: (roomId: string, changes: { room_type_id?: string }) => Promise<void>
  addBedToRoom: (roomId: string) => Promise<void>
  removeBedFromRoom: (bedId: string) => Promise<void>
  toggleRoomAC: (roomId: string) => Promise<void>
  // Staff accounts
  addStaff: (staff: { name: string; email: string; role: StaffRole; password: string }) => Promise<void>
  updateStaff: (userId: string, changes: { name?: string; email?: string; role?: StaffRole }) => Promise<void>
  setStaffPassword: (userId: string, password: string) => Promise<void>
  removeStaff: (userId: string) => Promise<void>
}

const DemoDataContext = createContext<DemoDataContextType | undefined>(undefined)

function formatMovementTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('en-IN', {
    timeZone: HOSTEL_TIME_ZONE, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true,
  })
}

export function DemoDataProvider({ children }: { children: React.ReactNode }) {
  const { session, profile } = useAuth()
  const queryClient = useQueryClient()
  const userId = session?.user?.id
  const enabled = !!userId && !!profile

  const common = { enabled, staleTime: 15_000, refetchOnWindowFocus: true, retry: 1 } as const
  const coreQuery = useQuery({ queryKey: ['hostel', 'core', userId], queryFn: api.fetchCore, refetchInterval: 60_000, ...common })
  const moneyQuery = useQuery({ queryKey: ['hostel', 'money', userId], queryFn: api.fetchMoney, refetchInterval: 60_000, ...common })
  const storeQuery = useQuery({ queryKey: ['hostel', 'store', userId], queryFn: api.fetchStore, refetchInterval: 120_000, ...common })
  const attendanceQuery = useQuery({ queryKey: ['hostel', 'attendance', userId], queryFn: api.fetchAttendance, refetchInterval: 30_000, ...common })

  // Read straight from the Chart of Accounts. The key sits under 'ledger', so adding or closing a head
  // on any device refreshes this list with the rest of the books.
  const headsQuery = useQuery({
    queryKey: ['hostel', 'ledger', 'expense-heads', userId], queryFn: api.fetchExpenseHeads, refetchInterval: 60_000, ...common, staleTime: 0,
  })
  const refetchHeads = headsQuery.refetch
  const reloadExpenseHeads = useCallback(async () => { await refetchHeads() }, [refetchHeads])

  const core = coreQuery.data ?? EMPTY_CORE
  const money = moneyQuery.data ?? EMPTY_MONEY
  const store = storeQuery.data ?? EMPTY_STORE
  const attendanceRows = attendanceQuery.data ?? EMPTY_ATTENDANCE
  const expenseHeads = headsQuery.data ?? EMPTY_HEADS

  // Uploaded files are fetched per application when its details are opened
  const [documentContent, setDocumentContent] = useState<Record<string, ApplicantDocument[]>>({})

  const refresh = useCallback(async (...groups: DataGroup[]) => {
    await Promise.all(groups.map(group => queryClient.invalidateQueries({ queryKey: ['hostel', group] })))
  }, [queryClient])

  // Nothing from a previous login may remain once someone signs out
  useEffect(() => {
    if (!userId) {
      queryClient.removeQueries({ queryKey: ['hostel'] })
      setDocumentContent({})
    }
  }, [userId, queryClient])

  // ── Live updates: any change made on another device refreshes the affected data here ──
  const pendingGroups = useRef(new Set<DataGroup>())
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (!enabled) return
    const channel = supabase
      .channel('hostel-live')
      .on('postgres_changes', { event: '*', schema: 'public' }, (payload) => {
        const group = TABLE_GROUP[payload.table]
        if (!group) return
        pendingGroups.current.add(group)
        if (flushTimer.current) return
        flushTimer.current = setTimeout(() => {
          const groups = Array.from(pendingGroups.current)
          pendingGroups.current.clear()
          flushTimer.current = null
          void refresh(...groups)
        }, 800)
      })
      .subscribe()
    return () => {
      if (flushTimer.current) {
        clearTimeout(flushTimer.current)
        flushTimer.current = null
      }
      void supabase.removeChannel(channel)
    }
  }, [enabled, refresh])

  // ───────────────────────────── Derived collections ─────────────────────────────

  const roomTypes = core.roomTypes
  const flats = core.flats

  const rooms = useMemo<Room[]>(() => {
    const typeById = new Map(roomTypes.map(rt => [rt.id, rt]))
    const flatById = new Map(flats.map(f => [f.id, f]))
    return core.rooms.map(r => ({
      ...r,
      room_type: typeById.get(r.room_type_id),
      flat: r.flat_id ? flatById.get(r.flat_id) : undefined,
    }))
  }, [core.rooms, roomTypes, flats])

  const acRooms = useMemo(() => new Set(core.rooms.filter(r => r.has_ac).map(r => r.id)), [core.rooms])

  const settings = useMemo(() => new Map(core.settings.map(s => [s.key, s.value])), [core.settings])
  const checkoutRentRule: 'per_day' | 'full_month' = settings.get('checkout_rent_rule') === 'full_month' ? 'full_month' : 'per_day'
  const acRentPerHead = Number(settings.get('ac_rent_per_head')) || 13000
  const requireAdvanceOnAdmission = settings.get('require_advance_on_admission') === true
  const gstSettings = useMemo<GstSettings>(() => {
    const raw = (settings.get('gst_settings') || {}) as Partial<GstSettings>
    return {
      registered: raw.registered === true,
      gstin: raw.gstin || null,
      legal_name: raw.legal_name || null,
      rent_gst_rate: Number(raw.rent_gst_rate) || 0,
      rent_sac: raw.rent_sac || '9963',
    }
  }, [settings])
  const usualRentForBed = useCallback((bedId: string) => {
    const bed = core.beds.find(b => b.id === bedId)
    const room = core.rooms.find(r => r.id === bed?.room_id)
    if (!room) return 0
    if (room.has_ac) return acRentPerHead
    return Number(core.roomTypes.find(t => t.id === room.room_type_id)?.rent_per_head) || 0
  }, [core.beds, core.rooms, core.roomTypes, acRentPerHead])

  // Occupancy is computed per bed from the residents who hold it, never trusted from a stored flag
  const bedReservations = useMemo(() => core.bedReservations.filter(r => r.status === 'active'), [core.bedReservations])
  const reservationByBed = useMemo(() => new Map(bedReservations.map(r => [r.bed_id, r])), [bedReservations])
  const reservationForBed = useCallback((bedId: string) => reservationByBed.get(bedId), [reservationByBed])

  // A bed that is held shows as occupied, and one with an open reservation shows as reserved
  const beds = useMemo<Bed[]>(() => {
    const held = new Set(core.residents.filter(r => r.status === 'active' || r.status === 'notice').map(r => r.bed_id))
    return core.beds.map(b => {
      const status: BedStatus = held.has(b.id) ? 'occupied'
        : reservationByBed.has(b.id) && b.status !== 'maintenance' ? 'reserved'
        : b.status === 'reserved' ? 'available'
        : b.status
      return status === b.status ? b : { ...b, status }
    })
  }, [core.beds, core.residents, reservationByBed])

  const transfersByResident = useMemo(() => {
    const map = new Map<string, BedTransfer[]>()
    for (const t of core.bedTransfers) map.set(t.resident_id, [...(map.get(t.resident_id) || []), t])
    return map
  }, [core.bedTransfers])
  const transfersFor = useCallback((residentId: string) => transfersByResident.get(residentId) || [], [transfersByResident])

  const applications = useMemo<Application[]>(() => {
    const index = new Map<string, ApplicantDocument[]>()
    for (const doc of core.documentIndex) {
      const list = index.get(doc.application_id) || []
      list.push({ ...doc, storage_path: '' })
      index.set(doc.application_id, list)
    }
    const typeById = new Map(roomTypes.map(rt => [rt.id, rt]))
    return core.applications.map(app => {
      const listed = index.get(app.id) || []
      const loaded = documentContent[app.id]
      const documents = loaded
        ? listed.map(d => loaded.find(l => l.kind === d.kind) || d)
        : listed
      return {
        ...app,
        documents,
        preferred_room_type: app.preferred_room_type_id ? typeById.get(app.preferred_room_type_id) : undefined,
      }
    })
  }, [core.applications, core.documentIndex, documentContent, roomTypes])

  const residents = useMemo<ResidentWithAdvance[]>(() => {
    const appById = new Map(applications.map(a => [a.id, a]))
    const bedById = new Map(beds.map(b => [b.id, b]))
    const roomById = new Map(rooms.map(r => [r.id, r]))
    const full: ResidentWithAdvance[] = core.residents.map(r => {
      const bed = bedById.get(r.bed_id)
      return {
        ...r,
        monthly_rent: Number(r.monthly_rent),
        deposit_amount: Number(r.deposit_amount),
        pin: r.pin || undefined,
        pin_active: r.pin_active ?? true,
        application: appById.get(r.application_id),
        bed: bed ? { ...bed, room: roomById.get(bed.room_id) } : undefined,
      }
    })
    if (full.length > 0) return full
    // Store staff cannot read resident records; they get names and rooms only, to bill on account
    return core.residentDirectory.map(d => ({
      id: d.resident_id,
      application_id: '',
      bed_id: '',
      check_in_date: '',
      check_out_date: null,
      monthly_rent: 0,
      deposit_amount: 0,
      status: 'active' as const,
      application: { full_name: d.full_name, phone: '' } as Application,
      bed: { id: '', room_id: '', bed_label: d.bed_label, status: 'occupied' as BedStatus, room: { room_no: d.room_no } as Room },
    }))
  }, [core.residents, core.residentDirectory, applications, beds, rooms])

  const staffList = useMemo<StaffProfile[]>(() => core.staff.map(api.toStaffProfile), [core.staff])

  // Cancelled receipts stay on record but never count as rent paid
  const allPayments = useMemo<Payment[]>(() => money.payments.map(api.toPayment), [money.payments])
  const payments = useMemo(() => allPayments.filter(p => !p.voided_at), [allPayments])
  const deletedPayments = useMemo(() => allPayments.filter(p => p.voided_at), [allPayments])

  const rentChangesByResident = useMemo(() => {
    const map = new Map<string, RentChange[]>()
    for (const change of money.rentChanges) {
      const list = map.get(change.resident_id) || []
      list.push({ effective_month: change.effective_month, monthly_rent: change.monthly_rent })
      map.set(change.resident_id, list)
    }
    return map
  }, [money.rentChanges])
  const rentChangesFor = useCallback((residentId: string) => rentChangesByResident.get(residentId) || [], [rentChangesByResident])

  const expenses = useMemo<Expense[]>(() => {
    const headById = new Map(expenseHeads.map(h => [h.id, h]))
    const vendorById = new Map(money.vendors.map(v => [v.id, v]))
    return money.expenses.map(e => {
      const { recorded_by_name, ...rest } = e
      return {
        ...rest,
        amount: Number(e.amount),
        recorded_by: recorded_by_name || 'Staff',
        head: headById.get(e.ledger_account_id),
        vendor: e.vendor_id ? vendorById.get(e.vendor_id) : undefined,
      }
    })
  }, [money.expenses, expenseHeads, money.vendors])

  const cashAccounts = useMemo<CashAccount[]>(() => {
    const balanceById = new Map(money.balances.map(b => [b.account_id, Number(b.balance)]))
    // Fixed order: cash first, then bank and UPI
    const order: CashAccountKind[] = ['petty_cash', 'store_counter', 'rent_collection', 'bank', 'upi']
    return money.cashAccounts
      .map(a => ({ ...a, float_limit: a.float_limit === null ? null : Number(a.float_limit), balance: balanceById.get(a.id) ?? 0 }))
      .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
  }, [money.cashAccounts, money.balances])

  const accountByKind = useCallback(
    (kind: CashAccountKind) => cashAccounts.find(a => a.kind === kind),
    [cashAccounts]
  )

  const cashTransactions = useMemo<CashTransaction[]>(() => money.cashTransactions.map(t => {
    const { recorded_by_name, created_at: _created, ...rest } = t
    return { ...rest, amount: Number(t.amount), recorded_by: recorded_by_name || 'Staff' }
  }), [money.cashTransactions])

  const products = useMemo<Product[]>(() => {
    const stockById = new Map(store.stockLevels.map(s => [s.product_id, Number(s.stock_on_hand)]))
    return store.products.map(p => ({
      ...p,
      cost_price: Number(p.cost_price),
      selling_price: Number(p.selling_price),
      stock_on_hand: stockById.get(p.id) ?? 0,
    }))
  }, [store.products, store.stockLevels])

  const allSales = useMemo<Sale[]>(() => {
    const productById = new Map(products.map(p => [p.id, p]))
    const itemsBySale = new Map<string, SaleItem[]>()
    for (const item of store.saleItems) {
      const list = itemsBySale.get(item.sale_id) || []
      list.push({ ...item, unit_price: Number(item.unit_price), unit_cost: Number(item.unit_cost), product: productById.get(item.product_id) })
      itemsBySale.set(item.sale_id, list)
    }
    return store.sales.map(s => {
      const { sold_by_name, created_at: _created, ...rest } = s
      return { ...rest, total: Number(s.total), sold_by: sold_by_name || 'Staff', items: itemsBySale.get(s.id) || [] }
    })
  }, [store.sales, store.saleItems, products])
  // Cancelled sales stay on record but never count as sales or as money owed
  const sales = useMemo(() => allSales.filter(s => !s.voided_at), [allSales])
  const cancelledSales = useMemo(() => allSales.filter(s => s.voided_at), [allSales])

  // Store account: purchases billed to a resident, less what she has paid against them
  const storeDueByResident = useMemo(() => {
    const due = new Map<string, number>()
    for (const sale of sales) {
      if (sale.payment_mode === 'on_account' && sale.resident_id) due.set(sale.resident_id, (due.get(sale.resident_id) || 0) + sale.total)
    }
    for (const payment of money.storeAccountPayments) {
      due.set(payment.resident_id, (due.get(payment.resident_id) || 0) - payment.amount)
    }
    return due
  }, [sales, money.storeAccountPayments])
  const storeDueFor = useCallback((residentId: string) => Math.max(0, storeDueByResident.get(residentId) || 0), [storeDueByResident])

  const stockPurchases = useMemo<StockPurchase[]>(() => {
    const productById = new Map(products.map(p => [p.id, p]))
    const vendorById = new Map(money.vendors.map(v => [v.id, v]))
    return store.stockPurchases.map(p => ({
      id: p.id,
      purchase_date: p.purchase_date,
      vendor_id: p.vendor_id,
      invoice_no: p.invoice_no,
      paid_from: p.paid_from,
      gst_amount: Number(p.gst_amount) || 0,
      gst_rate: p.gst_rate ?? null,
      is_igst: p.is_igst === true,
      itc_eligible: p.itc_eligible === true,
      supplier_gstin: p.supplier_gstin || null,
      gst_updated_by_name: p.gst_updated_by_name || null,
      vendor: p.vendor_id ? vendorById.get(p.vendor_id) : undefined,
      items: store.stockPurchaseItems
        .filter(i => i.purchase_id === p.id)
        .map(i => ({ ...i, unit_cost: Number(i.unit_cost), product: productById.get(i.product_id) })),
    }))
  }, [store.stockPurchases, store.stockPurchaseItems, products, money.vendors])

  const stockMovements = store.stockMovements as StockMovement[]
  const stockCounts = store.stockCounts

  // ───────────────────────────── Attendance ─────────────────────────────

  const attendanceLogs = useMemo<AttendanceMovement[]>(() => {
    const residentById = new Map(residents.map(r => [r.id, r]))
    return attendanceRows.map(row => {
      const resident = residentById.get(row.resident_id)
      return {
        id: row.id,
        resident_id: row.resident_id,
        resident_name: resident?.application?.full_name || 'Resident',
        room_no: resident?.bed?.room?.room_no || '—',
        bed_label: resident?.bed?.bed_label,
        direction: row.direction,
        time: formatMovementTime(row.moved_at),
        note: row.note || undefined,
        recorded_by: row.recorded_by_name || 'Staff',
      }
    })
  }, [attendanceRows, residents])

  // The newest movement of each resident decides whether she is in or out
  const latestMovement = useMemo(() => {
    const latest = new Map<string, AttendanceMovement>()
    for (const movement of attendanceLogs) {
      if (!latest.has(movement.resident_id)) latest.set(movement.resident_id, movement)
    }
    return latest
  }, [attendanceLogs])

  const getResidentAttendanceStatus = useCallback((residentId: string) => {
    const last = latestMovement.get(residentId)
    if (last) return { status: last.direction, lastTime: last.time, note: last.note }
    return { status: 'IN' as const, lastTime: 'Inside hostel', note: undefined }
  }, [latestMovement])

  const attendanceStats = useMemo(() => {
    const active = residents.filter(r => r.status === 'active' || r.status === 'notice')
    const outside = active.filter(r => latestMovement.get(r.id)?.direction === 'OUT').length
    return { totalResidents: active.length, insideHostel: active.length - outside, outsideHostel: outside }
  }, [residents, latestMovement])

  // ───────────────────────────── Computed summaries ─────────────────────────────

  const baseDashboardStats = useMemo<DashboardStats>(() => {
    const count = (status: BedStatus) => beds.filter(b => b.status === status).length
    const activeResidents = residents.filter(r => r.status === 'active' || r.status === 'notice')
    const month = currentMonthIST()
    const roomById = new Map(rooms.map(r => [r.id, r]))
    return {
      total_beds: beds.length,
      occupied: count('occupied'),
      vacant: count('available'),
      reserved: count('reserved'),
      maintenance: count('maintenance'),
      pending_applications: applications.filter(a => a.status === 'pending_approval' || a.status === 'submitted' || a.status === 'under_review').length,
      // filled in below from the rent ledger
      rent_due_this_month: 0,
      rent_collected_this_month: payments.filter(p => p.period_month === month).reduce((sum, p) => sum + p.amount, 0),
      total_residents: activeResidents.length,
      inside_hostel: attendanceStats.insideHostel,
      outside_hostel: attendanceStats.outsideHostel,
      admissions_possible: roomTypes.map(rt => ({
        category: rt.name,
        count: beds.filter(b => b.status === 'available' && roomById.get(b.room_id)?.room_type_id === rt.id).length,
      })),
    }
  }, [beds, rooms, roomTypes, applications, residents, payments, attendanceStats])

  // What every staying resident owes, period by period, worked out by the same ledger the checkout uses.
  // Rent runs from the day of the month she joined and falls due on that day.
  const rentDueList = useMemo<RentDueView[]>(() => {
    const month = currentMonthIST()
    const today = todayIST()
    return residents.filter(r => r.status === 'active' || r.status === 'notice').map(r => {
      const ledgerInput = {
        checkInDate: r.check_in_date,
        uptoDate: today < r.check_in_date ? r.check_in_date : today,
        monthlyRent: r.monthly_rent,
        rentChanges: rentChangesFor(r.id),
        rule: checkoutRentRule,
        payments: payments.filter(p => p.resident_id === r.id),
      }
      // The period that starts this month is listed even before its due day, so the month's
      // rent target is complete; it only counts as owed once it has started
      const ledger = buildRentLedger({ ...ledgerInput, leaving: false, includeThroughMonth: month })
      const thisMonth = ledger.find(row => row.month === month)
      const rentBalance = ledgerOwed(ledger)
      const monthsOwed = ledger.filter(row => row.balance > 0).map(row => ({ month: row.month, label: row.label, balance: row.balance, due_date: row.period_start }))
      const storeDues = storeDueFor(r.id)
      return {
        resident_id: r.id,
        resident_name: r.application?.full_name || 'Unknown',
        room_no: r.bed?.room?.room_no || '—',
        bed_label: r.bed?.bed_label || '—',
        period_month: month,
        rent_due: thisMonth?.rent_due ?? 0,
        paid: thisMonth?.amount_paid ?? 0,
        rent_balance: rentBalance,
        arrears: rentBalance - (thisMonth?.balance ?? 0),
        months_owed: monthsOwed,
        next_due_date: nextDueDate(ledgerInput),
        due_day: Number(r.check_in_date.slice(8, 10)) || 1,
        balance: rentBalance + storeDues,
        store_dues: storeDues,
        phone: r.application?.phone || '',
      }
    })
  }, [residents, payments, rentChangesFor, storeDueFor, checkoutRentRule])

  // This month's rent target: what staying residents owe for the month, plus rent already collected
  // for it from residents who have since left
  const dashboardStats = useMemo<DashboardStats>(() => {
    const month = currentMonthIST()
    const staying = new Set(rentDueList.map(d => d.resident_id))
    const dueFromStaying = rentDueList.reduce((sum, d) => sum + d.rent_due, 0)
    const collectedFromLeft = payments
      .filter(p => p.period_month === month && !staying.has(p.resident_id))
      .reduce((sum, p) => sum + p.amount, 0)
    return { ...baseDashboardStats, rent_due_this_month: dueFromStaying + collectedFromLeft }
  }, [baseDashboardStats, rentDueList, payments])

  // Refundable advances held for residents who are staying. This money sits in the cash accounts
  // but is owed back, so it is shown apart from income.
  const advancesHeld = useMemo(() => residents
    .filter(r => (r.status === 'active' || r.status === 'notice') && r.advance_received !== false)
    .reduce((sum, r) => sum + (r.deposit_amount || 0), 0), [residents])

  // ───────────────────────────── Operations ─────────────────────────────

  const reload = useCallback(() => refresh('core', 'money', 'store', 'attendance'), [refresh])
  const refreshApplications = useCallback(() => refresh('core'), [refresh])

  const loadApplicationDocuments = useCallback(async (applicationId: string) => {
    try {
      const docs = await api.fetchApplicationDocuments(applicationId)
      setDocumentContent(prev => ({ ...prev, [applicationId]: docs }))
    } catch (err) {
      console.warn('[Documents] Could not load documents for application', applicationId, err)
    }
  }, [])

  const updateApplicationStatus = useCallback(async (id: string, status: ApplicationStatus, note?: string) => {
    await api.setApplicationStatus(id, status, note, userId)
    await refresh('core')
  }, [refresh, userId])

  const updateApplicationDetails = useCallback(async (id: string, details: Partial<Application>) => {
    const { documents: _documents, preferred_room_type: _preferred, id: _id, ref_no: _ref, ...changes } = details
    await api.updateApplication(id, changes)
    await refresh('core')
  }, [refresh])

  const allocateBed = useCallback(async (
    applicationId: string, bedId: string, checkInDate: string, depositAmount: number,
    monthlyRent: number, advanceReceived = true, advanceAccountId?: string
  ) => {
    await api.admitResident({
      applicationId, bedId, checkInDate, monthlyRent, deposit: depositAmount,
      advanceReceived, advanceAccountId: advanceAccountId || null,
    })
    await refresh('core', 'money', 'attendance')
  }, [refresh])

  const vacateResident = useCallback(async (params: VacateResidentParams) => {
    const receipt = await api.vacateResident({
      residentId: params.residentId,
      vacateDate: params.vacateDate,
      reason: params.reason || null,
      notes: params.notes || null,
      pendingDues: params.pendingDues,
      deductions: params.deductions,
      settlementAmount: Math.abs(params.settlementAmount),
      settlementType: params.settlementType,
      accountId: params.accountId || null,
      paymentMode: params.paymentMode || 'cash',
      rentBreakdown: params.rentBreakdown || [],
      deductionsBreakdown: params.deductionsBreakdown || [],
      amountInWords: numberToWordsINR(Math.abs(params.settlementAmount)),
    })
    await refresh('core', 'money', 'attendance')
    return { receipt }
  }, [refresh])

  const resetResidentPin = useCallback(async (residentId: string) => {
    const pin = await api.resetResidentPin(residentId)
    await refresh('core')
    return pin
  }, [refresh])

  const markAdvanceReceived = useCallback(async (residentId: string, accountId?: string) => {
    await api.markAdvanceReceived(residentId, accountId || null)
    await refresh('core', 'money')
  }, [refresh])

  const updateBedStatus = useCallback(async (bedId: string, status: BedStatus) => {
    await api.updateBedStatus(bedId, status)
    await refresh('core')
  }, [refresh])

  const recordAttendanceMovement = useCallback(async (residentId: string, direction: 'IN' | 'OUT', note?: string, recordedBy?: string) => {
    const via = recordedBy && /kiosk/i.test(recordedBy) ? 'Entrance kiosk' : null
    await api.recordAttendance(residentId, direction, note || null, via)
    await refresh('attendance')
  }, [refresh])

  const addPayment = useCallback(async (payment: { resident_id: string; period_month: string; amount: number; mode: PaymentMode; reference: string | null; paid_on: string | null }) => {
    const saved = await api.recordRentPayment({
      residentId: payment.resident_id,
      periodMonth: payment.period_month,
      amount: payment.amount,
      mode: payment.mode,
      reference: payment.reference,
      paidOn: payment.paid_on,
    })
    await refresh('money')
    return saved
  }, [refresh])

  const addExpense = useCallback(async (expense: {
    expense_date: string; ledger_account_id: string; vendor_id: string | null; description: string
    amount: number; paid_from: string; bill_no: string | null
  }) => {
    await api.recordExpense({
      expenseDate: expense.expense_date,
      headId: expense.ledger_account_id,
      vendorId: expense.vendor_id,
      description: expense.description,
      amount: expense.amount,
      paidFrom: expense.paid_from,
      billNo: expense.bill_no,
    })
    await refresh('money')
  }, [refresh])

  const deletePayment = useCallback(async (paymentId: string, reason?: string | null) => {
    await api.deleteRentPayment(paymentId, reason || null)
    await refresh('money')
  }, [refresh])

  const cancelExpense = useCallback(async (expenseId: string, reason: string) => {
    await api.cancelExpense(expenseId, reason)
    await refresh('money')
  }, [refresh])

  const settleStoreAccount = useCallback(async (residentId: string, amount: number, mode: 'cash' | 'UPI', reference?: string | null) => {
    const left = await api.settleStoreAccount(residentId, amount, mode, reference || null)
    await refresh('money')
    return Number(left) || 0
  }, [refresh])

  const cancelSale = useCallback(async (saleId: string, reason: string) => {
    await api.voidSale(saleId, reason)
    await refresh('store', 'money')
  }, [refresh])

  const changeResidentRent = useCallback(async (residentId: string, newRent: number, effectiveMonth: string) => {
    await api.changeResidentRent(residentId, newRent, effectiveMonth)
    await refresh('core', 'money')
  }, [refresh])

  const changeJoinDate = useCallback(async (residentId: string, joinDate: string, reason?: string | null) => {
    await api.changeJoinDate(residentId, joinDate, reason || null)
    await refresh('core', 'money')
  }, [refresh])

  const saveCapitalParty = useCallback(async (args: { id?: string | null; name: string; partyType: CapitalPartyType; phone?: string | null; note?: string | null }) => {
    await api.saveCapitalParty({ id: args.id || null, name: args.name, partyType: args.partyType, phone: args.phone || null, note: args.note || null })
    await refresh('money')
  }, [refresh])

  const recordCapitalEntry = useCallback(async (args: {
    partyId: string; kind: CapitalEntryKind; entryDate: string; amount: number; accountId: string
    reference?: string | null; note?: string | null
  }) => {
    const entry = await api.recordCapitalEntry({ ...args, reference: args.reference || null, note: args.note || null })
    await refresh('money')
    return { ...entry, amount: Number(entry.amount) }
  }, [refresh])

  const cancelCapitalEntry = useCallback(async (entryId: string, reason: string) => {
    await api.cancelCapitalEntry(entryId, reason)
    await refresh('money')
  }, [refresh])

  const saveGstSettings = useCallback(async (next: GstSettings) => {
    await api.saveGstSettings(next)
    await refresh('core')
  }, [refresh])

  const setProductGst = useCallback(async (productId: string, hsnCode: string | null, gstRate: number) => {
    await api.setProductGst(productId, hsnCode, gstRate)
    await refresh('store')
  }, [refresh])

  const setVendorGstin = useCallback(async (vendorId: string, gstin: string | null) => {
    await api.setVendorGstin(vendorId, gstin)
    await refresh('money')
  }, [refresh])

  const setBillGst = useCallback(async (args: {
    billType: 'expense' | 'purchase'; billId: string; gstAmount: number; gstRate: number | null
    isIgst: boolean; itcEligible: boolean; supplierGstin: string | null
  }) => {
    await api.setBillGst(args)
    await refresh(args.billType === 'expense' ? 'money' : 'store')
  }, [refresh])

  const reserveBed = useCallback(async (args: {
    bedId: string; applicationId?: string | null; guestName?: string | null; guestPhone?: string | null
    expectedJoinDate: string; note?: string | null
  }) => {
    await api.reserveBed({
      bedId: args.bedId, applicationId: args.applicationId || null, guestName: args.guestName || null,
      guestPhone: args.guestPhone || null, expectedJoinDate: args.expectedJoinDate, note: args.note || null,
    })
    await refresh('core')
  }, [refresh])

  const cancelBedReservation = useCallback(async (reservationId: string, reason?: string | null) => {
    await api.cancelBedReservation(reservationId, reason || null)
    await refresh('core')
  }, [refresh])

  const transferResident = useCallback(async (residentId: string, newBedId: string, newRent?: number | null, note?: string | null) => {
    await api.transferResident(residentId, newBedId, newRent ?? null, note || null)
    await refresh('core', 'money')
  }, [refresh])

  const setResidentNotice = useCallback(async (residentId: string, onNotice: boolean, expectedDate?: string | null) => {
    await api.setResidentNotice(residentId, onNotice, expectedDate || null)
    await refresh('core')
  }, [refresh])

  const topUpCash = useCallback(async (targetAccountId: string, amount: number, sourceAccountId?: string, note?: string) => {
    await api.cashTopUp(targetAccountId, amount, sourceAccountId || null, note || null)
    await refresh('money')
  }, [refresh])

  const recordCashCount = useCallback(async (accountId: string, countedAmount: number, note?: string) => {
    const difference = await api.recordCashCount(accountId, countedAmount, note || null)
    await refresh('money')
    return Number(difference) || 0
  }, [refresh])

  const addProduct = useCallback(async (product: Omit<Product, 'id'>) => {
    const { stock_on_hand: _stock, ...row } = product
    const saved = await api.insertProduct(row)
    await refresh('store')
    return { ...saved, stock_on_hand: 0 }
  }, [refresh])

  const updateProduct = useCallback(async (id: string, changes: Partial<Product>) => {
    await api.updateProduct(id, changes)
    await refresh('store')
  }, [refresh])

  const addVendor = useCallback(async (vendor: { name: string; phone?: string }) => {
    const saved = await api.insertVendor(vendor)
    await refresh('money')
    return saved
  }, [refresh])

  const recordSale = useCallback(async (
    items: { productId: string; qty: number; unitPrice: number }[],
    paymentMode: SalePaymentMode,
    residentId?: string | null
  ): Promise<Sale> => {
    const saleId = await api.recordSale(items.map(i => ({ productId: i.productId, qty: i.qty })), paymentMode, residentId || null)
    await refresh('store', 'money')
    return {
      id: saleId,
      sale_date: todayIST(),
      sold_by: profile?.name || 'Staff',
      resident_id: residentId || null,
      payment_mode: paymentMode,
      total: items.reduce((sum, i) => sum + i.qty * i.unitPrice, 0),
    }
  }, [refresh, profile?.name])

  const recordPurchase = useCallback(async (
    vendorId: string | null, invoiceNo: string, paidFrom: string,
    items: { productId: string; qty: number; unitCost: number }[], purchasedOn?: string
  ) => {
    await api.recordPurchase({ vendorId, invoiceNo, paidFrom, items, purchaseDate: purchasedOn || null })
    await refresh('store', 'money')
  }, [refresh])

  const recordStockAdjustment = useCallback(async (productId: string, countedQty: number, reason: string) => {
    await api.recordStockCount(productId, countedQty, reason)
    await refresh('store')
  }, [refresh])

  const recordDamageExpiry = useCallback(async (productId: string, qty: number, type: 'damage' | 'expiry', reason: string) => {
    await api.recordStockWriteoff(productId, qty, type, reason)
    await refresh('store')
  }, [refresh])

  const updateRoomType = useCallback(async (id: string, changes: Partial<RoomType>) => {
    await api.updateRoomType(id, changes)
    await refresh('core')
  }, [refresh])

  const updateRoomConfig = useCallback(async (roomId: string, changes: { room_type_id?: string }) => {
    await api.updateRoom(roomId, changes)
    await refresh('core')
  }, [refresh])

  const addBedToRoom = useCallback(async (roomId: string) => {
    const used = new Set(core.beds.filter(b => b.room_id === roomId).map(b => b.bed_label))
    const label = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find(letter => !used.has(letter))
    if (!label) throw new Error('This room already has the maximum number of beds.')
    await api.insertBed(roomId, label)
    await refresh('core')
  }, [core.beds, refresh])

  const removeBedFromRoom = useCallback(async (bedId: string) => {
    await api.deleteVacantBed(bedId)
    await refresh('core')
  }, [refresh])

  const toggleRoomAC = useCallback(async (roomId: string) => {
    const room = core.rooms.find(r => r.id === roomId)
    if (!room) throw new Error('This room could not be found.')
    await api.updateRoom(roomId, { has_ac: !room.has_ac })
    await refresh('core')
  }, [core.rooms, refresh])

  const setCheckoutRentRule = useCallback(async (rule: 'per_day' | 'full_month') => {
    await api.saveSetting('checkout_rent_rule', rule, userId)
    await refresh('core')
  }, [refresh, userId])

  const setRequireAdvanceOnAdmission = useCallback(async (required: boolean) => {
    await api.saveSetting('require_advance_on_admission', required, userId)
    await refresh('core')
  }, [refresh, userId])

  const addStaff = useCallback(async (staff: { name: string; email: string; role: StaffRole; password: string }) => {
    await api.staffAdmin({ action: 'create', ...staff })
    await refresh('core')
  }, [refresh])

  const updateStaff = useCallback(async (staffUserId: string, changes: { name?: string; email?: string; role?: StaffRole }) => {
    await api.staffAdmin({ action: 'update', user_id: staffUserId, ...changes })
    await refresh('core')
  }, [refresh])

  const setStaffPassword = useCallback(async (staffUserId: string, password: string) => {
    await api.staffAdmin({ action: 'set_password', user_id: staffUserId, password })
    await refresh('core')
  }, [refresh])

  const removeStaff = useCallback(async (staffUserId: string) => {
    await api.staffAdmin({ action: 'delete', user_id: staffUserId })
    await refresh('core')
  }, [refresh])

  const firstError = coreQuery.error || moneyQuery.error || storeQuery.error || attendanceQuery.error || headsQuery.error
  const value: DemoDataContextType = {
    isDemoMode: false,
    isLoading: enabled && (coreQuery.isPending || moneyQuery.isPending || storeQuery.isPending),
    loadError: firstError ? api.describeError(firstError) : null,
    reload,
    roomTypes, flats, rooms, beds, applications, residents, payments,
    expenseHeads, reloadExpenseHeads,
    vendors: money.vendors,
    expenses, cashAccounts, cashTransactions, products, sales, stockMovements, stockPurchases, stockCounts,
    staffList, acRooms, acRentPerHead,
    vacatedResidents: money.vacatedResidents,
    checkoutReceipts: money.checkoutReceipts,
    checkoutRentRule, setCheckoutRentRule, requireAdvanceOnAdmission, setRequireAdvanceOnAdmission, accountByKind,
    attendanceLogs, attendanceStats, recordAttendanceMovement, getResidentAttendanceStatus,
    dashboardStats, rentDueList, deletedPayments, cancelledSales,
    storeAccountPayments: money.storeAccountPayments, storeDueFor, rentChangesFor, advancesHeld,
    refreshApplications, loadApplicationDocuments, updateApplicationStatus, updateApplicationDetails,
    allocateBed, vacateResident, resetResidentPin, markAdvanceReceived, changeResidentRent, changeJoinDate, setResidentNotice, updateBedStatus,
    bedReservations, reservationForBed, reserveBed, cancelBedReservation, transfersFor, bedTransfers: core.bedTransfers, transferResident, usualRentForBed,
    capitalParties: money.capitalParties, capitalEntries: money.capitalEntries, saveCapitalParty, recordCapitalEntry, cancelCapitalEntry,
    gstSettings, saveGstSettings, setProductGst, setVendorGstin, setBillGst,
    addPayment, addExpense, deletePayment, cancelExpense, settleStoreAccount, topUpCash, recordCashCount,
    addProduct, updateProduct, addVendor, recordSale, recordPurchase, recordStockAdjustment, recordDamageExpiry, cancelSale,
    updateRoomType, updateRoomConfig, addBedToRoom, removeBedFromRoom, toggleRoomAC,
    addStaff, updateStaff, setStaffPassword, removeStaff,
  }

  return <DemoDataContext.Provider value={value}>{children}</DemoDataContext.Provider>
}

export function useDemoData() {
  const context = useContext(DemoDataContext)
  if (!context) throw new Error('useDemoData must be used within a DemoDataProvider')
  return context
}

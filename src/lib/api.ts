import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import type {
  Application, Bed, Room, RoomType, Flat, Payment, ExpenseHead, Vendor, CashAccount,
  Product, StockPurchaseItem, SaleItem, StockMovement, StockCount, VacatedResident,
  CheckoutReceipt, StaffProfile, Document as ApplicantDocument, PaymentMode, SalePaymentMode,
  ResidentStatus, CashDirection, CashSource, ExpenseStatus, StaffRole, ApplicationStatus,
  RentBreakdownItem, DeductionItem, SettlementType, StoreAccountPayment, ResidentRentChange,
  BedReservation, BedTransfer, CapitalParty, CapitalEntry, CapitalEntryKind, CapitalPartyType, GstSettings,
} from '@/types/database'
import type {
  LedgerAccount, LedgerAccountType, TrialBalanceRow, AccountLedger, VoucherSummary, Voucher, VoucherLineInput,
  ManualVoucherType, BooksStatus, OpeningBalances, YearCloseResult,
} from '@/types/ledger'

/**
 * Every read and write to the hostel database goes through this file.
 *
 * Reads are plain table selects, filtered by row level security for the signed-in role.
 * Money, stock and occupancy changes are database functions (see migration 022): each one
 * checks permissions and amounts on the server and writes all its rows in one transaction.
 */

// The generated Database type in this project is hand-written and partial, so the data layer
// talks to an untyped client and maps rows to the app's own types below.
const db = supabase as unknown as SupabaseClient

interface ApiErrorLike {
  message?: string
  code?: string
  details?: string | null
}

/** Turns a database or network error into a sentence staff can act on. */
export function describeError(error: unknown): string {
  const e = (error || {}) as ApiErrorLike
  const message = e.message || ''
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) {
    return 'No internet connection. Nothing was saved — try again when you are back online.'
  }
  // P0001: a message raised on purpose by one of our database functions, written for staff
  if (e.code === 'P0001' && message) return message
  if (e.code === '42501' || /permission denied|row-level security/i.test(message)) {
    return 'Your account is not allowed to do this. Ask an admin.'
  }
  if (e.code === '23505') return 'This already exists (duplicate entry).'
  if (e.code === '23503') return 'This is linked to other records and cannot be changed.'
  if (e.code === 'PGRST301' || /jwt expired/i.test(message)) return 'Your session has expired. Sign in again.'
  return message || 'Something went wrong. Please try again.'
}

function raise(error: unknown): never {
  throw new Error(describeError(error))
}

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args)
  if (error) raise(error)
  return data as T
}

interface SelectOptions {
  columns?: string
  orderBy?: string
  ascending?: boolean
  limit?: number
  /** A unique column that keeps pages in a fixed order. Defaults to "id"; name another for views. */
  uniqueBy?: string
  /** Column = value filters. */
  where?: Record<string, string>
}

/** The API returns at most this many rows per request, so longer lists are read page by page. */
const PAGE_SIZE = 1000

/**
 * Reads every row (or the first `limit` rows). Ledgers grow past one page within months, and a
 * list cut short would make old rent look unpaid, so nothing here relies on a single request.
 */
async function selectRows<T>(table: string, options: SelectOptions = {}): Promise<T[]> {
  const unique = options.uniqueBy || 'id'
  const wanted = options.limit ?? Number.MAX_SAFE_INTEGER
  const rows: T[] = []
  for (let from = 0; rows.length < wanted; from += PAGE_SIZE) {
    let query = db.from(table).select(options.columns || '*')
    if (options.where) query = query.match(options.where)
    if (options.orderBy) query = query.order(options.orderBy, { ascending: options.ascending ?? true })
    if (unique !== options.orderBy) query = query.order(unique)
    const to = Math.min(from + PAGE_SIZE, wanted) - 1
    const { data, error } = await query.range(from, to)
    if (error) raise(error)
    const page = (data || []) as T[]
    rows.push(...page)
    if (page.length < to - from + 1) break
  }
  return rows
}

// ───────────────────────────── Row shapes as stored ─────────────────────────────

export interface RoomRow extends Omit<Room, 'room_type' | 'flat' | 'beds' | 'amenities'> {
  has_ac: boolean
}

export interface ResidentRow {
  id: string
  application_id: string
  bed_id: string
  check_in_date: string
  check_out_date: string | null
  monthly_rent: number
  deposit_amount: number
  status: ResidentStatus
  pin: string | null
  pin_active: boolean | null
  advance_received: boolean
  notice_given_on: string | null
  expected_checkout_date: string | null
}

interface PaymentRow extends Omit<Payment, 'received_by' | 'resident'> {
  received_by: string
  received_by_name: string | null
}

export interface ExpenseRow {
  gst_amount?: number
  gst_rate?: number | null
  is_igst?: boolean
  itc_eligible?: boolean
  supplier_gstin?: string | null
  gst_updated_by_name?: string | null
  id: string
  expense_date: string
  ledger_account_id: string
  category_id: string | null
  vendor_id: string | null
  description: string
  amount: number
  paid_from: string
  bill_no: string | null
  bill_photo_path: string | null
  recorded_by: string
  recorded_by_name: string | null
  status: ExpenseStatus
  approved_by: string | null
  cancelled_at: string | null
  cancelled_by_name: string | null
  cancel_reason: string | null
}

export interface CashTransactionRow {
  id: string
  account_id: string
  txn_date: string
  direction: CashDirection
  amount: number
  source: CashSource
  source_id: string | null
  note: string | null
  recorded_by: string
  recorded_by_name: string | null
  created_at: string
}

export interface SaleRow {
  id: string
  sale_date: string
  sold_by: string
  sold_by_name: string | null
  resident_id: string | null
  payment_mode: SalePaymentMode
  total: number
  voided_at: string | null
  voided_by_name: string | null
  void_reason: string | null
  created_at: string
}

export interface StockPurchaseRow {
  gst_amount?: number
  gst_rate?: number | null
  is_igst?: boolean
  itc_eligible?: boolean
  supplier_gstin?: string | null
  gst_updated_by_name?: string | null
  id: string
  purchase_date: string
  vendor_id: string | null
  invoice_no: string | null
  paid_from: string | null
  created_at: string
}

export interface AttendanceRow {
  id: string
  resident_id: string
  direction: 'IN' | 'OUT'
  moved_at: string
  note: string | null
  recorded_by_name: string | null
}

export interface StaffRow {
  user_id: string
  name: string
  role: StaffRole
  email: string | null
  must_change_password: boolean
  created_at?: string
}

export interface ResidentDirectoryRow {
  resident_id: string
  full_name: string
  room_no: string
  bed_label: string
}

export interface PublicRoomOptionRow {
  room_type_id: string
  room_type: string
  has_ac: boolean
  rent_per_head: number
  beds_available: number
}

// ───────────────────────────── Reads (grouped by screen area) ─────────────────────────────

export interface CoreData {
  roomTypes: RoomType[]
  flats: Flat[]
  rooms: RoomRow[]
  beds: Bed[]
  applications: Application[]
  documentIndex: Pick<ApplicantDocument, 'id' | 'application_id' | 'kind' | 'verified'>[]
  residents: ResidentRow[]
  staff: StaffRow[]
  settings: { key: string; value: unknown }[]
  residentDirectory: ResidentDirectoryRow[]
  bedReservations: BedReservation[]
  bedTransfers: BedTransfer[]
}

export async function fetchCore(): Promise<CoreData> {
  const [roomTypes, flats, rooms, beds, applications, documentIndex, residents, staff, settings, residentDirectory, bedReservations, bedTransfers] = await Promise.all([
    selectRows<RoomType>('room_types', { orderBy: 'rent_per_head' }),
    selectRows<Flat>('flats', { orderBy: 'code' }),
    selectRows<RoomRow>('rooms', { orderBy: 'room_no' }),
    selectRows<Bed>('beds', { orderBy: 'bed_label' }),
    selectRows<Application>('applications', { orderBy: 'submitted_at', ascending: false }),
    // File contents are large; only the list of what was uploaded is loaded up front
    selectRows<Pick<ApplicantDocument, 'id' | 'application_id' | 'kind' | 'verified'>>('documents', { columns: 'id,application_id,kind,verified' }),
    selectRows<ResidentRow>('residents', { orderBy: 'check_in_date', ascending: false }),
    selectRows<StaffRow>('staff_profiles', { orderBy: 'name', uniqueBy: 'user_id' }),
    selectRows<{ key: string; value: unknown }>('app_settings', { uniqueBy: 'key' }),
    rpc<ResidentDirectoryRow[]>('list_resident_directory'),
    selectRows<BedReservation>('bed_reservations', { orderBy: 'created_at', ascending: false, limit: 300 }),
    selectRows<BedTransfer>('bed_transfers', { orderBy: 'created_at', ascending: false, limit: 500 }),
  ])
  return {
    roomTypes, flats, rooms, beds, applications, documentIndex, residents, staff, settings,
    residentDirectory: residentDirectory || [], bedReservations, bedTransfers,
  }
}

export interface MoneyData {
  payments: PaymentRow[]
  vendors: Vendor[]
  expenses: ExpenseRow[]
  cashAccounts: CashAccount[]
  balances: { account_id: string; balance: number }[]
  cashTransactions: CashTransactionRow[]
  vacatedResidents: VacatedResident[]
  checkoutReceipts: CheckoutReceipt[]
  storeAccountPayments: StoreAccountPayment[]
  rentChanges: ResidentRentChange[]
  capitalParties: CapitalParty[]
  capitalEntries: CapitalEntry[]
}

export async function fetchMoney(): Promise<MoneyData> {
  const [
    payments, vendors, expenses, cashAccounts, balances, cashTransactions, vacatedResidents, checkoutReceipts,
    storeAccountPayments, rentChanges, capitalParties, capitalEntries,
  ] = await Promise.all([
    selectRows<PaymentRow>('payments', { orderBy: 'created_at', ascending: false }),
    selectRows<Vendor>('vendors', { orderBy: 'name' }),
    selectRows<ExpenseRow>('expenses', { orderBy: 'created_at', ascending: false, limit: 5000 }),
    selectRows<CashAccount>('cash_accounts', { orderBy: 'name' }),
    selectRows<{ account_id: string; balance: number }>('v_cash_balances', { uniqueBy: 'account_id' }),
    selectRows<CashTransactionRow>('cash_transactions', { orderBy: 'created_at', ascending: false, limit: 5000 }),
    selectRows<VacatedResident>('vacated_residents', { orderBy: 'created_at', ascending: false }),
    selectRows<CheckoutReceipt>('checkout_receipts', { orderBy: 'created_at', ascending: false }),
    selectRows<StoreAccountPayment>('store_account_payments', { orderBy: 'created_at', ascending: false, limit: 5000 }),
    selectRows<ResidentRentChange>('resident_rent_changes', { orderBy: 'effective_month' }),
    // Only the accounts department can read these; for everyone else the lists come back empty
    selectRows<CapitalParty>('capital_parties', { orderBy: 'name' }),
    selectRows<CapitalEntry>('capital_entries', { orderBy: 'created_at', ascending: false }),
  ])
  return {
    payments, vendors, expenses, cashAccounts, balances, cashTransactions, vacatedResidents, checkoutReceipts,
    storeAccountPayments: storeAccountPayments.map(p => ({ ...p, amount: Number(p.amount) })),
    rentChanges: rentChanges.map(c => ({ ...c, monthly_rent: Number(c.monthly_rent) })),
    capitalParties,
    capitalEntries: capitalEntries.map(e => ({ ...e, amount: Number(e.amount) })),
  }
}

export interface StoreData {
  products: Product[]
  stockLevels: { product_id: string; stock_on_hand: number }[]
  sales: SaleRow[]
  saleItems: SaleItem[]
  stockMovements: (StockMovement & { created_at: string })[]
  stockPurchases: StockPurchaseRow[]
  stockPurchaseItems: StockPurchaseItem[]
  stockCounts: StockCount[]
}

export async function fetchStore(): Promise<StoreData> {
  const [products, stockLevels, sales, saleItems, stockMovements, stockPurchases, stockPurchaseItems, stockCounts] = await Promise.all([
    selectRows<Product>('products', { orderBy: 'name' }),
    selectRows<{ product_id: string; stock_on_hand: number }>('v_stock_levels', { uniqueBy: 'product_id' }),
    selectRows<SaleRow>('sales', { orderBy: 'created_at', ascending: false, limit: 5000 }),
    selectRows<SaleItem>('sale_items', { limit: 20000 }),
    selectRows<StockMovement & { created_at: string }>('stock_movements', { orderBy: 'created_at', ascending: false, limit: 2000 }),
    selectRows<StockPurchaseRow>('stock_purchases', { orderBy: 'created_at', ascending: false, limit: 2000 }),
    selectRows<StockPurchaseItem>('stock_purchase_items', { limit: 20000 }),
    selectRows<StockCount>('stock_counts', { orderBy: 'created_at', ascending: false, limit: 2000 }),
  ])
  return { products, stockLevels, sales, saleItems, stockMovements, stockPurchases, stockPurchaseItems, stockCounts }
}

export function fetchAttendance(): Promise<AttendanceRow[]> {
  return selectRows<AttendanceRow>('attendance_movements', { orderBy: 'moved_at', ascending: false, limit: 5000 })
}

export async function fetchApplicationDocuments(applicationId: string): Promise<ApplicantDocument[]> {
  const { data, error } = await db.from('documents').select('*').eq('application_id', applicationId)
  if (error) raise(error)
  return (data || []) as ApplicantDocument[]
}

// ───────────────────────────── Public admission form (no sign-in) ─────────────────────────────

export function fetchPublicRoomOptions(): Promise<PublicRoomOptionRow[]> {
  return selectRows<PublicRoomOptionRow>('v_public_room_options', { orderBy: 'rent_per_head', uniqueBy: 'room_type_id' })
}

export interface ApplicationInput {
  full_name: string
  dob: string
  phone: string
  email: string | null
  permanent_address: string
  occupation: string
  institution_or_employer: string
  id_proof_type: string
  id_proof_no: string
  emergency_name: string
  emergency_relation: string
  emergency_phone: string
  preferred_room_type_id: string | null
  preferred_ac: 'yes' | 'no' | 'any'
}

export function submitApplication(input: ApplicationInput): Promise<{ id: string; ref_no: string }> {
  return rpc<{ id: string; ref_no: string }>('submit_application', { p: input })
}

export function addApplicationDocument(applicationId: string, kind: string, dataUri: string): Promise<void> {
  return rpc<void>('add_application_document', { p_application_id: applicationId, p_kind: kind, p_data: dataUri })
}

// ───────────────────────────── Applications and residents ─────────────────────────────

export async function updateApplication(id: string, changes: Record<string, unknown>): Promise<void> {
  const { data, error } = await db.from('applications').update(changes).eq('id', id).select('id')
  if (error) raise(error)
  if (!data || data.length === 0) raise({ code: '42501' })
}

export function setApplicationStatus(id: string, status: ApplicationStatus, note: string | undefined, reviewerId: string | undefined): Promise<void> {
  const changes: Record<string, unknown> = { status, reviewed_by: reviewerId || null }
  if (note !== undefined) changes.review_note = note
  return updateApplication(id, changes)
}

export function admitResident(args: {
  applicationId: string; bedId: string; checkInDate: string; monthlyRent: number
  deposit: number; advanceReceived: boolean; advanceAccountId: string | null
}): Promise<string> {
  return rpc<string>('admit_resident', {
    p_application_id: args.applicationId,
    p_bed_id: args.bedId,
    p_check_in_date: args.checkInDate,
    p_monthly_rent: args.monthlyRent,
    p_deposit: args.deposit,
    p_advance_received: args.advanceReceived,
    p_advance_account_id: args.advanceAccountId,
  })
}

export function markAdvanceReceived(residentId: string, accountId: string | null): Promise<void> {
  return rpc<void>('mark_advance_received', { p_resident_id: residentId, p_account_id: accountId })
}

/** Admin only. Her rent periods and due day follow the new date. */
export function changeJoinDate(residentId: string, joinDate: string, reason: string | null): Promise<void> {
  return rpc<void>('change_join_date', { p_resident_id: residentId, p_new_date: joinDate, p_reason: reason })
}

/** Hold a vacant bed for someone who will join later. Either an application or a name is given. */
export function reserveBed(args: {
  bedId: string; applicationId: string | null; guestName: string | null; guestPhone: string | null
  expectedJoinDate: string; note: string | null
}): Promise<string> {
  return rpc<string>('reserve_bed', {
    p_bed_id: args.bedId,
    p_guest_name: args.guestName,
    p_guest_phone: args.guestPhone,
    p_expected_join_date: args.expectedJoinDate,
    p_application_id: args.applicationId,
    p_note: args.note,
  })
}

export function cancelBedReservation(reservationId: string, reason: string | null): Promise<void> {
  return rpc<void>('cancel_bed_reservation', { p_reservation_id: reservationId, p_reason: reason })
}

/** Move a resident to another vacant bed; a new rent applies from her current rent period. */
export function transferResident(residentId: string, newBedId: string, newRent: number | null, note: string | null): Promise<void> {
  return rpc<void>('transfer_resident', { p_resident_id: residentId, p_new_bed_id: newBedId, p_new_rent: newRent, p_note: note })
}

export function changeResidentRent(residentId: string, newRent: number, effectiveMonth: string): Promise<void> {
  return rpc<void>('change_resident_rent', { p_resident_id: residentId, p_new_rent: newRent, p_effective_month: effectiveMonth })
}

export function setResidentNotice(residentId: string, onNotice: boolean, expectedDate: string | null): Promise<void> {
  return rpc<void>('set_resident_notice', { p_resident_id: residentId, p_on_notice: onNotice, p_expected_date: expectedDate })
}

/** Records a payment against a resident's store account; resolves to what she still owes the store. */
export function settleStoreAccount(residentId: string, amount: number, mode: 'cash' | 'UPI', reference: string | null): Promise<number> {
  return rpc<number>('settle_store_account', { p_resident_id: residentId, p_amount: amount, p_mode: mode, p_reference: reference })
}

/** Admin only. The receipt is kept on record as deleted, stops counting as rent paid, and its money is reversed. */
export function deleteRentPayment(paymentId: string, reason: string | null): Promise<void> {
  return rpc<void>('delete_rent_payment', { p_payment_id: paymentId, p_reason: reason })
}

export function cancelExpense(expenseId: string, reason: string): Promise<void> {
  return rpc<void>('cancel_expense', { p_expense_id: expenseId, p_reason: reason })
}

export function voidSale(saleId: string, reason: string): Promise<void> {
  return rpc<void>('void_sale', { p_sale_id: saleId, p_reason: reason })
}

export function resetResidentPin(residentId: string): Promise<string> {
  return rpc<string>('reset_resident_pin', { p_resident_id: residentId })
}

export function recordAttendance(residentId: string, direction: 'IN' | 'OUT', note: string | null, via: string | null): Promise<AttendanceRow> {
  return rpc<AttendanceRow>('record_attendance', { p_resident_id: residentId, p_direction: direction, p_note: note, p_via: via })
}

export function vacateResident(args: {
  residentId: string; vacateDate: string; reason: string | null; notes: string | null
  pendingDues: number; deductions: number; settlementAmount: number; settlementType: SettlementType
  accountId: string | null; paymentMode: PaymentMode; rentBreakdown: RentBreakdownItem[]
  deductionsBreakdown: DeductionItem[]; amountInWords: string
}): Promise<CheckoutReceipt> {
  return rpc<CheckoutReceipt>('vacate_resident', {
    p_resident_id: args.residentId,
    p_vacate_date: args.vacateDate,
    p_reason: args.reason,
    p_notes: args.notes,
    p_pending_dues: args.pendingDues,
    p_deductions: args.deductions,
    p_settlement_amount: args.settlementAmount,
    p_settlement_type: args.settlementType,
    p_account_id: args.accountId,
    p_payment_mode: args.paymentMode,
    p_rent_breakdown: args.rentBreakdown,
    p_deductions_breakdown: args.deductionsBreakdown,
    p_amount_in_words: args.amountInWords,
  })
}

// ───────────────────────────── Rent, expenses, cash ─────────────────────────────

export async function recordRentPayment(args: {
  residentId: string; periodMonth: string; amount: number; mode: PaymentMode; reference: string | null
  /** The day the money came in. The database uses it for an admin only; anyone else's is today. */
  paidOn: string | null
}): Promise<Payment> {
  const row = await rpc<PaymentRow>('record_rent_payment', {
    p_resident_id: args.residentId,
    p_period_month: args.periodMonth,
    p_amount: args.amount,
    p_mode: args.mode,
    p_reference: args.reference,
    p_paid_on: args.paidOn,
  })
  return toPayment(row)
}

export function toPayment(row: PaymentRow): Payment {
  const { received_by_name, ...rest } = row
  return { ...rest, amount: Number(row.amount), received_by: received_by_name || 'Staff' }
}

/** Every expense account in the Chart of Accounts, closed ones included (old entries still name them). */
export function fetchExpenseHeads(): Promise<ExpenseHead[]> {
  return selectRows<ExpenseHead>('ledger_accounts', {
    columns: 'id, code, name, subgroup, is_active', orderBy: 'code', where: { account_type: 'expense' },
  })
}

export function recordExpense(args: {
  expenseDate: string; headId: string; vendorId: string | null; description: string
  amount: number; paidFrom: string; billNo: string | null
}): Promise<string> {
  return rpc<string>('record_expense', {
    p_expense_date: args.expenseDate,
    p_category_id: null,
    p_ledger_account_id: args.headId,
    p_vendor_id: args.vendorId,
    p_description: args.description,
    p_amount: args.amount,
    p_paid_from: args.paidFrom,
    p_bill_no: args.billNo,
  })
}

export function cashTopUp(targetAccountId: string, amount: number, sourceAccountId: string | null, note: string | null): Promise<void> {
  return rpc<void>('cash_top_up', {
    p_target_account_id: targetAccountId, p_amount: amount, p_source_account_id: sourceAccountId, p_note: note,
  })
}

export function recordCashCount(accountId: string, countedAmount: number, note: string | null): Promise<number> {
  return rpc<number>('record_cash_count', { p_account_id: accountId, p_counted_amount: countedAmount, p_note: note })
}

// ───────────────────────────── Store ─────────────────────────────

export async function insertProduct(product: Omit<Product, 'id' | 'stock_on_hand'>): Promise<Product> {
  const { data, error } = await db.from('products')
    .insert({ ...product, barcode: product.barcode?.trim() || null })
    .select('*').single()
  if (error) raise(error)
  return data as Product
}

export async function updateProduct(id: string, changes: Partial<Product>): Promise<void> {
  const { stock_on_hand: _stock, id: _id, ...rest } = changes
  const payload: Record<string, unknown> = { ...rest }
  if ('barcode' in rest) payload.barcode = rest.barcode?.trim() || null
  const { data, error } = await db.from('products').update(payload).eq('id', id).select('id')
  if (error) raise(error)
  if (!data || data.length === 0) raise({ code: '42501' })
}

export async function insertVendor(vendor: { name: string; phone?: string }): Promise<Vendor> {
  const { data, error } = await db.from('vendors').insert({ name: vendor.name, phone: vendor.phone || null }).select('*').single()
  if (error) raise(error)
  return data as Vendor
}

export function recordSale(items: { productId: string; qty: number }[], paymentMode: SalePaymentMode, residentId: string | null): Promise<string> {
  return rpc<string>('record_sale', {
    p_items: items.map(i => ({ product_id: i.productId, qty: i.qty })),
    p_payment_mode: paymentMode,
    p_resident_id: residentId,
  })
}

export function recordPurchase(args: {
  vendorId: string | null; invoiceNo: string; paidFrom: string
  items: { productId: string; qty: number; unitCost: number }[]; purchaseDate: string | null
}): Promise<string> {
  return rpc<string>('record_purchase', {
    p_vendor_id: args.vendorId,
    p_invoice_no: args.invoiceNo,
    p_paid_from: args.paidFrom,
    p_items: args.items.map(i => ({ product_id: i.productId, qty: i.qty, unit_cost: i.unitCost })),
    p_purchase_date: args.purchaseDate,
  })
}

export function recordStockCount(productId: string, countedQty: number, reason: string): Promise<number> {
  return rpc<number>('record_stock_count', { p_product_id: productId, p_counted_qty: countedQty, p_reason: reason })
}

export function recordStockWriteoff(productId: string, qty: number, type: 'damage' | 'expiry', reason: string): Promise<void> {
  return rpc<void>('record_stock_writeoff', { p_product_id: productId, p_qty: qty, p_type: type, p_reason: reason })
}

// ───────────────────────────── Settings (admin) ─────────────────────────────

async function updateRow(table: string, id: string, changes: Record<string, unknown>): Promise<void> {
  const { data, error } = await db.from(table).update(changes).eq('id', id).select('id')
  if (error) raise(error)
  if (!data || data.length === 0) raise({ code: '42501' })
}

export function updateRoomType(id: string, changes: Partial<RoomType>): Promise<void> {
  const { id: _id, created_at: _created, ...rest } = changes
  return updateRow('room_types', id, rest)
}

export function updateRoom(id: string, changes: { room_type_id?: string; has_ac?: boolean }): Promise<void> {
  return updateRow('rooms', id, changes)
}

export function updateBedStatus(id: string, status: Bed['status']): Promise<void> {
  return updateRow('beds', id, { status })
}

export async function insertBed(roomId: string, bedLabel: string): Promise<void> {
  const { error } = await db.from('beds').insert({ room_id: roomId, bed_label: bedLabel, status: 'available' })
  if (error) raise(error)
}

/** Only a vacant bed can be removed; the status filter makes the database enforce that. */
export async function deleteVacantBed(bedId: string): Promise<void> {
  const { data, error } = await db.from('beds').delete().eq('id', bedId).eq('status', 'available').select('id')
  if (error) raise(error)
  if (!data || data.length === 0) throw new Error('Only a vacant bed can be removed.')
}

// ───────────────────────────── Capital, loans and GST (accounts department) ─────────────────────────────

export function saveCapitalParty(args: { id: string | null; name: string; partyType: CapitalPartyType; phone: string | null; note: string | null }): Promise<string> {
  return rpc<string>('save_capital_party', { p_id: args.id, p_name: args.name, p_party_type: args.partyType, p_phone: args.phone, p_note: args.note })
}

export function recordCapitalEntry(args: {
  partyId: string; kind: CapitalEntryKind; entryDate: string; amount: number; accountId: string
  reference: string | null; note: string | null
}): Promise<CapitalEntry> {
  return rpc<CapitalEntry>('record_capital_entry', {
    p_party_id: args.partyId, p_kind: args.kind, p_entry_date: args.entryDate, p_amount: args.amount,
    p_account_id: args.accountId, p_reference: args.reference, p_note: args.note,
  })
}

export function cancelCapitalEntry(entryId: string, reason: string): Promise<void> {
  return rpc<void>('cancel_capital_entry', { p_entry_id: entryId, p_reason: reason })
}

export function saveGstSettings(settings: GstSettings): Promise<GstSettings> {
  return rpc<GstSettings>('save_gst_settings', { p: settings })
}

export function setProductGst(productId: string, hsnCode: string | null, gstRate: number): Promise<void> {
  return rpc<void>('set_product_gst', { p_product_id: productId, p_hsn_code: hsnCode, p_gst_rate: gstRate })
}

export function setVendorGstin(vendorId: string, gstin: string | null): Promise<void> {
  return rpc<void>('set_vendor_gstin', { p_vendor_id: vendorId, p_gstin: gstin })
}

/** GST shown on a supplier's bill: an expense or a store stock purchase. */
export function setBillGst(args: {
  billType: 'expense' | 'purchase'; billId: string; gstAmount: number; gstRate: number | null
  isIgst: boolean; itcEligible: boolean; supplierGstin: string | null
}): Promise<void> {
  return rpc<void>('set_bill_gst', {
    p_bill_type: args.billType, p_bill_id: args.billId, p_gst_amount: args.gstAmount, p_gst_rate: args.gstRate,
    p_is_igst: args.isIgst, p_itc_eligible: args.itcEligible, p_supplier_gstin: args.supplierGstin,
  })
}

// ───────────────────────────── General ledger (migration 033) ─────────────────────────────
// Every money function above posts its own balanced voucher on the server. These calls read the
// books and make the entries only an accountant makes by hand. All of them are refused by the
// database unless the signed-in user is an admin or in the accounts department.

const num = (value: unknown): number => {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

/** The chart of accounts as stored (row level security lets only the accounts department read it). */
export function fetchLedgerAccounts(): Promise<LedgerAccount[]> {
  return selectRows<LedgerAccount>('ledger_accounts', { orderBy: 'code' })
}

export async function fetchTrialBalance(from: string, to: string): Promise<TrialBalanceRow[]> {
  const rows = await rpc<TrialBalanceRow[]>('gl_trial_balance', { p_from: from, p_to: to })
  return (rows || []).map(r => ({
    ...r,
    opening: num(r.opening), debit: num(r.debit), credit: num(r.credit),
    closing_debit: num(r.closing_debit), closing_credit: num(r.closing_credit),
  }))
}

export async function fetchAccountLedger(accountId: string, from: string, to: string): Promise<AccountLedger> {
  const data = await rpc<AccountLedger>('gl_account_ledger', { p_account_id: accountId, p_from: from, p_to: to })
  return {
    account: data.account,
    opening: num(data.opening),
    lines: (data.lines || []).map(l => ({ ...l, debit: num(l.debit), credit: num(l.credit) })),
  }
}

export function saveLedgerAccount(args: {
  id: string | null; code: string; name: string; accountType: LedgerAccountType; subgroup: string; note: string | null; isActive: boolean
}): Promise<LedgerAccount> {
  return rpc<LedgerAccount>('save_ledger_account', {
    p_id: args.id, p_code: args.code, p_name: args.name, p_account_type: args.accountType,
    p_subgroup: args.subgroup, p_note: args.note, p_is_active: args.isActive,
  })
}

export async function fetchVouchers(from: string, to: string, kind: 'all' | 'manual' | 'auto'): Promise<VoucherSummary[]> {
  const rows = await rpc<VoucherSummary[]>('gl_list_vouchers', { p_from: from, p_to: to, p_kind: kind, p_limit: 1000 })
  return (rows || []).map(v => ({ ...v, total: num(v.total), line_count: num(v.line_count) }))
}

export async function fetchVoucher(entryId: string): Promise<Voucher> {
  const v = await rpc<Voucher>('gl_voucher', { p_entry_id: entryId })
  return { ...v, total: num(v.total), lines: (v.lines || []).map(l => ({ ...l, debit: num(l.debit), credit: num(l.credit) })) }
}

export function postJournalVoucher(args: {
  entryDate: string; entryType: ManualVoucherType; narration: string; lines: VoucherLineInput[]
}): Promise<VoucherSummary> {
  return rpc<VoucherSummary>('post_journal_voucher', {
    p_entry_date: args.entryDate, p_entry_type: args.entryType, p_narration: args.narration, p_lines: args.lines,
  })
}

export function reverseJournalVoucher(entryId: string, reason: string, date: string | null): Promise<VoucherSummary> {
  return rpc<VoucherSummary>('reverse_journal_voucher', { p_entry_id: entryId, p_reason: reason, p_date: date })
}

export async function fetchBooksStatus(): Promise<BooksStatus> {
  const s = await rpc<BooksStatus>('gl_books_status')
  return {
    ...s,
    fy_start_month: num(s.fy_start_month) || 4,
    voucher_count: num(s.voucher_count),
    unposted_count: num(s.unposted_count),
    suspense_balance: num(s.suspense_balance),
    closed_years: s.closed_years || [],
    cash_accounts: (s.cash_accounts || []).map(a => ({ ...a, cash_book: num(a.cash_book), ledger: num(a.ledger) })),
    errors: s.errors || [],
  }
}

export async function fetchOpeningBalances(): Promise<OpeningBalances> {
  const data = await rpc<OpeningBalances>('get_opening_balances')
  return {
    ...data,
    accounts: (data.accounts || []).map(a => ({
      ...a, opening: num(a.opening), suggested: a.suggested === null || a.suggested === undefined ? null : num(a.suggested),
    })),
  }
}

export function saveOpeningBalances(balances: { account_id: string; debit: number; credit: number }[]): Promise<VoucherSummary | null> {
  return rpc<VoucherSummary | null>('save_opening_balances', { p_balances: balances })
}

export function setBooksLock(lockedUntil: string | null): Promise<void> {
  return rpc<void>('set_books_lock', { p_locked_until: lockedUntil })
}

export async function closeFinancialYear(yearEnd: string): Promise<YearCloseResult> {
  const r = await rpc<YearCloseResult>('close_financial_year', { p_year_end: yearEnd })
  return { ...r, profit: num(r.profit) }
}

export function reopenFinancialYear(yearEnd: string): Promise<void> {
  return rpc<void>('reopen_financial_year', { p_year_end: yearEnd })
}

/** Posts any cash-book line the ledger does not have yet. Returns how many vouchers were written. */
export function postMissingToLedger(): Promise<number> {
  return rpc<number>('gl_post_missing')
}

export async function saveSetting(key: string, value: unknown, userId: string | undefined): Promise<void> {
  const { error } = await db.from('app_settings')
    .upsert({ key, value, updated_at: new Date().toISOString(), updated_by: userId || null })
  if (error) raise(error)
}

// ───────────────────────────── Staff accounts (admin, via Edge Function) ─────────────────────────────

type StaffAdminRequest =
  | { action: 'create'; email: string; password: string; name: string; role: StaffRole }
  | { action: 'update'; user_id: string; email?: string; name?: string; role?: StaffRole }
  | { action: 'set_password'; user_id: string; password: string }
  | { action: 'delete'; user_id: string }

/**
 * Creating logins and setting other people's passwords needs the service role key, which must
 * never be in the browser. The `staff-admin` Edge Function holds it and checks that the caller
 * is an admin before doing anything.
 */
export async function staffAdmin(request: StaffAdminRequest): Promise<{ user_id?: string }> {
  const { data, error } = await db.functions.invoke('staff-admin', { body: request })
  if (error) {
    // The function replies with { error: "..." } and a 4xx status; surface that sentence
    const context = (error as { context?: Response }).context
    if (context && typeof context.json === 'function') {
      const body = await context.json().catch(() => null) as { error?: string } | null
      if (body?.error) throw new Error(body.error)
    }
    raise(error)
  }
  const result = (data || {}) as { error?: string; user_id?: string }
  if (result.error) throw new Error(result.error)
  return result
}

export function markPasswordChanged(): Promise<void> {
  return rpc<void>('set_password_changed')
}

export function toStaffProfile(row: StaffRow): StaffProfile & { must_change_password: boolean } {
  return {
    user_id: row.user_id,
    name: row.name,
    role: row.role,
    email: row.email || undefined,
    username: row.email ? row.email.split('@')[0] : undefined,
    created_at: row.created_at,
    must_change_password: row.must_change_password,
  }
}

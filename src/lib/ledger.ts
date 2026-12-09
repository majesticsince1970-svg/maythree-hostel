import type { JournalEntryType, LedgerAccountType, ManualVoucherType, TrialBalanceRow } from '@/types/ledger'
import { formatCurrency } from '@/lib/utils'

/** The five kinds of account, in the order a chart of accounts lists them. */
export const ACCOUNT_TYPES: LedgerAccountType[] = ['asset', 'liability', 'equity', 'income', 'expense']

export const ACCOUNT_TYPE_LABEL: Record<LedgerAccountType, string> = {
  asset: 'Assets',
  liability: 'Liabilities',
  equity: 'Equity',
  income: 'Income',
  expense: 'Expenses',
}

export const ACCOUNT_TYPE_SINGULAR: Record<LedgerAccountType, string> = {
  asset: 'Asset',
  liability: 'Liability',
  equity: 'Equity',
  income: 'Income',
  expense: 'Expense',
}

/** Account codes start with this digit for each type. */
export const ACCOUNT_TYPE_DIGIT: Record<LedgerAccountType, string> = {
  asset: '1', liability: '2', equity: '3', income: '4', expense: '5',
}

export const ACCOUNT_TYPE_HINT: Record<LedgerAccountType, string> = {
  asset: 'What the hostel owns or is owed: cash, bank, stock, furniture, deposits paid',
  liability: 'What the hostel owes: residents\' advances, loans, taxes and bills to pay',
  equity: 'The owners\' stake: capital put in, drawings and profit kept in the business',
  income: 'Money earned: rent, store sales and other income',
  expense: 'Money spent running the hostel',
}

/** Assets and expenses normally carry a debit balance; the other three a credit balance. */
export function isDebitNormal(type: LedgerAccountType): boolean {
  return type === 'asset' || type === 'expense'
}

export function isBalanceSheetType(type: LedgerAccountType): boolean {
  return type === 'asset' || type === 'liability' || type === 'equity'
}

export const VOUCHER_TYPE_LABEL: Record<JournalEntryType, string> = {
  journal: 'Journal',
  depreciation: 'Depreciation',
  accrual: 'Accrual',
  reclassification: 'Reclassification',
  opening: 'Opening balance',
  closing: 'Year-end closing',
  system: 'Automatic',
}

export const MANUAL_VOUCHER_TYPES: ManualVoucherType[] = ['journal', 'depreciation', 'accrual', 'reclassification']

/** What an automatic voucher was posted for, in the words used elsewhere in the app. */
const SOURCE_KIND_LABEL: Record<string, string> = {
  rent_payment: 'Rent receipt',
  advance: 'Advance received',
  checkout: 'Checkout settlement',
  expense: 'Expense',
  sale: 'Store sale',
  store_account: 'Store account payment',
  purchase: 'Stock purchase',
  bill_gst: 'GST on a purchase bill',
  stock_adjustment: 'Stock adjustment',
  capital: 'Capital or loan',
  top_up: 'Money added',
  transfer: 'Transfer between accounts',
  adjustment: 'Cash count difference',
  reversal: 'Deleted or cancelled entry',
  cash_brought_forward: 'Cash brought forward',
  suspense: 'Unmatched cash line',
  year_close: 'Year-end closing',
}

export function sourceKindLabel(kind: string | null | undefined): string {
  if (!kind) return ''
  return SOURCE_KIND_LABEL[kind] || kind.replace(/_/g, ' ')
}

/** Rupees with paise only when needed, followed by Dr or Cr. A zero balance has no side. */
export function formatDrCr(debitPositive: number): string {
  const rounded = Math.round(debitPositive * 100) / 100
  if (rounded === 0) return formatCurrency(0)
  return `${formatCurrency(Math.abs(rounded))} ${rounded > 0 ? 'Dr' : 'Cr'}`
}

/** Adds floating-point rupee amounts without drifting by a fraction of a paisa. */
export function sumMoney(values: number[]): number {
  return Math.round(values.reduce((sum, v) => sum + Math.round(v * 100), 0)) / 100
}

/** Balance at the end of the period, debit-positive, after any year-end closing entry. */
export function closingBalance(row: TrialBalanceRow): number {
  return sumMoney([row.opening, row.debit, -row.credit, row.closing_debit, -row.closing_credit])
}

/**
 * The figure a chart of accounts shows for an account, debit-positive. Assets, liabilities and
 * equity show what they hold on the day; income and expenses show the period's total, before the
 * year-end entry that empties them into retained earnings.
 */
export function displayBalance(row: TrialBalanceRow): number {
  return isBalanceSheetType(row.account_type) ? closingBalance(row) : sumMoney([row.debit, -row.credit])
}

// ───────────────────────────── Financial year (1 April – 31 March) ─────────────────────────────

export interface FinancialYear {
  from: string
  to: string
  /** "2026-27" */
  label: string
}

const pad = (n: number) => String(n).padStart(2, '0')

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** The financial year a YYYY-MM-DD date falls in. */
export function financialYearOf(date: string, startMonth = 4): FinancialYear {
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7))
  const startYear = month >= startMonth ? year : year - 1
  const endMonth = startMonth === 1 ? 12 : startMonth - 1
  const endYear = startMonth === 1 ? startYear : startYear + 1
  return {
    from: `${startYear}-${pad(startMonth)}-01`,
    to: `${endYear}-${pad(endMonth)}-${pad(lastDayOfMonth(endYear, endMonth))}`,
    label: startMonth === 1 ? String(startYear) : `${startYear}-${String(endYear).slice(2)}`,
  }
}

export function previousFinancialYear(fy: FinancialYear, startMonth = 4): FinancialYear {
  const year = Number(fy.from.slice(0, 4)) - 1
  return financialYearOf(`${year}-${pad(startMonth)}-01`, startMonth)
}

export function monthRange(month: string): { from: string; to: string } {
  const year = Number(month.slice(0, 4))
  const m = Number(month.slice(5, 7))
  return { from: `${month}-01`, to: `${month}-${pad(lastDayOfMonth(year, m))}` }
}

export function previousMonth(month: string): string {
  const year = Number(month.slice(0, 4))
  const m = Number(month.slice(5, 7))
  return m === 1 ? `${year - 1}-12` : `${year}-${pad(m - 1)}`
}

export type PeriodPreset = 'this_fy' | 'this_month' | 'last_month' | 'last_fy' | 'all' | 'custom'

export const PERIOD_PRESET_LABEL: Record<PeriodPreset, string> = {
  this_fy: 'This financial year',
  this_month: 'This month',
  last_month: 'Last month',
  last_fy: 'Last financial year',
  all: 'Since the books began',
  custom: 'Choose dates',
}

/** The dates a preset stands for. `opening` is the day before the books began (opening balances live there). */
export function presetRange(preset: Exclude<PeriodPreset, 'custom'>, today: string, opening: string, startMonth = 4): { from: string; to: string } {
  const fy = financialYearOf(today, startMonth)
  switch (preset) {
    case 'this_fy': return { from: fy.from, to: today < fy.to ? today : fy.to }
    case 'this_month': return { from: `${today.slice(0, 7)}-01`, to: today }
    case 'last_month': return monthRange(previousMonth(today.slice(0, 7)))
    case 'last_fy': { const last = previousFinancialYear(fy, startMonth); return { from: last.from, to: last.to } }
    case 'all': return { from: opening, to: today }
  }
}

/** What a period chooser holds: a quick choice, or exact dates when the choice is "custom". */
export interface PeriodState {
  preset: PeriodPreset
  /** Used only when the preset is "custom". */
  from: string
  to: string
}

export interface PeriodDates {
  today: string
  opening: string
  startMonth: number
}

/** The actual dates a period stands for today. */
export function resolvePeriod(state: PeriodState, dates: PeriodDates): { from: string; to: string } {
  if (state.preset === 'custom') return { from: state.from, to: state.to }
  return presetRange(state.preset, dates.today, dates.opening, dates.startMonth)
}

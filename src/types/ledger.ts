// Shapes returned by the general ledger functions (migration 033).
// Amounts named "opening" or "balance" are debit-positive: a credit balance is a negative number.

export type LedgerAccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense'

/** Vouchers entered by hand use the first four; the app posts the rest itself. */
export type ManualVoucherType = 'journal' | 'depreciation' | 'accrual' | 'reclassification'
export type JournalEntryType = ManualVoucherType | 'opening' | 'closing' | 'system'

export interface LedgerAccount {
  id: string
  code: string
  name: string
  account_type: LedgerAccountType
  subgroup: string
  is_active: boolean
  system_key: string | null
  cash_account_id: string | null
  expense_category_id: string | null
  capital_party_id: string | null
  party_role: 'capital' | 'drawings' | 'loan' | null
  note: string | null
  created_at: string
  created_by_name: string | null
}

/** One account with its movement in a period. */
export interface TrialBalanceRow {
  account_id: string
  code: string
  name: string
  account_type: LedgerAccountType
  subgroup: string
  is_active: boolean
  /** Used by the app's automatic entries, so its code, name and type are fixed. */
  is_system: boolean
  is_cash: boolean
  note: string | null
  /** Balance before the period began. */
  opening: number
  debit: number
  credit: number
  /** Year-end closing entries inside the period, kept apart so profit can be shown before closing. */
  closing_debit: number
  closing_credit: number
}

export interface AccountLedgerLine {
  line_id: string
  entry_id: string
  voucher_no: string
  entry_date: string
  entry_type: JournalEntryType
  narration: string
  source_kind: string | null
  source_ref: string | null
  note: string | null
  debit: number
  credit: number
  is_reversal: boolean
  reversed: boolean
}

export interface AccountLedger {
  account: LedgerAccount
  opening: number
  lines: AccountLedgerLine[]
}

export interface VoucherSummary {
  id: string
  voucher_no: string
  entry_date: string
  entry_type: JournalEntryType
  narration: string
  source_kind: string | null
  source_ref: string | null
  total: number
  posted_by_name: string | null
  created_at: string
  reverses_id: string | null
  reversed_by_id: string | null
  reversal_reason: string | null
  line_count: number
}

export interface VoucherLine {
  id: string
  line_no: number
  account_id: string
  code: string
  name: string
  account_type: LedgerAccountType
  debit: number
  credit: number
  note: string | null
  is_cash: boolean
}

export interface Voucher extends Omit<VoucherSummary, 'line_count'> {
  reverses_no: string | null
  reversed_by_no: string | null
  lines: VoucherLine[]
}

export interface VoucherLineInput {
  account_id: string
  debit: number
  credit: number
  note?: string | null
}

export interface BooksCashCheck {
  cash_account_id: string
  account_id: string
  code: string
  name: string
  cash_book: number
  ledger: number
}

export interface BooksPostingError {
  kind: string
  source_id: string | null
  error: string
  created_at: string
}

export interface BooksStatus {
  start_date: string
  opening_date: string
  fy_start_month: number
  locked_until: string | null
  /** Year-end dates (31 March) of the financial years that have been closed. */
  closed_years: string[]
  auto_post: boolean
  today: string
  opening_entered: boolean
  voucher_count: number
  unposted_count: number
  suspense_balance: number
  cash_accounts: BooksCashCheck[]
  errors: BooksPostingError[]
}

export interface OpeningBalanceAccount {
  id: string
  code: string
  name: string
  account_type: LedgerAccountType
  subgroup: string
  system_key: string | null
  is_cash: boolean
  /** What is in the books now for the opening date. */
  opening: number
  /** What the app's own records suggest, where it can tell (cash, advances held, stock…). */
  suggested: number | null
}

export interface OpeningBalances {
  opening_date: string
  books_start: string
  can_edit: boolean
  entered: boolean
  accounts: OpeningBalanceAccount[]
}

export interface YearCloseResult {
  year_end: string
  label: string
  profit: number
  voucher_no: string
}

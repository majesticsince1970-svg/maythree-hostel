import type { CashSource } from '@/types/database'

/** What each kind of cash book entry is, in the words shown to staff. */
export const CASH_SOURCE_LABEL: Record<CashSource, string> = {
  opening: 'Opening balance',
  top_up: 'Money added',
  expense: 'Expense',
  rent_payment: 'Rent',
  store_sale: 'Store sale',
  transfer: 'Transfer between accounts',
  bank_deposit: 'Bank deposit',
  adjustment: 'Cash count difference',
  advance: 'Advance (refundable)',
  checkout: 'Checkout settlement',
  stock_purchase: 'Stock purchase',
  store_account: 'Store account payment',
  reversal: 'Deleted or cancelled entry',
  capital: 'Owner\'s capital',
  loan: 'Loan',
  journal: 'Journal voucher',
}

export function cashSourceLabel(source: string): string {
  return CASH_SOURCE_LABEL[source as CashSource] || source.replace(/_/g, ' ')
}

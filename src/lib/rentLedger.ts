import type { RentBreakdownItem } from '@/types/database'
import { formatMonth } from '@/lib/utils'

/** How a month she did not stay in full is charged: for the days stayed, or as a full month. */
export type RentRule = 'per_day' | 'full_month'

export interface RentChange {
  effective_month: string // YYYY-MM
  monthly_rent: number
}

export interface RentLedgerInput {
  /** Admission date, YYYY-MM-DD */
  checkInDate: string
  /** The checkout date when she is leaving, otherwise today. YYYY-MM-DD */
  uptoDate: string
  /** true: she leaves on uptoDate, so the last month ends that day. false: she is staying and the current month counts to its end. */
  leaving: boolean
  /** Her current monthly rent */
  monthlyRent: number
  /** Rent changes after admission, if any */
  rentChanges?: RentChange[]
  rule: RentRule
  /** Her rent receipts (cancelled ones left out) */
  payments: { period_month: string; amount: number }[]
  /** Months the warden marked as paid earlier, outside the system */
  settledOutsideMonths?: ReadonlySet<string>
}

const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate()

/** The rent in force in a given month. Mirrors resident_rent_for_month() in the database. */
export function rentForMonth(month: string, monthlyRent: number, changes: RentChange[] = []): number {
  if (changes.length === 0) return monthlyRent
  const sorted = [...changes].sort((a, b) => a.effective_month.localeCompare(b.effective_month))
  let rent = sorted[0].monthly_rent
  for (const change of sorted) {
    if (change.effective_month <= month) rent = change.monthly_rent
  }
  return rent
}

/**
 * One row per month from admission to uptoDate: what was due, what was paid, what is still owed.
 * This is the single place rent is worked out, so the dues list, the payment form and the
 * checkout settlement always agree.
 *
 * A month she stayed in full is charged in full. The month she joined and the month she leaves
 * follow the rent rule: the days stayed, or the whole month.
 */
export function buildRentLedger(input: RentLedgerInput): RentBreakdownItem[] {
  const { checkInDate, uptoDate, leaving, monthlyRent, rule, payments } = input
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkInDate) || !/^\d{4}-\d{2}-\d{2}$/.test(uptoDate) || uptoDate < checkInDate) return []

  const [inYear, inMonth, inDay] = checkInDate.split('-').map(Number)
  const outDay = Number(uptoDate.slice(8, 10))
  const firstKey = checkInDate.slice(0, 7)
  const lastKey = uptoDate.slice(0, 7)
  const settled = input.settledOutsideMonths
  const paidFor = (key: string): number => payments
    .filter(p => p.period_month === key)
    .reduce((sum, p) => sum + p.amount, 0)

  const items: RentBreakdownItem[] = []
  let year = inYear
  let month = inMonth
  // Guard against a bad admission date producing an endless ledger
  for (let i = 0; i < 240; i++) {
    const key = `${year}-${String(month).padStart(2, '0')}`
    if (key > lastKey) break
    const isFirst = key === firstKey
    const isLast = key === lastKey
    const totalDays = daysInMonth(year, month)
    const startDay = isFirst ? Math.min(inDay, totalDays) : 1
    const endDay = isLast && leaving ? Math.min(outDay, totalDays) : totalDays
    const daysStayed = Math.max(1, Math.min(totalDays, endDay - startDay + 1))
    const partMonth = daysStayed < totalDays
    const rent = rentForMonth(key, monthlyRent, input.rentChanges)
    const paid = paidFor(key)

    let due = rent
    let label = formatMonth(key)
    if (partMonth && rule === 'per_day') {
      due = Math.round((rent / totalDays) * daysStayed)
      label = `${label} (${daysStayed} of ${totalDays} days)`
    } else if (isLast && leaving) {
      label = rule === 'per_day' ? `${label} (${daysStayed} of ${totalDays} days)` : `${label} (full month)`
    } else if (partMonth) {
      label = `${label} (full month)`
    }

    const settledOutside = settled?.has(key) ?? false
    items.push({
      month: key,
      label: settledOutside ? `${label} — paid earlier, not in system` : label,
      rent_due: settledOutside ? Math.min(due, paid) : due,
      amount_paid: paid,
      balance: settledOutside ? 0 : Math.max(0, due - paid),
      is_current_month: isLast,
      days_stayed: partMonth || (isLast && leaving) ? daysStayed : undefined,
      total_days: partMonth || (isLast && leaving) ? totalDays : undefined,
    })

    month += 1
    if (month > 12) { month = 1; year += 1 }
  }

  // Rent already paid for later months is money held on her behalf
  const laterMonths = Array.from(new Set(payments.map(p => p.period_month).filter(k => k > lastKey))).sort()
  for (const key of laterMonths) {
    items.push({
      month: key,
      label: `${formatMonth(key)} (paid in advance)`,
      rent_due: 0,
      amount_paid: paidFor(key),
      balance: 0,
    })
  }
  return items
}

/** Rent still owed across every month of a ledger. */
export function ledgerOwed(items: RentBreakdownItem[]): number {
  return items.reduce((sum, item) => sum + item.balance, 0)
}

/** Rent paid over and above what was due (for example a full month paid before leaving early). */
export function ledgerExcess(items: RentBreakdownItem[]): number {
  return items.reduce((sum, item) => sum + Math.max(0, item.amount_paid - item.rent_due), 0)
}

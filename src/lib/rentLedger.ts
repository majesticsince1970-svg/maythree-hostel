import type { RentBreakdownItem } from '@/types/database'
import { formatMonth } from '@/lib/utils'

/** How the rent period she leaves in is charged: for the days stayed, or as a full period. */
export type RentRule = 'per_day' | 'full_month'

export interface RentChange {
  effective_month: string // YYYY-MM
  monthly_rent: number
}

export interface RentLedgerInput {
  /** Joining date, YYYY-MM-DD. Her rent periods start on this day of every month. */
  checkInDate: string
  /** The checkout date when she is leaving, otherwise today. YYYY-MM-DD */
  uptoDate: string
  /** true: she leaves on uptoDate, so the last period ends that day. false: she is staying. */
  leaving: boolean
  /** Her current monthly rent */
  monthlyRent: number
  /** Rent changes after admission, if any */
  rentChanges?: RentChange[]
  rule: RentRule
  /** Her rent receipts (deleted ones left out) */
  payments: { period_month: string; amount: number }[]
  /** Periods the warden marked as paid earlier, outside the system */
  settledOutsideMonths?: ReadonlySet<string>
  /**
   * Also list periods that have not started yet, up to and including this month (YYYY-MM).
   * They are marked `not_due_yet` and never count as owed. Used to show what falls due later
   * this month and to take rent in advance.
   */
  includeThroughMonth?: string
}

const pad = (n: number): string => String(n).padStart(2, '0')
const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate()
const toIso = (year: number, month: number, day: number): string => `${year}-${pad(month)}-${pad(day)}`
const dayNumber = (iso: string): number => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000
const addDays = (iso: string, days: number): string => new Date((dayNumber(iso) + days) * 86_400_000).toISOString().slice(0, 10)

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "5 Dec" or, with the year, "5 Dec 2026" */
export function shortDate(iso: string, withYear = false): string {
  const day = Number(iso.slice(8, 10))
  const month = SHORT_MONTHS[Number(iso.slice(5, 7)) - 1]
  return withYear ? `${day} ${month} ${iso.slice(0, 4)}` : `${day} ${month}`
}

/**
 * The day a rent period starts in a given month: her joining day, or the last day of the month
 * when that month is shorter (joined on the 31st → 30 Sep, 28 Feb ...).
 */
export function periodStart(checkInDate: string, month: string): string {
  const joinDay = Number(checkInDate.slice(8, 10))
  const year = Number(month.slice(0, 4))
  const mon = Number(month.slice(5, 7))
  return toIso(year, mon, Math.min(joinDay, daysInMonth(year, mon)))
}

const nextMonth = (month: string): string => {
  const year = Number(month.slice(0, 4))
  const mon = Number(month.slice(5, 7))
  return mon === 12 ? `${year + 1}-01` : `${year}-${pad(mon + 1)}`
}

/** The last day of the rent period that starts in the given month. */
export function periodEnd(checkInDate: string, month: string): string {
  return addDays(periodStart(checkInDate, nextMonth(month)), -1)
}

/**
 * How a rent period is named on screen and on receipts: "December 2026" when her periods are
 * calendar months (she joined on the 1st), otherwise "5 Dec – 4 Jan 2027".
 */
export function periodLabel(checkInDate: string | undefined, month: string): string {
  if (!checkInDate || !/^\d{4}-\d{2}-\d{2}$/.test(checkInDate) || checkInDate.slice(8, 10) === '01') return formatMonth(month)
  return `${shortDate(periodStart(checkInDate, month))} – ${shortDate(periodEnd(checkInDate, month), true)}`
}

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
 * One row per rent period from her joining date: what was due, what was paid, what is still owed.
 * This is the single place rent is worked out, so the dues list, the payment form and the
 * checkout settlement always agree.
 *
 * Rent runs from the day of the month she joined: joined on the 5th, each period is the 5th to
 * the 4th of the next month, and the rent for it is due on the 5th. A period is identified by the
 * month it starts in (`month`, YYYY-MM), which is also what a rent receipt is recorded against.
 * Every period she has started is charged in full; only the period she leaves in follows the
 * rent rule (days stayed, or the full period).
 */
export function buildRentLedger(input: RentLedgerInput): RentBreakdownItem[] {
  const { checkInDate, uptoDate, leaving, monthlyRent, rule, payments } = input
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkInDate) || !/^\d{4}-\d{2}-\d{2}$/.test(uptoDate) || uptoDate < checkInDate) return []

  const firstKey = checkInDate.slice(0, 7)
  const settled = input.settledOutsideMonths
  const joinsOnFirst = checkInDate.slice(8, 10) === '01'
  const paidFor = (key: string): number => payments
    .filter(p => p.period_month === key)
    .reduce((sum, p) => sum + p.amount, 0)

  const items: RentBreakdownItem[] = []
  let key = firstKey
  // Guard against a bad joining date producing an endless ledger
  for (let i = 0; i < 240; i++) {
    const start = periodStart(checkInDate, key)
    const started = start <= uptoDate
    const upcoming = !started && !leaving && !!input.includeThroughMonth && key <= input.includeThroughMonth
    if (!started && !upcoming) break

    const end = addDays(periodStart(checkInDate, nextMonth(key)), -1)
    const totalDays = dayNumber(end) - dayNumber(start) + 1
    const isLast = started && periodStart(checkInDate, nextMonth(key)) > uptoDate
    const rent = rentForMonth(key, monthlyRent, input.rentChanges)
    const paid = paidFor(key)

    // "December 2026" when her periods are calendar months, otherwise "5 Dec – 4 Jan 2027"
    let label = joinsOnFirst ? formatMonth(key) : `${shortDate(start)} – ${shortDate(end, true)}`
    let due = rent
    let daysStayed: number | undefined
    if (leaving && isLast) {
      daysStayed = Math.max(1, Math.min(totalDays, dayNumber(uptoDate) - dayNumber(start) + 1))
      if (rule === 'per_day') {
        if (daysStayed < totalDays) due = Math.round((rent / totalDays) * daysStayed)
        label = `${label} (${daysStayed} of ${totalDays} days)`
      } else {
        label = `${label} (full period)`
      }
    }

    const settledOutside = (settled?.has(key) ?? false) && started
    items.push({
      month: key,
      label: settledOutside ? `${label} — paid earlier, not in system` : label,
      rent_due: settledOutside ? Math.min(due, paid) : due,
      amount_paid: paid,
      // A period that has not started is never owed yet
      balance: settledOutside || !started ? 0 : Math.max(0, due - paid),
      is_current_month: isLast,
      days_stayed: daysStayed,
      total_days: leaving && isLast ? totalDays : undefined,
      period_start: start,
      period_end: end,
      not_due_yet: !started,
    })
    key = nextMonth(key)
  }

  // Rent already paid for periods beyond the ones listed is money held on her behalf
  const lastListed = items.length > 0 ? items[items.length - 1].month : firstKey
  const laterMonths = Array.from(new Set(payments.map(p => p.period_month).filter(k => k > lastListed))).sort()
  for (const later of laterMonths) {
    const start = periodStart(checkInDate, later)
    items.push({
      month: later,
      label: `${joinsOnFirst ? formatMonth(later) : `from ${shortDate(start, true)}`} (paid in advance)`,
      rent_due: 0,
      amount_paid: paidFor(later),
      balance: 0,
      period_start: start,
      period_end: addDays(periodStart(checkInDate, nextMonth(later)), -1),
      not_due_yet: true,
    })
  }
  return items
}

/** Rent still owed across every period of a ledger. */
export function ledgerOwed(items: RentBreakdownItem[]): number {
  return items.reduce((sum, item) => sum + item.balance, 0)
}

/** Rent paid over and above what was due (a period paid in full before leaving early, or paid ahead). */
export function ledgerExcess(items: RentBreakdownItem[]): number {
  return items.reduce((sum, item) => sum + Math.max(0, item.amount_paid - item.rent_due), 0)
}

/**
 * The day her next unpaid rent falls due: the start of the first period, listed or not, that is
 * not fully paid. For a resident who is paid up this is the start of her next period.
 */
export function nextDueDate(input: Omit<RentLedgerInput, 'leaving' | 'includeThroughMonth'>): string {
  const ledger = buildRentLedger({ ...input, leaving: false })
  const unpaid = ledger.find(row => row.period_start && row.balance > 0)
  if (unpaid?.period_start) return unpaid.period_start
  let key = input.checkInDate.slice(0, 7)
  for (let i = 0; i < 480; i++) {
    const rent = rentForMonth(key, input.monthlyRent, input.rentChanges)
    const paid = input.payments.filter(p => p.period_month === key).reduce((sum, p) => sum + p.amount, 0)
    if (paid < rent) return periodStart(input.checkInDate, key)
    key = nextMonth(key)
  }
  return periodStart(input.checkInDate, key)
}

import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** The hostel runs on Indian Standard Time regardless of where the device clock is set. */
export const HOSTEL_TIME_ZONE = 'Asia/Kolkata'

/** INR with Indian digit grouping (₹1,25,000). Paise are shown only when the amount has them. */
export function formatCurrency(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: Number.isInteger(safe) ? 0 : 2,
    maximumFractionDigits: Number.isInteger(safe) ? 0 : 2,
  }).format(safe)
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/** "05 Nov 2026". Returns an em dash for empty or unparseable values instead of throwing. */
export function formatDate(date: string | Date | null | undefined): string {
  if (!date) return '—'
  const parsed = new Date(date)
  if (Number.isNaN(parsed.getTime())) return typeof date === 'string' ? date : '—'
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    // A bare YYYY-MM-DD is a calendar date, not an instant: never shift it across midnight.
    timeZone: typeof date === 'string' && DATE_ONLY.test(date) ? 'UTC' : HOSTEL_TIME_ZONE,
  }).format(parsed)
}

/** Today's calendar date at the hostel as YYYY-MM-DD. */
export function todayIST(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: HOSTEL_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

/** The current billing month at the hostel as YYYY-MM. */
export function currentMonthIST(now: Date = new Date()): string {
  return todayIST(now).slice(0, 7)
}

/** "November 2026" for a YYYY-MM value. */
export function formatMonth(month: string): string {
  const [y, m] = month.split('-').map(Number)
  if (!y || !m) return month
  return new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(y, m - 1, 1)))
}

/** RFC 4122 v4 id; falls back to Math.random on browsers without crypto.randomUUID (non-HTTPS). */
export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

/** 10-digit Indian mobile number starting 6–9. Accepts spaces, dashes and a +91 / 0 prefix. */
export function normalizeIndianMobile(input: string): string | null {
  const digits = input.replace(/\D/g, '')
  const local = digits.length === 12 && digits.startsWith('91')
    ? digits.slice(2)
    : digits.length === 11 && digits.startsWith('0')
      ? digits.slice(1)
      : digits
  return /^[6-9]\d{9}$/.test(local) ? local : null
}

export function generateRefNo(): string {
  const year = todayIST().slice(0, 4)
  const random = Math.floor(Math.random() * 9999).toString().padStart(4, '0')
  return `HST-${year}-${random}`
}

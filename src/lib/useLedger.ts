import { useCallback } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as api from '@/lib/api'
import { useAuth } from '@/contexts/AuthContext'
import { financialYearOf } from '@/lib/ledger'
import { todayIST } from '@/lib/utils'
import type { BooksStatus } from '@/types/ledger'

// The ledger is read on demand by the accounts screens. Keys start with ['hostel', 'ledger'] so the
// live-update channel and sign-out clear them together with the rest of the hostel data.
const LEDGER = ['hostel', 'ledger'] as const

const common = { staleTime: 10_000, refetchOnMount: 'always', refetchOnWindowFocus: true, retry: 1 } as const

function useLedgerUser(): { userId: string | undefined; allowed: boolean } {
  const { session, isAccounts } = useAuth()
  const userId = session?.user?.id
  return { userId, allowed: !!userId && isAccounts }
}

/** The state of the books: start date, financial year, locks and the cash book check. */
export function useBooksStatus() {
  const { userId, allowed } = useLedgerUser()
  return useQuery({ queryKey: [...LEDGER, 'status', userId], queryFn: api.fetchBooksStatus, enabled: allowed, ...common })
}

/** The chart of accounts without balances: for account pickers. */
export function useLedgerAccounts() {
  const { userId, allowed } = useLedgerUser()
  return useQuery({ queryKey: [...LEDGER, 'accounts', userId], queryFn: api.fetchLedgerAccounts, enabled: allowed, ...common })
}

/** Every account with its opening balance and movement between two dates. */
export function useTrialBalance(from: string | null, to: string | null) {
  const { userId, allowed } = useLedgerUser()
  return useQuery({
    queryKey: [...LEDGER, 'trial-balance', userId, from, to],
    queryFn: () => api.fetchTrialBalance(from as string, to as string),
    enabled: allowed && !!from && !!to && from <= to,
    placeholderData: keepPreviousData,
    ...common,
  })
}

/** One account's lines between two dates, with the balance brought forward. */
export function useAccountLedger(accountId: string | null, from: string | null, to: string | null) {
  const { userId, allowed } = useLedgerUser()
  return useQuery({
    queryKey: [...LEDGER, 'account', userId, accountId, from, to],
    queryFn: () => api.fetchAccountLedger(accountId as string, from as string, to as string),
    enabled: allowed && !!accountId && !!from && !!to && from <= to,
    placeholderData: keepPreviousData,
    ...common,
  })
}

export function useVouchers(from: string | null, to: string | null, kind: 'all' | 'manual' | 'auto') {
  const { userId, allowed } = useLedgerUser()
  return useQuery({
    queryKey: [...LEDGER, 'vouchers', userId, from, to, kind],
    queryFn: () => api.fetchVouchers(from as string, to as string, kind),
    enabled: allowed && !!from && !!to && from <= to,
    placeholderData: keepPreviousData,
    ...common,
  })
}

export function useVoucher(entryId: string | null) {
  const { userId, allowed } = useLedgerUser()
  return useQuery({
    queryKey: [...LEDGER, 'voucher', userId, entryId],
    queryFn: () => api.fetchVoucher(entryId as string),
    enabled: allowed && !!entryId,
    ...common,
  })
}

export function useOpeningBalances(enabled = true) {
  const { userId, allowed } = useLedgerUser()
  return useQuery({
    queryKey: [...LEDGER, 'opening', userId],
    queryFn: api.fetchOpeningBalances,
    enabled: allowed && enabled,
    ...common,
  })
}

/**
 * Call after anything that writes to the ledger. A voucher on a cash or bank account also moves
 * the cash book, so the money data is refreshed with it.
 */
export function useLedgerRefresh(): () => Promise<void> {
  const queryClient = useQueryClient()
  return useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: LEDGER }),
      queryClient.invalidateQueries({ queryKey: ['hostel', 'money'] }),
    ])
  }, [queryClient])
}

// ───────────────────────────── Writes ─────────────────────────────

function useLedgerMutation<TArgs, TResult>(mutationFn: (args: TArgs) => Promise<TResult>) {
  const refresh = useLedgerRefresh()
  return useMutation({ mutationFn, onSuccess: () => refresh() })
}

export const useSaveLedgerAccount = () => useLedgerMutation(api.saveLedgerAccount)
export const usePostJournalVoucher = () => useLedgerMutation(api.postJournalVoucher)
export const useReverseJournalVoucher = () =>
  useLedgerMutation((args: { entryId: string; reason: string; date: string | null }) => api.reverseJournalVoucher(args.entryId, args.reason, args.date))
export const useSaveOpeningBalances = () => useLedgerMutation(api.saveOpeningBalances)
export const useSetBooksLock = () => useLedgerMutation(api.setBooksLock)
export const useCloseFinancialYear = () => useLedgerMutation(api.closeFinancialYear)
export const useReopenFinancialYear = () => useLedgerMutation(api.reopenFinancialYear)
export const usePostMissingToLedger = () => useLedgerMutation(() => api.postMissingToLedger())

// ───────────────────────────── Dates the screens work from ─────────────────────────────

export interface BooksDates {
  /** Today at the hostel, as the database sees it. */
  today: string
  /** The day before the books began: opening balances are dated here. */
  opening: string
  /** First day of the books. */
  start: string
  /** 4 = the financial year runs 1 April to 31 March. */
  startMonth: number
  status: BooksStatus | undefined
}

/** Dates every ledger screen needs, with safe values while the books status is still loading. */
export function useBooksDates(): BooksDates {
  const { data: status } = useBooksStatus()
  const today = status?.today || todayIST()
  const startMonth = status?.fy_start_month || 4
  const fallback = financialYearOf(today, startMonth).from
  return {
    today,
    opening: status?.opening_date || fallback,
    start: status?.start_date || fallback,
    startMonth,
    status,
  }
}

import { useState, useEffect, useRef, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useDemoData } from '@/contexts/DemoDataContext'
import { useAuth } from '@/contexts/AuthContext'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { BRAND } from '@/lib/brandConfig'
import { MythreeLogo } from '@/components/MythreeLogo'
import type { Resident } from '@/types/database'
import {
  Delete, CheckCircle2, Lock,
  Clock, ShieldAlert, Sparkles, Building2, UserCheck, ArrowDownRight, ArrowUpRight
} from 'lucide-react'

const OUT_REASONS = [
  'College / Classes',
  'Office / Work',
  'Hospital / Clinical duty',
  'Market / Shopping',
  'Home Visit / Leave',
  'Other'
]

const MAX_FAILS = 5
/** Each further run of wrong PINs locks the keypad for longer: 1, 5, then 15 minutes. */
const LOCK_SECONDS = [60, 300, 900]
const LOCK_STORAGE_KEY = 'mythree_kiosk_lock_v1'
/** A verified resident's card closes by itself if nobody confirms, so the next person cannot punch for her. */
const IDLE_CLOSE_MS = 20000
const SUCCESS_CLOSE_MS = 2200

interface KioskLockState {
  fails: number
  level: number
  lockedUntil: number
}

function readLockState(): KioskLockState {
  try {
    const raw = localStorage.getItem(LOCK_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<KioskLockState>
      return { fails: Number(parsed.fails) || 0, level: Number(parsed.level) || 0, lockedUntil: Number(parsed.lockedUntil) || 0 }
    }
  } catch {
    // ignore unreadable state
  }
  return { fails: 0, level: 0, lockedUntil: 0 }
}

function writeLockState(state: KioskLockState): void {
  try {
    localStorage.setItem(LOCK_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // storage unavailable: the lock still applies for this page view
  }
}

export function AttendanceKioskPage() {
  const navigate = useNavigate()
  const { profile, verifyPassword } = useAuth()
  const { residents, recordAttendanceMovement, getResidentAttendanceStatus } = useDemoData()
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  // The lock survives a page reload, so refreshing the tablet does not hand out fresh attempts
  const [lockState, setLockState] = useState<KioskLockState>(readLockState)
  const [lockCountdown, setLockCountdown] = useState(() => Math.max(0, Math.ceil((readLockState().lockedUntil - Date.now()) / 1000)))
  const [currentTime, setCurrentTime] = useState(new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' }))

  // Punch modal state
  const [verifiedResident, setVerifiedResident] = useState<Resident | null>(null)
  const [selectedReason, setSelectedReason] = useState(OUT_REASONS[0])
  const [successMessage, setSuccessMessage] = useState('')
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [punching, setPunching] = useState(false)
  const [punchError, setPunchError] = useState('')

  // Leaving the kiosk needs the staff password
  const [showExit, setShowExit] = useState(false)
  const [exitPassword, setExitPassword] = useState('')
  const [exitError, setExitError] = useState('')
  const [exitBusy, setExitBusy] = useState(false)

  const updateLock = (next: KioskLockState) => {
    setLockState(next)
    writeLockState(next)
  }

  const closePunchCard = useCallback(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
    setSuccessMessage('')
    setPunchError('')
    setVerifiedResident(null)
    setSelectedReason(OUT_REASONS[0])
  }, [])

  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current)
  }, [])

  // Auto-close an unconfirmed card after a short idle period
  useEffect(() => {
    if (!verifiedResident || successMessage) return
    const idle = setTimeout(closePunchCard, IDLE_CLOSE_MS)
    return () => clearTimeout(idle)
  }, [verifiedResident, successMessage, selectedReason, closePunchCard])

  // Clock tick
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' }))
    }, 1000)
    return () => clearInterval(timer)
  }, [])

  // Lockout countdown
  useEffect(() => {
    if (lockCountdown <= 0) return
    const timer = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((lockState.lockedUntil - Date.now()) / 1000))
      setLockCountdown(remaining)
      if (remaining === 0) setError('')
    }, 1000)
    return () => clearInterval(timer)
  }, [lockCountdown, lockState.lockedUntil])

  const handleDigit = (digit: string) => {
    if (lockCountdown > 0 || verifiedResident) return
    if (pin.length < 4) {
      setError('')
      const nextPin = pin + digit
      setPin(nextPin)
      if (nextPin.length === 4) {
        verifyPinCode(nextPin)
      }
    }
  }

  const handleDelete = () => {
    if (lockCountdown > 0) return
    setPin(prev => prev.slice(0, -1))
    setError('')
  }

  const handleClear = () => {
    if (lockCountdown > 0) return
    setPin('')
    setError('')
  }

  const verifyPinCode = (inputPin: string) => {
    // S1: Allow strictly resident's personal PIN (no mobile number last 4 digits, no demo bypass)
    const matched = residents.find(
      r => r.status === 'active' && r.pin_active !== false && r.pin === inputPin
    )

    if (!matched) {
      const nextFail = lockState.fails + 1
      setPin('')
      if (nextFail >= MAX_FAILS) {
        const seconds = LOCK_SECONDS[Math.min(lockState.level, LOCK_SECONDS.length - 1)]
        updateLock({ fails: 0, level: lockState.level + 1, lockedUntil: Date.now() + seconds * 1000 })
        setLockCountdown(seconds)
        setError('Too many wrong PINs. Please ask the warden for help.')
      } else {
        updateLock({ ...lockState, fails: nextFail })
        setError(`Wrong PIN. ${MAX_FAILS - nextFail} ${MAX_FAILS - nextFail === 1 ? 'try' : 'tries'} left.`)
      }
    } else {
      // A correct PIN clears the wrong-attempt count so honest typos never add up to a lock
      updateLock({ fails: 0, level: 0, lockedUntil: 0 })
      setError('')
      setPin('')
      setSelectedReason(OUT_REASONS[0])
      setSuccessMessage('')
      setVerifiedResident(matched)
    }
  }

  const handleExecutePunch = async (direction: 'IN' | 'OUT') => {
    if (!verifiedResident || successMessage || punching) return

    const note = direction === 'OUT' ? selectedReason : 'Returned to hostel'
    setPunching(true)
    try {
      await recordAttendanceMovement(verifiedResident.id, direction, note, 'Entrance Kiosk Punch')
    } catch (err) {
      setPunchError(err instanceof Error ? err.message : 'Could not record this. Please tell the warden.')
      return
    } finally {
      setPunching(false)
    }
    setPunchError('')

    const firstName = (verifiedResident.application?.full_name || 'Resident').split(' ')[0]
    setSuccessMessage(
      direction === 'IN'
        ? `Welcome back, ${firstName}! Marked IN.`
        : `Take care, ${firstName}! Marked OUT.`
    )

    if (closeTimer.current) clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(closePunchCard, SUCCESS_CLOSE_MS)
  }

  const handleExit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!exitPassword || exitBusy) return
    setExitBusy(true)
    setExitError('')
    const confirmed = await verifyPassword(exitPassword)
    setExitBusy(false)
    if (!confirmed) {
      setExitError('Wrong password. Only staff can close the kiosk.')
      setExitPassword('')
      return
    }
    navigate('/attendance')
  }

  const currentStatus = verifiedResident ? getResidentAttendanceStatus(verifiedResident.id).status : 'IN'

  return (
    <div className="min-h-screen bg-neutral-950 text-white flex flex-col justify-between p-4 sm:p-6 select-none">
      {/* Top Bar */}
      <div className="flex items-center justify-between border-b border-neutral-800 pb-4">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => { setExitPassword(''); setExitError(''); setShowExit(true) }}
          className="text-neutral-500 hover:bg-neutral-900 hover:text-white"
        >
          <Lock className="h-4 w-4" />
          Staff
        </Button>
        <div className="flex items-center gap-2">
          <MythreeLogo variant="horizontal" size="sm" color="#ffffff" />
          <span className="hidden font-bold text-sm tracking-wide text-neutral-300 sm:inline">Entrance Kiosk</span>
        </div>
        <div className="flex items-center gap-2 text-neutral-400 font-mono text-sm">
          <Clock className="h-4 w-4 text-primary" />
          <span>{currentTime}</span>
        </div>
      </div>

      {/* Main Kiosk Keypad */}
      <div className="max-w-md w-full mx-auto space-y-6 py-4">
        <div className="text-center space-y-1">
          <h2 className="text-2xl font-bold tracking-tight">Enter Your 4-Digit PIN</h2>
          <p className="text-sm text-neutral-400">to mark yourself IN or OUT</p>
        </div>

        {/* PIN Dots */}
        <div className="flex justify-center gap-4 py-2">
          {[0, 1, 2, 3].map((idx) => {
            const hasChar = pin.length > idx
            return (
              <div
                key={idx}
                className={`w-12 h-14 rounded-xl border-2 flex items-center justify-center text-2xl font-bold transition-all ${
                  hasChar
                    ? 'border-primary bg-primary/20 text-white shadow-lg shadow-primary/20 scale-105'
                    : 'border-neutral-800 bg-neutral-900 text-neutral-600'
                }`}
              >
                {hasChar ? '•' : ''}
              </div>
            )
          })}
        </div>

        {/* Error message / Lockout warning */}
        {error && (
          <div role="alert" className="p-3 bg-red-950/60 border border-red-800/80 rounded-xl text-center text-sm text-red-200 flex items-center justify-center gap-2">
            <ShieldAlert className="h-4 w-4 text-red-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {lockCountdown > 0 && (
          <div className="p-4 bg-amber-950/60 border border-amber-800 rounded-xl text-center text-amber-200 space-y-1">
            <Lock className="h-6 w-6 text-amber-400 mx-auto" />
            <p className="font-bold text-sm">Keypad Locked</p>
            <p className="text-xs">
              Try again in {lockCountdown >= 60 ? `${Math.ceil(lockCountdown / 60)} min` : `${lockCountdown} sec`}
            </p>
          </div>
        )}

        {/* Keypad Grid */}
        <div className="grid grid-cols-3 gap-3 max-w-xs mx-auto">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
            <button
              key={digit}
              type="button"
              disabled={lockCountdown > 0}
              onClick={() => handleDigit(digit)}
              className="h-16 rounded-2xl bg-neutral-900 border border-neutral-800 hover:bg-neutral-800 active:scale-95 transition-all text-2xl font-bold flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            disabled={lockCountdown > 0 || pin.length === 0}
            onClick={handleClear}
            className="h-16 rounded-2xl bg-neutral-900/60 border border-neutral-800 hover:bg-neutral-800 text-xs font-semibold uppercase text-neutral-400 flex items-center justify-center disabled:opacity-20"
          >
            Clear
          </button>
          <button
            type="button"
            disabled={lockCountdown > 0}
            onClick={() => handleDigit('0')}
            className="h-16 rounded-2xl bg-neutral-900 border border-neutral-800 hover:bg-neutral-800 active:scale-95 transition-all text-2xl font-bold flex items-center justify-center disabled:opacity-30"
          >
            0
          </button>
          <button
            type="button"
            disabled={lockCountdown > 0 || pin.length === 0}
            onClick={handleDelete}
            aria-label="Delete last digit"
            className="h-16 rounded-2xl bg-neutral-900/60 border border-neutral-800 hover:bg-neutral-800 text-neutral-400 flex items-center justify-center disabled:opacity-20"
          >
            <Delete className="h-6 w-6" />
          </button>
        </div>

        {/* Info Hint */}
        <div className="max-w-xs mx-auto pt-2 text-center text-xs text-neutral-500">
          Forgot your PIN? Ask the warden.
        </div>
      </div>

      {/* Bottom Footer */}
      <div className="text-center text-xs text-neutral-500 border-t border-neutral-900 pt-3">
        {BRAND.name} · Kiosk Station · {BRAND.address.city}, {BRAND.address.state}
      </div>

      {/* Resident Punch Modal */}
      <Dialog open={!!verifiedResident} onClose={() => { if (!successMessage) closePunchCard() }}>
        {verifiedResident && (
          <div className="space-y-4 p-2 text-neutral-900 dark:text-white">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-lg">
                <UserCheck className="h-5 w-5 text-primary" />
                Attendance Verification
              </DialogTitle>
            </DialogHeader>

            {successMessage ? (
              <div className="p-6 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-center space-y-2">
                <CheckCircle2 className="h-12 w-12 text-emerald-500 mx-auto animate-bounce" />
                <p className="text-lg font-bold text-emerald-600 dark:text-emerald-400">{successMessage}</p>
                <p className="text-xs text-muted-foreground">Recorded in the hostel register</p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="p-4 bg-muted/60 rounded-xl border flex items-center justify-between">
                  <div>
                    <h3 className="font-bold text-base">{verifiedResident.application?.full_name}</h3>
                    <p className="text-xs text-muted-foreground">
                      Room {verifiedResident.bed?.room?.room_no || '—'} · Bed {verifiedResident.bed?.bed_label}
                    </p>
                  </div>
                  <Badge variant={currentStatus === 'IN' ? 'success' : 'warning'} className="text-xs px-2.5 py-1">
                    Currently {currentStatus}
                  </Badge>
                </div>

                {currentStatus === 'IN' ? (
                  <div className="space-y-3">
                    <p className="text-xs font-semibold text-muted-foreground">Purpose of Leaving (Marking OUT):</p>
                    <div className="grid grid-cols-2 gap-2">
                      {OUT_REASONS.map(r => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => setSelectedReason(r)}
                          aria-pressed={selectedReason === r}
                          className={`min-h-[44px] p-2.5 rounded-lg text-sm font-medium border text-left transition-all ${
                            selectedReason === r
                              ? 'bg-primary text-primary-foreground border-primary'
                              : 'bg-muted/40 hover:bg-muted border-neutral-300 dark:border-neutral-700'
                          }`}
                        >
                          {r}
                        </button>
                      ))}
                    </div>

                    <Button
                      className="w-full py-6 text-sm font-bold bg-amber-600 hover:bg-amber-700 text-white gap-2 mt-2"
                      onClick={() => handleExecutePunch('OUT')}
                      disabled={punching}
                    >
                      <ArrowUpRight className="h-4 w-4" /> Punch OUT (Leaving Hostel)
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-3 pt-2">
                    <p className="text-xs text-muted-foreground text-center">
                      Welcome back! Confirm your entry to mark yourself inside the hostel.
                    </p>
                    <Button
                      className="w-full py-6 text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white gap-2"
                      onClick={() => handleExecutePunch('IN')}
                      disabled={punching}
                    >
                      <ArrowDownRight className="h-4 w-4" /> Punch IN (Returning to Hostel)
                    </Button>
                  </div>
                )}
              </div>
            )}

            {punchError && (
              <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{punchError}</p>
            )}

            <DialogFooter className="pt-2">
              <Button variant="outline" onClick={closePunchCard} disabled={!!successMessage}>
                Not me / Cancel
              </Button>
            </DialogFooter>
          </div>
        )}
      </Dialog>

      {/* Staff-only exit */}
      <Dialog open={showExit} onClose={() => setShowExit(false)}>
        <form onSubmit={handleExit} className="space-y-4 text-neutral-900">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock className="h-5 w-5 text-primary" /> Close the kiosk
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Enter the password for {profile?.name || 'the signed-in staff account'} to return to the staff screens.
          </p>
          <div>
            <Label htmlFor="kiosk-exit-password">Staff password</Label>
            <Input
              id="kiosk-exit-password"
              type="password"
              autoComplete="current-password"
              value={exitPassword}
              onChange={(e) => { setExitPassword(e.target.value); setExitError('') }}
              className="mt-1 h-11"
            />
            {exitError && <p className="mt-1 text-xs text-destructive" role="alert">{exitError}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setShowExit(false)}>Stay in kiosk</Button>
            <Button type="submit" disabled={!exitPassword || exitBusy}>{exitBusy ? 'Checking…' : 'Close kiosk'}</Button>
          </DialogFooter>
        </form>
      </Dialog>
    </div>
  )
}


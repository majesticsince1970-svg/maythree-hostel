import { useState, useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { BRAND } from '@/lib/brandConfig'
import { MythreeLogo } from '@/components/MythreeLogo'
import { LogIn, AlertCircle, Eye, EyeOff, ShieldAlert, ArrowRight, Loader2 } from 'lucide-react'

const MAX_ATTEMPTS = 5
/** Each further run of wrong passwords locks sign-in for longer: 1, 5, then 15 minutes. */
const LOCK_SECONDS = [60, 300, 900]
const LOCK_STORAGE_KEY = 'mythree_login_lock_v1'

interface LoginLockState {
  fails: number
  level: number
  lockedUntil: number
}

// Kept in localStorage so reloading the page or opening a new tab does not hand out fresh attempts.
// This only slows down guessing on this device; real enforcement belongs on the server.
function readLock(): LoginLockState {
  try {
    const raw = localStorage.getItem(LOCK_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LoginLockState>
      return { fails: Number(parsed.fails) || 0, level: Number(parsed.level) || 0, lockedUntil: Number(parsed.lockedUntil) || 0 }
    }
  } catch {
    // unreadable state is treated as no lock
  }
  return { fails: 0, level: 0, lockedUntil: 0 }
}

function writeLock(state: LoginLockState | null): void {
  try {
    if (state) localStorage.setItem(LOCK_STORAGE_KEY, JSON.stringify(state))
    else localStorage.removeItem(LOCK_STORAGE_KEY)
  } catch {
    // storage unavailable
  }
}

function secondsLeft(lockedUntil: number): number {
  return Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000))
}

export function LoginPage() {
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [lock, setLock] = useState<LoginLockState>(readLock)
  const [remainingSeconds, setRemainingSeconds] = useState(() => secondsLeft(readLock().lockedUntil))
  const { signIn } = useAuth()
  const navigate = useNavigate()

  useEffect(() => {
    if (remainingSeconds <= 0) return
    const interval = setInterval(() => setRemainingSeconds(secondsLeft(lock.lockedUntil)), 1000)
    return () => clearInterval(interval)
  }, [remainingSeconds, lock.lockedUntil])

  const isLockedOut = remainingSeconds > 0

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isLockedOut || loading) return
    if (!identifier.trim() || !password) {
      setError('Enter your username and password.')
      return
    }

    setError('')
    setLoading(true)

    try {
      const { error: authError } = await signIn(identifier, password)
      if (authError) {
        const fails = lock.fails + 1
        if (fails >= MAX_ATTEMPTS) {
          const seconds = LOCK_SECONDS[Math.min(lock.level, LOCK_SECONDS.length - 1)]
          const next = { fails: 0, level: lock.level + 1, lockedUntil: Date.now() + seconds * 1000 }
          setLock(next)
          writeLock(next)
          setRemainingSeconds(seconds)
          setError('')
        } else {
          const next = { ...lock, fails }
          setLock(next)
          writeLock(next)
          // Deliberately generic so it does not reveal which usernames exist
          setError('Wrong username or password.')
        }
        setPassword('')
      } else {
        writeLock(null)
        navigate('/', { replace: true })
      }
    } catch {
      setError('Could not sign in. Check your internet connection and try again.')
    } finally {
      setLoading(false)
    }
  }

  const waitLabel = remainingSeconds >= 60
    ? `${Math.ceil(remainingSeconds / 60)} minute${Math.ceil(remainingSeconds / 60) === 1 ? '' : 's'}`
    : `${remainingSeconds} second${remainingSeconds === 1 ? '' : 's'}`

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-b from-primary/10 via-app to-app p-4">
      <main className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <MythreeLogo variant="full" size="md" color="#10375C" />
          <h1 className="mt-4 text-xl font-bold tracking-tight">Staff sign in</h1>
          <p className="mt-1 text-sm text-muted-foreground">Hostel management for authorised staff</p>
        </div>

        <div className="rounded-2xl border bg-card p-5 shadow-lg sm:p-6">
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            {isLockedOut && (
              <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
                <p>
                  Too many wrong attempts. Try again in <span className="font-semibold">{waitLabel}</span>,
                  or ask an admin to reset your password.
                </p>
              </div>
            )}

            {error && !isLockedOut && (
              <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
                <p>{error}</p>
              </div>
            )}

            <div>
              <Label htmlFor="login-identifier">Username or email</Label>
              <Input
                id="login-identifier"
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={identifier}
                onChange={(e) => { setIdentifier(e.target.value); setError('') }}
                disabled={isLockedOut}
                className="mt-1 h-12"
              />
            </div>

            <div>
              <Label htmlFor="login-password">Password</Label>
              <div className="relative mt-1">
                <Input
                  id="login-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); setError('') }}
                  disabled={isLockedOut}
                  className="h-12 pr-12"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(v => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="absolute right-0 top-0 flex h-12 w-12 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                </button>
              </div>
            </div>

            <Button type="submit" className="h-12 w-full text-base" disabled={loading || isLockedOut}>
              {loading ? <Loader2 className="animate-spin" /> : <LogIn />}
              {loading ? 'Signing in…' : 'Sign in'}
            </Button>

            <p className="text-center text-xs text-muted-foreground">
              Forgot your password? Ask a hostel admin to set a new one.
            </p>
          </form>
        </div>

        <Link
          to="/apply"
          className="mt-4 flex items-center justify-between gap-3 rounded-2xl border bg-card p-4 text-sm shadow-sm transition-colors hover:border-primary/40"
        >
          <span>
            <span className="block font-semibold">Looking for a room?</span>
            <span className="block text-muted-foreground">Apply for admission to {BRAND.name}</span>
          </span>
          <ArrowRight className="h-5 w-5 shrink-0 text-primary" />
        </Link>
      </main>
    </div>
  )
}

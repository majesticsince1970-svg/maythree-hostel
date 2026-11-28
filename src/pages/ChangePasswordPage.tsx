import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth, MIN_PASSWORD_LENGTH } from '@/contexts/AuthContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MythreeLogo } from '@/components/MythreeLogo'
import { useToast } from '@/components/ui/toast'
import { Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react'

interface ChangePasswordPageProps {
  /** Shown straight after sign-in when the account must not keep its current password. */
  forced?: boolean
}

export function ChangePasswordPage({ forced = false }: ChangePasswordPageProps) {
  const { profile, changePassword, signOut } = useAuth()
  const { addToast } = useToast()
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving) return
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Use at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }
    if (password !== confirm) {
      setError('The two passwords do not match.')
      return
    }
    setSaving(true)
    setError('')
    const { error: changeError } = await changePassword(password)
    setSaving(false)
    if (changeError) {
      setError(changeError.message)
      return
    }
    addToast({ type: 'success', title: 'Password changed', description: 'Use the new password next time you sign in.' })
    if (!forced) navigate('/', { replace: true })
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-b from-primary/10 via-app to-app p-4">
      <main className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <MythreeLogo variant="full" size="md" color="#10375C" />
          <h1 className="mt-4 flex items-center gap-2 text-xl font-bold tracking-tight">
            <KeyRound className="h-5 w-5 text-primary" />
            {forced ? 'Choose your own password' : 'Change password'}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {forced
              ? `Welcome, ${profile?.name || 'staff member'}. The password you signed in with was set by someone else, so please replace it with one only you know.`
              : `Signed in as ${profile?.email || profile?.name || ''}`}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 rounded-2xl border bg-card p-5 shadow-lg sm:p-6" noValidate>
          <div>
            <Label htmlFor="new-password">New password</Label>
            <div className="relative mt-1">
              <Input
                id="new-password"
                type={visible ? 'text' : 'password'}
                autoComplete="new-password"
                value={password}
                onChange={(e) => { setPassword(e.target.value); setError('') }}
                className="h-12 pr-12"
              />
              <button
                type="button"
                onClick={() => setVisible(v => !v)}
                aria-label={visible ? 'Hide password' : 'Show password'}
                className="absolute right-0 top-0 flex h-12 w-12 items-center justify-center text-muted-foreground hover:text-foreground"
              >
                {visible ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
              </button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">At least {MIN_PASSWORD_LENGTH} characters. Do not reuse a password from another site.</p>
          </div>
          <div>
            <Label htmlFor="confirm-password">Type it again</Label>
            <Input
              id="confirm-password"
              type={visible ? 'text' : 'password'}
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => { setConfirm(e.target.value); setError('') }}
              className="mt-1 h-12"
            />
          </div>

          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}

          <Button type="submit" className="h-12 w-full text-base" disabled={saving || !password || !confirm}>
            {saving && <Loader2 className="animate-spin" />}
            {saving ? 'Saving…' : 'Save new password'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            onClick={() => (forced ? signOut() : navigate(-1))}
          >
            {forced ? 'Sign out' : 'Cancel'}
          </Button>
        </form>
      </main>
    </div>
  )
}

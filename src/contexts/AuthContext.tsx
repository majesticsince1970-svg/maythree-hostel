import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { User, Session } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import { markPasswordChanged } from '@/lib/api'
import type { StaffProfile, StaffRole } from '@/types/database'

/** Staff may type just the first part of a hostel address ("warden" for warden@maythree.com). */
export const STAFF_EMAIL_DOMAIN = 'maythree.com'
export const MIN_PASSWORD_LENGTH = 8

export interface SignedInProfile extends StaffProfile {
  must_change_password: boolean
}

interface AuthContextType {
  user: User | null
  session: Session | null
  profile: SignedInProfile | null
  loading: boolean
  /** True when the account must choose a new password before using the app. */
  mustChangePassword: boolean
  signIn: (identifier: string, password: string) => Promise<{ error: Error | null }>
  signOut: () => Promise<void>
  /** Confirms the signed-in person's password again (used before leaving the entrance kiosk). */
  verifyPassword: (password: string) => Promise<boolean>
  changePassword: (newPassword: string) => Promise<{ error: Error | null }>
  isAdmin: boolean
  isStaff: boolean
  isStoreStaff: boolean
  /** The accounts department: the accountant, and the admin who can do everything */
  isAccounts: boolean
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export function emailForIdentifier(identifier: string): string {
  const clean = identifier.trim().toLowerCase()
  return clean.includes('@') ? clean : `${clean}@${STAFF_EMAIL_DOMAIN}`
}

interface StaffProfileRow {
  user_id: string
  name: string
  role: StaffRole
  email: string | null
  must_change_password: boolean | null
}

async function loadProfile(userId: string): Promise<SignedInProfile | null> {
  const { data, error } = await supabase
    .from('staff_profiles')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle()
  if (error || !data) return null
  const row = data as unknown as StaffProfileRow
  return {
    user_id: row.user_id,
    name: row.name,
    role: row.role,
    email: row.email || undefined,
    username: row.email ? row.email.split('@')[0] : undefined,
    must_change_password: !!row.must_change_password,
  }
}

// Earlier versions kept staff passwords and a fake session in browser storage. Remove them.
function removeLegacyCredentials(): void {
  try {
    for (const key of ['mythree_active_user', 'mythree_auth_users_v3', 'mythree_auth_users_v2', 'mythree_auth_users', 'demo_user_email']) {
      localStorage.removeItem(key)
    }
  } catch {
    // storage unavailable: nothing to clean
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<SignedInProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const profileUserId = useRef<string | null>(null)

  useEffect(() => {
    removeLegacyCredentials()
    let active = true

    const apply = async (next: Session | null) => {
      if (!active) return
      setSession(next)
      const userId = next?.user?.id ?? null
      if (!userId) {
        profileUserId.current = null
        setProfile(null)
        setLoading(false)
        return
      }
      // Token refreshes fire this again for the same person; the profile does not need reloading
      if (profileUserId.current === userId) {
        setLoading(false)
        return
      }
      const loaded = await loadProfile(userId)
      if (!active) return
      profileUserId.current = loaded ? userId : null
      setProfile(loaded)
      setLoading(false)
    }

    supabase.auth.getSession()
      .then(({ data }) => apply(data.session))
      .catch(() => { if (active) setLoading(false) })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, next) => {
      // Supabase calls this while holding its auth lock; defer our own queries until it is released
      setTimeout(() => { void apply(next) }, 0)
    })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  const signIn = useCallback(async (identifier: string, password: string) => {
    if (!identifier.trim() || !password) return { error: new Error('Enter your email and password.') }
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email: emailForIdentifier(identifier), password })
      if (error || !data.user) {
        const offline = /fetch|network/i.test(error?.message || '')
        return { error: new Error(offline ? 'Could not reach the server. Check your internet connection.' : 'Wrong email or password.') }
      }
      const loaded = await loadProfile(data.user.id)
      if (!loaded) {
        await supabase.auth.signOut().catch(() => {})
        return { error: new Error('This account has no staff role yet. Ask an admin to add you under Settings → Staff accounts.') }
      }
      profileUserId.current = loaded.user_id
      setSession(data.session)
      setProfile(loaded)
      return { error: null }
    } catch {
      return { error: new Error('Could not reach the server. Check your internet connection.') }
    }
  }, [])

  const signOut = useCallback(async () => {
    profileUserId.current = null
    setProfile(null)
    setSession(null)
    await supabase.auth.signOut().catch(() => {})
  }, [])

  const verifyPassword = useCallback(async (password: string) => {
    const email = session?.user?.email
    if (!email || !password) return false
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    return !error && !!data.user
  }, [session])

  const changePassword = useCallback(async (newPassword: string) => {
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return { error: new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`) }
    }
    const { error } = await supabase.auth.updateUser({ password: newPassword })
    if (error) {
      const same = /different from the old|same password/i.test(error.message)
      return { error: new Error(same ? 'Choose a password you have not used before.' : error.message || 'Could not change the password.') }
    }
    try {
      await markPasswordChanged()
    } catch (err) {
      return { error: err instanceof Error ? err : new Error('Password changed, but the account could not be updated. Sign in again.') }
    }
    setProfile(prev => (prev ? { ...prev, must_change_password: false } : prev))
    return { error: null }
  }, [])

  const value = useMemo<AuthContextType>(() => ({
    user: session?.user ?? null,
    session,
    profile,
    loading,
    mustChangePassword: !!profile?.must_change_password,
    signIn,
    signOut,
    verifyPassword,
    changePassword,
    isAdmin: profile?.role === 'admin',
    isStaff: profile?.role === 'staff' || profile?.role === 'admin',
    isStoreStaff: profile?.role === 'store_staff' || profile?.role === 'admin',
    isAccounts: profile?.role === 'accountant' || profile?.role === 'admin',
  }), [session, profile, loading, signIn, signOut, verifyPassword, changePassword])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) throw new Error('useAuth must be used within an AuthProvider')
  return context
}

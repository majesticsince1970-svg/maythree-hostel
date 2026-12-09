// Staff account administration.
//
// Creating sign-ins and setting other people's passwords needs Supabase's service role key,
// which must never reach a browser. This function holds that key and does exactly four things,
// each only when the caller is a signed-in admin (checked against staff_profiles on every call):
//   create        – new sign-in + staff profile
//   update        – name, role or sign-in email of an existing staff member
//   set_password  – set a temporary password (the person must change it at next sign-in)
//   delete        – remove a staff member's access
import { createClient } from 'jsr:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const ROLES = ['admin', 'staff', 'store_staff', 'accountant']
const MIN_PASSWORD_LENGTH = 8
const EMAIL_PATTERN = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/

// Supabase provides the admin key to Edge Functions in one of two forms, depending on whether the
// project uses the newer secret keys or the legacy service_role key. Neither is ever sent to a browser.
function adminKey(): string | null {
  try {
    const named = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}') as Record<string, string>
    if (named.default) return named.default
    const first = Object.values(named)[0]
    if (first) return first
  } catch {
    // fall through to the legacy key
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || null
}

function reply(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return reply({ error: 'Method not allowed' }, 405)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceKey = adminKey()
  if (!supabaseUrl || !serviceKey) return reply({ error: 'Server is not configured' }, 500)

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })

  // Who is calling? The token is verified with Supabase Auth, then the role is read from the database.
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
  if (!token) return reply({ error: 'Sign in again.' }, 401)
  const { data: callerData, error: callerError } = await admin.auth.getUser(token)
  const caller = callerData?.user
  if (callerError || !caller) return reply({ error: 'Your session has expired. Sign in again.' }, 401)

  const { data: callerProfile } = await admin.from('staff_profiles').select('role').eq('user_id', caller.id).maybeSingle()
  if (callerProfile?.role !== 'admin') return reply({ error: 'Only an admin can manage staff accounts.' }, 403)

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return reply({ error: 'Invalid request' }, 400)
  }

  const action = String(body.action || '')
  const adminCount = async (): Promise<number> => {
    const { count } = await admin.from('staff_profiles').select('user_id', { count: 'exact', head: true }).eq('role', 'admin')
    return count ?? 0
  }

  try {
    if (action === 'create') {
      const email = String(body.email || '').trim().toLowerCase()
      const name = String(body.name || '').trim()
      const role = String(body.role || '')
      const password = String(body.password || '')
      if (name.length < 2) return reply({ error: 'Enter the staff member’s full name.' }, 400)
      if (!EMAIL_PATTERN.test(email)) return reply({ error: 'Enter a valid sign-in email.' }, 400)
      if (!ROLES.includes(role)) return reply({ error: 'Choose a role.' }, 400)
      if (password.length < MIN_PASSWORD_LENGTH) return reply({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` }, 400)

      const { data: created, error: createError } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
      if (createError || !created?.user) {
        const taken = /already|registered|exists/i.test(createError?.message || '')
        return reply({ error: taken ? 'Someone already signs in with that email.' : (createError?.message || 'Could not create the account.') }, 400)
      }
      const { error: profileError } = await admin.from('staff_profiles')
        .insert({ user_id: created.user.id, name, role, email, must_change_password: true })
      if (profileError) {
        // Do not leave a sign-in behind without a staff profile
        await admin.auth.admin.deleteUser(created.user.id)
        return reply({ error: 'Could not save the staff profile. Nothing was created.' }, 500)
      }
      return reply({ user_id: created.user.id })
    }

    const userId = String(body.user_id || '')
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return reply({ error: 'Unknown staff member.' }, 400)
    const { data: target } = await admin.from('staff_profiles').select('user_id, role, email').eq('user_id', userId).maybeSingle()
    if (!target) return reply({ error: 'This staff member no longer exists.' }, 404)

    if (action === 'update') {
      const changes: Record<string, unknown> = {}
      if (body.name !== undefined) {
        const name = String(body.name).trim()
        if (name.length < 2) return reply({ error: 'Enter the staff member’s full name.' }, 400)
        changes.name = name
      }
      if (body.role !== undefined) {
        const role = String(body.role)
        if (!ROLES.includes(role)) return reply({ error: 'Choose a role.' }, 400)
        if (target.role === 'admin' && role !== 'admin') {
          if (userId === caller.id) return reply({ error: 'You cannot remove your own admin role.' }, 400)
          if ((await adminCount()) <= 1) return reply({ error: 'At least one admin account is required.' }, 400)
        }
        changes.role = role
      }
      if (body.email !== undefined) {
        const email = String(body.email).trim().toLowerCase()
        if (!EMAIL_PATTERN.test(email)) return reply({ error: 'Enter a valid sign-in email.' }, 400)
        if (email !== (target.email || '').toLowerCase()) {
          const { error: emailError } = await admin.auth.admin.updateUserById(userId, { email, email_confirm: true })
          if (emailError) {
            const taken = /already|registered|exists/i.test(emailError.message)
            return reply({ error: taken ? 'Someone already signs in with that email.' : emailError.message }, 400)
          }
          changes.email = email
        }
      }
      if (Object.keys(changes).length > 0) {
        const { error: updateError } = await admin.from('staff_profiles').update(changes).eq('user_id', userId)
        if (updateError) return reply({ error: 'Could not update the staff profile.' }, 500)
      }
      return reply({ user_id: userId })
    }

    if (action === 'set_password') {
      const password = String(body.password || '')
      if (password.length < MIN_PASSWORD_LENGTH) return reply({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` }, 400)
      // email_confirm lets accounts created before this system (never confirmed) sign in
      const { error: passwordError } = await admin.auth.admin.updateUserById(userId, { password, email_confirm: true })
      if (passwordError) return reply({ error: passwordError.message || 'Could not change the password.' }, 400)
      // Someone else chose this password, so its owner must replace it (unless they set their own)
      await admin.from('staff_profiles').update({ must_change_password: userId !== caller.id }).eq('user_id', userId)
      return reply({ user_id: userId })
    }

    if (action === 'delete') {
      if (userId === caller.id) return reply({ error: 'You cannot delete your own account.' }, 400)
      if (target.role === 'admin' && (await adminCount()) <= 1) return reply({ error: 'At least one admin account is required.' }, 400)
      const { error: profileError } = await admin.from('staff_profiles').delete().eq('user_id', userId)
      if (profileError) return reply({ error: 'Could not remove the staff profile.' }, 500)
      // Their past records keep the name stored on each record; only the sign-in is removed
      const { error: deleteError } = await admin.auth.admin.deleteUser(userId)
      if (deleteError) return reply({ error: 'Access was removed, but the sign-in could not be deleted. Remove it in Supabase.' }, 500)
      return reply({ user_id: userId })
    }

    return reply({ error: 'Unknown action' }, 400)
  } catch (err) {
    console.error('staff-admin failed', err)
    return reply({ error: 'Something went wrong. Nothing was changed.' }, 500)
  }
})

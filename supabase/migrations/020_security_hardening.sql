-- Migration 020: Security hardening
--
-- Closes the gaps reported by the Supabase security advisor and by the code review:
--   1. app_users (migration 017) let anyone, signed in or not, read every staff password.
--   2. Staff passwords were also copied into audit_log.new_values.
--   3. SECURITY DEFINER functions could be called by anonymous visitors and had a mutable search_path.
--   4. Reporting views ran with the owner's rights, bypassing row level security.
--   5. vacated_residents / checkout_receipts were readable and writable by ANY signed-in account.
--   6. The anonymous role held table privileges it never needs.
--
-- Safe to run more than once.

-- ── 1. Staff passwords must never be readable through the API ──────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.app_users') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Public read app_users for login" ON public.app_users;
    DROP POLICY IF EXISTS "Admin read app_users" ON public.app_users;
    CREATE POLICY "Admin read app_users" ON public.app_users
      FOR SELECT TO authenticated
      USING (public.is_admin());
    REVOKE ALL ON TABLE public.app_users FROM anon;
  END IF;
END;
$$;

-- ── 2. Remove passwords that were written into the audit log ───────────────────────────────
UPDATE public.audit_log
   SET new_values = new_values - 'password'
 WHERE new_values ? 'password';

UPDATE public.audit_log
   SET old_values = old_values - 'password'
 WHERE old_values ? 'password';

-- ── 3. Lock down SECURITY DEFINER functions ────────────────────────────────────────────────
DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature, p.proname
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'is_staff', 'is_admin', 'is_store_staff', 'allocate_bed', 'check_out',
         'approve_rent_change', 'approve_amenity_change', 'next_ref_no', 'update_updated_at'
       )
  LOOP
    -- A fixed search_path stops a caller from shadowing tables the function reads
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', fn.signature);
    -- Nobody gets these by default; signed-in staff are granted them explicitly below
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', fn.signature);
    IF fn.proname <> 'update_updated_at' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn.signature);
    END IF;
  END LOOP;
END;
$$;

-- ── 4. Reporting views obey the caller's row level security ────────────────────────────────
-- v_public_room_options is deliberately left as it is: the public admission form reads it
-- without signing in, and it only exposes room type, rent and a count of free beds.
DO $$
DECLARE
  v TEXT;
BEGIN
  FOREACH v IN ARRAY ARRAY['v_occupancy', 'v_rent_due', 'v_stock_on_hand', 'v_store_daily'] LOOP
    IF to_regclass('public.' || v) IS NOT NULL THEN
      EXECUTE format('ALTER VIEW public.%I SET (security_invoker = on)', v);
      EXECUTE format('REVOKE ALL ON public.%I FROM anon', v);
    END IF;
  END LOOP;
END;
$$;

-- ── 5. Departure log and checkout receipts: staff only ─────────────────────────────────────
DROP POLICY IF EXISTS "Staff can read vacated_residents" ON public.vacated_residents;
DROP POLICY IF EXISTS "Staff can insert vacated_residents" ON public.vacated_residents;
DROP POLICY IF EXISTS "Staff read vacated_residents" ON public.vacated_residents;
DROP POLICY IF EXISTS "Staff insert vacated_residents" ON public.vacated_residents;
DROP POLICY IF EXISTS "Admin manage vacated_residents" ON public.vacated_residents;
CREATE POLICY "Staff read vacated_residents" ON public.vacated_residents
  FOR SELECT TO authenticated
  USING (public.is_staff());
CREATE POLICY "Staff insert vacated_residents" ON public.vacated_residents
  FOR INSERT TO authenticated
  WITH CHECK (public.is_staff());
CREATE POLICY "Admin manage vacated_residents" ON public.vacated_residents
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Staff can read checkout_receipts" ON public.checkout_receipts;
DROP POLICY IF EXISTS "Staff can insert checkout_receipts" ON public.checkout_receipts;
DROP POLICY IF EXISTS "Staff read checkout_receipts" ON public.checkout_receipts;
DROP POLICY IF EXISTS "Staff insert checkout_receipts" ON public.checkout_receipts;
DROP POLICY IF EXISTS "Admin manage checkout_receipts" ON public.checkout_receipts;
CREATE POLICY "Staff read checkout_receipts" ON public.checkout_receipts
  FOR SELECT TO authenticated
  USING (public.is_staff());
CREATE POLICY "Staff insert checkout_receipts" ON public.checkout_receipts
  FOR INSERT TO authenticated
  WITH CHECK (public.is_staff());
CREATE POLICY "Admin manage checkout_receipts" ON public.checkout_receipts
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ── 6. Anonymous visitors may only submit an application and its documents ─────────────────
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
GRANT INSERT ON TABLE public.applications TO anon;
GRANT INSERT ON TABLE public.documents TO anon;
GRANT SELECT ON public.v_public_room_options TO anon;

-- An application submitted from the public form always starts in the review queue
DROP POLICY IF EXISTS "Anyone can submit applications" ON public.applications;
CREATE POLICY "Anyone can submit applications" ON public.applications
  FOR INSERT TO anon
  WITH CHECK (status::text IN ('submitted', 'pending_approval') AND reviewed_by IS NULL);

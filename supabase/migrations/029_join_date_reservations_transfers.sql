-- Migration 029: joining date, bed reservations and bed transfers
--
--   * an admin can correct a resident's joining date; her rent periods run from that day of the
--     month, so her due date follows it
--   * a bed can be reserved for someone who will join on a later date, and the reservation is
--     closed when she is admitted or when it is cancelled
--   * a resident can be moved to another bed, with the move kept on record
--
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS bed_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bed_id UUID NOT NULL REFERENCES beds(id),
  application_id UUID REFERENCES applications(id),
  guest_name TEXT NOT NULL,
  guest_phone TEXT,
  expected_join_date DATE NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'fulfilled', 'cancelled')),
  reserved_by UUID,
  reserved_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ,
  closed_by_name TEXT,
  close_reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS bed_reservations_one_active_per_bed ON bed_reservations(bed_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS bed_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resident_id UUID NOT NULL REFERENCES residents(id),
  from_bed_id UUID NOT NULL REFERENCES beds(id),
  to_bed_id UUID NOT NULL REFERENCES beds(id),
  from_label TEXT NOT NULL,
  to_label TEXT NOT NULL,
  transferred_on DATE NOT NULL,
  old_rent NUMERIC(10,2) NOT NULL,
  new_rent NUMERIC(10,2) NOT NULL,
  note TEXT,
  transferred_by UUID,
  transferred_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bed_transfers_resident ON bed_transfers(resident_id);

CREATE OR REPLACE FUNCTION admit_resident(
  p_application_id UUID, p_bed_id UUID, p_check_in_date DATE, p_monthly_rent NUMERIC,
  p_deposit NUMERIC, p_advance_received BOOLEAN DEFAULT TRUE, p_advance_account_id UUID DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_app applications%ROWTYPE;
  v_bed beds%ROWTYPE;
  v_room_no TEXT;
  v_pin TEXT;
  v_id UUID;
  v_reserved_for TEXT;
  -- No advance is the same as an advance of ₹0
  v_deposit NUMERIC := COALESCE(p_deposit, 0);
  v_advance_required BOOLEAN := COALESCE((SELECT (value #>> '{}')::BOOLEAN FROM app_settings WHERE key = 'require_advance_on_admission'), FALSE);
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can allocate beds'; END IF;
  IF p_monthly_rent IS NULL OR p_monthly_rent <= 0 THEN RAISE EXCEPTION 'Monthly rent must be more than ₹0'; END IF;
  IF v_deposit < 0 THEN RAISE EXCEPTION 'Advance amount cannot be negative'; END IF;
  IF v_advance_required AND v_deposit <= 0 THEN
    RAISE EXCEPTION 'An advance is required on admission. Enter the advance amount, or turn this rule off under Settings.';
  END IF;
  IF p_check_in_date IS NULL OR p_check_in_date > hostel_today() THEN RAISE EXCEPTION 'The admission date cannot be in the future'; END IF;

  SELECT * INTO v_app FROM applications WHERE id = p_application_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This application could not be found'; END IF;
  IF v_app.status = 'rejected' THEN RAISE EXCEPTION 'This application was rejected and cannot be admitted'; END IF;

  SELECT * INTO v_bed FROM beds WHERE id = p_bed_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This bed no longer exists. Pick another bed.'; END IF;
  -- A reserved bed can be given to the person arriving; its reservation is closed below
  IF v_bed.status NOT IN ('available', 'reserved') OR EXISTS (
    SELECT 1 FROM residents WHERE bed_id = p_bed_id AND status::TEXT IN ('active', 'notice')
  ) THEN
    RAISE EXCEPTION 'Bed % is already taken. Pick a vacant bed.', v_bed.bed_label;
  END IF;
  SELECT guest_name INTO v_reserved_for FROM bed_reservations
   WHERE bed_id = p_bed_id AND status = 'active' AND application_id IS NOT NULL AND application_id <> p_application_id;
  IF v_reserved_for IS NOT NULL THEN
    RAISE EXCEPTION 'Bed % is reserved for %. Cancel that reservation first, or pick another bed.', v_bed.bed_label, v_reserved_for;
  END IF;
  IF EXISTS (SELECT 1 FROM residents WHERE application_id = p_application_id AND status::TEXT IN ('active', 'notice')) THEN
    RAISE EXCEPTION '% already holds a bed', v_app.full_name;
  END IF;

  SELECT room_no INTO v_room_no FROM rooms WHERE id = v_bed.room_id;

  -- A 4-digit entrance PIN that no current resident has
  LOOP
    v_pin := (1000 + floor(random() * 9000))::INTEGER::TEXT;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM residents WHERE pin = v_pin AND status::TEXT IN ('active', 'notice'));
  END LOOP;

  INSERT INTO residents (application_id, bed_id, check_in_date, monthly_rent, deposit_amount, status, pin, pin_active, advance_received)
  VALUES (p_application_id, p_bed_id, p_check_in_date, p_monthly_rent, v_deposit, 'active', v_pin, TRUE, (COALESCE(p_advance_received, TRUE) OR v_deposit = 0))
  RETURNING id INTO v_id;

  UPDATE beds SET status = 'occupied' WHERE id = p_bed_id;
  UPDATE bed_reservations SET status = 'fulfilled', closed_at = now(), closed_by_name = current_staff_name(),
         close_reason = 'Admitted ' || v_app.full_name
   WHERE bed_id = p_bed_id AND status = 'active';
  -- She was given a different bed from the one held for her: release the held one
  UPDATE beds SET status = 'available'
   WHERE status = 'reserved' AND id IN (SELECT bed_id FROM bed_reservations WHERE application_id = p_application_id AND status = 'active');
  UPDATE bed_reservations SET status = 'cancelled', closed_at = now(), closed_by_name = current_staff_name(),
         close_reason = 'Admitted to Room ' || v_room_no || ' · Bed ' || v_bed.bed_label || ' instead'
   WHERE application_id = p_application_id AND status = 'active';
  UPDATE applications SET status = 'approved', reviewed_by = auth.uid(), review_note = 'Approved and bed allocated' WHERE id = p_application_id;

  INSERT INTO attendance_movements (resident_id, direction, note, recorded_by, recorded_by_name)
  VALUES (v_id, 'IN', 'Admitted to Room ' || v_room_no || ' · Bed ' || v_bed.bed_label, auth.uid(), current_staff_name());

  IF COALESCE(p_advance_received, TRUE) AND v_deposit > 0 THEN
    PERFORM post_cash(COALESCE(p_advance_account_id, account_for_kind('rent_collection')), hostel_today(), 'in', v_deposit,
      'advance', v_id, v_app.full_name || ' - Advance received (Room ' || v_room_no || ' · Bed ' || v_bed.bed_label || ')');
  END IF;

  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('admit_resident', 'residents', v_id,
    jsonb_build_object('application_id', p_application_id, 'bed_id', p_bed_id, 'rent', p_monthly_rent, 'deposit', v_deposit), auth.uid());

  RETURN v_id;
END;
$$;

-- Correct a resident's joining date (admin only)
CREATE OR REPLACE FUNCTION change_join_date(p_resident_id UUID, p_new_date DATE, p_reason TEXT DEFAULT NULL) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_res residents%ROWTYPE;
  v_first_paid TEXT;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Only an admin can change a joining date'; END IF;
  IF p_new_date IS NULL THEN RAISE EXCEPTION 'Choose the joining date'; END IF;
  IF p_new_date > hostel_today() THEN RAISE EXCEPTION 'The joining date cannot be in the future'; END IF;
  SELECT * INTO v_res FROM residents WHERE id = p_resident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This resident could not be found'; END IF;
  IF v_res.status::TEXT NOT IN ('active', 'notice') THEN RAISE EXCEPTION 'This resident has checked out'; END IF;
  IF p_new_date = v_res.check_in_date THEN RETURN; END IF;

  -- Rent already recorded must not end up before the day she joined
  SELECT MIN(period_month) INTO v_first_paid FROM payments WHERE resident_id = p_resident_id AND voided_at IS NULL;
  IF v_first_paid IS NOT NULL AND to_char(p_new_date, 'YYYY-MM') > v_first_paid THEN
    RAISE EXCEPTION 'Rent is recorded for %, which would be before this joining date. Choose an earlier date, or delete that rent record first.',
      to_char(to_date(v_first_paid, 'YYYY-MM'), 'Mon YYYY');
  END IF;

  UPDATE residents SET check_in_date = p_new_date WHERE id = p_resident_id;
  INSERT INTO audit_log (action, table_name, record_id, old_values, new_values, performed_by)
  VALUES ('change_join_date', 'residents', p_resident_id, jsonb_build_object('check_in_date', v_res.check_in_date),
    jsonb_build_object('check_in_date', p_new_date, 'reason', NULLIF(trim(COALESCE(p_reason, '')), '')), auth.uid());
END;
$$;

-- Hold a vacant bed for someone who will join on a later date
CREATE OR REPLACE FUNCTION reserve_bed(
  p_bed_id UUID, p_guest_name TEXT, p_guest_phone TEXT, p_expected_join_date DATE,
  p_application_id UUID DEFAULT NULL, p_note TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_bed beds%ROWTYPE;
  v_name TEXT := NULLIF(trim(COALESCE(p_guest_name, '')), '');
  v_phone TEXT := NULLIF(regexp_replace(COALESCE(p_guest_phone, ''), '\D', '', 'g'), '');
  v_id UUID;
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can reserve a bed'; END IF;
  IF p_application_id IS NOT NULL THEN
    SELECT COALESCE(v_name, full_name), COALESCE(v_phone, phone) INTO v_name, v_phone FROM applications WHERE id = p_application_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'This application could not be found'; END IF;
    IF EXISTS (SELECT 1 FROM residents WHERE application_id = p_application_id AND status::TEXT IN ('active', 'notice')) THEN
      RAISE EXCEPTION '% already holds a bed', v_name;
    END IF;
    IF EXISTS (SELECT 1 FROM bed_reservations WHERE application_id = p_application_id AND status = 'active') THEN
      RAISE EXCEPTION '% already has a bed reserved. Cancel that reservation first.', v_name;
    END IF;
  END IF;
  IF v_name IS NULL OR length(v_name) < 2 THEN RAISE EXCEPTION 'Enter the name of the person the bed is for'; END IF;
  IF v_phone IS NOT NULL AND v_phone !~ '^[6-9][0-9]{9}$' THEN RAISE EXCEPTION 'Enter a valid 10-digit mobile number'; END IF;
  IF p_expected_join_date IS NULL OR p_expected_join_date < hostel_today() THEN RAISE EXCEPTION 'The joining date cannot be in the past'; END IF;
  IF p_expected_join_date > hostel_today() + 120 THEN RAISE EXCEPTION 'A bed can be held for up to four months'; END IF;

  SELECT * INTO v_bed FROM beds WHERE id = p_bed_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This bed no longer exists'; END IF;
  IF v_bed.status NOT IN ('available', 'reserved')
     OR EXISTS (SELECT 1 FROM residents WHERE bed_id = p_bed_id AND status::TEXT IN ('active', 'notice'))
     OR EXISTS (SELECT 1 FROM bed_reservations WHERE bed_id = p_bed_id AND status = 'active') THEN
    RAISE EXCEPTION 'Bed % is not vacant. Pick a vacant bed.', v_bed.bed_label;
  END IF;

  INSERT INTO bed_reservations (bed_id, application_id, guest_name, guest_phone, expected_join_date, note, reserved_by, reserved_by_name)
  VALUES (p_bed_id, p_application_id, v_name, v_phone, p_expected_join_date, NULLIF(trim(COALESCE(p_note, '')), ''), auth.uid(), current_staff_name())
  RETURNING id INTO v_id;
  UPDATE beds SET status = 'reserved' WHERE id = p_bed_id;
  RETURN v_id;
END;
$$;

-- Release a reserved bed (the person is not coming, or the bed is needed)
CREATE OR REPLACE FUNCTION cancel_bed_reservation(p_reservation_id UUID, p_reason TEXT DEFAULT NULL) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_resv bed_reservations%ROWTYPE;
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can cancel a reservation'; END IF;
  SELECT * INTO v_resv FROM bed_reservations WHERE id = p_reservation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This reservation could not be found'; END IF;
  IF v_resv.status <> 'active' THEN RAISE EXCEPTION 'This reservation is already closed'; END IF;
  UPDATE bed_reservations SET status = 'cancelled', closed_at = now(), closed_by_name = current_staff_name(),
         close_reason = NULLIF(trim(COALESCE(p_reason, '')), '')
   WHERE id = p_reservation_id;
  UPDATE beds SET status = 'available'
   WHERE id = v_resv.bed_id AND status = 'reserved'
     AND NOT EXISTS (SELECT 1 FROM residents WHERE bed_id = v_resv.bed_id AND status::TEXT IN ('active', 'notice'));
END;
$$;

-- Move a resident to another vacant bed. Her joining date, rent periods and receipts stay as they are.
CREATE OR REPLACE FUNCTION transfer_resident(p_resident_id UUID, p_new_bed_id UUID, p_new_rent NUMERIC DEFAULT NULL, p_note TEXT DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_res residents%ROWTYPE;
  v_old beds%ROWTYPE;
  v_new beds%ROWTYPE;
  v_old_room TEXT;
  v_new_room TEXT;
  v_rent NUMERIC;
  v_join TEXT;
  v_period TEXT;
  v_last TEXT;
  v_today DATE := hostel_today();
  v_due_day INTEGER;
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can move a resident'; END IF;
  SELECT * INTO v_res FROM residents WHERE id = p_resident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This resident could not be found'; END IF;
  IF v_res.status::TEXT NOT IN ('active', 'notice') THEN RAISE EXCEPTION 'This resident has checked out'; END IF;
  IF p_new_bed_id IS NULL OR p_new_bed_id = v_res.bed_id THEN RAISE EXCEPTION 'Choose a different bed to move her to'; END IF;
  v_rent := COALESCE(p_new_rent, v_res.monthly_rent);
  IF v_rent <= 0 OR v_rent > 1000000 THEN RAISE EXCEPTION 'Enter a valid monthly rent'; END IF;

  -- Lock both beds in a fixed order so two moves at once cannot deadlock
  PERFORM 1 FROM beds WHERE id IN (v_res.bed_id, p_new_bed_id) ORDER BY id FOR UPDATE;
  SELECT * INTO v_old FROM beds WHERE id = v_res.bed_id;
  SELECT * INTO v_new FROM beds WHERE id = p_new_bed_id;
  IF v_new.id IS NULL THEN RAISE EXCEPTION 'This bed no longer exists. Pick another bed.'; END IF;
  IF v_new.status NOT IN ('available', 'reserved')
     OR EXISTS (SELECT 1 FROM residents WHERE bed_id = p_new_bed_id AND status::TEXT IN ('active', 'notice')) THEN
    RAISE EXCEPTION 'Bed % is not vacant. Pick a vacant bed.', v_new.bed_label;
  END IF;
  IF EXISTS (SELECT 1 FROM bed_reservations WHERE bed_id = p_new_bed_id AND status = 'active') THEN
    RAISE EXCEPTION 'Bed % is reserved. Cancel that reservation first, or pick another bed.', v_new.bed_label;
  END IF;
  SELECT room_no INTO v_old_room FROM rooms WHERE id = v_old.room_id;
  SELECT room_no INTO v_new_room FROM rooms WHERE id = v_new.room_id;

  UPDATE residents SET bed_id = p_new_bed_id WHERE id = p_resident_id;
  UPDATE beds SET status = 'available' WHERE id = v_old.id;
  UPDATE beds SET status = 'occupied' WHERE id = v_new.id;

  -- A new rent applies from the rent period she is in now; earlier periods keep the old rent
  IF v_rent <> v_res.monthly_rent THEN
    v_join := to_char(v_res.check_in_date, 'YYYY-MM');
    v_due_day := LEAST(EXTRACT(DAY FROM v_res.check_in_date)::INTEGER,
                       EXTRACT(DAY FROM (date_trunc('month', v_today) + INTERVAL '1 month - 1 day'))::INTEGER);
    v_period := CASE WHEN EXTRACT(DAY FROM v_today)::INTEGER >= v_due_day
                     THEN to_char(v_today, 'YYYY-MM')
                     ELSE to_char(v_today - INTERVAL '1 month', 'YYYY-MM') END;
    SELECT MAX(effective_month) INTO v_last FROM resident_rent_changes WHERE resident_id = p_resident_id;
    v_period := GREATEST(v_period, v_join, COALESCE(v_last, v_join));
    IF v_last IS NULL AND v_period > v_join THEN
      INSERT INTO resident_rent_changes (resident_id, effective_month, monthly_rent, changed_by, changed_by_name)
      VALUES (p_resident_id, v_join, v_res.monthly_rent, auth.uid(), current_staff_name());
    END IF;
    INSERT INTO resident_rent_changes (resident_id, effective_month, monthly_rent, changed_by, changed_by_name)
    VALUES (p_resident_id, v_period, v_rent, auth.uid(), current_staff_name())
    ON CONFLICT (resident_id, effective_month) DO UPDATE
      SET monthly_rent = EXCLUDED.monthly_rent, changed_by = EXCLUDED.changed_by, changed_by_name = EXCLUDED.changed_by_name, created_at = now();
    UPDATE residents SET monthly_rent = v_rent WHERE id = p_resident_id;
  END IF;

  INSERT INTO bed_transfers (resident_id, from_bed_id, to_bed_id, from_label, to_label, transferred_on, old_rent, new_rent, note, transferred_by, transferred_by_name)
  VALUES (p_resident_id, v_old.id, v_new.id, v_old_room || '-' || v_old.bed_label, v_new_room || '-' || v_new.bed_label, v_today,
          v_res.monthly_rent, v_rent, NULLIF(trim(COALESCE(p_note, '')), ''), auth.uid(), current_staff_name());
  INSERT INTO audit_log (action, table_name, record_id, old_values, new_values, performed_by)
  VALUES ('transfer_resident', 'residents', p_resident_id,
    jsonb_build_object('bed', v_old_room || '-' || v_old.bed_label, 'rent', v_res.monthly_rent),
    jsonb_build_object('bed', v_new_room || '-' || v_new.bed_label, 'rent', v_rent), auth.uid());
END;
$$;

-- Access rules
ALTER TABLE bed_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE bed_transfers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Staff read bed reservations" ON bed_reservations;
CREATE POLICY "Staff read bed reservations" ON bed_reservations FOR SELECT TO authenticated USING (is_staff());
DROP POLICY IF EXISTS "Admin manage bed reservations" ON bed_reservations;
CREATE POLICY "Admin manage bed reservations" ON bed_reservations FOR ALL TO authenticated USING (is_admin()) WITH CHECK (is_admin());
DROP POLICY IF EXISTS "Staff read bed transfers" ON bed_transfers;
CREATE POLICY "Staff read bed transfers" ON bed_transfers FOR SELECT TO authenticated USING (is_staff());
DROP POLICY IF EXISTS "Admin manage bed transfers" ON bed_transfers;
CREATE POLICY "Admin manage bed transfers" ON bed_transfers FOR ALL TO authenticated USING (is_admin()) WITH CHECK (is_admin());
REVOKE ALL ON bed_reservations, bed_transfers FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON bed_reservations, bed_transfers TO authenticated;

DO $$
DECLARE
  fn RECORD;
  t TEXT;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prokind = 'f'
       AND p.proname IN ('change_join_date', 'reserve_bed', 'cancel_bed_reservation', 'transfer_resident', 'admit_resident')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn.signature);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['bed_reservations', 'bed_transfers'] LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    EXCEPTION WHEN duplicate_object THEN NULL;
              WHEN undefined_object THEN NULL;
    END;
  END LOOP;
END;
$$;

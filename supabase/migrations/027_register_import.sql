-- Migration 027: bringing in residents from the hostel's paper/Excel register
--
-- The hostel was running before this system. import_register_resident() places one resident
-- from the register into her bed with her details and the rent she had already paid.
--   * Rent paid before the app is recorded as receipts numbered REG-0001 ..., so the months show
--     as paid. No cash book line is written for them: that money was received and spent or
--     banked before the accounts here were opened.
--   * A date of birth the register does not give (or gives wrongly) is left empty.
-- The function is not callable through the API; it is run by the database owner only.
-- Residents' details are never stored in this repository.
--
-- Safe to run more than once.

ALTER TABLE applications ALTER COLUMN dob DROP NOT NULL;

CREATE SEQUENCE IF NOT EXISTS register_receipt_seq;

CREATE OR REPLACE FUNCTION import_register_resident(p JSONB) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_bed beds%ROWTYPE;
  v_room_no TEXT := p->>'room_no';
  v_label TEXT := p->>'bed_label';
  v_name TEXT := trim(COALESCE(p->>'full_name', ''));
  v_check_in DATE := (p->>'check_in')::DATE;
  v_rent NUMERIC := (p->>'rent')::NUMERIC;
  v_advance NUMERIC := COALESCE((p->>'advance')::NUMERIC, 0);
  v_source TEXT := COALESCE(NULLIF(p->>'source', ''), 'the hostel register');
  v_admin UUID;
  v_app UUID;
  v_res UUID;
  v_pin TEXT;
  v_month TEXT;
  v_amount NUMERIC;
BEGIN
  IF length(v_name) < 2 THEN RAISE EXCEPTION 'Bed %-%: the resident has no name', v_room_no, v_label; END IF;
  IF v_rent IS NULL OR v_rent <= 0 THEN RAISE EXCEPTION 'Bed %-% (%): no monthly rent', v_room_no, v_label, v_name; END IF;
  IF v_check_in IS NULL OR v_check_in > hostel_today() THEN RAISE EXCEPTION 'Bed %-% (%): joining date missing or in the future', v_room_no, v_label, v_name; END IF;

  SELECT b.* INTO v_bed FROM beds b JOIN rooms r ON r.id = b.room_id
   WHERE r.room_no = v_room_no AND b.bed_label = v_label FOR UPDATE OF b;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bed %-% does not exist', v_room_no, v_label; END IF;

  -- Already brought in: do nothing, so a batch can be run again safely
  IF EXISTS (
    SELECT 1 FROM residents res JOIN applications a ON a.id = res.application_id
     WHERE res.bed_id = v_bed.id AND res.status::TEXT IN ('active', 'notice') AND lower(a.full_name) = lower(v_name)
  ) THEN
    RETURN 'already there';
  END IF;
  IF v_bed.status <> 'available' OR EXISTS (SELECT 1 FROM residents WHERE bed_id = v_bed.id AND status::TEXT IN ('active', 'notice')) THEN
    RAISE EXCEPTION 'Bed %-% is already taken by someone else', v_room_no, v_label;
  END IF;

  SELECT user_id INTO v_admin FROM staff_profiles WHERE role = 'admin' ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'There is no admin account to record the import under'; END IF;

  INSERT INTO applications (
    ref_no, full_name, dob, phone, email, permanent_address, occupation, institution_or_employer,
    id_proof_type, id_proof_no, emergency_name, emergency_relation, emergency_phone,
    status, submitted_at, reviewed_by, review_note
  ) VALUES (
    'HST-' || to_char(v_check_in, 'YYYY') || '-' || lpad(nextval('application_ref_seq')::TEXT, 4, '0'),
    v_name, NULLIF(p->>'dob', '')::DATE, COALESCE(p->>'phone', ''), NULLIF(trim(COALESCE(p->>'email', '')), ''),
    COALESCE(NULLIF(trim(p->>'address'), ''), 'Not recorded'), COALESCE(NULLIF(trim(p->>'occupation'), ''), 'Not recorded'),
    COALESCE(NULLIF(trim(p->>'institution'), ''), 'Not recorded'), COALESCE(NULLIF(trim(p->>'id_type'), ''), 'Not recorded'),
    COALESCE(NULLIF(trim(p->>'id_no'), ''), 'Not recorded'), COALESCE(NULLIF(trim(p->>'e_name'), ''), 'Not recorded'),
    COALESCE(NULLIF(trim(p->>'e_rel'), ''), 'Not recorded'), COALESCE(p->>'e_phone', ''),
    'approved', v_check_in::TIMESTAMPTZ, v_admin, 'Entered from ' || v_source
  ) RETURNING id INTO v_app;

  LOOP
    v_pin := (1000 + floor(random() * 9000))::INTEGER::TEXT;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM residents WHERE pin = v_pin AND status::TEXT IN ('active', 'notice'));
  END LOOP;

  INSERT INTO residents (application_id, bed_id, check_in_date, monthly_rent, deposit_amount, status, pin, pin_active, advance_received)
  VALUES (v_app, v_bed.id, v_check_in, v_rent, v_advance, 'active', v_pin, TRUE, TRUE)
  RETURNING id INTO v_res;
  UPDATE beds SET status = 'occupied' WHERE id = v_bed.id;

  INSERT INTO attendance_movements (resident_id, direction, note, recorded_by, recorded_by_name)
  VALUES (v_res, 'IN', 'Already staying — entered from ' || v_source, v_admin, 'Hostel register');

  -- Rent she had already paid, month by month
  FOR v_month, v_amount IN
    SELECT key, value::NUMERIC FROM jsonb_each_text(COALESCE(p->'paid', '{}'::JSONB)) ORDER BY key
  LOOP
    IF v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'Bed %-% (%): bad rent month %', v_room_no, v_label, v_name, v_month; END IF;
    IF v_amount > 0 THEN
      INSERT INTO payments (resident_id, period_month, amount, paid_on, mode, reference, received_by, received_by_name, receipt_no)
      VALUES (v_res, v_month, v_amount, GREATEST(v_check_in, to_date(v_month, 'YYYY-MM')), 'cash',
              'From ' || v_source || ' — paid before the app', v_admin, 'Hostel register',
              'REG-' || lpad(nextval('register_receipt_seq')::TEXT, 4, '0'));
    END IF;
  END LOOP;

  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('import_register_resident', 'residents', v_res,
    jsonb_build_object('room', v_room_no, 'bed', v_label, 'rent', v_rent, 'check_in', v_check_in, 'source', v_source), v_admin);
  RETURN 'added';
END;
$$;

REVOKE ALL ON FUNCTION import_register_resident(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE register_receipt_seq FROM anon;

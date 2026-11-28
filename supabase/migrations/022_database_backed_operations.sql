-- Migration 022: the database becomes the single source of truth
--
-- Until now residents, rent, expenses, cash and store records lived in each browser. This
-- migration adds what was missing in the schema and moves every money / stock / occupancy
-- operation into a database function that runs as ONE transaction with its own checks:
--   * who may do it (role), amounts, dates, stock and account balances are verified here,
--     not in the browser
--   * the cash book entry is written in the same transaction as the payment / expense / sale
--   * balances and stock levels are always computed from the ledgers, never stored
-- Staff can no longer insert rows into the money tables directly; they go through these functions.
--
-- Requires 021 (enum values) to be applied first. Safe to run more than once.

-- ═══════════════════════════════ 1. Schema additions ═══════════════════════════════

ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE staff_profiles sp SET email = u.email FROM auth.users u WHERE u.id = sp.user_id AND sp.email IS NULL;

ALTER TABLE rooms ADD COLUMN IF NOT EXISTS has_ac BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE rooms SET has_ac = TRUE WHERE room_no IN ('217', '218', '219') AND has_ac = FALSE
  AND NOT EXISTS (SELECT 1 FROM rooms WHERE has_ac);

ALTER TABLE residents ADD COLUMN IF NOT EXISTS pin VARCHAR(4);
ALTER TABLE residents ADD COLUMN IF NOT EXISTS pin_active BOOLEAN DEFAULT TRUE;
-- Whether the security deposit has actually been collected (it can be promised at admission and paid later)
ALTER TABLE residents ADD COLUMN IF NOT EXISTS advance_received BOOLEAN NOT NULL DEFAULT TRUE;

-- Display names kept with each record so history still reads correctly after a staff member leaves
ALTER TABLE payments ADD COLUMN IF NOT EXISTS received_by_name TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS recorded_by_name TEXT;
ALTER TABLE cash_transactions ADD COLUMN IF NOT EXISTS recorded_by_name TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS sold_by_name TEXT;
ALTER TABLE stock_purchases ADD COLUMN IF NOT EXISTS recorded_by UUID;
ALTER TABLE stock_purchases ADD COLUMN IF NOT EXISTS recorded_by_name TEXT;
ALTER TABLE stock_counts ADD COLUMN IF NOT EXISTS recorded_by_name TEXT;

CREATE TABLE IF NOT EXISTS attendance_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resident_id UUID NOT NULL REFERENCES residents(id),
  direction TEXT NOT NULL CHECK (direction IN ('IN', 'OUT')),
  moved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  note TEXT,
  recorded_by UUID,
  recorded_by_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_attendance_resident_time ON attendance_movements(resident_id, moved_at DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_time ON attendance_movements(moved_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID
);
INSERT INTO app_settings (key, value) VALUES
  ('checkout_rent_rule', '"per_day"'),
  ('ac_rent_per_head', '13000')
ON CONFLICT (key) DO NOTHING;

CREATE SEQUENCE IF NOT EXISTS application_ref_seq;
CREATE SEQUENCE IF NOT EXISTS rent_receipt_seq;
CREATE SEQUENCE IF NOT EXISTS checkout_receipt_seq;
-- Continue after any numbers that were already issued (re-running this never skips numbers)
DO $$
DECLARE
  v_existing BIGINT;
  v_last BIGINT;
  v_called BOOLEAN;
BEGIN
  SELECT COALESCE(MAX(substring(ref_no FROM '(\d+)$')::BIGINT), 0) INTO v_existing FROM applications WHERE ref_no ~ '^HST-\d{4}-\d+$';
  SELECT last_value, is_called INTO v_last, v_called FROM application_ref_seq;
  IF v_existing > (CASE WHEN v_called THEN v_last ELSE 0 END) THEN PERFORM setval('application_ref_seq', v_existing, TRUE); END IF;

  SELECT COALESCE(MAX(substring(receipt_no FROM '(\d+)$')::BIGINT), 0) INTO v_existing FROM payments WHERE receipt_no ~ '-\d+$';
  SELECT last_value, is_called INTO v_last, v_called FROM rent_receipt_seq;
  IF v_existing > (CASE WHEN v_called THEN v_last ELSE 0 END) THEN PERFORM setval('rent_receipt_seq', v_existing, TRUE); END IF;

  SELECT COALESCE(MAX(substring(receipt_no FROM '(\d+)$')::BIGINT), 0) INTO v_existing FROM checkout_receipts WHERE receipt_no ~ '-\d+$';
  SELECT last_value, is_called INTO v_last, v_called FROM checkout_receipt_seq;
  IF v_existing > (CASE WHEN v_called THEN v_last ELSE 0 END) THEN PERFORM setval('checkout_receipt_seq', v_existing, TRUE); END IF;
END;
$$;

-- One ledger account of each kind, with the names the app shows
INSERT INTO cash_accounts (name, kind, float_limit)
SELECT v.name, v.kind::cash_account_kind, v.float_limit
  FROM (VALUES
    ('Petty Cash', 'petty_cash', 50000::NUMERIC),
    ('Store Counter', 'store_counter', 10000::NUMERIC),
    ('Rent Cash', 'rent_collection', NULL::NUMERIC),
    ('Hostel Bank Account', 'bank', NULL::NUMERIC),
    ('Hostel UPI Account', 'upi', NULL::NUMERIC)
  ) AS v(name, kind, float_limit)
 WHERE NOT EXISTS (SELECT 1 FROM cash_accounts ca WHERE ca.kind::TEXT = v.kind);
UPDATE cash_accounts SET name = 'Hostel Bank Account' WHERE kind::TEXT = 'bank' AND name = 'Hostel Bank';
UPDATE cash_accounts SET name = 'Hostel UPI Account' WHERE kind::TEXT = 'upi' AND name = 'Hostel UPI';
CREATE UNIQUE INDEX IF NOT EXISTS cash_accounts_one_per_kind ON cash_accounts(kind);

-- ═══════════════════════════════ 2. Helpers ═══════════════════════════════

CREATE OR REPLACE FUNCTION hostel_today() RETURNS DATE
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT (now() AT TIME ZONE 'Asia/Kolkata')::DATE;
$$;

CREATE OR REPLACE FUNCTION current_staff_name() RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT name FROM staff_profiles WHERE user_id = auth.uid()), 'Staff');
$$;

CREATE OR REPLACE FUNCTION account_for_kind(p_kind TEXT) RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT id FROM cash_accounts WHERE kind::TEXT = p_kind AND is_active LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION cash_balance(p_account_id UUID) RETURNS NUMERIC
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0)
    FROM cash_transactions WHERE account_id = p_account_id;
$$;

CREATE OR REPLACE FUNCTION stock_on_hand(p_product_id UUID) RETURNS INTEGER
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(SUM(qty), 0)::INTEGER FROM stock_movements WHERE product_id = p_product_id;
$$;

-- Writes one cash book line. Internal: only called from the functions below.
CREATE OR REPLACE FUNCTION post_cash(
  p_account_id UUID, p_date DATE, p_direction cash_direction, p_amount NUMERIC,
  p_source cash_source, p_source_id UUID, p_note TEXT
) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_account_id IS NULL THEN RAISE EXCEPTION 'The ledger account for this entry does not exist'; END IF;
  INSERT INTO cash_transactions (account_id, txn_date, direction, amount, source, source_id, note, recorded_by, recorded_by_name)
  VALUES (p_account_id, p_date, p_direction, p_amount, p_source, p_source_id, p_note, auth.uid(), current_staff_name());
END;
$$;

-- Locks the account and refuses to take out more than it holds
CREATE OR REPLACE FUNCTION require_funds(p_account_id UUID, p_amount NUMERIC) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_name TEXT;
  v_balance NUMERIC;
BEGIN
  SELECT name INTO v_name FROM cash_accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose the account to pay from'; END IF;
  v_balance := cash_balance(p_account_id);
  IF p_amount > v_balance THEN
    RAISE EXCEPTION 'Not enough money in %: balance ₹%, needed ₹%. Top up the account or pay from another one.',
      v_name, trim(to_char(v_balance, 'FM99,99,99,990.00')), trim(to_char(p_amount, 'FM99,99,99,990.00'));
  END IF;
END;
$$;

-- ═══════════════════════════════ 3. Views ═══════════════════════════════

CREATE OR REPLACE VIEW v_cash_balances WITH (security_invoker = on) AS
SELECT ca.id AS account_id,
       COALESCE(SUM(CASE WHEN ct.direction = 'in' THEN ct.amount ELSE -ct.amount END), 0) AS balance
  FROM cash_accounts ca
  LEFT JOIN cash_transactions ct ON ct.account_id = ca.id
 GROUP BY ca.id;

CREATE OR REPLACE VIEW v_stock_levels WITH (security_invoker = on) AS
SELECT p.id AS product_id, COALESCE(SUM(sm.qty), 0)::INTEGER AS stock_on_hand
  FROM products p
  LEFT JOIN stock_movements sm ON sm.product_id = p.id
 GROUP BY p.id;

-- What the public admission form may show: room kinds, rent and whether any bed is free.
-- Runs with the owner's rights on purpose (applicants are not signed in); it exposes no personal data.
DROP VIEW IF EXISTS v_public_room_options;
CREATE VIEW v_public_room_options AS
SELECT rt.id AS room_type_id,
       rt.name AS room_type,
       r.has_ac,
       CASE WHEN r.has_ac
            THEN COALESCE((SELECT (value #>> '{}')::NUMERIC FROM app_settings WHERE key = 'ac_rent_per_head'), rt.rent_per_head)
            ELSE rt.rent_per_head END AS rent_per_head,
       COUNT(*) FILTER (WHERE b.status = 'available') AS beds_available
  FROM room_types rt
  JOIN rooms r ON r.room_type_id = rt.id AND r.is_active
  JOIN beds b ON b.room_id = r.id
 GROUP BY rt.id, rt.name, r.has_ac, rt.rent_per_head;

-- ═══════════════════════════════ 4. Public admission form ═══════════════════════════════

CREATE OR REPLACE FUNCTION submit_application(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID;
  v_ref TEXT;
  v_dob DATE;
  v_room_type UUID;
  v_ac TEXT := COALESCE(NULLIF(p->>'preferred_ac', ''), 'any');
  v_email TEXT := NULLIF(trim(COALESCE(p->>'email', '')), '');
BEGIN
  IF (SELECT COUNT(*) FROM applications WHERE submitted_at > now() - INTERVAL '1 hour') >= 60 THEN
    RAISE EXCEPTION 'Too many applications are being submitted right now. Please try again in a little while.';
  END IF;
  IF length(trim(COALESCE(p->>'full_name', ''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Enter your full name'; END IF;
  IF COALESCE(p->>'phone', '') !~ '^[6-9][0-9]{9}$' THEN RAISE EXCEPTION 'Enter a valid 10-digit mobile number'; END IF;
  IF COALESCE(p->>'emergency_phone', '') !~ '^[6-9][0-9]{9}$' THEN RAISE EXCEPTION 'Enter a valid 10-digit emergency contact number'; END IF;
  IF v_email IS NOT NULL AND (v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]{2,}$' OR length(v_email) > 120) THEN
    RAISE EXCEPTION 'Enter a valid email address';
  END IF;
  BEGIN
    v_dob := (p->>'dob')::DATE;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Enter a valid date of birth';
  END;
  IF v_dob IS NULL OR v_dob < DATE '1930-01-01' OR v_dob > hostel_today() - INTERVAL '16 years' THEN
    RAISE EXCEPTION 'Applicants must be at least 16 years old';
  END IF;
  IF length(trim(COALESCE(p->>'permanent_address', ''))) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'Enter your full home address'; END IF;
  IF length(trim(COALESCE(p->>'occupation', ''))) NOT BETWEEN 2 AND 60 THEN RAISE EXCEPTION 'Choose your occupation'; END IF;
  IF length(trim(COALESCE(p->>'institution_or_employer', ''))) NOT BETWEEN 2 AND 120 THEN RAISE EXCEPTION 'Enter your college or workplace'; END IF;
  IF length(trim(COALESCE(p->>'id_proof_type', ''))) NOT BETWEEN 2 AND 40 THEN RAISE EXCEPTION 'Choose your ID proof'; END IF;
  IF length(trim(COALESCE(p->>'id_proof_no', ''))) NOT BETWEEN 4 AND 40 THEN RAISE EXCEPTION 'Enter your ID number'; END IF;
  IF length(trim(COALESCE(p->>'emergency_name', ''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Enter your emergency contact name'; END IF;
  IF length(trim(COALESCE(p->>'emergency_relation', ''))) NOT BETWEEN 2 AND 40 THEN RAISE EXCEPTION 'Choose the relation of your emergency contact'; END IF;
  IF v_ac NOT IN ('yes', 'no', 'any') THEN v_ac := 'any'; END IF;

  IF COALESCE(p->>'preferred_room_type_id', '') ~ '^[0-9a-fA-F-]{36}$' THEN
    SELECT id INTO v_room_type FROM room_types WHERE id = (p->>'preferred_room_type_id')::UUID;
  END IF;

  v_ref := 'HST-' || to_char(hostel_today(), 'YYYY') || '-' || lpad(nextval('application_ref_seq')::TEXT, 4, '0');

  INSERT INTO applications (
    ref_no, full_name, dob, phone, email, permanent_address, occupation, institution_or_employer,
    id_proof_type, id_proof_no, emergency_name, emergency_relation, emergency_phone,
    preferred_room_type_id, preferred_ac, status
  ) VALUES (
    v_ref, trim(p->>'full_name'), v_dob, p->>'phone', v_email, trim(p->>'permanent_address'),
    trim(p->>'occupation'), trim(p->>'institution_or_employer'), trim(p->>'id_proof_type'),
    upper(trim(p->>'id_proof_no')), trim(p->>'emergency_name'), trim(p->>'emergency_relation'),
    p->>'emergency_phone', v_room_type, v_ac, 'submitted'
  ) RETURNING id INTO v_id;

  RETURN jsonb_build_object('id', v_id, 'ref_no', v_ref);
END;
$$;

-- Attach an uploaded file to an application that was submitted moments ago
CREATE OR REPLACE FUNCTION add_application_document(p_application_id UUID, p_kind TEXT, p_data TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_kind NOT IN ('photo', 'id_proof', 'certificate', 'other') THEN RAISE EXCEPTION 'Unknown document type'; END IF;
  IF p_data IS NULL OR p_data !~ '^data:(image/[a-z0-9.+-]+|application/pdf);base64,' THEN
    RAISE EXCEPTION 'Only images and PDF files can be uploaded';
  END IF;
  IF length(p_data) > 7500000 THEN RAISE EXCEPTION 'This file is too large'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM applications
     WHERE id = p_application_id AND status::TEXT IN ('submitted', 'pending_approval')
       AND submitted_at > now() - INTERVAL '2 hours'
  ) THEN
    RAISE EXCEPTION 'Documents can only be added while submitting an application';
  END IF;
  DELETE FROM documents WHERE application_id = p_application_id AND kind::TEXT = p_kind;
  INSERT INTO documents (application_id, kind, storage_path, verified)
  VALUES (p_application_id, p_kind::document_kind, p_data, FALSE);
END;
$$;

-- ═══════════════════════════════ 5. Admissions and residents ═══════════════════════════════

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
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can allocate beds'; END IF;
  IF p_monthly_rent IS NULL OR p_monthly_rent <= 0 THEN RAISE EXCEPTION 'Monthly rent must be more than ₹0'; END IF;
  IF p_deposit IS NULL OR p_deposit < 0 THEN RAISE EXCEPTION 'Advance amount cannot be negative'; END IF;
  IF p_check_in_date IS NULL OR p_check_in_date > hostel_today() THEN RAISE EXCEPTION 'The admission date cannot be in the future'; END IF;

  SELECT * INTO v_app FROM applications WHERE id = p_application_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This application could not be found'; END IF;
  IF v_app.status = 'rejected' THEN RAISE EXCEPTION 'This application was rejected and cannot be admitted'; END IF;

  SELECT * INTO v_bed FROM beds WHERE id = p_bed_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This bed no longer exists. Pick another bed.'; END IF;
  IF v_bed.status <> 'available' OR EXISTS (
    SELECT 1 FROM residents WHERE bed_id = p_bed_id AND status::TEXT IN ('active', 'notice')
  ) THEN
    RAISE EXCEPTION 'Bed % is already taken. Pick a vacant bed.', v_bed.bed_label;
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
  VALUES (p_application_id, p_bed_id, p_check_in_date, p_monthly_rent, p_deposit, 'active', v_pin, TRUE, (p_advance_received OR p_deposit = 0))
  RETURNING id INTO v_id;

  UPDATE beds SET status = 'occupied' WHERE id = p_bed_id;
  UPDATE applications SET status = 'approved', reviewed_by = auth.uid(), review_note = 'Approved and bed allocated' WHERE id = p_application_id;

  INSERT INTO attendance_movements (resident_id, direction, note, recorded_by, recorded_by_name)
  VALUES (v_id, 'IN', 'Admitted to Room ' || v_room_no || ' · Bed ' || v_bed.bed_label, auth.uid(), current_staff_name());

  IF p_advance_received AND p_deposit > 0 THEN
    PERFORM post_cash(COALESCE(p_advance_account_id, account_for_kind('rent_collection')), hostel_today(), 'in', p_deposit,
      'adjustment', v_id, v_app.full_name || ' - Advance received (Room ' || v_room_no || ' · Bed ' || v_bed.bed_label || ')');
  END IF;

  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('admit_resident', 'residents', v_id,
    jsonb_build_object('application_id', p_application_id, 'bed_id', p_bed_id, 'rent', p_monthly_rent, 'deposit', p_deposit), auth.uid());

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION mark_advance_received(p_resident_id UUID, p_account_id UUID DEFAULT NULL) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_res residents%ROWTYPE;
  v_name TEXT;
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can record an advance'; END IF;
  SELECT * INTO v_res FROM residents WHERE id = p_resident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This resident could not be found'; END IF;
  IF v_res.advance_received THEN RAISE EXCEPTION 'The advance for this resident is already recorded'; END IF;
  SELECT full_name INTO v_name FROM applications WHERE id = v_res.application_id;
  UPDATE residents SET advance_received = TRUE WHERE id = p_resident_id;
  IF v_res.deposit_amount > 0 THEN
    PERFORM post_cash(COALESCE(p_account_id, account_for_kind('rent_collection')), hostel_today(), 'in', v_res.deposit_amount,
      'adjustment', p_resident_id, v_name || ' - Advance received');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION reset_resident_pin(p_resident_id UUID) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_pin TEXT;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Only an admin can issue a new PIN'; END IF;
  IF NOT EXISTS (SELECT 1 FROM residents WHERE id = p_resident_id AND status::TEXT IN ('active', 'notice')) THEN
    RAISE EXCEPTION 'This resident is not staying at the hostel';
  END IF;
  LOOP
    v_pin := (1000 + floor(random() * 9000))::INTEGER::TEXT;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM residents WHERE pin = v_pin AND status::TEXT IN ('active', 'notice'));
  END LOOP;
  UPDATE residents SET pin = v_pin, pin_active = TRUE WHERE id = p_resident_id;
  RETURN v_pin;
END;
$$;

CREATE OR REPLACE FUNCTION record_attendance(p_resident_id UUID, p_direction TEXT, p_note TEXT DEFAULT NULL, p_via TEXT DEFAULT NULL)
RETURNS attendance_movements
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_row attendance_movements;
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can record attendance'; END IF;
  IF p_direction NOT IN ('IN', 'OUT') THEN RAISE EXCEPTION 'Direction must be IN or OUT'; END IF;
  IF NOT EXISTS (SELECT 1 FROM residents WHERE id = p_resident_id AND status::TEXT IN ('active', 'notice')) THEN
    RAISE EXCEPTION 'This resident is not staying at the hostel';
  END IF;
  INSERT INTO attendance_movements (resident_id, direction, note, recorded_by, recorded_by_name)
  VALUES (p_resident_id, p_direction, NULLIF(trim(COALESCE(p_note, '')), ''), auth.uid(),
          COALESCE(NULLIF(trim(COALESCE(p_via, '')), ''), current_staff_name()))
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

-- Names and rooms of current residents, for store staff billing a purchase to a resident's account
CREATE OR REPLACE FUNCTION list_resident_directory()
RETURNS TABLE (resident_id UUID, full_name TEXT, room_no TEXT, bed_label TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT res.id, a.full_name, r.room_no, b.bed_label
    FROM residents res
    JOIN applications a ON a.id = res.application_id
    JOIN beds b ON b.id = res.bed_id
    JOIN rooms r ON r.id = b.room_id
   WHERE res.status::TEXT IN ('active', 'notice') AND (is_staff() OR is_store_staff());
$$;

-- ═══════════════════════════════ 6. Rent, expenses and cash ═══════════════════════════════

CREATE OR REPLACE FUNCTION record_rent_payment(
  p_resident_id UUID, p_period_month TEXT, p_amount NUMERIC, p_mode payment_mode, p_reference TEXT DEFAULT NULL
) RETURNS payments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_row payments;
  v_name TEXT;
  v_reference TEXT := NULLIF(trim(COALESCE(p_reference, '')), '');
  v_kind TEXT;
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can record rent'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 1000000 THEN RAISE EXCEPTION 'Enter a valid payment amount'; END IF;
  IF p_period_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'Choose the month this rent is for'; END IF;
  IF p_mode <> 'cash' AND v_reference IS NULL THEN RAISE EXCEPTION 'Enter the UPI / bank reference number'; END IF;
  SELECT a.full_name INTO v_name FROM residents res JOIN applications a ON a.id = res.application_id WHERE res.id = p_resident_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Select the resident this payment is for'; END IF;

  INSERT INTO payments (resident_id, period_month, amount, paid_on, mode, reference, received_by, received_by_name, receipt_no)
  VALUES (p_resident_id, p_period_month, p_amount, hostel_today(), p_mode, v_reference, auth.uid(), current_staff_name(),
          'RCT-' || lpad(nextval('rent_receipt_seq')::TEXT, 4, '0'))
  RETURNING * INTO v_row;

  v_kind := CASE p_mode WHEN 'cash' THEN 'rent_collection' WHEN 'UPI' THEN 'upi' ELSE 'bank' END;
  PERFORM post_cash(account_for_kind(v_kind), v_row.paid_on, 'in', p_amount, 'rent_payment', v_row.id,
    'Rent ' || v_row.receipt_no || ' - ' || v_name || ' (' || p_period_month || ')' || COALESCE(' ref ' || v_reference, ''));
  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION record_expense(
  p_expense_date DATE, p_category_id UUID, p_vendor_id UUID, p_description TEXT,
  p_amount NUMERIC, p_paid_from TEXT, p_bill_no TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_account UUID;
  v_id UUID;
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can record expenses'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Expense amount must be more than ₹0'; END IF;
  IF p_expense_date IS NULL OR p_expense_date > hostel_today() THEN RAISE EXCEPTION 'The expense date cannot be in the future'; END IF;
  IF length(trim(COALESCE(p_description, ''))) < 2 THEN RAISE EXCEPTION 'Say what the money was spent on'; END IF;
  IF NOT EXISTS (SELECT 1 FROM expense_categories WHERE id = p_category_id) THEN RAISE EXCEPTION 'Choose a category'; END IF;
  IF p_paid_from NOT IN ('petty_cash', 'bank', 'upi') THEN RAISE EXCEPTION 'Choose the account this was paid from'; END IF;
  IF p_paid_from <> 'petty_cash' AND NOT is_admin() THEN RAISE EXCEPTION 'Only an admin can pay expenses from the bank or UPI account'; END IF;

  v_account := account_for_kind(p_paid_from);
  PERFORM require_funds(v_account, p_amount);

  INSERT INTO expenses (expense_date, category_id, vendor_id, description, amount, paid_from, bill_no, recorded_by, recorded_by_name, status, approved_by)
  VALUES (p_expense_date, p_category_id, p_vendor_id, trim(p_description), p_amount, p_paid_from,
          NULLIF(trim(COALESCE(p_bill_no, '')), ''), auth.uid(), current_staff_name(), 'approved', auth.uid())
  RETURNING id INTO v_id;

  PERFORM post_cash(v_account, p_expense_date, 'out', p_amount, 'expense', v_id, trim(p_description));
  RETURN v_id;
END;
$$;

-- Add money to an account, or move it between two accounts
CREATE OR REPLACE FUNCTION cash_top_up(p_target_account_id UUID, p_amount NUMERIC, p_source_account_id UUID DEFAULT NULL, p_note TEXT DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_target TEXT;
  v_source TEXT;
  v_note TEXT := NULLIF(trim(COALESCE(p_note, '')), '');
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Only an admin can top up or transfer between accounts'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Amount must be more than ₹0'; END IF;
  SELECT name INTO v_target FROM cash_accounts WHERE id = p_target_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose the account to add money to'; END IF;

  IF p_source_account_id IS NULL THEN
    PERFORM post_cash(p_target_account_id, hostel_today(), 'in', p_amount, 'top_up', NULL, COALESCE(v_note, 'Top-up for ' || v_target));
  ELSE
    IF p_source_account_id = p_target_account_id THEN RAISE EXCEPTION 'Choose two different accounts for a transfer'; END IF;
    SELECT name INTO v_source FROM cash_accounts WHERE id = p_source_account_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'The account to transfer from could not be found'; END IF;
    PERFORM require_funds(p_source_account_id, p_amount);
    PERFORM post_cash(p_source_account_id, hostel_today(), 'out', p_amount, 'transfer', NULL, 'Transfer to ' || v_target || COALESCE(': ' || v_note, ''));
    PERFORM post_cash(p_target_account_id, hostel_today(), 'in', p_amount, 'transfer', NULL, 'Transfer from ' || v_source || COALESCE(': ' || v_note, ''));
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION record_cash_count(p_account_id UUID, p_counted_amount NUMERIC, p_note TEXT DEFAULT NULL)
RETURNS NUMERIC
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_balance NUMERIC;
  v_diff NUMERIC;
  v_note TEXT := NULLIF(trim(COALESCE(p_note, '')), '');
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Only an admin can record a cash count'; END IF;
  IF p_counted_amount IS NULL OR p_counted_amount < 0 THEN RAISE EXCEPTION 'Counted amount cannot be negative'; END IF;
  PERFORM 1 FROM cash_accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose the account you counted'; END IF;
  v_balance := cash_balance(p_account_id);
  v_diff := p_counted_amount - v_balance;

  INSERT INTO cash_counts (account_id, count_date, counted_amount, system_balance, difference, note, counted_by)
  VALUES (p_account_id, hostel_today(), p_counted_amount, v_balance, v_diff, v_note, auth.uid())
  ON CONFLICT (account_id, count_date) DO UPDATE
    SET counted_amount = EXCLUDED.counted_amount, system_balance = EXCLUDED.system_balance,
        difference = EXCLUDED.difference, note = EXCLUDED.note, counted_by = EXCLUDED.counted_by, created_at = now();

  IF v_diff <> 0 THEN
    PERFORM post_cash(p_account_id, hostel_today(), CASE WHEN v_diff > 0 THEN 'in' ELSE 'out' END::cash_direction, abs(v_diff),
      'adjustment', NULL, 'Cash count ' || CASE WHEN v_diff > 0 THEN 'surplus' ELSE 'shortage' END || COALESCE(' - ' || v_note, ''));
  END IF;
  RETURN v_diff;
END;
$$;

-- ═══════════════════════════════ 7. Store ═══════════════════════════════

-- p_items: [{"product_id": "...", "qty": 2}]   Prices and costs are taken from the catalogue, not from the browser.
CREATE OR REPLACE FUNCTION record_sale(p_items JSONB, p_payment_mode sale_payment_mode, p_resident_id UUID DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_item JSONB;
  v_product products%ROWTYPE;
  v_qty INTEGER;
  v_stock INTEGER;
  v_total NUMERIC := 0;
  v_sale UUID;
BEGIN
  IF NOT (is_staff() OR is_store_staff()) THEN RAISE EXCEPTION 'Only staff can bill a sale'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Add at least one item to the order';
  END IF;
  IF p_payment_mode = 'on_account' AND NOT EXISTS (
    SELECT 1 FROM residents WHERE id = p_resident_id AND status::TEXT IN ('active', 'notice')
  ) THEN
    RAISE EXCEPTION 'Choose a current resident to bill this order to her account';
  END IF;

  INSERT INTO sales (sale_date, sold_by, sold_by_name, resident_id, payment_mode, total)
  VALUES (hostel_today(), auth.uid(), current_staff_name(), p_resident_id, p_payment_mode, 0)
  RETURNING id INTO v_sale;

  -- Lock products in a fixed order so two tills cannot deadlock or oversell the same stock
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) ORDER BY value->>'product_id' LOOP
    v_qty := (v_item->>'qty')::INTEGER;
    IF v_qty IS NULL OR v_qty < 1 THEN RAISE EXCEPTION 'Each quantity must be 1 or more'; END IF;
    SELECT * INTO v_product FROM products WHERE id = (v_item->>'product_id')::UUID FOR UPDATE;
    IF NOT FOUND OR NOT v_product.is_active THEN RAISE EXCEPTION 'One of the items is no longer in the catalogue'; END IF;
    v_stock := stock_on_hand(v_product.id);
    IF v_qty > v_stock THEN RAISE EXCEPTION 'Only % % in stock, but % were billed', v_stock, v_product.name, v_qty; END IF;

    INSERT INTO sale_items (sale_id, product_id, qty, unit_price, unit_cost)
    VALUES (v_sale, v_product.id, v_qty, v_product.selling_price, v_product.cost_price);
    INSERT INTO stock_movements (product_id, date, type, qty, ref_id)
    VALUES (v_product.id, hostel_today(), 'sale', -v_qty, v_sale);
    v_total := v_total + v_qty * v_product.selling_price;
  END LOOP;

  UPDATE sales SET total = v_total WHERE id = v_sale;

  IF p_payment_mode = 'cash' AND v_total > 0 THEN
    PERFORM post_cash(account_for_kind('store_counter'), hostel_today(), 'in', v_total, 'store_sale', v_sale, 'Store sale (cash)');
  ELSIF p_payment_mode = 'UPI' AND v_total > 0 THEN
    PERFORM post_cash(account_for_kind('upi'), hostel_today(), 'in', v_total, 'store_sale', v_sale, 'Store sale (UPI)');
  END IF;
  RETURN v_sale;
END;
$$;

-- p_items: [{"product_id": "...", "qty": 10, "unit_cost": 12.5}]
CREATE OR REPLACE FUNCTION record_purchase(
  p_vendor_id UUID, p_invoice_no TEXT, p_paid_from TEXT, p_items JSONB, p_purchase_date DATE DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_item JSONB;
  v_qty INTEGER;
  v_cost NUMERIC;
  v_total NUMERIC := 0;
  v_date DATE := COALESCE(p_purchase_date, hostel_today());
  v_account UUID;
  v_purchase UUID;
  v_invoice TEXT := NULLIF(trim(COALESCE(p_invoice_no, '')), '');
BEGIN
  IF NOT (is_staff() OR is_store_staff()) THEN RAISE EXCEPTION 'Only staff can record purchases'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Add at least one item to the purchase';
  END IF;
  IF v_date > hostel_today() THEN RAISE EXCEPTION 'The purchase date cannot be in the future'; END IF;
  IF p_paid_from NOT IN ('petty_cash', 'store_counter', 'bank', 'upi') THEN RAISE EXCEPTION 'Choose the account this was paid from'; END IF;
  v_account := account_for_kind(p_paid_from);

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_qty := (v_item->>'qty')::INTEGER;
    v_cost := (v_item->>'unit_cost')::NUMERIC;
    IF v_qty IS NULL OR v_qty < 1 THEN RAISE EXCEPTION 'Each quantity must be a whole number of 1 or more'; END IF;
    IF v_cost IS NULL OR v_cost < 0 THEN RAISE EXCEPTION 'Each cost must be ₹0 or more'; END IF;
    IF NOT EXISTS (SELECT 1 FROM products WHERE id = (v_item->>'product_id')::UUID) THEN RAISE EXCEPTION 'One of the products could not be found'; END IF;
    v_total := v_total + v_qty * v_cost;
  END LOOP;

  IF v_total > 0 THEN PERFORM require_funds(v_account, v_total); END IF;

  INSERT INTO stock_purchases (purchase_date, vendor_id, invoice_no, paid_from, recorded_by, recorded_by_name)
  VALUES (v_date, p_vendor_id, v_invoice, p_paid_from, auth.uid(), current_staff_name())
  RETURNING id INTO v_purchase;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    INSERT INTO stock_purchase_items (purchase_id, product_id, qty, unit_cost)
    VALUES (v_purchase, (v_item->>'product_id')::UUID, (v_item->>'qty')::INTEGER, (v_item->>'unit_cost')::NUMERIC);
    INSERT INTO stock_movements (product_id, date, type, qty, ref_id)
    VALUES ((v_item->>'product_id')::UUID, v_date, 'purchase', (v_item->>'qty')::INTEGER, v_purchase);
  END LOOP;

  IF v_total > 0 THEN
    PERFORM post_cash(v_account, v_date, 'out', v_total, 'expense', v_purchase, 'Stock purchase' || COALESCE(' #' || v_invoice, ''));
  END IF;
  RETURN v_purchase;
END;
$$;

CREATE OR REPLACE FUNCTION record_stock_count(p_product_id UUID, p_counted_qty INTEGER, p_reason TEXT DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_system INTEGER;
  v_diff INTEGER;
BEGIN
  IF NOT (is_staff() OR is_store_staff()) THEN RAISE EXCEPTION 'Only staff can record a stock count'; END IF;
  IF p_counted_qty IS NULL OR p_counted_qty < 0 THEN RAISE EXCEPTION 'Counted quantity must be 0 or more'; END IF;
  PERFORM 1 FROM products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose a product'; END IF;
  v_system := stock_on_hand(p_product_id);
  v_diff := p_counted_qty - v_system;
  IF v_diff <> 0 AND length(trim(COALESCE(p_reason, ''))) < 2 THEN RAISE EXCEPTION 'Give a reason for the difference'; END IF;
  INSERT INTO stock_counts (count_date, product_id, counted_qty, system_qty, difference, reason, recorded_by_name)
  VALUES (hostel_today(), p_product_id, p_counted_qty, v_system, v_diff, NULLIF(trim(COALESCE(p_reason, '')), ''), current_staff_name());
  IF v_diff <> 0 THEN
    INSERT INTO stock_movements (product_id, date, type, qty, ref_id) VALUES (p_product_id, hostel_today(), 'adjustment', v_diff, NULL);
  END IF;
  RETURN v_diff;
END;
$$;

CREATE OR REPLACE FUNCTION record_stock_writeoff(p_product_id UUID, p_qty INTEGER, p_type TEXT, p_reason TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_system INTEGER;
  v_name TEXT;
BEGIN
  IF NOT (is_staff() OR is_store_staff()) THEN RAISE EXCEPTION 'Only staff can write off stock'; END IF;
  IF p_type NOT IN ('damage', 'expiry') THEN RAISE EXCEPTION 'Choose damage or expiry'; END IF;
  IF p_qty IS NULL OR p_qty < 1 THEN RAISE EXCEPTION 'Quantity must be 1 or more'; END IF;
  IF length(trim(COALESCE(p_reason, ''))) < 2 THEN RAISE EXCEPTION 'Give a reason for the write-off'; END IF;
  SELECT name INTO v_name FROM products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose a product'; END IF;
  v_system := stock_on_hand(p_product_id);
  IF p_qty > v_system THEN RAISE EXCEPTION 'Only % % in stock; cannot write off %', v_system, v_name, p_qty; END IF;
  INSERT INTO stock_movements (product_id, date, type, qty, ref_id)
  VALUES (p_product_id, hostel_today(), p_type::stock_movement_type, -p_qty, NULL);
  INSERT INTO stock_counts (count_date, product_id, counted_qty, system_qty, difference, reason, recorded_by_name)
  VALUES (hostel_today(), p_product_id, v_system - p_qty, v_system, -p_qty,
          CASE p_type WHEN 'damage' THEN 'Damaged: ' ELSE 'Expired: ' END || trim(p_reason), current_staff_name());
END;
$$;

-- ═══════════════════════════════ 8. Checkout ═══════════════════════════════

-- The month-by-month ledger is prepared on screen (the warden can mark a month as paid outside
-- the system); this function re-checks the arithmetic against the deposit on record before
-- anything is written.
CREATE OR REPLACE FUNCTION vacate_resident(
  p_resident_id UUID, p_vacate_date DATE, p_reason TEXT, p_notes TEXT,
  p_pending_dues NUMERIC, p_deductions NUMERIC, p_settlement_amount NUMERIC, p_settlement_type TEXT,
  p_account_id UUID, p_payment_mode TEXT, p_rent_breakdown JSONB, p_deductions_breakdown JSONB,
  p_amount_in_words TEXT
) RETURNS checkout_receipts
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_res residents%ROWTYPE;
  v_app applications%ROWTYPE;
  v_bed beds%ROWTYPE;
  v_room_no TEXT;
  v_deposit NUMERIC;
  v_excess NUMERIC;
  v_net NUMERIC;
  v_receipt_no TEXT;
  v_vacated UUID;
  v_receipt checkout_receipts;
  v_staff TEXT := current_staff_name();
  v_breakdown JSONB := COALESCE(p_rent_breakdown, '[]'::JSONB);
  v_deduction_rows JSONB := COALESCE(p_deductions_breakdown, '[]'::JSONB);
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can check out a resident'; END IF;
  SELECT * INTO v_res FROM residents WHERE id = p_resident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This resident could not be found'; END IF;
  IF v_res.status::TEXT NOT IN ('active', 'notice') THEN RAISE EXCEPTION 'This resident has already been checked out'; END IF;
  IF p_vacate_date IS NULL OR p_vacate_date < v_res.check_in_date THEN RAISE EXCEPTION 'The checkout date cannot be before the admission date'; END IF;
  IF p_vacate_date > hostel_today() THEN RAISE EXCEPTION 'The checkout date cannot be in the future'; END IF;
  IF COALESCE(p_pending_dues, -1) < 0 OR COALESCE(p_deductions, -1) < 0 OR COALESCE(p_settlement_amount, -1) < 0 THEN
    RAISE EXCEPTION 'Settlement amounts cannot be negative';
  END IF;
  IF p_settlement_type NOT IN ('refund', 'collected', 'settled') THEN RAISE EXCEPTION 'Unknown settlement type'; END IF;
  IF p_payment_mode NOT IN ('cash', 'UPI', 'bank') THEN RAISE EXCEPTION 'Choose how the settlement is paid'; END IF;

  -- Only an advance that was actually collected can be given back
  v_deposit := CASE WHEN v_res.advance_received THEN COALESCE(v_res.deposit_amount, 0) ELSE 0 END;
  SELECT COALESCE(SUM(GREATEST(0, COALESCE((r->>'amount_paid')::NUMERIC, 0) - COALESCE((r->>'rent_due')::NUMERIC, 0))), 0)
    INTO v_excess FROM jsonb_array_elements(v_breakdown) r;
  v_net := v_deposit - p_pending_dues - p_deductions + v_excess;
  IF abs(abs(v_net) - p_settlement_amount) > 1
     OR (v_net > 1 AND p_settlement_type <> 'refund')
     OR (v_net < -1 AND p_settlement_type <> 'collected') THEN
    RAISE EXCEPTION 'The settlement figures do not add up (advance ₹% - rent ₹% - deductions ₹% + advance rent ₹%). Reload the page and try again.',
      v_deposit, p_pending_dues, p_deductions, v_excess;
  END IF;

  IF p_settlement_amount > 0 THEN
    IF p_account_id IS NULL OR NOT EXISTS (SELECT 1 FROM cash_accounts WHERE id = p_account_id) THEN
      RAISE EXCEPTION 'Choose the account for this settlement';
    END IF;
    IF p_settlement_type = 'refund' THEN PERFORM require_funds(p_account_id, p_settlement_amount); END IF;
  END IF;

  SELECT * INTO v_app FROM applications WHERE id = v_res.application_id;
  SELECT * INTO v_bed FROM beds WHERE id = v_res.bed_id FOR UPDATE;
  SELECT room_no INTO v_room_no FROM rooms WHERE id = v_bed.room_id;

  v_receipt_no := 'CKR-' || to_char(p_vacate_date, 'YYYY') || '-' || lpad(nextval('checkout_receipt_seq')::TEXT, 4, '0');

  UPDATE residents SET status = 'vacated', check_out_date = p_vacate_date, pin_active = FALSE WHERE id = p_resident_id;
  UPDATE beds SET status = 'available' WHERE id = v_res.bed_id;

  INSERT INTO vacated_residents (
    resident_id, resident_name, room_no, bed_label, admission_date, vacate_date, reason, notes,
    pending_dues, deposit_amount, deductions, settlement_amount, settlement_type, account_id, processed_by,
    receipt_no, advance_status, payment_mode, rent_breakdown, deductions_breakdown
  ) VALUES (
    p_resident_id, v_app.full_name, v_room_no, v_bed.bed_label, v_res.check_in_date, p_vacate_date,
    NULLIF(trim(COALESCE(p_reason, '')), ''), NULLIF(trim(COALESCE(p_notes, '')), ''),
    p_pending_dues, v_deposit, p_deductions, p_settlement_amount, p_settlement_type, p_account_id::TEXT, v_staff,
    v_receipt_no, CASE WHEN p_settlement_type = 'refund' THEN 'Returned' ELSE 'Adjusted' END, p_payment_mode,
    v_breakdown, v_deduction_rows
  ) RETURNING id INTO v_vacated;

  INSERT INTO checkout_receipts (
    receipt_no, vacated_id, resident_id, resident_name, phone, room_no, bed_label, admission_date, checkout_date,
    advance_amount, pending_rent_deducted, other_deductions, final_refund_amount, settlement_type, amount_in_words,
    payment_mode, account_id, rent_breakdown, deductions_breakdown, notes, issued_by
  ) VALUES (
    v_receipt_no, v_vacated, p_resident_id, v_app.full_name, v_app.phone, v_room_no, v_bed.bed_label,
    v_res.check_in_date, p_vacate_date, v_deposit, p_pending_dues, p_deductions, p_settlement_amount,
    p_settlement_type, COALESCE(p_amount_in_words, ''), p_payment_mode, p_account_id::TEXT, v_breakdown, v_deduction_rows,
    NULLIF(trim(COALESCE(p_notes, '')), ''), v_staff
  ) RETURNING * INTO v_receipt;

  INSERT INTO attendance_movements (resident_id, direction, note, recorded_by, recorded_by_name)
  VALUES (p_resident_id, 'OUT', 'Checked out of the hostel', auth.uid(), v_staff);

  IF p_settlement_amount > 0 THEN
    PERFORM post_cash(p_account_id, p_vacate_date,
      CASE WHEN p_settlement_type = 'refund' THEN 'out' ELSE 'in' END::cash_direction,
      p_settlement_amount, 'adjustment', v_vacated, v_app.full_name || ' - Checkout settlement ' || v_receipt_no);
  END IF;

  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('vacate_resident', 'residents', p_resident_id,
    jsonb_build_object('receipt_no', v_receipt_no, 'settlement_type', p_settlement_type, 'amount', p_settlement_amount), auth.uid());

  RETURN v_receipt;
END;
$$;

-- ═══════════════════════════════ 9. Staff accounts ═══════════════════════════════

CREATE OR REPLACE FUNCTION set_password_changed() RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE staff_profiles SET must_change_password = FALSE WHERE user_id = auth.uid();
$$;

-- ═══════════════════════════════ 10. Access rules ═══════════════════════════════

ALTER TABLE attendance_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff read attendance" ON attendance_movements;
CREATE POLICY "Staff read attendance" ON attendance_movements FOR SELECT TO authenticated USING (is_staff());
DROP POLICY IF EXISTS "Admin manage attendance" ON attendance_movements;
CREATE POLICY "Admin manage attendance" ON attendance_movements FOR ALL TO authenticated USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS "Staff read settings" ON app_settings;
CREATE POLICY "Staff read settings" ON app_settings FOR SELECT TO authenticated USING (is_staff() OR is_store_staff());
DROP POLICY IF EXISTS "Admin manage settings" ON app_settings;
CREATE POLICY "Admin manage settings" ON app_settings FOR ALL TO authenticated USING (is_admin()) WITH CHECK (is_admin());

-- Colleagues' names are needed on receipts and ledgers
DROP POLICY IF EXISTS "Staff can read staff directory" ON staff_profiles;
CREATE POLICY "Staff can read staff directory" ON staff_profiles FOR SELECT TO authenticated USING (is_staff() OR is_store_staff());

DROP POLICY IF EXISTS "Staff can read vendors" ON vendors;
CREATE POLICY "Staff can read vendors" ON vendors FOR SELECT TO authenticated USING (is_staff() OR is_store_staff());
DROP POLICY IF EXISTS "Staff can insert vendors" ON vendors;
CREATE POLICY "Staff can insert vendors" ON vendors FOR INSERT TO authenticated WITH CHECK (is_staff() OR is_store_staff());

-- Money, stock and occupancy rows are written only by the functions above (admins keep full
-- access for corrections through their existing "Admin ..." policies).
DROP POLICY IF EXISTS "Staff can insert residents" ON residents;
DROP POLICY IF EXISTS "Staff can insert payments" ON payments;
DROP POLICY IF EXISTS "Staff can insert expenses" ON expenses;
DROP POLICY IF EXISTS "Staff can insert cash_transactions" ON cash_transactions;
DROP POLICY IF EXISTS "Staff can insert cash_counts" ON cash_counts;
DROP POLICY IF EXISTS "Store staff can insert purchases" ON stock_purchases;
DROP POLICY IF EXISTS "Store staff can insert purchase items" ON stock_purchase_items;
DROP POLICY IF EXISTS "Store staff can insert sales" ON sales;
DROP POLICY IF EXISTS "Store staff can insert sale items" ON sale_items;
DROP POLICY IF EXISTS "Store staff can insert stock movements" ON stock_movements;
DROP POLICY IF EXISTS "Store staff can insert stock counts" ON stock_counts;
DROP POLICY IF EXISTS "Staff insert vacated_residents" ON vacated_residents;
DROP POLICY IF EXISTS "Staff insert checkout_receipts" ON checkout_receipts;
DROP POLICY IF EXISTS "Staff can insert vacated_residents" ON vacated_residents;
DROP POLICY IF EXISTS "Staff can insert checkout_receipts" ON checkout_receipts;

-- Applicants submit through submit_application(); nobody inserts into these tables anonymously
DROP POLICY IF EXISTS "Anyone can submit applications" ON applications;
DROP POLICY IF EXISTS "Anyone can upload documents" ON documents;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;
GRANT SELECT ON v_public_room_options TO anon, authenticated;
GRANT SELECT ON v_cash_balances, v_stock_levels TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON attendance_movements, app_settings TO authenticated;

-- Functions: nothing is callable unless granted here
DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature, p.proname
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prokind = 'f'
       AND p.proname IN (
         'hostel_today', 'current_staff_name', 'account_for_kind', 'cash_balance', 'stock_on_hand', 'post_cash', 'require_funds',
         'submit_application', 'add_application_document', 'admit_resident', 'mark_advance_received', 'reset_resident_pin',
         'record_attendance', 'list_resident_directory', 'record_rent_payment', 'record_expense', 'cash_top_up',
         'record_cash_count', 'record_sale', 'record_purchase', 'record_stock_count', 'record_stock_writeoff',
         'vacate_resident', 'set_password_changed', 'allocate_bed', 'check_out'
       )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.signature);
    IF fn.proname IN ('submit_application', 'add_application_document', 'hostel_today') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', fn.signature);
    ELSIF fn.proname NOT IN ('post_cash', 'require_funds', 'allocate_bed', 'check_out') THEN
      -- post_cash / require_funds are internal; allocate_bed / check_out are superseded by
      -- admit_resident / vacate_resident and skipped the settlement, so they stay switched off
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn.signature);
    END IF;
  END LOOP;
END;
$$;

-- Live updates for every device
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'applications', 'residents', 'beds', 'rooms', 'room_types', 'payments', 'expenses', 'cash_transactions',
    'vacated_residents', 'checkout_receipts', 'attendance_movements', 'sales', 'stock_movements', 'products',
    'stock_purchases', 'stock_counts', 'vendors', 'staff_profiles', 'app_settings'
  ] LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    EXCEPTION WHEN duplicate_object THEN NULL;
              WHEN undefined_object THEN NULL;
    END;
  END LOOP;
END;
$$;

-- Migration 025: accounting that explains itself
--
--   * cash book entries say what they are (advance, checkout settlement, stock purchase ...)
--   * store purchases "on account" can be paid off, and are marked paid when settled at checkout
--   * a rent receipt, an expense or a store sale can be cancelled by an admin, with the money
--     and stock put back by a matching entry (nothing is ever deleted)
--   * the same month's rent cannot be recorded twice over
--   * a resident's rent can be changed from a given month, keeping the earlier months as they were
--   * a resident can be put on notice
--
-- Requires 024 (enum values). Safe to run more than once.

-- ═══════════════════════════════ 1. Schema additions ═══════════════════════════════

ALTER TABLE payments ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS voided_by_name TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS void_reason TEXT;

ALTER TABLE sales ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS voided_by_name TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS void_reason TEXT;

ALTER TABLE expenses ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS cancelled_by_name TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS cancel_reason TEXT;

ALTER TABLE residents ADD COLUMN IF NOT EXISTS notice_given_on DATE;
ALTER TABLE residents ADD COLUMN IF NOT EXISTS expected_checkout_date DATE;

-- Rent changes after admission. Empty for a resident whose rent never changed.
CREATE TABLE IF NOT EXISTS resident_rent_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resident_id UUID NOT NULL REFERENCES residents(id),
  effective_month TEXT NOT NULL CHECK (effective_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  monthly_rent NUMERIC(10,2) NOT NULL CHECK (monthly_rent > 0),
  changed_by UUID,
  changed_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (resident_id, effective_month)
);

-- Money received against a resident's store account (purchases billed "on account")
CREATE TABLE IF NOT EXISTS store_account_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resident_id UUID NOT NULL REFERENCES residents(id),
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  paid_on DATE NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('cash', 'UPI', 'checkout')),
  reference TEXT,
  account_id UUID REFERENCES cash_accounts(id),
  recorded_by UUID,
  recorded_by_name TEXT,
  checkout_receipt_no TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_store_account_payments_resident ON store_account_payments(resident_id);

-- Entries written before this change get their proper label
UPDATE cash_transactions SET source = 'advance'
 WHERE source = 'adjustment' AND note LIKE '% - Advance received%';
UPDATE cash_transactions SET source = 'checkout'
 WHERE source = 'adjustment' AND note LIKE '% - Checkout settlement %';
UPDATE cash_transactions ct SET source = 'stock_purchase'
 WHERE ct.source = 'expense' AND EXISTS (SELECT 1 FROM stock_purchases sp WHERE sp.id = ct.source_id);

-- ═══════════════════════════════ 2. Helpers ═══════════════════════════════

-- The rent in force for a resident in a given month (YYYY-MM)
CREATE OR REPLACE FUNCTION resident_rent_for_month(p_resident_id UUID, p_month TEXT) RETURNS NUMERIC
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(
    (SELECT monthly_rent FROM resident_rent_changes
      WHERE resident_id = p_resident_id AND effective_month <= p_month
      ORDER BY effective_month DESC LIMIT 1),
    -- before the first recorded change the earliest recorded rent applies; with no changes, the current rent
    (SELECT monthly_rent FROM resident_rent_changes WHERE resident_id = p_resident_id ORDER BY effective_month ASC LIMIT 1),
    (SELECT monthly_rent FROM residents WHERE id = p_resident_id));
$$;

-- What a resident still owes the store for purchases billed to her account
CREATE OR REPLACE FUNCTION store_account_due(p_resident_id UUID) RETURNS NUMERIC
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT GREATEST(0,
    COALESCE((SELECT SUM(total) FROM sales WHERE resident_id = p_resident_id AND payment_mode = 'on_account' AND voided_at IS NULL), 0)
    - COALESCE((SELECT SUM(amount) FROM store_account_payments WHERE resident_id = p_resident_id), 0));
$$;

-- ═══════════════════════════════ 3. Existing operations, updated ═══════════════════════════════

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
      'advance', v_id, v_app.full_name || ' - Advance received (Room ' || v_room_no || ' · Bed ' || v_bed.bed_label || ')');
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
      'advance', p_resident_id, v_name || ' - Advance received');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION record_rent_payment(
  p_resident_id UUID, p_period_month TEXT, p_amount NUMERIC, p_mode payment_mode, p_reference TEXT DEFAULT NULL
) RETURNS payments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_row payments;
  v_name TEXT;
  v_reference TEXT := NULLIF(trim(COALESCE(p_reference, '')), '');
  v_kind TEXT;
  v_res residents%ROWTYPE;
  v_month_rent NUMERIC;
  v_already NUMERIC;
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can record rent'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 1000000 THEN RAISE EXCEPTION 'Enter a valid payment amount'; END IF;
  IF p_period_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'Choose the month this rent is for'; END IF;
  IF p_mode <> 'cash' AND v_reference IS NULL THEN RAISE EXCEPTION 'Enter the UPI / bank reference number'; END IF;
  SELECT * INTO v_res FROM residents WHERE id = p_resident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Select the resident this payment is for'; END IF;
  IF v_res.status::TEXT NOT IN ('active', 'notice') THEN RAISE EXCEPTION 'This resident has checked out; rent can no longer be recorded for her'; END IF;
  IF p_period_month < to_char(v_res.check_in_date, 'YYYY-MM') THEN RAISE EXCEPTION 'She joined in %; rent cannot be recorded for an earlier month', to_char(v_res.check_in_date, 'Mon YYYY'); END IF;
  SELECT full_name INTO v_name FROM applications WHERE id = v_res.application_id;

  -- A month can never be paid for more than once over: the same rent entered twice is refused
  v_month_rent := resident_rent_for_month(p_resident_id, p_period_month);
  SELECT COALESCE(SUM(amount), 0) INTO v_already FROM payments
   WHERE resident_id = p_resident_id AND period_month = p_period_month AND voided_at IS NULL;
  IF v_already + p_amount > v_month_rent + 1 THEN
    IF v_already >= v_month_rent THEN
      RAISE EXCEPTION 'Rent for % is already fully paid (₹%). Choose another month.', to_char(to_date(p_period_month, 'YYYY-MM'), 'Mon YYYY'), trim(to_char(v_already, 'FM99,99,99,990'));
    END IF;
    RAISE EXCEPTION '₹% is already recorded for %. Adding ₹% would be more than a full month''s rent (₹%). Check the month and the amount.',
      trim(to_char(v_already, 'FM99,99,99,990')), to_char(to_date(p_period_month, 'YYYY-MM'), 'Mon YYYY'),
      trim(to_char(p_amount, 'FM99,99,99,990')), trim(to_char(v_month_rent, 'FM99,99,99,990'));
  END IF;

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
    PERFORM post_cash(v_account, v_date, 'out', v_total, 'stock_purchase', v_purchase, 'Stock purchase' || COALESCE(' #' || v_invoice, ''));
  END IF;
  RETURN v_purchase;
END;
$$;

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
  v_row JSONB;
  v_rent_total NUMERIC;
  v_month TEXT;
  v_amount NUMERIC;
  v_store_kept NUMERIC;
  v_store_owed NUMERIC;
  v_store_from UUID;
  v_store_counter UUID;
  v_store_moved BOOLEAN := FALSE;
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

  -- The rent being settled must be the rent the month-by-month ledger shows as unpaid
  SELECT COALESCE(SUM(GREATEST(0, COALESCE((r->>'balance')::NUMERIC, 0))), 0)
    INTO v_rent_total FROM jsonb_array_elements(v_breakdown) r;
  IF abs(v_rent_total - p_pending_dues) > 1 THEN
    RAISE EXCEPTION 'The rent ledger (₹%) does not match the rent being settled (₹%). Reload the page and try again.',
      v_rent_total, p_pending_dues;
  END IF;

  -- Store purchases on her account that are being taken out of this settlement
  SELECT COALESCE(SUM((d->>'amount')::NUMERIC), 0) INTO v_store_kept
    FROM jsonb_array_elements(v_deduction_rows) d WHERE d->>'id' LIKE 'store-due-%';
  IF v_store_kept > 0 THEN
    v_store_owed := store_account_due(p_resident_id);
    IF v_store_kept > v_store_owed + 1 THEN
      RAISE EXCEPTION 'The store dues on this settlement (₹%) are more than she owes the store (₹%). Reload the page and try again.', v_store_kept, v_store_owed;
    END IF;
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

  -- Rent settled here (taken from the advance, or collected with the settlement) gets a rent
  -- receipt per month, so it shows under rent and in the reports. No cash book line is added:
  -- the money is already counted by the advance and the settlement entries.
  FOR v_row IN SELECT value FROM jsonb_array_elements(v_breakdown) LOOP
    v_amount := round(COALESCE((v_row->>'balance')::NUMERIC, 0), 2);
    IF v_amount > 0 THEN
      v_month := v_row->>'month';
      IF v_month IS NULL OR v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN v_month := to_char(p_vacate_date, 'YYYY-MM'); END IF;
      INSERT INTO payments (resident_id, period_month, amount, paid_on, mode, reference, received_by, received_by_name, receipt_no, checkout_receipt_no)
      VALUES (p_resident_id, v_month, v_amount, p_vacate_date, p_payment_mode::payment_mode, 'Settled at checkout ' || v_receipt_no,
              auth.uid(), v_staff, 'RCT-' || lpad(nextval('rent_receipt_seq')::TEXT, 4, '0'), v_receipt_no);
    END IF;
  END LOOP;

  INSERT INTO attendance_movements (resident_id, direction, note, recorded_by, recorded_by_name)
  VALUES (p_resident_id, 'OUT', 'Checked out of the hostel', auth.uid(), v_staff);

  IF p_settlement_amount > 0 THEN
    PERFORM post_cash(p_account_id, p_vacate_date,
      CASE WHEN p_settlement_type = 'refund' THEN 'out' ELSE 'in' END::cash_direction,
      p_settlement_amount, 'checkout', v_vacated, v_app.full_name || ' - Checkout settlement ' || v_receipt_no);
  END IF;

  -- Store dues kept here are marked as paid, and the money is moved to the Store Counter when the
  -- account that handled the settlement holds enough
  IF v_store_kept > 0 THEN
    v_store_from := COALESCE(p_account_id, account_for_kind('rent_collection'));
    v_store_counter := account_for_kind('store_counter');
    IF v_store_from = v_store_counter THEN
      v_store_moved := TRUE;
    ELSIF v_store_from IS NOT NULL AND v_store_counter IS NOT NULL AND cash_balance(v_store_from) >= v_store_kept THEN
      PERFORM post_cash(v_store_from, p_vacate_date, 'out', v_store_kept, 'transfer', v_vacated,
        v_app.full_name || ' - store dues moved to Store Counter (' || v_receipt_no || ')');
      PERFORM post_cash(v_store_counter, p_vacate_date, 'in', v_store_kept, 'store_account', v_vacated,
        v_app.full_name || ' - store dues settled at checkout ' || v_receipt_no);
      v_store_moved := TRUE;
    END IF;
    INSERT INTO store_account_payments (resident_id, amount, paid_on, mode, reference, account_id, recorded_by, recorded_by_name, checkout_receipt_no)
    VALUES (p_resident_id, v_store_kept, p_vacate_date, 'checkout',
            'Settled at checkout ' || v_receipt_no || CASE WHEN v_store_moved THEN '' ELSE ' (money left in the settlement account)' END,
            CASE WHEN v_store_moved THEN v_store_counter ELSE v_store_from END, auth.uid(), v_staff, v_receipt_no);
  END IF;

  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('vacate_resident', 'residents', p_resident_id,
    jsonb_build_object('receipt_no', v_receipt_no, 'settlement_type', p_settlement_type, 'amount', p_settlement_amount), auth.uid());

  RETURN v_receipt;
END;
$$;

-- ═══════════════════════════════ 4. New operations ═══════════════════════════════

-- A resident pays off (part of) what she owes the store
CREATE OR REPLACE FUNCTION settle_store_account(p_resident_id UUID, p_amount NUMERIC, p_mode TEXT, p_reference TEXT DEFAULT NULL)
RETURNS NUMERIC
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_name TEXT;
  v_due NUMERIC;
  v_account UUID;
  v_reference TEXT := NULLIF(trim(COALESCE(p_reference, '')), '');
BEGIN
  IF NOT (is_staff() OR is_store_staff()) THEN RAISE EXCEPTION 'Only staff can record a store account payment'; END IF;
  IF p_mode NOT IN ('cash', 'UPI') THEN RAISE EXCEPTION 'Choose cash or UPI'; END IF;
  IF p_mode = 'UPI' AND v_reference IS NULL THEN RAISE EXCEPTION 'Enter the UPI transaction ID'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Amount must be more than ₹0'; END IF;
  PERFORM 1 FROM residents WHERE id = p_resident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This resident could not be found'; END IF;
  SELECT a.full_name INTO v_name FROM residents res JOIN applications a ON a.id = res.application_id WHERE res.id = p_resident_id;
  v_due := store_account_due(p_resident_id);
  IF v_due <= 0 THEN RAISE EXCEPTION '% owes the store nothing', v_name; END IF;
  IF p_amount > v_due + 0.5 THEN RAISE EXCEPTION '% owes the store ₹%; a larger amount cannot be recorded', v_name, trim(to_char(v_due, 'FM99,99,99,990.00')); END IF;

  v_account := account_for_kind(CASE p_mode WHEN 'cash' THEN 'store_counter' ELSE 'upi' END);
  INSERT INTO store_account_payments (resident_id, amount, paid_on, mode, reference, account_id, recorded_by, recorded_by_name)
  VALUES (p_resident_id, p_amount, hostel_today(), p_mode, v_reference, v_account, auth.uid(), current_staff_name());
  PERFORM post_cash(v_account, hostel_today(), 'in', p_amount, 'store_account', p_resident_id,
    v_name || ' - store account payment' || COALESCE(' ref ' || v_reference, ''));
  RETURN store_account_due(p_resident_id);
END;
$$;

-- Cancel a rent receipt entered by mistake. The receipt stays on record, marked cancelled,
-- and the money is taken back out of the account it went into.
CREATE OR REPLACE FUNCTION void_rent_payment(p_payment_id UUID, p_reason TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_pay payments%ROWTYPE;
  v_status TEXT;
  v_account UUID;
  v_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Only an admin can cancel a rent receipt'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 THEN RAISE EXCEPTION 'Say why this receipt is being cancelled'; END IF;
  SELECT * INTO v_pay FROM payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This receipt could not be found'; END IF;
  IF v_pay.voided_at IS NOT NULL THEN RAISE EXCEPTION 'Receipt % is already cancelled', v_pay.receipt_no; END IF;
  IF v_pay.checkout_receipt_no IS NOT NULL THEN
    RAISE EXCEPTION 'Receipt % is part of checkout % and cannot be cancelled on its own', v_pay.receipt_no, v_pay.checkout_receipt_no;
  END IF;
  SELECT status::TEXT INTO v_status FROM residents WHERE id = v_pay.resident_id;
  IF v_status NOT IN ('active', 'notice') THEN
    RAISE EXCEPTION 'This resident has checked out; her final settlement already counted receipt %', v_pay.receipt_no;
  END IF;

  SELECT account_id INTO v_account FROM cash_transactions
   WHERE source = 'rent_payment' AND source_id = p_payment_id AND direction = 'in' ORDER BY created_at LIMIT 1;
  IF v_account IS NOT NULL THEN
    PERFORM require_funds(v_account, v_pay.amount);
    PERFORM post_cash(v_account, hostel_today(), 'out', v_pay.amount, 'reversal', p_payment_id,
      'Cancelled rent receipt ' || v_pay.receipt_no || ': ' || v_reason);
  END IF;
  UPDATE payments SET voided_at = now(), voided_by_name = current_staff_name(), void_reason = v_reason WHERE id = p_payment_id;
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('void_rent_payment', 'payments', p_payment_id, jsonb_build_object('receipt_no', v_pay.receipt_no, 'amount', v_pay.amount, 'reason', v_reason), auth.uid());
END;
$$;

-- Cancel an expense entered by mistake: the money goes back into the account it was paid from
CREATE OR REPLACE FUNCTION cancel_expense(p_expense_id UUID, p_reason TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_exp expenses%ROWTYPE;
  v_account UUID;
  v_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Only an admin can cancel an expense'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 THEN RAISE EXCEPTION 'Say why this expense is being cancelled'; END IF;
  SELECT * INTO v_exp FROM expenses WHERE id = p_expense_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This expense could not be found'; END IF;
  IF v_exp.status = 'rejected' THEN RAISE EXCEPTION 'This expense is already cancelled'; END IF;

  SELECT account_id INTO v_account FROM cash_transactions
   WHERE source = 'expense' AND source_id = p_expense_id AND direction = 'out' ORDER BY created_at LIMIT 1;
  IF v_account IS NOT NULL THEN
    PERFORM post_cash(v_account, hostel_today(), 'in', v_exp.amount, 'reversal', p_expense_id,
      'Cancelled expense (' || v_exp.description || '): ' || v_reason);
  END IF;
  UPDATE expenses SET status = 'rejected', cancelled_at = now(), cancelled_by_name = current_staff_name(), cancel_reason = v_reason
   WHERE id = p_expense_id;
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('cancel_expense', 'expenses', p_expense_id, jsonb_build_object('amount', v_exp.amount, 'reason', v_reason), auth.uid());
END;
$$;

-- Cancel a store sale billed by mistake: the items go back into stock and the money comes back out
CREATE OR REPLACE FUNCTION void_sale(p_sale_id UUID, p_reason TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_sale sales%ROWTYPE;
  v_status TEXT;
  v_account UUID;
  v_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Only an admin can cancel a sale'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 THEN RAISE EXCEPTION 'Say why this sale is being cancelled'; END IF;
  SELECT * INTO v_sale FROM sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This sale could not be found'; END IF;
  IF v_sale.voided_at IS NOT NULL THEN RAISE EXCEPTION 'This sale is already cancelled'; END IF;
  IF v_sale.payment_mode = 'on_account' THEN
    SELECT status::TEXT INTO v_status FROM residents WHERE id = v_sale.resident_id;
    IF v_status IS NOT NULL AND v_status NOT IN ('active', 'notice') THEN
      RAISE EXCEPTION 'This sale was on the account of a resident who has checked out; her settlement already counted it';
    END IF;
  END IF;

  SELECT account_id INTO v_account FROM cash_transactions
   WHERE source = 'store_sale' AND source_id = p_sale_id AND direction = 'in' ORDER BY created_at LIMIT 1;
  IF v_account IS NOT NULL AND v_sale.total > 0 THEN
    PERFORM require_funds(v_account, v_sale.total);
    PERFORM post_cash(v_account, hostel_today(), 'out', v_sale.total, 'reversal', p_sale_id, 'Cancelled store sale: ' || v_reason);
  END IF;
  INSERT INTO stock_movements (product_id, date, type, qty, ref_id)
  SELECT product_id, hostel_today(), 'return', qty, p_sale_id FROM sale_items WHERE sale_id = p_sale_id;
  UPDATE sales SET voided_at = now(), voided_by_name = current_staff_name(), void_reason = v_reason WHERE id = p_sale_id;
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('void_sale', 'sales', p_sale_id, jsonb_build_object('total', v_sale.total, 'reason', v_reason), auth.uid());
END;
$$;

-- Change a resident's rent from a given month. Earlier months keep the rent they had.
CREATE OR REPLACE FUNCTION change_resident_rent(p_resident_id UUID, p_new_rent NUMERIC, p_effective_month TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_res residents%ROWTYPE;
  v_last TEXT;
  v_join TEXT;
  v_now TEXT := to_char(hostel_today(), 'YYYY-MM');
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Only an admin can change a resident''s rent'; END IF;
  IF p_new_rent IS NULL OR p_new_rent <= 0 OR p_new_rent > 1000000 THEN RAISE EXCEPTION 'Enter the new monthly rent'; END IF;
  IF p_effective_month IS NULL OR p_effective_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'Choose the month the new rent starts from'; END IF;
  SELECT * INTO v_res FROM residents WHERE id = p_resident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This resident could not be found'; END IF;
  IF v_res.status::TEXT NOT IN ('active', 'notice') THEN RAISE EXCEPTION 'This resident has checked out'; END IF;
  v_join := to_char(v_res.check_in_date, 'YYYY-MM');
  IF p_effective_month < v_join THEN RAISE EXCEPTION 'The new rent cannot start before she joined'; END IF;
  IF p_effective_month > v_now THEN RAISE EXCEPTION 'The new rent can start from this month at the latest'; END IF;
  SELECT MAX(effective_month) INTO v_last FROM resident_rent_changes WHERE resident_id = p_resident_id;
  IF v_last IS NOT NULL AND p_effective_month < v_last THEN
    RAISE EXCEPTION 'Her rent was last changed from %; a new change cannot start before that', to_char(to_date(v_last, 'YYYY-MM'), 'Mon YYYY');
  END IF;

  -- Remember what she paid before the first change
  IF v_last IS NULL AND p_effective_month > v_join THEN
    INSERT INTO resident_rent_changes (resident_id, effective_month, monthly_rent, changed_by, changed_by_name)
    VALUES (p_resident_id, v_join, v_res.monthly_rent, auth.uid(), current_staff_name());
  END IF;
  INSERT INTO resident_rent_changes (resident_id, effective_month, monthly_rent, changed_by, changed_by_name)
  VALUES (p_resident_id, p_effective_month, p_new_rent, auth.uid(), current_staff_name())
  ON CONFLICT (resident_id, effective_month) DO UPDATE
    SET monthly_rent = EXCLUDED.monthly_rent, changed_by = EXCLUDED.changed_by, changed_by_name = EXCLUDED.changed_by_name, created_at = now();
  UPDATE residents SET monthly_rent = p_new_rent WHERE id = p_resident_id;
  INSERT INTO audit_log (action, table_name, record_id, old_values, new_values, performed_by)
  VALUES ('change_resident_rent', 'residents', p_resident_id, jsonb_build_object('rent', v_res.monthly_rent),
    jsonb_build_object('rent', p_new_rent, 'from', p_effective_month), auth.uid());
END;
$$;

-- Put a resident on notice (she has said she is leaving), or take her off it
CREATE OR REPLACE FUNCTION set_resident_notice(p_resident_id UUID, p_on_notice BOOLEAN, p_expected_date DATE DEFAULT NULL) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_status TEXT;
BEGIN
  IF NOT is_staff() THEN RAISE EXCEPTION 'Only hostel staff can change a resident''s notice'; END IF;
  SELECT status::TEXT INTO v_status FROM residents WHERE id = p_resident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This resident could not be found'; END IF;
  IF v_status NOT IN ('active', 'notice') THEN RAISE EXCEPTION 'This resident has checked out'; END IF;
  IF p_on_notice THEN
    IF p_expected_date IS NOT NULL AND p_expected_date < hostel_today() THEN RAISE EXCEPTION 'The leaving date cannot be in the past'; END IF;
    UPDATE residents SET status = 'notice', notice_given_on = COALESCE(notice_given_on, hostel_today()), expected_checkout_date = p_expected_date
     WHERE id = p_resident_id;
  ELSE
    UPDATE residents SET status = 'active', notice_given_on = NULL, expected_checkout_date = NULL WHERE id = p_resident_id;
  END IF;
END;
$$;

-- ═══════════════════════════════ 5. Access rules ═══════════════════════════════

ALTER TABLE resident_rent_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_account_payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff read rent changes" ON resident_rent_changes;
CREATE POLICY "Staff read rent changes" ON resident_rent_changes FOR SELECT TO authenticated USING (is_staff());
DROP POLICY IF EXISTS "Admin manage rent changes" ON resident_rent_changes;
CREATE POLICY "Admin manage rent changes" ON resident_rent_changes FOR ALL TO authenticated USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS "Staff read store account payments" ON store_account_payments;
CREATE POLICY "Staff read store account payments" ON store_account_payments FOR SELECT TO authenticated USING (is_staff() OR is_store_staff());
DROP POLICY IF EXISTS "Admin manage store account payments" ON store_account_payments;
CREATE POLICY "Admin manage store account payments" ON store_account_payments FOR ALL TO authenticated USING (is_admin()) WITH CHECK (is_admin());

REVOKE ALL ON resident_rent_changes, store_account_payments FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON resident_rent_changes, store_account_payments TO authenticated;

DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prokind = 'f'
       AND p.proname IN ('resident_rent_for_month', 'store_account_due', 'settle_store_account', 'void_rent_payment',
                         'cancel_expense', 'void_sale', 'change_resident_rent', 'set_resident_notice')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn.signature);
  END LOOP;
END;
$$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['resident_rent_changes', 'store_account_payments'] LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    EXCEPTION WHEN duplicate_object THEN NULL;
              WHEN undefined_object THEN NULL;
    END;
  END LOOP;
END;
$$;

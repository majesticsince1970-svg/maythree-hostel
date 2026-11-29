-- Migration 023: rent settled at checkout gets a rent receipt
--
-- At checkout the rent still owed is taken out of the advance (or collected with the
-- settlement). Until now that amount existed only as a line on the checkout receipt, so it
-- showed in the cash book but not under rent, and rent reports under-counted it.
-- From now on each month settled this way also gets a rent receipt, marked with the checkout
-- receipt number. No extra cash book line is written: the advance and the settlement entries
-- already account for the money.
--
-- Safe to run more than once.

-- Which checkout a rent receipt came from (NULL for rent recorded the normal way)
ALTER TABLE payments ADD COLUMN IF NOT EXISTS checkout_receipt_no TEXT;
CREATE INDEX IF NOT EXISTS idx_payments_checkout_receipt ON payments(checkout_receipt_no) WHERE checkout_receipt_no IS NOT NULL;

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
      p_settlement_amount, 'adjustment', v_vacated, v_app.full_name || ' - Checkout settlement ' || v_receipt_no);
  END IF;

  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('vacate_resident', 'residents', p_resident_id,
    jsonb_build_object('receipt_no', v_receipt_no, 'settlement_type', p_settlement_type, 'amount', p_settlement_amount), auth.uid());

  RETURN v_receipt;
END;
$$;

-- Checkouts made before this change: add the rent receipts they should have produced
INSERT INTO payments (resident_id, period_month, amount, paid_on, mode, reference, received_by, received_by_name, receipt_no, checkout_receipt_no)
SELECT cr.resident_id, m.period_month, m.amount, cr.checkout_date,
       (CASE WHEN cr.payment_mode IN ('cash', 'UPI', 'bank') THEN cr.payment_mode ELSE 'cash' END)::payment_mode,
       'Settled at checkout ' || cr.receipt_no, al.performed_by, cr.issued_by,
       'RCT-' || lpad(nextval('rent_receipt_seq')::TEXT, 4, '0'), cr.receipt_no
  FROM checkout_receipts cr
 CROSS JOIN LATERAL (
   SELECT CASE WHEN r->>'month' ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN r->>'month' ELSE to_char(cr.checkout_date, 'YYYY-MM') END AS period_month,
          round(COALESCE((r->>'balance')::NUMERIC, 0), 2) AS amount
     FROM jsonb_array_elements(COALESCE(cr.rent_breakdown, '[]'::JSONB)) r
 ) m
 CROSS JOIN LATERAL (
   SELECT performed_by FROM audit_log
    WHERE action = 'vacate_resident' AND record_id = cr.resident_id AND performed_by IS NOT NULL
    ORDER BY performed_at DESC LIMIT 1
 ) al
 WHERE m.amount > 0
   AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.checkout_receipt_no = cr.receipt_no AND p.period_month = m.period_month)
 ORDER BY cr.created_at, m.period_month;

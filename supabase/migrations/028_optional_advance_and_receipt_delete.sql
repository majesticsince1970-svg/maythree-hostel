-- Migration 028: advance optional on admission, and deleting a rent receipt
--
-- 1. Whether an advance must be taken at admission is now a setting (off by default). With it
--    off a resident can be admitted with no advance; with it on, the admission is refused
--    without one. The rule is enforced here, not only in the browser.
-- 2. An admin can delete a rent receipt. The row is never erased: it is marked as deleted and
--    kept for the record, it stops counting as rent paid (so her dues are worked out again), and
--    any money it put into an account is taken back out by a matching cash book entry.
--
-- Safe to run more than once.

INSERT INTO app_settings (key, value) VALUES ('require_advance_on_admission', 'false')
ON CONFLICT (key) DO NOTHING;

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
  VALUES (p_application_id, p_bed_id, p_check_in_date, p_monthly_rent, v_deposit, 'active', v_pin, TRUE, (COALESCE(p_advance_received, TRUE) OR v_deposit = 0))
  RETURNING id INTO v_id;

  UPDATE beds SET status = 'occupied' WHERE id = p_bed_id;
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

-- Delete a rent receipt (admin only). The reason is optional.
CREATE OR REPLACE FUNCTION delete_rent_payment(p_payment_id UUID, p_reason TEXT DEFAULT NULL) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_pay payments%ROWTYPE;
  v_status TEXT;
  v_account UUID;
  v_staff TEXT := current_staff_name();
  v_reason TEXT := COALESCE(NULLIF(trim(COALESCE(p_reason, '')), ''), 'Deleted by ' || current_staff_name());
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Only an admin can delete a rent receipt'; END IF;
  SELECT * INTO v_pay FROM payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This receipt could not be found'; END IF;
  IF v_pay.voided_at IS NOT NULL THEN RAISE EXCEPTION 'Receipt % is already deleted', v_pay.receipt_no; END IF;
  IF v_pay.checkout_receipt_no IS NOT NULL THEN
    RAISE EXCEPTION 'Receipt % is part of checkout % and cannot be deleted on its own', v_pay.receipt_no, v_pay.checkout_receipt_no;
  END IF;
  SELECT status::TEXT INTO v_status FROM residents WHERE id = v_pay.resident_id;
  IF v_status NOT IN ('active', 'notice') THEN
    RAISE EXCEPTION 'This resident has checked out; her final settlement already counted receipt %', v_pay.receipt_no;
  END IF;

  -- Money this receipt put into an account comes back out (receipts brought in from the
  -- register, and any other receipt without a cash book line, have nothing to reverse)
  SELECT account_id INTO v_account FROM cash_transactions
   WHERE source = 'rent_payment' AND source_id = p_payment_id AND direction = 'in' ORDER BY created_at LIMIT 1;
  IF v_account IS NOT NULL THEN
    PERFORM require_funds(v_account, v_pay.amount);
    PERFORM post_cash(v_account, hostel_today(), 'out', v_pay.amount, 'reversal', p_payment_id,
      'Deleted rent receipt ' || v_pay.receipt_no || ': ' || v_reason);
  END IF;
  UPDATE payments SET voided_at = now(), voided_by_name = v_staff, void_reason = v_reason WHERE id = p_payment_id;
  INSERT INTO audit_log (action, table_name, record_id, old_values, new_values, performed_by)
  VALUES ('delete_rent_payment', 'payments', p_payment_id, to_jsonb(v_pay),
    jsonb_build_object('receipt_no', v_pay.receipt_no, 'amount', v_pay.amount, 'reason', v_reason), auth.uid());
END;
$$;

-- The earlier name keeps working for any screen still using it
CREATE OR REPLACE FUNCTION void_rent_payment(p_payment_id UUID, p_reason TEXT) RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT delete_rent_payment(p_payment_id, p_reason);
$$;

REVOKE ALL ON FUNCTION delete_rent_payment(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION delete_rent_payment(UUID, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION void_rent_payment(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION void_rent_payment(UUID, TEXT) TO authenticated;

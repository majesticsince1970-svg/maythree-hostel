-- Migration 031: accounts department, capital and loans, GST
--
--   * a new "accountant" role runs the accounts: rent, expenses, the cash and bank book, capital,
--     loans and GST. It cannot admit, move or check out residents, or manage staff and settings.
--   * capital put in or taken out by the owners, and loans taken and repaid, are recorded against
--     a named party and go through the cash book like every other entry
--   * GST: the hostel's registration details, HSN / SAC codes and rates are kept, every rent
--     receipt and store sale line records the GST inside it, and purchase bills carry the GST
--     paid so the monthly return figures can be read straight off
--
-- GST stays off (every receipt at 0%) until the registration details are entered.
-- Safe to run more than once.

-- The accounts department: the accountant, and the admin who can do everything
CREATE OR REPLACE FUNCTION is_accounts() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM staff_profiles WHERE user_id = auth.uid() AND role::TEXT IN ('admin', 'accountant'));
$$;

-- The accountant can read what the accounts screens show. ID documents, attendance and the
-- audit log stay closed to her.
DO $$
DECLARE
  p RECORD;
BEGIN
  FOR p IN
    SELECT tablename, policyname, qual FROM pg_policies
     WHERE schemaname = 'public' AND cmd = 'SELECT' AND qual LIKE '%is_staff()%' AND qual NOT LIKE '%is_accounts()%'
       AND tablename IN ('room_types', 'flats', 'rooms', 'beds', 'applications', 'residents', 'staff_profiles', 'app_settings',
                         'payments', 'expenses', 'expense_categories', 'vendors', 'cash_accounts', 'cash_transactions', 'cash_counts',
                         'vacated_residents', 'checkout_receipts', 'store_account_payments', 'resident_rent_changes',
                         'products', 'sales', 'sale_items', 'stock_movements', 'stock_purchases', 'stock_purchase_items', 'stock_counts',
                         'bed_reservations', 'bed_transfers')
  LOOP
    EXECUTE format('ALTER POLICY %I ON public.%I USING ((%s) OR is_accounts())', p.policyname, p.tablename, p.qual);
  END LOOP;
END;
$$;
DROP POLICY IF EXISTS "Staff can insert vendors" ON vendors;
CREATE POLICY "Staff can insert vendors" ON vendors FOR INSERT TO authenticated WITH CHECK (is_staff() OR is_store_staff() OR is_accounts());

-- ───────────────────────────── Capital and loans ─────────────────────────────

CREATE TABLE IF NOT EXISTS capital_parties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  party_type TEXT NOT NULL CHECK (party_type IN ('owner', 'lender')),
  phone TEXT,
  note TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_name TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS capital_parties_name_type ON capital_parties (lower(name), party_type);

CREATE SEQUENCE IF NOT EXISTS capital_entry_seq;
CREATE TABLE IF NOT EXISTS capital_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_no TEXT NOT NULL UNIQUE,
  party_id UUID NOT NULL REFERENCES capital_parties(id),
  kind TEXT NOT NULL CHECK (kind IN ('contribution', 'withdrawal', 'loan_received', 'loan_repaid')),
  entry_date DATE NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  account_id UUID NOT NULL REFERENCES cash_accounts(id),
  reference TEXT,
  note TEXT,
  recorded_by UUID,
  recorded_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ,
  cancelled_by_name TEXT,
  cancel_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_capital_entries_party ON capital_entries(party_id);

-- ───────────────────────────── GST columns ─────────────────────────────

ALTER TABLE products ADD COLUMN IF NOT EXISTS hsn_code TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS gstin TEXT;

-- What was charged: the amount on a receipt or sale line includes the GST recorded here
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gst_amount NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS sac_code TEXT;
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS hsn_code TEXT;
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS gst_amount NUMERIC(12,2) NOT NULL DEFAULT 0;

-- What was paid on bills: the bill amount includes the GST recorded here
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS gst_amount NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5,2);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS is_igst BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS itc_eligible BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS supplier_gstin TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS gst_updated_at TIMESTAMPTZ;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS gst_updated_by_name TEXT;
ALTER TABLE stock_purchases ADD COLUMN IF NOT EXISTS gst_amount NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE stock_purchases ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5,2);
ALTER TABLE stock_purchases ADD COLUMN IF NOT EXISTS is_igst BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE stock_purchases ADD COLUMN IF NOT EXISTS itc_eligible BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE stock_purchases ADD COLUMN IF NOT EXISTS supplier_gstin TEXT;
ALTER TABLE stock_purchases ADD COLUMN IF NOT EXISTS gst_updated_at TIMESTAMPTZ;
ALTER TABLE stock_purchases ADD COLUMN IF NOT EXISTS gst_updated_by_name TEXT;

-- The hostel's GST registration details, or an empty object while GST is off
CREATE OR REPLACE FUNCTION gst_settings() RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT value FROM app_settings WHERE key = 'gst_settings'), '{}'::JSONB);
$$;

CREATE OR REPLACE FUNCTION valid_gstin(p TEXT) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $$
  SELECT p ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$';
$$;

-- Every rent receipt records the GST inside the amount collected, at the rate in force that day
CREATE OR REPLACE FUNCTION payments_set_gst() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s JSONB := gst_settings();
  v_rate NUMERIC;
BEGIN
  NEW.gst_rate := 0;
  NEW.gst_amount := 0;
  IF COALESCE((s->>'registered')::BOOLEAN, FALSE) THEN
    v_rate := COALESCE((s->>'rent_gst_rate')::NUMERIC, 0);
    NEW.sac_code := NULLIF(s->>'rent_sac', '');
    IF v_rate > 0 THEN
      NEW.gst_rate := v_rate;
      NEW.gst_amount := round(NEW.amount - NEW.amount * 100 / (100 + v_rate), 2);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tr_payments_gst ON payments;
CREATE TRIGGER tr_payments_gst BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION payments_set_gst();

-- Every store sale line records the item's HSN code and the GST inside its price
CREATE OR REPLACE FUNCTION sale_items_set_gst() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s JSONB := gst_settings();
  v_rate NUMERIC;
  v_hsn TEXT;
  v_line NUMERIC := NEW.qty * NEW.unit_price;
BEGIN
  NEW.gst_rate := 0;
  NEW.gst_amount := 0;
  SELECT gst_rate, NULLIF(trim(hsn_code), '') INTO v_rate, v_hsn FROM products WHERE id = NEW.product_id;
  NEW.hsn_code := v_hsn;
  IF COALESCE((s->>'registered')::BOOLEAN, FALSE) AND COALESCE(v_rate, 0) > 0 THEN
    NEW.gst_rate := v_rate;
    NEW.gst_amount := round(v_line - v_line * 100 / (100 + v_rate), 2);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tr_sale_items_gst ON sale_items;
CREATE TRIGGER tr_sale_items_gst BEFORE INSERT ON sale_items FOR EACH ROW EXECUTE FUNCTION sale_items_set_gst();

-- ───────────────────────────── Accounts department: who may do what ─────────────────────────────
-- The functions below are unchanged except for the line that checks who is calling.

CREATE OR REPLACE FUNCTION public.record_rent_payment(p_resident_id uuid, p_period_month text, p_amount numeric, p_mode payment_mode, p_reference text DEFAULT NULL::text)
 RETURNS payments
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row payments;
  v_name TEXT;
  v_reference TEXT := NULLIF(trim(COALESCE(p_reference, '')), '');
  v_kind TEXT;
  v_res residents%ROWTYPE;
  v_month_rent NUMERIC;
  v_already NUMERIC;
BEGIN
  IF NOT (is_staff() OR is_accounts()) THEN RAISE EXCEPTION 'Only hostel staff can record rent'; END IF;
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
$function$;

CREATE OR REPLACE FUNCTION public.record_expense(p_expense_date date, p_category_id uuid, p_vendor_id uuid, p_description text, p_amount numeric, p_paid_from text, p_bill_no text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_account UUID;
  v_id UUID;
BEGIN
  IF NOT (is_staff() OR is_accounts()) THEN RAISE EXCEPTION 'Only hostel staff can record expenses'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Expense amount must be more than ₹0'; END IF;
  IF p_expense_date IS NULL OR p_expense_date > hostel_today() THEN RAISE EXCEPTION 'The expense date cannot be in the future'; END IF;
  IF length(trim(COALESCE(p_description, ''))) < 2 THEN RAISE EXCEPTION 'Say what the money was spent on'; END IF;
  IF NOT EXISTS (SELECT 1 FROM expense_categories WHERE id = p_category_id) THEN RAISE EXCEPTION 'Choose a category'; END IF;
  IF p_paid_from NOT IN ('petty_cash', 'bank', 'upi') THEN RAISE EXCEPTION 'Choose the account this was paid from'; END IF;
  IF p_paid_from <> 'petty_cash' AND NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can pay expenses from the bank or UPI account'; END IF;

  v_account := account_for_kind(p_paid_from);
  PERFORM require_funds(v_account, p_amount);

  INSERT INTO expenses (expense_date, category_id, vendor_id, description, amount, paid_from, bill_no, recorded_by, recorded_by_name, status, approved_by)
  VALUES (p_expense_date, p_category_id, p_vendor_id, trim(p_description), p_amount, p_paid_from,
          NULLIF(trim(COALESCE(p_bill_no, '')), ''), auth.uid(), current_staff_name(), 'approved', auth.uid())
  RETURNING id INTO v_id;

  PERFORM post_cash(v_account, p_expense_date, 'out', p_amount, 'expense', v_id, trim(p_description));
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cash_top_up(p_target_account_id uuid, p_amount numeric, p_source_account_id uuid DEFAULT NULL::uuid, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_target TEXT;
  v_source TEXT;
  v_note TEXT := NULLIF(trim(COALESCE(p_note, '')), '');
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can top up or transfer between accounts'; END IF;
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
$function$;

CREATE OR REPLACE FUNCTION public.record_cash_count(p_account_id uuid, p_counted_amount numeric, p_note text DEFAULT NULL::text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_balance NUMERIC;
  v_diff NUMERIC;
  v_note TEXT := NULLIF(trim(COALESCE(p_note, '')), '');
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can record a cash count'; END IF;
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
$function$;

CREATE OR REPLACE FUNCTION public.mark_advance_received(p_resident_id uuid, p_account_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_res residents%ROWTYPE;
  v_name TEXT;
BEGIN
  IF NOT (is_staff() OR is_accounts()) THEN RAISE EXCEPTION 'Only hostel staff can record an advance'; END IF;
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
$function$;

CREATE OR REPLACE FUNCTION public.settle_store_account(p_resident_id uuid, p_amount numeric, p_mode text, p_reference text DEFAULT NULL::text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_name TEXT;
  v_due NUMERIC;
  v_account UUID;
  v_reference TEXT := NULLIF(trim(COALESCE(p_reference, '')), '');
BEGIN
  IF NOT (is_staff() OR is_store_staff() OR is_accounts()) THEN RAISE EXCEPTION 'Only staff can record a store account payment'; END IF;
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
$function$;

CREATE OR REPLACE FUNCTION public.cancel_expense(p_expense_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_exp expenses%ROWTYPE;
  v_account UUID;
  v_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can cancel an expense'; END IF;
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
$function$;

CREATE OR REPLACE FUNCTION public.void_sale(p_sale_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sale sales%ROWTYPE;
  v_status TEXT;
  v_account UUID;
  v_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can cancel a sale'; END IF;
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
$function$;

CREATE OR REPLACE FUNCTION public.delete_rent_payment(p_payment_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pay payments%ROWTYPE;
  v_status TEXT;
  v_account UUID;
  v_staff TEXT := current_staff_name();
  v_reason TEXT := COALESCE(NULLIF(trim(COALESCE(p_reason, '')), ''), 'Deleted by ' || current_staff_name());
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can delete a rent receipt'; END IF;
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
$function$;

CREATE OR REPLACE FUNCTION public.list_resident_directory()
 RETURNS TABLE(resident_id uuid, full_name text, room_no text, bed_label text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT res.id, a.full_name, r.room_no, b.bed_label
    FROM residents res
    JOIN applications a ON a.id = res.application_id
    JOIN beds b ON b.id = res.bed_id
    JOIN rooms r ON r.id = b.room_id
   WHERE res.status::TEXT IN ('active', 'notice') AND (is_staff() OR is_store_staff() OR is_accounts());
$function$;

-- ───────────────────────────── Capital and loans: operations ─────────────────────────────

-- Add or rename an owner / partner or a lender
CREATE OR REPLACE FUNCTION save_capital_party(p_id UUID, p_name TEXT, p_party_type TEXT, p_phone TEXT DEFAULT NULL, p_note TEXT DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_name TEXT := NULLIF(trim(COALESCE(p_name, '')), '');
  v_phone TEXT := NULLIF(regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g'), '');
  v_id UUID;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only the accounts department can manage capital and loans'; END IF;
  IF v_name IS NULL OR length(v_name) < 2 THEN RAISE EXCEPTION 'Enter the name'; END IF;
  IF p_party_type NOT IN ('owner', 'lender') THEN RAISE EXCEPTION 'Choose whether this is an owner or a lender'; END IF;
  IF v_phone IS NOT NULL AND v_phone !~ '^[6-9][0-9]{9}$' THEN RAISE EXCEPTION 'Enter a valid 10-digit mobile number'; END IF;
  IF EXISTS (SELECT 1 FROM capital_parties WHERE lower(name) = lower(v_name) AND party_type = p_party_type AND id IS DISTINCT FROM p_id) THEN
    RAISE EXCEPTION '% is already on the list', v_name;
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO capital_parties (name, party_type, phone, note, created_by_name)
    VALUES (v_name, p_party_type, v_phone, NULLIF(trim(COALESCE(p_note, '')), ''), current_staff_name())
    RETURNING id INTO v_id;
  ELSE
    UPDATE capital_parties SET name = v_name, phone = v_phone, note = NULLIF(trim(COALESCE(p_note, '')), '')
     WHERE id = p_id AND party_type = p_party_type
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'This name could not be found'; END IF;
  END IF;
  RETURN v_id;
END;
$$;

-- Capital put in or taken out by an owner, or a loan received from or repaid to a lender.
-- The money moves through the chosen cash or bank account on the entry date.
CREATE OR REPLACE FUNCTION record_capital_entry(
  p_party_id UUID, p_kind TEXT, p_entry_date DATE, p_amount NUMERIC, p_account_id UUID,
  p_reference TEXT DEFAULT NULL, p_note TEXT DEFAULT NULL
) RETURNS capital_entries
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_party capital_parties%ROWTYPE;
  v_account TEXT;
  v_row capital_entries%ROWTYPE;
  v_outstanding NUMERIC;
  v_in BOOLEAN := p_kind IN ('contribution', 'loan_received');
  v_what TEXT;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only the accounts department can record capital and loans'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('contribution', 'withdrawal', 'loan_received', 'loan_repaid') THEN RAISE EXCEPTION 'Choose what this entry is'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 100000000 THEN RAISE EXCEPTION 'Enter a valid amount'; END IF;
  IF p_entry_date IS NULL OR p_entry_date > hostel_today() THEN RAISE EXCEPTION 'The date cannot be in the future'; END IF;
  SELECT * INTO v_party FROM capital_parties WHERE id = p_party_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose who this entry is for'; END IF;
  IF v_party.party_type = 'owner' AND p_kind NOT IN ('contribution', 'withdrawal') THEN
    RAISE EXCEPTION '% is an owner: record capital put in or taken out', v_party.name;
  END IF;
  IF v_party.party_type = 'lender' AND p_kind NOT IN ('loan_received', 'loan_repaid') THEN
    RAISE EXCEPTION '% is a lender: record a loan received or repaid', v_party.name;
  END IF;
  SELECT name INTO v_account FROM cash_accounts WHERE id = p_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose the cash or bank account'; END IF;

  IF p_kind = 'loan_repaid' THEN
    SELECT COALESCE(SUM(CASE WHEN kind = 'loan_received' THEN amount ELSE -amount END), 0) INTO v_outstanding
      FROM capital_entries WHERE party_id = p_party_id AND cancelled_at IS NULL;
    IF p_amount > v_outstanding THEN
      RAISE EXCEPTION 'Only ₹% is outstanding to %. Interest is recorded as an expense, not here.',
        trim(to_char(v_outstanding, 'FM99,99,99,990')), v_party.name;
    END IF;
  END IF;
  IF NOT v_in THEN PERFORM require_funds(p_account_id, p_amount); END IF;

  INSERT INTO capital_entries (entry_no, party_id, kind, entry_date, amount, account_id, reference, note, recorded_by, recorded_by_name)
  VALUES ('CAP-' || lpad(nextval('capital_entry_seq')::TEXT, 4, '0'), p_party_id, p_kind, p_entry_date, p_amount, p_account_id,
          NULLIF(trim(COALESCE(p_reference, '')), ''), NULLIF(trim(COALESCE(p_note, '')), ''), auth.uid(), current_staff_name())
  RETURNING * INTO v_row;

  v_what := CASE p_kind WHEN 'contribution' THEN 'Capital from ' WHEN 'withdrawal' THEN 'Capital withdrawn by '
                        WHEN 'loan_received' THEN 'Loan from ' ELSE 'Loan repaid to ' END;
  PERFORM post_cash(p_account_id, p_entry_date, (CASE WHEN v_in THEN 'in' ELSE 'out' END)::cash_direction, p_amount,
    (CASE WHEN p_kind IN ('contribution', 'withdrawal') THEN 'capital' ELSE 'loan' END)::cash_source, v_row.id,
    v_row.entry_no || ' - ' || v_what || v_party.name || COALESCE(' ref ' || v_row.reference, ''));

  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('record_capital_entry', 'capital_entries', v_row.id, to_jsonb(v_row), auth.uid());
  RETURN v_row;
END;
$$;

-- Cancel a capital or loan entry: it stays on record and the money is put back
CREATE OR REPLACE FUNCTION cancel_capital_entry(p_entry_id UUID, p_reason TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_row capital_entries%ROWTYPE;
  v_party TEXT;
  v_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_in BOOLEAN;
  v_left NUMERIC;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only the accounts department can cancel a capital or loan entry'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 THEN RAISE EXCEPTION 'Say why this entry is being cancelled'; END IF;
  SELECT * INTO v_row FROM capital_entries WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This entry could not be found'; END IF;
  IF v_row.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'This entry is already cancelled'; END IF;
  SELECT name INTO v_party FROM capital_parties WHERE id = v_row.party_id;
  v_in := v_row.kind IN ('contribution', 'loan_received');

  -- A loan cannot be cancelled once more has been repaid than would remain
  IF v_row.kind = 'loan_received' THEN
    SELECT COALESCE(SUM(CASE WHEN kind = 'loan_received' THEN amount ELSE -amount END), 0) - v_row.amount INTO v_left
      FROM capital_entries WHERE party_id = v_row.party_id AND cancelled_at IS NULL;
    IF v_left < 0 THEN RAISE EXCEPTION 'Repayments are recorded against this loan. Cancel those first.'; END IF;
  END IF;
  -- Money that came in has to be there to go back out
  IF v_in THEN PERFORM require_funds(v_row.account_id, v_row.amount); END IF;

  UPDATE capital_entries SET cancelled_at = now(), cancelled_by_name = current_staff_name(), cancel_reason = v_reason WHERE id = p_entry_id;
  PERFORM post_cash(v_row.account_id, hostel_today(), (CASE WHEN v_in THEN 'out' ELSE 'in' END)::cash_direction, v_row.amount,
    'reversal', v_row.id, 'Cancelled ' || v_row.entry_no || ' - ' || v_party || ': ' || v_reason);
  INSERT INTO audit_log (action, table_name, record_id, old_values, new_values, performed_by)
  VALUES ('cancel_capital_entry', 'capital_entries', p_entry_id, to_jsonb(v_row), jsonb_build_object('reason', v_reason), auth.uid());
END;
$$;

-- ───────────────────────────── GST: operations ─────────────────────────────

-- The hostel's registration details and the GST charged on rent
CREATE OR REPLACE FUNCTION save_gst_settings(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_registered BOOLEAN := COALESCE((p->>'registered')::BOOLEAN, FALSE);
  v_gstin TEXT := upper(NULLIF(trim(COALESCE(p->>'gstin', '')), ''));
  v_name TEXT := NULLIF(trim(COALESCE(p->>'legal_name', '')), '');
  v_rate NUMERIC := COALESCE(NULLIF(p->>'rent_gst_rate', '')::NUMERIC, 0);
  v_sac TEXT := NULLIF(trim(COALESCE(p->>'rent_sac', '')), '');
  v_value JSONB;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only the accounts department can change the GST details'; END IF;
  IF v_registered AND (v_gstin IS NULL OR NOT valid_gstin(v_gstin)) THEN
    RAISE EXCEPTION 'Enter the hostel''s 15-character GSTIN exactly as on the registration certificate';
  END IF;
  IF v_gstin IS NOT NULL AND NOT valid_gstin(v_gstin) THEN RAISE EXCEPTION 'The GSTIN is not in the right format'; END IF;
  IF v_rate < 0 OR v_rate > 40 THEN RAISE EXCEPTION 'The GST rate on rent must be between 0 and 40'; END IF;
  IF v_sac IS NOT NULL AND v_sac !~ '^[0-9]{4,8}$' THEN RAISE EXCEPTION 'The SAC code is 4 to 8 digits'; END IF;
  v_value := jsonb_build_object('registered', v_registered, 'gstin', v_gstin, 'legal_name', v_name,
                                'rent_gst_rate', v_rate, 'rent_sac', COALESCE(v_sac, '9963'));
  INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES ('gst_settings', v_value, now(), auth.uid())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by;
  INSERT INTO audit_log (action, table_name, new_values, performed_by) VALUES ('save_gst_settings', 'app_settings', v_value, auth.uid());
  RETURN v_value;
END;
$$;

-- HSN code and GST rate of a store item; applies to sales made from now on
CREATE OR REPLACE FUNCTION set_product_gst(p_product_id UUID, p_hsn_code TEXT, p_gst_rate NUMERIC) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_hsn TEXT := NULLIF(trim(COALESCE(p_hsn_code, '')), '');
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only the accounts department can change GST details'; END IF;
  IF v_hsn IS NOT NULL AND v_hsn !~ '^[0-9]{4,8}$' THEN RAISE EXCEPTION 'The HSN code is 4 to 8 digits'; END IF;
  IF p_gst_rate IS NULL OR p_gst_rate < 0 OR p_gst_rate > 40 THEN RAISE EXCEPTION 'The GST rate must be between 0 and 40'; END IF;
  UPDATE products SET hsn_code = v_hsn, gst_rate = p_gst_rate WHERE id = p_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'This item could not be found'; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION set_vendor_gstin(p_vendor_id UUID, p_gstin TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_gstin TEXT := upper(NULLIF(trim(COALESCE(p_gstin, '')), ''));
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only the accounts department can change GST details'; END IF;
  IF v_gstin IS NOT NULL AND NOT valid_gstin(v_gstin) THEN RAISE EXCEPTION 'The GSTIN is not in the right format'; END IF;
  UPDATE vendors SET gstin = v_gstin WHERE id = p_vendor_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'This supplier could not be found'; END IF;
END;
$$;

-- The GST shown on a bill that was paid: an expense, or a store stock purchase.
-- The bill amount already recorded is the total paid, GST included.
CREATE OR REPLACE FUNCTION set_bill_gst(
  p_bill_type TEXT, p_bill_id UUID, p_gst_amount NUMERIC, p_gst_rate NUMERIC,
  p_is_igst BOOLEAN, p_itc_eligible BOOLEAN, p_supplier_gstin TEXT
) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_total NUMERIC;
  v_gst NUMERIC := COALESCE(p_gst_amount, 0);
  v_gstin TEXT := upper(NULLIF(trim(COALESCE(p_supplier_gstin, '')), ''));
  v_itc BOOLEAN := COALESCE(p_itc_eligible, FALSE);
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only the accounts department can enter GST details'; END IF;
  IF p_bill_type = 'expense' THEN
    SELECT amount INTO v_total FROM expenses WHERE id = p_bill_id AND cancelled_at IS NULL FOR UPDATE;
  ELSIF p_bill_type = 'purchase' THEN
    PERFORM 1 FROM stock_purchases WHERE id = p_bill_id FOR UPDATE;
    IF FOUND THEN SELECT COALESCE(SUM(qty * unit_cost), 0) INTO v_total FROM stock_purchase_items WHERE purchase_id = p_bill_id; END IF;
  ELSE
    RAISE EXCEPTION 'Unknown bill type';
  END IF;
  IF v_total IS NULL THEN RAISE EXCEPTION 'This bill could not be found'; END IF;
  IF v_gst < 0 OR v_gst >= v_total THEN RAISE EXCEPTION 'The GST must be less than the bill amount of ₹%', trim(to_char(v_total, 'FM99,99,99,990.00')); END IF;
  IF p_gst_rate IS NOT NULL AND (p_gst_rate < 0 OR p_gst_rate > 40) THEN RAISE EXCEPTION 'The GST rate must be between 0 and 40'; END IF;
  IF v_gstin IS NOT NULL AND NOT valid_gstin(v_gstin) THEN RAISE EXCEPTION 'The supplier''s GSTIN is not in the right format'; END IF;
  IF v_itc AND (v_gstin IS NULL OR v_gst <= 0) THEN
    RAISE EXCEPTION 'Input credit needs the supplier''s GSTIN and the GST amount from the bill';
  END IF;
  IF p_bill_type = 'expense' THEN
    UPDATE expenses SET gst_amount = v_gst, gst_rate = p_gst_rate, is_igst = COALESCE(p_is_igst, FALSE), itc_eligible = v_itc,
           supplier_gstin = v_gstin, gst_updated_at = now(), gst_updated_by_name = current_staff_name()
     WHERE id = p_bill_id;
  ELSE
    UPDATE stock_purchases SET gst_amount = v_gst, gst_rate = p_gst_rate, is_igst = COALESCE(p_is_igst, FALSE), itc_eligible = v_itc,
           supplier_gstin = v_gstin, gst_updated_at = now(), gst_updated_by_name = current_staff_name()
     WHERE id = p_bill_id;
  END IF;
END;
$$;

-- ───────────────────────────── Access rules ─────────────────────────────

ALTER TABLE capital_parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE capital_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Accounts read capital parties" ON capital_parties;
CREATE POLICY "Accounts read capital parties" ON capital_parties FOR SELECT TO authenticated USING (is_accounts());
DROP POLICY IF EXISTS "Accounts read capital entries" ON capital_entries;
CREATE POLICY "Accounts read capital entries" ON capital_entries FOR SELECT TO authenticated USING (is_accounts());
REVOKE ALL ON capital_parties, capital_entries FROM anon, authenticated;
GRANT SELECT ON capital_parties, capital_entries TO authenticated;
REVOKE ALL ON SEQUENCE capital_entry_seq FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  fn RECORD;
  t TEXT;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature, p.proname
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prokind = 'f'
       AND p.proname IN ('is_accounts', 'gst_settings', 'valid_gstin', 'payments_set_gst', 'sale_items_set_gst',
                         'save_capital_party', 'record_capital_entry', 'cancel_capital_entry',
                         'save_gst_settings', 'set_product_gst', 'set_vendor_gstin', 'set_bill_gst',
                         'record_rent_payment', 'record_expense', 'cash_top_up', 'record_cash_count', 'mark_advance_received',
                         'settle_store_account', 'cancel_expense', 'void_sale', 'delete_rent_payment', 'list_resident_directory')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.signature);
    IF fn.proname NOT IN ('payments_set_gst', 'sale_items_set_gst') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn.signature);
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['capital_parties', 'capital_entries'] LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    EXCEPTION WHEN duplicate_object THEN NULL;
              WHEN undefined_object THEN NULL;
    END;
  END LOOP;
END;
$$;

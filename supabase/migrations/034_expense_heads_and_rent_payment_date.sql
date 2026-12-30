-- 034: Expense heads come from the Chart of Accounts, and an admin can date a rent receipt
--
--   * An expense is recorded against an expense account in ledger_accounts (expenses.ledger_account_id),
--     so a head added in the Chart of Accounts can be used straight away. The old category stays on
--     the row where the head has one.
--   * record_rent_payment takes the day the money came in. Only an admin's date is used; for everyone
--     else the receipt, the cash book line and the voucher carry today's date.
--   * The check that a voucher balances runs when the transaction commits, as the signed-in user. Hostel
--     and store staff cannot read the voucher lines, so it saw none and refused every entry they made.
--     It now runs with the owner's rights, like the functions that write the voucher.

ALTER FUNCTION journal_entry_must_balance() SECURITY DEFINER;

-- ───────────────────────────── The head of an expense ─────────────────────────────

ALTER TABLE expenses ADD COLUMN IF NOT EXISTS ledger_account_id UUID REFERENCES ledger_accounts(id);
UPDATE expenses SET ledger_account_id = gl_category_ledger(category_id) WHERE ledger_account_id IS NULL;
ALTER TABLE expenses ALTER COLUMN ledger_account_id SET NOT NULL;
ALTER TABLE expenses ALTER COLUMN category_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS idx_expenses_ledger_account ON expenses(ledger_account_id);

-- Hostel staff record petty cash expenses, so they need the list of expense heads (names only: the
-- vouchers and balances stay with the accounts department).
DROP POLICY IF EXISTS "Staff read expense heads" ON ledger_accounts;
CREATE POLICY "Staff read expense heads" ON ledger_accounts FOR SELECT TO authenticated
  USING (account_type = 'expense' AND is_staff());

-- ───────────────────────────── Posting: use the head on the expense ─────────────────────────────

CREATE OR REPLACE FUNCTION gl_post_bill_gst(p_bill_type TEXT, p_bill_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_target NUMERIC := 0;
  v_posted NUMERIC;
  v_delta NUMERIC;
  v_contra UUID;
  v_date DATE;
  v_ref TEXT;
  v_input UUID := gl_account('gst_input');
BEGIN
  -- Only for bills that are themselves in the ledger
  IF NOT EXISTS (SELECT 1 FROM journal_entries WHERE source_id = p_bill_id AND source_kind IN ('expense', 'purchase')) THEN RETURN; END IF;
  IF p_bill_type = 'expense' THEN
    SELECT CASE WHEN itc_eligible AND cancelled_at IS NULL THEN gst_amount ELSE 0 END, ledger_account_id, expense_date, bill_no
      INTO v_target, v_contra, v_date, v_ref FROM expenses WHERE id = p_bill_id;
  ELSE
    SELECT CASE WHEN itc_eligible THEN gst_amount ELSE 0 END, gl_account('cogs'), purchase_date, invoice_no
      INTO v_target, v_contra, v_date, v_ref FROM stock_purchases WHERE id = p_bill_id;
  END IF;
  IF NOT FOUND OR v_date < books_start() THEN RETURN; END IF;
  SELECT COALESCE(SUM(jl.debit - jl.credit), 0) INTO v_posted
    FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
   WHERE je.source_id = p_bill_id AND jl.account_id = v_input;
  v_delta := COALESCE(v_target, 0) - v_posted;
  IF v_delta = 0 THEN RETURN; END IF;
  IF NOT gl_is_open(v_date) THEN v_date := hostel_today(); END IF;
  PERFORM gl_post(v_date, 'system', 'GST input credit on bill' || COALESCE(' ' || v_ref, ''),
    CASE WHEN v_delta > 0
         THEN jsonb_build_array(gl_line(v_input, v_delta, 0), gl_line(v_contra, 0, v_delta))
         ELSE jsonb_build_array(gl_line(v_contra, -v_delta, 0), gl_line(v_input, 0, -v_delta)) END,
    'bill_gst', p_bill_id, v_ref);
END;
$$;

CREATE OR REPLACE FUNCTION gl_post_expense(p_expense_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_exp expenses%ROWTYPE;
  v_ct cash_transactions%ROWTYPE;
BEGIN
  SELECT * INTO v_exp FROM expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN RETURN; END IF;
  FOR v_ct IN SELECT * FROM gl_unposted_cash('expense', p_expense_id) LOOP
    PERFORM gl_post_cash_vs(v_ct, v_exp.ledger_account_id, 'expense', p_expense_id, v_exp.bill_no);
  END LOOP;
  PERFORM gl_post_bill_gst('expense', p_expense_id);
END;
$$;

CREATE OR REPLACE FUNCTION gl_contra_for_document(p_id UUID)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID;
BEGIN
  IF EXISTS (SELECT 1 FROM payments WHERE id = p_id) THEN RETURN gl_account('rent_income'); END IF;
  SELECT ledger_account_id INTO v_id FROM expenses WHERE id = p_id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  IF EXISTS (SELECT 1 FROM sales WHERE id = p_id) THEN RETURN gl_account('store_sales'); END IF;
  IF EXISTS (SELECT 1 FROM capital_entries WHERE id = p_id) THEN RETURN gl_capital_contra(p_id); END IF;
  RETURN gl_account('suspense');
END;
$$;

-- ───────────────────────────── Recording ─────────────────────────────

-- A new argument makes a new function, so the old versions are removed first
DROP FUNCTION IF EXISTS public.record_expense(date, uuid, uuid, text, numeric, text, text);
CREATE OR REPLACE FUNCTION public.record_expense(p_expense_date date, p_category_id uuid, p_vendor_id uuid, p_description text, p_amount numeric, p_paid_from text, p_bill_no text DEFAULT NULL::text, p_ledger_account_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_account UUID;
  v_id UUID;
  v_head ledger_accounts%ROWTYPE;
BEGIN
  IF NOT (is_staff() OR is_accounts()) THEN RAISE EXCEPTION 'Only hostel staff can record expenses'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Expense amount must be more than ₹0'; END IF;
  IF p_expense_date IS NULL OR p_expense_date > hostel_today() THEN RAISE EXCEPTION 'The expense date cannot be in the future'; END IF;
  IF length(trim(COALESCE(p_description, ''))) < 2 THEN RAISE EXCEPTION 'Say what the money was spent on'; END IF;
  -- The head is an expense account from the Chart of Accounts. A screen opened before this change
  -- still sends one of the old categories, each of which has its own account.
  SELECT * INTO v_head FROM ledger_accounts
   WHERE CASE WHEN p_ledger_account_id IS NOT NULL THEN id = p_ledger_account_id ELSE expense_category_id = p_category_id END;
  IF NOT FOUND OR v_head.account_type <> 'expense' THEN RAISE EXCEPTION 'Choose an expense head'; END IF;
  IF NOT v_head.is_active THEN RAISE EXCEPTION '% is closed in the Chart of Accounts. Choose another expense head.', v_head.name; END IF;
  IF p_paid_from NOT IN ('petty_cash', 'bank', 'upi') THEN RAISE EXCEPTION 'Choose the account this was paid from'; END IF;
  IF p_paid_from <> 'petty_cash' AND NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can pay expenses from the bank or UPI account'; END IF;

  v_account := account_for_kind(p_paid_from);
  PERFORM require_funds(v_account, p_amount);

  INSERT INTO expenses (expense_date, ledger_account_id, category_id, vendor_id, description, amount, paid_from, bill_no, recorded_by, recorded_by_name, status, approved_by)
  VALUES (p_expense_date, v_head.id, v_head.expense_category_id, p_vendor_id, trim(p_description), p_amount, p_paid_from,
          NULLIF(trim(COALESCE(p_bill_no, '')), ''), auth.uid(), current_staff_name(), 'approved', auth.uid())
  RETURNING id INTO v_id;

  PERFORM post_cash(v_account, p_expense_date, 'out', p_amount, 'expense', v_id, trim(p_description));
  PERFORM gl_auto('expense', v_id);
  RETURN v_id;
END;
$function$;

DROP FUNCTION IF EXISTS public.record_rent_payment(uuid, text, numeric, payment_mode, text);
CREATE OR REPLACE FUNCTION public.record_rent_payment(p_resident_id uuid, p_period_month text, p_amount numeric, p_mode payment_mode, p_reference text DEFAULT NULL::text, p_paid_on date DEFAULT NULL::date)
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
  v_today DATE := hostel_today();
  -- Only an admin can choose the day the money came in. Whatever date anyone else sends is ignored.
  v_paid_on DATE := CASE WHEN is_admin() THEN COALESCE(p_paid_on, hostel_today()) ELSE hostel_today() END;
BEGIN
  IF NOT (is_staff() OR is_accounts()) THEN RAISE EXCEPTION 'Only hostel staff can record rent'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 1000000 THEN RAISE EXCEPTION 'Enter a valid payment amount'; END IF;
  IF p_period_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'Choose the month this rent is for'; END IF;
  IF v_paid_on > v_today THEN RAISE EXCEPTION 'The payment date cannot be in the future'; END IF;
  IF v_paid_on < v_today - 366 THEN RAISE EXCEPTION 'The payment date is more than a year ago. Check the year.'; END IF;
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
  VALUES (p_resident_id, p_period_month, p_amount, v_paid_on, p_mode, v_reference, auth.uid(), current_staff_name(),
          'RCT-' || lpad(nextval('rent_receipt_seq')::TEXT, 4, '0'))
  RETURNING * INTO v_row;

  v_kind := CASE p_mode WHEN 'cash' THEN 'rent_collection' WHEN 'UPI' THEN 'upi' ELSE 'bank' END;
  PERFORM post_cash(account_for_kind(v_kind), v_row.paid_on, 'in', p_amount, 'rent_payment', v_row.id,
    'Rent ' || v_row.receipt_no || ' - ' || v_name || ' (' || p_period_month || ')' || COALESCE(' ref ' || v_reference, ''));
  PERFORM gl_auto('rent_payment', v_row.id);
  RETURN v_row;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_expense(date, uuid, uuid, text, numeric, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_expense(date, uuid, uuid, text, numeric, text, text, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.record_rent_payment(uuid, text, numeric, payment_mode, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_rent_payment(uuid, text, numeric, payment_mode, text, date) TO authenticated;

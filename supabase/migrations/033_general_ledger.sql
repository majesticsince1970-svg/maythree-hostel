-- Migration 033: general ledger — chart of accounts, journal vouchers and automatic double-entry posting
--
-- What this adds
--   * ledger_accounts   the chart of accounts (assets, liabilities, equity, income, expenses)
--   * journal_entries   one row per voucher (JV-00001 …)
--   * journal_lines     the debit and credit lines of each voucher
--   * every money operation in the app now also posts a balanced voucher, in the same transaction
--   * manual journal vouchers, opening balances, year-end closing and the report queries
--
-- What it does not do
--   * no existing row is changed or removed; account balances are never stored, they are always
--     added up from the journal lines
--
-- The books start on 1 December 2026. The financial year runs 1 April to 31 March.

-- ───────────────────────────── Settings ─────────────────────────────

INSERT INTO app_settings (key, value)
VALUES ('books_settings', jsonb_build_object(
  'start_date', '2026-12-01', 'fy_start_month', 4, 'locked_until', NULL,
  'closed_years', '[]'::JSONB, 'auto_post', TRUE, 'cutover_at', now()))
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION books_settings()
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT value FROM app_settings WHERE key = 'books_settings'), '{}'::JSONB);
$$;

CREATE OR REPLACE FUNCTION books_start()
RETURNS DATE LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(NULLIF(books_settings()->>'start_date', '')::DATE, DATE '2026-12-01');
$$;

CREATE OR REPLACE FUNCTION books_locked_until()
RETURNS DATE LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT NULLIF(books_settings()->>'locked_until', '')::DATE;
$$;

-- ───────────────────────────── Tables ─────────────────────────────

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE CHECK (code ~ '^[0-9]{4,6}$'),
  name TEXT NOT NULL CHECK (length(trim(name)) >= 2),
  account_type TEXT NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  subgroup TEXT NOT NULL CHECK (length(trim(subgroup)) >= 2),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  -- Accounts the automatic posting relies on
  system_key TEXT UNIQUE,
  cash_account_id UUID UNIQUE REFERENCES cash_accounts(id),
  expense_category_id UUID UNIQUE REFERENCES expense_categories(id),
  capital_party_id UUID REFERENCES capital_parties(id),
  party_role TEXT CHECK (party_role IN ('capital', 'drawings', 'loan')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_name TEXT,
  UNIQUE (capital_party_id, party_role),
  CHECK ((capital_party_id IS NULL) = (party_role IS NULL))
);

CREATE SEQUENCE IF NOT EXISTS journal_voucher_seq START 1;

CREATE TABLE IF NOT EXISTS journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_no TEXT NOT NULL UNIQUE,
  entry_date DATE NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('journal', 'opening', 'depreciation', 'accrual', 'reclassification', 'closing', 'system')),
  narration TEXT NOT NULL CHECK (length(trim(narration)) >= 3),
  -- For vouchers posted automatically: what kind of document they came from, and which one
  source_kind TEXT,
  source_id UUID,
  source_ref TEXT,
  reverses_id UUID REFERENCES journal_entries(id),
  reversed_by_id UUID REFERENCES journal_entries(id),
  reversal_reason TEXT,
  total NUMERIC(14,2) NOT NULL CHECK (total > 0),
  posted_by UUID,
  posted_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_journal_entries_date ON journal_entries (entry_date);
CREATE INDEX IF NOT EXISTS idx_journal_entries_source ON journal_entries (source_id);

CREATE TABLE IF NOT EXISTS journal_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id UUID NOT NULL REFERENCES journal_entries(id),
  line_no INTEGER NOT NULL,
  account_id UUID NOT NULL REFERENCES ledger_accounts(id),
  debit NUMERIC(14,2) NOT NULL DEFAULT 0,
  credit NUMERIC(14,2) NOT NULL DEFAULT 0,
  note TEXT,
  -- A line on a cash or bank account is tied to its line in the cash book
  cash_txn_id UUID UNIQUE REFERENCES cash_transactions(id),
  UNIQUE (entry_id, line_no),
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);
CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON journal_lines (entry_id);
CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines (account_id);

-- Automatic postings that failed are kept here instead of stopping the day's work
CREATE TABLE IF NOT EXISTS gl_posting_errors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL,
  source_id UUID,
  error TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

-- ───────────────────────────── Vouchers cannot be altered ─────────────────────────────

CREATE OR REPLACE FUNCTION journal_lines_frozen()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Journal lines cannot be changed or deleted. Post a reversal voucher instead.';
END;
$$;

CREATE OR REPLACE FUNCTION journal_entries_frozen()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Vouchers cannot be deleted. Post a reversal voucher instead.';
  END IF;
  -- The only change ever allowed: marking a voucher as reversed, once
  IF OLD.reversed_by_id IS NULL AND NEW.reversed_by_id IS NOT NULL
     AND (to_jsonb(NEW) - 'reversed_by_id') = (to_jsonb(OLD) - 'reversed_by_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Vouchers cannot be changed. Post a reversal voucher instead.';
END;
$$;

-- Last line of defence: whatever wrote the lines, a voucher that does not balance cannot be committed
CREATE OR REPLACE FUNCTION journal_entry_must_balance()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_dr NUMERIC;
  v_cr NUMERIC;
  v_n INTEGER;
BEGIN
  SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0), COUNT(*) INTO v_dr, v_cr, v_n
    FROM journal_lines WHERE entry_id = NEW.entry_id;
  IF v_dr <> v_cr OR v_n < 2 THEN
    RAISE EXCEPTION 'Voucher does not balance: debits ₹% and credits ₹%', v_dr, v_cr;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER tr_journal_lines_frozen BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION journal_lines_frozen();
CREATE OR REPLACE TRIGGER tr_journal_entries_frozen BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION journal_entries_frozen();
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'tr_journal_entry_must_balance') THEN
    CREATE CONSTRAINT TRIGGER tr_journal_entry_must_balance AFTER INSERT ON journal_lines
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_entry_must_balance();
  END IF;
END;
$$;

-- ───────────────────────────── Chart of accounts ─────────────────────────────

-- The next unused code in a range, in steps of ten first (1110, 1120 …) and then single steps
CREATE OR REPLACE FUNCTION gl_next_code(p_from INTEGER, p_to INTEGER)
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c::TEXT FROM (
    SELECT g AS c, 1 AS pass FROM generate_series(p_from, p_to, 10) g
    UNION ALL
    SELECT g, 2 FROM generate_series(p_from, p_to) g
  ) x
  WHERE NOT EXISTS (SELECT 1 FROM ledger_accounts la WHERE la.code = x.c::TEXT)
  ORDER BY pass, c LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION gl_account(p_key TEXT)
RETURNS UUID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID;
BEGIN
  SELECT id INTO v_id FROM ledger_accounts WHERE system_key = p_key;
  IF v_id IS NULL THEN RAISE EXCEPTION 'Ledger account "%" is missing from the chart of accounts', p_key; END IF;
  RETURN v_id;
END;
$$;

-- The ledger account of a cash or bank account. Rent Cash, Petty Cash and the Store Counter are
-- cash in hand; the bank and UPI accounts are cash at bank.
CREATE OR REPLACE FUNCTION gl_cash_ledger(p_cash_account_id UUID)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID;
  v_acc cash_accounts%ROWTYPE;
  v_bank BOOLEAN;
  v_code TEXT;
BEGIN
  SELECT id INTO v_id FROM ledger_accounts WHERE cash_account_id = p_cash_account_id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT * INTO v_acc FROM cash_accounts WHERE id = p_cash_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'This cash account does not exist'; END IF;
  v_bank := v_acc.kind::TEXT IN ('bank', 'upi');
  v_code := CASE v_acc.kind::TEXT
              WHEN 'rent_collection' THEN '1110' WHEN 'petty_cash' THEN '1120' WHEN 'store_counter' THEN '1130'
              WHEN 'bank' THEN '1210' WHEN 'upi' THEN '1220' END;
  IF v_code IS NULL OR EXISTS (SELECT 1 FROM ledger_accounts WHERE code = v_code) THEN
    v_code := CASE WHEN v_bank THEN gl_next_code(1230, 1299) ELSE gl_next_code(1140, 1199) END;
  END IF;
  INSERT INTO ledger_accounts (code, name, account_type, subgroup, cash_account_id, created_by_name)
  VALUES (v_code, v_acc.name, 'asset', CASE WHEN v_bank THEN 'Cash at Bank' ELSE 'Cash in Hand' END, p_cash_account_id, 'System')
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION gl_category_ledger(p_category_id UUID)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID;
  v_name TEXT;
BEGIN
  SELECT id INTO v_id FROM ledger_accounts WHERE expense_category_id = p_category_id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT name INTO v_name FROM expense_categories WHERE id = p_category_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'This expense category does not exist'; END IF;
  INSERT INTO ledger_accounts (code, name, account_type, subgroup, expense_category_id, created_by_name)
  VALUES (gl_next_code(5110, 5799), v_name, 'expense', 'Operating Expenses', p_category_id, 'System')
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- An owner has a capital account and a drawings account; a lender has a loan account
CREATE OR REPLACE FUNCTION gl_party_ledger(p_party_id UUID, p_role TEXT)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID;
  v_name TEXT;
BEGIN
  SELECT id INTO v_id FROM ledger_accounts WHERE capital_party_id = p_party_id AND party_role = p_role;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT name INTO v_name FROM capital_parties WHERE id = p_party_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'This owner or lender does not exist'; END IF;
  INSERT INTO ledger_accounts (code, name, account_type, subgroup, capital_party_id, party_role, created_by_name)
  VALUES (
    CASE p_role WHEN 'capital' THEN gl_next_code(3110, 3199) WHEN 'drawings' THEN gl_next_code(3210, 3299) ELSE gl_next_code(2310, 2399) END,
    CASE p_role WHEN 'capital' THEN 'Capital — ' WHEN 'drawings' THEN 'Drawings — ' ELSE 'Loan — ' END || v_name,
    CASE p_role WHEN 'loan' THEN 'liability' ELSE 'equity' END,
    CASE p_role WHEN 'capital' THEN 'Owners'' Capital' WHEN 'drawings' THEN 'Owners'' Drawings' ELSE 'Loans' END,
    p_party_id, p_role, 'System')
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Keep the chart in step with the cash accounts, expense categories, owners and lenders
CREATE OR REPLACE FUNCTION gl_sync_linked_account()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'cash_accounts' THEN
    PERFORM gl_cash_ledger(NEW.id);
    UPDATE ledger_accounts SET name = NEW.name WHERE cash_account_id = NEW.id AND name <> NEW.name;
  ELSIF TG_TABLE_NAME = 'expense_categories' THEN
    PERFORM gl_category_ledger(NEW.id);
    UPDATE ledger_accounts SET name = NEW.name WHERE expense_category_id = NEW.id AND name <> NEW.name;
  ELSIF TG_TABLE_NAME = 'capital_parties' THEN
    IF NEW.party_type = 'owner' THEN
      PERFORM gl_party_ledger(NEW.id, 'capital');
      PERFORM gl_party_ledger(NEW.id, 'drawings');
    ELSE
      PERFORM gl_party_ledger(NEW.id, 'loan');
    END IF;
    UPDATE ledger_accounts
       SET name = CASE party_role WHEN 'capital' THEN 'Capital — ' WHEN 'drawings' THEN 'Drawings — ' ELSE 'Loan — ' END || NEW.name
     WHERE capital_party_id = NEW.id
       AND name <> CASE party_role WHEN 'capital' THEN 'Capital — ' WHEN 'drawings' THEN 'Drawings — ' ELSE 'Loan — ' END || NEW.name;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER tr_gl_cash_account AFTER INSERT OR UPDATE OF name ON cash_accounts
  FOR EACH ROW EXECUTE FUNCTION gl_sync_linked_account();
CREATE OR REPLACE TRIGGER tr_gl_expense_category AFTER INSERT OR UPDATE OF name ON expense_categories
  FOR EACH ROW EXECUTE FUNCTION gl_sync_linked_account();
CREATE OR REPLACE TRIGGER tr_gl_capital_party AFTER INSERT OR UPDATE OF name ON capital_parties
  FOR EACH ROW EXECUTE FUNCTION gl_sync_linked_account();

-- The starting chart. Add to it freely from the Chart of Accounts screen.
INSERT INTO ledger_accounts (code, name, account_type, subgroup, system_key, created_by_name) VALUES
  ('1310', 'Residents'' store dues',        'asset',     'Receivables',            'store_dues',        'System'),
  ('1410', 'Store stock',                   'asset',     'Stock',                  'store_stock',       'System'),
  ('1510', 'GST input credit',              'asset',     'Tax Credits',            'gst_input',         'System'),
  ('1610', 'Furniture & equipment',         'asset',     'Fixed Assets',           'fixed_assets',      'System'),
  ('1690', 'Accumulated depreciation',      'asset',     'Fixed Assets',           'accum_depreciation','System'),
  ('1710', 'Deposits paid',                 'asset',     'Deposits & Advances',    'deposits_paid',     'System'),
  ('1990', 'Suspense (to be classified)',   'asset',     'Suspense',               'suspense',          'System'),
  ('2110', 'Residents'' advances held',     'liability', 'Residents'' Advances',   'advances_held',     'System'),
  ('2210', 'GST payable',                   'liability', 'Taxes Payable',          'gst_output',        'System'),
  ('2410', 'Expenses payable',              'liability', 'Payables',               'expenses_payable',  'System'),
  ('3800', 'Retained earnings',             'equity',    'Reserves',               'retained_earnings', 'System'),
  ('3900', 'Opening balance equity',        'equity',    'Reserves',               'opening_equity',    'System'),
  ('4110', 'Rent income',                   'income',    'Hostel Income',          'rent_income',       'System'),
  ('4210', 'Store sales',                   'income',    'Store Income',           'store_sales',       'System'),
  ('4910', 'Other income',                  'income',    'Other Income',           'other_income',      'System'),
  ('4920', 'Cash count surplus',            'income',    'Other Income',           'cash_surplus',      'System'),
  ('4990', 'Rounding off',                  'income',    'Other Income',           'rounding',          'System'),
  ('5810', 'Cost of goods sold',            'expense',   'Store Costs',            'cogs',              'System'),
  ('5820', 'Stock adjustments & write-offs','expense',   'Store Costs',            'stock_loss',        'System'),
  ('5910', 'Depreciation',                  'expense',   'Other Expenses',         'depreciation',      'System'),
  ('5920', 'Loan interest',                 'expense',   'Other Expenses',         'loan_interest',     'System'),
  ('5930', 'Cash count shortage',           'expense',   'Other Expenses',         'cash_shortage',     'System')
ON CONFLICT (code) DO NOTHING;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT id FROM cash_accounts ORDER BY kind LOOP PERFORM gl_cash_ledger(r.id); END LOOP;
  FOR r IN SELECT id FROM expense_categories ORDER BY name LOOP PERFORM gl_category_ledger(r.id); END LOOP;
  FOR r IN SELECT id, party_type FROM capital_parties ORDER BY created_at LOOP
    IF r.party_type = 'owner' THEN
      PERFORM gl_party_ledger(r.id, 'capital');
      PERFORM gl_party_ledger(r.id, 'drawings');
    ELSE
      PERFORM gl_party_ledger(r.id, 'loan');
    END IF;
  END LOOP;
END;
$$;

-- ───────────────────────────── Posting engine ─────────────────────────────

-- Is this date open for posting? The books have a first day, and closed periods stay closed.
CREATE OR REPLACE FUNCTION gl_assert_open(p_date DATE, p_type TEXT DEFAULT 'system')
RETURNS VOID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_start DATE := books_start();
  v_lock DATE := books_locked_until();
BEGIN
  IF p_date IS NULL THEN RAISE EXCEPTION 'Enter the date'; END IF;
  -- The year-end closing voucher is posted on the last day of the year it closes
  IF p_type = 'closing' THEN RETURN; END IF;
  IF p_type = 'opening' THEN
    IF p_date <> v_start - 1 THEN RAISE EXCEPTION 'Opening balances are dated %', to_char(v_start - 1, 'DD Mon YYYY'); END IF;
    IF v_lock IS NOT NULL AND v_lock >= v_start THEN
      RAISE EXCEPTION 'Opening balances can no longer be changed: the accounts are closed up to %', to_char(v_lock, 'DD Mon YYYY')
        USING HINT = 'books_closed';
    END IF;
    RETURN;
  END IF;
  IF p_date < v_start THEN
    RAISE EXCEPTION 'The books start on %. Use a date on or after that.', to_char(v_start, 'DD Mon YYYY') USING HINT = 'books_closed';
  END IF;
  IF v_lock IS NOT NULL AND p_date <= v_lock THEN
    RAISE EXCEPTION 'The accounts are closed up to %. Use a later date.', to_char(v_lock, 'DD Mon YYYY') USING HINT = 'books_closed';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION gl_is_open(p_date DATE)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p_date >= books_start() AND (books_locked_until() IS NULL OR p_date > books_locked_until());
$$;

CREATE OR REPLACE FUNCTION gl_line(p_account_id UUID, p_debit NUMERIC, p_credit NUMERIC, p_cash_txn_id UUID DEFAULT NULL, p_note TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('account_id', p_account_id, 'debit', round(COALESCE(p_debit, 0), 2),
                            'credit', round(COALESCE(p_credit, 0), 2), 'cash_txn_id', p_cash_txn_id, 'note', p_note);
$$;

-- The one place a voucher is written. Everything else — automatic or manual — goes through here.
CREATE OR REPLACE FUNCTION gl_post(
  p_date DATE, p_type TEXT, p_narration TEXT, p_lines JSONB,
  p_source_kind TEXT DEFAULT NULL, p_source_id UUID DEFAULT NULL, p_source_ref TEXT DEFAULT NULL,
  p_reverses UUID DEFAULT NULL, p_id UUID DEFAULT NULL, p_voucher_no TEXT DEFAULT NULL, p_reason TEXT DEFAULT NULL
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID := COALESCE(p_id, gen_random_uuid());
  v_line JSONB;
  v_no INTEGER := 0;
  v_dr NUMERIC := 0;
  v_cr NUMERIC := 0;
  v_d NUMERIC;
  v_c NUMERIC;
  v_acc ledger_accounts%ROWTYPE;
  v_ct cash_transactions%ROWTYPE;
  v_narration TEXT := NULLIF(trim(COALESCE(p_narration, '')), '');
  v_date DATE := p_date;
  v_type TEXT := p_type;
  v_before BOOLEAN := FALSE;
  v_equity UUID;
BEGIN
  IF v_narration IS NULL OR length(v_narration) < 3 THEN RAISE EXCEPTION 'Write a narration for this voucher'; END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN RAISE EXCEPTION 'A voucher needs at least two lines'; END IF;
  -- Something from before the books began, entered late (an old bill, capital put in last year):
  -- it becomes part of the opening position. Its income or expense side goes to Opening balance
  -- equity, because profit earned before the books began is not this period's profit.
  IF p_type = 'system' AND p_date < books_start() THEN
    IF books_locked_until() IS NOT NULL AND books_locked_until() >= books_start() THEN
      RAISE EXCEPTION 'The accounts are closed up to %. Use a later date.', to_char(books_locked_until(), 'DD Mon YYYY') USING HINT = 'books_closed';
    END IF;
    v_before := TRUE;
    v_date := books_start() - 1;
    v_type := 'opening';
    v_equity := gl_account('opening_equity');
    v_narration := v_narration || ' (dated ' || to_char(p_date, 'DD Mon YYYY') || ', before the books began)';
  END IF;
  PERFORM gl_assert_open(v_date, v_type);

  -- Check every line before anything is written
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_d := round(COALESCE((v_line->>'debit')::NUMERIC, 0), 2);
    v_c := round(COALESCE((v_line->>'credit')::NUMERIC, 0), 2);
    IF v_d = 0 AND v_c = 0 THEN CONTINUE; END IF;
    IF v_d < 0 OR v_c < 0 THEN RAISE EXCEPTION 'Amounts cannot be negative'; END IF;
    IF v_d > 0 AND v_c > 0 THEN RAISE EXCEPTION 'A line is either a debit or a credit, not both'; END IF;
    SELECT * INTO v_acc FROM ledger_accounts WHERE id = (v_line->>'account_id')::UUID;
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose an account for every line'; END IF;
    -- A cash or bank line must be the same money as its line in the cash book
    IF v_acc.cash_account_id IS NOT NULL AND COALESCE(p_source_kind, '') <> 'cash_brought_forward' THEN
      IF v_line->>'cash_txn_id' IS NULL THEN RAISE EXCEPTION 'The line on % has no cash book entry', v_acc.name; END IF;
      SELECT * INTO v_ct FROM cash_transactions WHERE id = (v_line->>'cash_txn_id')::UUID;
      IF NOT FOUND OR v_ct.account_id <> v_acc.cash_account_id OR v_ct.amount <> GREATEST(v_d, v_c)
         OR (v_ct.direction = 'in') <> (v_d > 0) THEN
        RAISE EXCEPTION 'The line on % does not match its cash book entry', v_acc.name;
      END IF;
    ELSIF v_line->>'cash_txn_id' IS NOT NULL THEN
      RAISE EXCEPTION 'Only a cash or bank account can carry a cash book entry';
    END IF;
    v_no := v_no + 1;
    v_dr := v_dr + v_d;
    v_cr := v_cr + v_c;
  END LOOP;
  IF v_no < 2 THEN RAISE EXCEPTION 'A voucher needs at least two lines'; END IF;
  IF v_dr <> v_cr THEN
    RAISE EXCEPTION 'Total debits (₹%) and total credits (₹%) must be equal. The difference is ₹%.',
      trim(to_char(v_dr, 'FM99,99,99,99,990.00')), trim(to_char(v_cr, 'FM99,99,99,99,990.00')),
      trim(to_char(abs(v_dr - v_cr), 'FM99,99,99,99,990.00'));
  END IF;

  INSERT INTO journal_entries (id, voucher_no, entry_date, entry_type, narration, source_kind, source_id, source_ref,
                               reverses_id, reversal_reason, total, posted_by, posted_by_name)
  VALUES (v_id, COALESCE(p_voucher_no, 'JV-' || lpad(nextval('journal_voucher_seq')::TEXT, 5, '0')), v_date, v_type, v_narration,
          p_source_kind, p_source_id, p_source_ref, p_reverses, NULLIF(trim(COALESCE(p_reason, '')), ''), v_dr, auth.uid(),
          CASE WHEN auth.uid() IS NULL THEN 'System' ELSE current_staff_name() END);

  v_no := 0;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_d := round(COALESCE((v_line->>'debit')::NUMERIC, 0), 2);
    v_c := round(COALESCE((v_line->>'credit')::NUMERIC, 0), 2);
    IF v_d = 0 AND v_c = 0 THEN CONTINUE; END IF;
    v_no := v_no + 1;
    INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit, note, cash_txn_id)
    VALUES (v_id, v_no,
            CASE WHEN v_before AND (SELECT account_type FROM ledger_accounts WHERE id = (v_line->>'account_id')::UUID) IN ('income', 'expense')
                 THEN v_equity ELSE (v_line->>'account_id')::UUID END,
            v_d, v_c, NULLIF(trim(COALESCE(v_line->>'note', '')), ''),
            CASE WHEN COALESCE(p_source_kind, '') = 'cash_brought_forward' THEN NULL ELSE (v_line->>'cash_txn_id')::UUID END);
  END LOOP;
  RETURN v_id;
END;
$$;

-- A cash book line written by the ledger itself (journal vouchers, opening balances)
CREATE OR REPLACE FUNCTION gl_cash_line(p_account_id UUID, p_date DATE, p_in BOOLEAN, p_amount NUMERIC, p_source TEXT, p_source_id UUID, p_note TEXT)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID;
BEGIN
  INSERT INTO cash_transactions (account_id, txn_date, direction, amount, source, source_id, note, recorded_by, recorded_by_name)
  VALUES (p_account_id, p_date, (CASE WHEN p_in THEN 'in' ELSE 'out' END)::cash_direction, p_amount, p_source::cash_source, p_source_id,
          p_note, auth.uid(), current_staff_name())
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Cash book lines that are not yet in the ledger. Lines from before the books began are left
-- alone: their total is brought forward as one opening figure per account.
CREATE OR REPLACE FUNCTION gl_unposted_cash(p_source TEXT DEFAULT NULL, p_source_id UUID DEFAULT NULL, p_any_source_id BOOLEAN DEFAULT FALSE)
RETURNS SETOF cash_transactions LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT ct.* FROM cash_transactions ct
   WHERE (p_source IS NULL OR ct.source::TEXT = p_source)
     AND (p_any_source_id OR ct.source_id IS NOT DISTINCT FROM p_source_id)
     AND NOT (ct.txn_date < books_start() AND ct.created_at <= COALESCE((books_settings()->>'cutover_at')::TIMESTAMPTZ, now()))
     AND NOT EXISTS (SELECT 1 FROM journal_lines jl WHERE jl.cash_txn_id = ct.id)
   ORDER BY ct.created_at, ct.id;
$$;

-- One cash book line against one other account
CREATE OR REPLACE FUNCTION gl_post_cash_vs(p_ct cash_transactions, p_contra UUID, p_kind TEXT, p_source_id UUID, p_ref TEXT DEFAULT NULL, p_narration TEXT DEFAULT NULL)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cash UUID := gl_cash_ledger(p_ct.account_id);
BEGIN
  RETURN gl_post(p_ct.txn_date, 'system', COALESCE(p_narration, p_ct.note, initcap(replace(p_kind, '_', ' '))),
    CASE WHEN p_ct.direction = 'in'
         THEN jsonb_build_array(gl_line(v_cash, p_ct.amount, 0, p_ct.id), gl_line(p_contra, 0, p_ct.amount))
         ELSE jsonb_build_array(gl_line(p_contra, p_ct.amount, 0), gl_line(v_cash, 0, p_ct.amount, p_ct.id)) END,
    p_kind, p_source_id, p_ref);
END;
$$;

-- ───────────────────────────── Automatic posting, one function per kind of document ─────────────────────────────

-- Rent received: the money goes into the cash or bank account, rent income is earned
-- (and, when the hostel is GST registered, the GST inside the rent is owed to the government)
CREATE OR REPLACE FUNCTION gl_post_rent_payment(p_payment_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_pay payments%ROWTYPE;
  v_ct cash_transactions%ROWTYPE;
  v_gst NUMERIC;
BEGIN
  SELECT * INTO v_pay FROM payments WHERE id = p_payment_id;
  IF NOT FOUND THEN RETURN; END IF;
  FOR v_ct IN SELECT * FROM gl_unposted_cash('rent_payment', p_payment_id) LOOP
    v_gst := LEAST(COALESCE(v_pay.gst_amount, 0), v_ct.amount);
    IF v_ct.direction = 'in' THEN
      PERFORM gl_post(v_ct.txn_date, 'system', COALESCE(v_ct.note, 'Rent ' || v_pay.receipt_no),
        jsonb_build_array(
          gl_line(gl_cash_ledger(v_ct.account_id), v_ct.amount, 0, v_ct.id),
          gl_line(gl_account('rent_income'), 0, v_ct.amount - v_gst),
          gl_line(gl_account('gst_output'), 0, v_gst, NULL, 'GST in the rent')),
        'rent_payment', p_payment_id, v_pay.receipt_no);
    ELSE
      PERFORM gl_post_cash_vs(v_ct, gl_account('rent_income'), 'rent_payment', p_payment_id, v_pay.receipt_no);
    END IF;
  END LOOP;
END;
$$;

-- An advance is the resident's money held by the hostel: a liability until she leaves
CREATE OR REPLACE FUNCTION gl_post_advance(p_resident_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ct cash_transactions%ROWTYPE;
BEGIN
  FOR v_ct IN SELECT * FROM gl_unposted_cash('advance', p_resident_id) LOOP
    PERFORM gl_post_cash_vs(v_ct, gl_account('advances_held'), 'advance', p_resident_id);
  END LOOP;
END;
$$;

-- GST on a supplier's bill that can be claimed back moves out of the cost and into GST input credit.
-- Called whenever the GST details of a bill are entered or changed: it posts only the difference.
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
    SELECT CASE WHEN itc_eligible AND cancelled_at IS NULL THEN gst_amount ELSE 0 END, gl_category_ledger(category_id), expense_date, bill_no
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

-- An expense: the cost goes to its category, the money leaves the account it was paid from
CREATE OR REPLACE FUNCTION gl_post_expense(p_expense_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_exp expenses%ROWTYPE;
  v_ct cash_transactions%ROWTYPE;
BEGIN
  SELECT * INTO v_exp FROM expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN RETURN; END IF;
  FOR v_ct IN SELECT * FROM gl_unposted_cash('expense', p_expense_id) LOOP
    PERFORM gl_post_cash_vs(v_ct, gl_category_ledger(v_exp.category_id), 'expense', p_expense_id, v_exp.bill_no);
  END LOOP;
  PERFORM gl_post_bill_gst('expense', p_expense_id);
END;
$$;

-- Stock bought for the store is an asset until it is sold
CREATE OR REPLACE FUNCTION gl_post_purchase(p_purchase_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ct cash_transactions%ROWTYPE;
  v_ref TEXT;
BEGIN
  SELECT invoice_no INTO v_ref FROM stock_purchases WHERE id = p_purchase_id;
  IF NOT FOUND THEN RETURN; END IF;
  FOR v_ct IN SELECT * FROM gl_unposted_cash('stock_purchase', p_purchase_id) LOOP
    PERFORM gl_post_cash_vs(v_ct, gl_account('store_stock'), 'purchase', p_purchase_id, v_ref);
  END LOOP;
  PERFORM gl_post_bill_gst('purchase', p_purchase_id);
END;
$$;

-- A store sale: money in (or the resident owes it), sales income earned, and the stock that
-- left the shelf becomes cost of goods sold
CREATE OR REPLACE FUNCTION gl_post_sale(p_sale_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_sale sales%ROWTYPE;
  v_ct cash_transactions%ROWTYPE;
  v_gst NUMERIC;
  v_cost NUMERIC;
  v_first JSONB;
BEGIN
  SELECT * INTO v_sale FROM sales WHERE id = p_sale_id;
  IF NOT FOUND OR v_sale.total <= 0 THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM journal_entries WHERE source_kind = 'sale' AND source_id = p_sale_id) THEN RETURN; END IF;
  IF v_sale.payment_mode::TEXT = 'on_account' THEN
    v_first := gl_line(gl_account('store_dues'), v_sale.total, 0, NULL, 'On her store account');
  ELSE
    SELECT * INTO v_ct FROM gl_unposted_cash('store_sale', p_sale_id) LIMIT 1;
    IF NOT FOUND THEN RETURN; END IF;
    v_first := gl_line(gl_cash_ledger(v_ct.account_id), v_ct.amount, 0, v_ct.id);
  END IF;
  SELECT COALESCE(SUM(gst_amount), 0), COALESCE(SUM(qty * unit_cost), 0) INTO v_gst, v_cost FROM sale_items WHERE sale_id = p_sale_id;
  v_gst := LEAST(v_gst, v_sale.total);
  PERFORM gl_post(v_sale.sale_date, 'system',
    'Store sale (' || CASE v_sale.payment_mode::TEXT WHEN 'on_account' THEN 'on account' ELSE v_sale.payment_mode::TEXT END || ')',
    jsonb_build_array(
      v_first,
      gl_line(gl_account('store_sales'), 0, v_sale.total - v_gst),
      gl_line(gl_account('gst_output'), 0, v_gst, NULL, 'GST in the sale'),
      gl_line(gl_account('cogs'), v_cost, 0, NULL, 'Cost of the items sold'),
      gl_line(gl_account('store_stock'), 0, v_cost)),
    'sale', p_sale_id, 'S-' || left(p_sale_id::TEXT, 8));
END;
$$;

-- A resident paying off her store account
CREATE OR REPLACE FUNCTION gl_post_store_account(p_resident_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ct cash_transactions%ROWTYPE;
BEGIN
  FOR v_ct IN SELECT * FROM gl_unposted_cash('store_account', p_resident_id) LOOP
    PERFORM gl_post_cash_vs(v_ct, gl_account('store_dues'), 'store_account', p_resident_id);
  END LOOP;
END;
$$;

-- Checkout: the advance held is released, unpaid rent and deductions are taken from it,
-- and the balance is paid back or collected
CREATE OR REPLACE FUNCTION gl_post_checkout(p_vacated_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v vacated_residents%ROWTYPE;
  v_ct cash_transactions%ROWTYPE;
  v_in cash_transactions%ROWTYPE;
  v_lines JSONB := '[]'::JSONB;
  v_store NUMERIC;
  v_excess NUMERIC;
  v_gst NUMERIC;
  v_rent NUMERIC;
  v_other NUMERIC;
  v_diff NUMERIC;
BEGIN
  SELECT * INTO v FROM vacated_residents WHERE id = p_vacated_id;
  IF NOT FOUND THEN RETURN; END IF;

  IF NOT EXISTS (SELECT 1 FROM journal_entries WHERE source_kind = 'checkout' AND source_id = p_vacated_id) THEN
    SELECT COALESCE(SUM((d->>'amount')::NUMERIC), 0) INTO v_store
      FROM jsonb_array_elements(COALESCE(v.deductions_breakdown, '[]'::JSONB)) d WHERE d->>'id' LIKE 'store-due-%';
    SELECT COALESCE(SUM(GREATEST(0, COALESCE((r->>'amount_paid')::NUMERIC, 0) - COALESCE((r->>'rent_due')::NUMERIC, 0))), 0) INTO v_excess
      FROM jsonb_array_elements(COALESCE(v.rent_breakdown, '[]'::JSONB)) r;
    SELECT COALESCE(SUM(gst_amount), 0) INTO v_gst FROM payments
     WHERE resident_id = v.resident_id AND checkout_receipt_no = v.receipt_no AND voided_at IS NULL;
    v_rent := COALESCE(v.pending_dues, 0);
    v_gst := LEAST(v_gst, v_rent);
    v_store := LEAST(v_store, COALESCE(v.deductions, 0));
    v_other := COALESCE(v.deductions, 0) - v_store;

    v_lines := jsonb_build_array(
      gl_line(gl_account('advances_held'), COALESCE(v.deposit_amount, 0), 0, NULL, 'Advance released'),
      gl_line(gl_account('rent_income'), v_excess, 0, NULL, 'Rent paid ahead, given back'),
      gl_line(gl_account('rent_income'), 0, v_rent - v_gst, NULL, 'Unpaid rent settled'),
      gl_line(gl_account('gst_output'), 0, v_gst, NULL, 'GST in the rent'),
      gl_line(gl_account('store_dues'), 0, v_store, NULL, 'Store account settled'),
      gl_line(gl_account('other_income'), 0, v_other, NULL, 'Deductions kept'));
    FOR v_ct IN SELECT * FROM gl_unposted_cash('checkout', p_vacated_id) LOOP
      v_lines := v_lines || CASE WHEN v_ct.direction = 'in'
        THEN gl_line(gl_cash_ledger(v_ct.account_id), v_ct.amount, 0, v_ct.id, 'Collected at checkout')
        ELSE gl_line(gl_cash_ledger(v_ct.account_id), 0, v_ct.amount, v_ct.id, 'Paid back at checkout') END;
    END LOOP;
    SELECT COALESCE(SUM((l->>'debit')::NUMERIC - (l->>'credit')::NUMERIC), 0) INTO v_diff FROM jsonb_array_elements(v_lines) l;
    -- The settlement is rounded to whole rupees; anything else unexplained is parked for review
    IF v_diff <> 0 THEN
      v_lines := v_lines || gl_line(CASE WHEN abs(v_diff) <= 1 THEN gl_account('rounding') ELSE gl_account('suspense') END,
                                    GREATEST(-v_diff, 0), GREATEST(v_diff, 0), NULL,
                                    CASE WHEN abs(v_diff) <= 1 THEN 'Rounding' ELSE 'Settlement difference to check' END);
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) l WHERE (l->>'debit')::NUMERIC <> 0 OR (l->>'credit')::NUMERIC <> 0) THEN
      PERFORM gl_post(v.vacate_date, 'system', v.resident_name || ' - Checkout settlement ' || COALESCE(v.receipt_no, ''),
        v_lines, 'checkout', p_vacated_id, v.receipt_no);
    END IF;
  END IF;

  -- Store dues kept at checkout: the money is moved to the Store Counter
  FOR v_ct IN SELECT * FROM gl_unposted_cash('transfer', p_vacated_id) c WHERE c.direction = 'out' LOOP
    SELECT * INTO v_in FROM gl_unposted_cash('store_account', p_vacated_id) c WHERE c.direction = 'in' AND c.amount = v_ct.amount LIMIT 1;
    IF FOUND THEN
      PERFORM gl_post(v_ct.txn_date, 'system', COALESCE(v_ct.note, 'Store dues moved to the Store Counter'),
        jsonb_build_array(gl_line(gl_cash_ledger(v_in.account_id), v_in.amount, 0, v_in.id),
                          gl_line(gl_cash_ledger(v_ct.account_id), 0, v_ct.amount, v_ct.id)),
        'transfer', p_vacated_id, v.receipt_no);
    END IF;
  END LOOP;
END;
$$;

-- Owners' capital and loans
CREATE OR REPLACE FUNCTION gl_capital_contra(p_entry_id UUID)
RETURNS UUID LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT gl_party_ledger(party_id, CASE kind WHEN 'contribution' THEN 'capital' WHEN 'withdrawal' THEN 'drawings' ELSE 'loan' END)
    FROM capital_entries WHERE id = p_entry_id;
$$;

CREATE OR REPLACE FUNCTION gl_post_capital(p_entry_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ct cash_transactions%ROWTYPE;
  v_ref TEXT;
BEGIN
  SELECT entry_no INTO v_ref FROM capital_entries WHERE id = p_entry_id;
  IF NOT FOUND THEN RETURN; END IF;
  FOR v_ct IN SELECT * FROM gl_unposted_cash(NULL, p_entry_id) c WHERE c.source::TEXT IN ('capital', 'loan') LOOP
    PERFORM gl_post_cash_vs(v_ct, gl_capital_contra(p_entry_id), 'capital', p_entry_id, v_ref);
  END LOOP;
END;
$$;

-- Transfers between accounts, plain top-ups and cash count differences (cash book lines with no document)
CREATE OR REPLACE FUNCTION gl_post_cash_misc()
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ct cash_transactions%ROWTYPE;
  v_in cash_transactions%ROWTYPE;
BEGIN
  FOR v_ct IN SELECT * FROM gl_unposted_cash('transfer', NULL) c WHERE c.direction = 'out' LOOP
    SELECT * INTO v_in FROM gl_unposted_cash('transfer', NULL) c
     WHERE c.direction = 'in' AND c.amount = v_ct.amount AND c.txn_date = v_ct.txn_date AND c.created_at = v_ct.created_at LIMIT 1;
    IF FOUND THEN
      PERFORM gl_post(v_ct.txn_date, 'system', COALESCE(v_ct.note, 'Transfer between accounts'),
        jsonb_build_array(gl_line(gl_cash_ledger(v_in.account_id), v_in.amount, 0, v_in.id),
                          gl_line(gl_cash_ledger(v_ct.account_id), 0, v_ct.amount, v_ct.id)),
        'transfer', NULL);
    END IF;
  END LOOP;
  -- Money added with no source named: treated as part of what the hostel started with
  FOR v_ct IN SELECT * FROM gl_unposted_cash('top_up', NULL) LOOP
    PERFORM gl_post_cash_vs(v_ct, gl_account('opening_equity'), 'top_up', NULL);
  END LOOP;
  FOR v_ct IN SELECT * FROM gl_unposted_cash('adjustment', NULL) LOOP
    PERFORM gl_post_cash_vs(v_ct, CASE WHEN v_ct.direction = 'in' THEN gl_account('cash_surplus') ELSE gl_account('cash_shortage') END,
      'cash_count', NULL);
  END LOOP;
END;
$$;

-- Stock counted short, damaged or expired is written off at cost; stock found is added back
CREATE OR REPLACE FUNCTION gl_post_stock_adjustments()
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r RECORD;
  v_value NUMERIC;
BEGIN
  FOR r IN
    SELECT sm.id, sm.date, sm.type::TEXT AS type, sm.qty, p.name, p.cost_price
      FROM stock_movements sm JOIN products p ON p.id = sm.product_id
     WHERE sm.type::TEXT IN ('adjustment', 'damage', 'expiry')
       AND sm.date >= books_start()
       AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_kind = 'stock_adjustment' AND je.source_id = sm.id)
     ORDER BY sm.created_at
  LOOP
    v_value := round(abs(r.qty) * COALESCE(r.cost_price, 0), 2);
    IF v_value = 0 THEN CONTINUE; END IF;
    PERFORM gl_post(r.date, 'system',
      CASE r.type WHEN 'damage' THEN 'Damaged stock written off: ' WHEN 'expiry' THEN 'Expired stock written off: '
                  ELSE 'Stock count difference: ' END || r.name || ' × ' || abs(r.qty),
      CASE WHEN r.qty < 0
           THEN jsonb_build_array(gl_line(gl_account('stock_loss'), v_value, 0), gl_line(gl_account('store_stock'), 0, v_value))
           ELSE jsonb_build_array(gl_line(gl_account('store_stock'), v_value, 0), gl_line(gl_account('stock_loss'), 0, v_value)) END,
      'stock_adjustment', r.id);
  END LOOP;
END;
$$;

-- The account on the other side of a document's money, for the rare cancellation of something
-- recorded before the books began
CREATE OR REPLACE FUNCTION gl_contra_for_document(p_id UUID)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID;
BEGIN
  IF EXISTS (SELECT 1 FROM payments WHERE id = p_id) THEN RETURN gl_account('rent_income'); END IF;
  SELECT gl_category_ledger(category_id) INTO v_id FROM expenses WHERE id = p_id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  IF EXISTS (SELECT 1 FROM sales WHERE id = p_id) THEN RETURN gl_account('store_sales'); END IF;
  IF EXISTS (SELECT 1 FROM capital_entries WHERE id = p_id) THEN RETURN gl_capital_contra(p_id); END IF;
  RETURN gl_account('suspense');
END;
$$;

-- A cancelled receipt, expense, sale or capital entry: every voucher it produced is reversed
CREATE OR REPLACE FUNCTION gl_reverse_source(p_source_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_e journal_entries%ROWTYPE;
  v_l RECORD;
  v_ct cash_transactions%ROWTYPE;
  v_lines JSONB;
  v_used UUID[] := '{}';
  v_cash UUID;
  v_date DATE;
  v_new UUID;
BEGIN
  FOR v_e IN
    SELECT * FROM journal_entries
     WHERE source_id = p_source_id AND reverses_id IS NULL AND reversed_by_id IS NULL
     ORDER BY created_at, voucher_no
  LOOP
    v_lines := '[]'::JSONB;
    v_date := hostel_today();
    FOR v_l IN
      SELECT jl.*, la.cash_account_id FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.account_id
       WHERE jl.entry_id = v_e.id ORDER BY jl.line_no
    LOOP
      v_cash := NULL;
      IF v_l.cash_account_id IS NOT NULL THEN
        -- The money going back: the reversal line the cash book already holds
        SELECT c.* INTO v_ct FROM gl_unposted_cash('reversal', p_source_id) c
         WHERE c.account_id = v_l.cash_account_id AND c.amount = GREATEST(v_l.debit, v_l.credit)
           AND (c.direction = 'out') = (v_l.debit > 0) AND NOT (c.id = ANY (v_used))
         LIMIT 1;
        IF NOT FOUND THEN RAISE EXCEPTION 'No cash book line found for the reversal of %', v_e.voucher_no; END IF;
        v_cash := v_ct.id;
        v_used := v_used || v_ct.id;
        v_date := v_ct.txn_date;
      END IF;
      v_lines := v_lines || gl_line(v_l.account_id, v_l.credit, v_l.debit, v_cash, v_l.note);
    END LOOP;
    v_new := gl_post(v_date, CASE WHEN v_e.entry_type = 'opening' THEN 'system' ELSE v_e.entry_type END,
                     'Reversal of ' || v_e.voucher_no || ': ' || v_e.narration, v_lines,
                     v_e.source_kind, p_source_id, v_e.source_ref, v_e.id);
    UPDATE journal_entries SET reversed_by_id = v_new WHERE id = v_e.id;
  END LOOP;

  -- Money going back for something that was never in the ledger (it was recorded before the books began)
  FOR v_ct IN SELECT * FROM gl_unposted_cash('reversal', p_source_id) LOOP
    PERFORM gl_post_cash_vs(v_ct, gl_contra_for_document(p_source_id), 'reversal', p_source_id);
  END LOOP;
END;
$$;

-- Called by every money function right after it has done its work. A closed period stops the
-- operation with a clear message; any other trouble in the ledger is logged for the accounts
-- department and never blocks the day's work.
CREATE OR REPLACE FUNCTION gl_auto(p_kind TEXT, p_id UUID DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_message TEXT;
  v_hint TEXT;
BEGIN
  IF NOT COALESCE((books_settings()->>'auto_post')::BOOLEAN, TRUE) THEN RETURN; END IF;
  BEGIN
    CASE p_kind
      WHEN 'rent_payment' THEN PERFORM gl_post_rent_payment(p_id);
      WHEN 'advance' THEN PERFORM gl_post_advance(p_id);
      WHEN 'expense' THEN PERFORM gl_post_expense(p_id);
      WHEN 'purchase' THEN PERFORM gl_post_purchase(p_id);
      WHEN 'sale' THEN PERFORM gl_post_sale(p_id);
      WHEN 'store_account' THEN PERFORM gl_post_store_account(p_id);
      WHEN 'checkout' THEN PERFORM gl_post_checkout(p_id);
      WHEN 'capital' THEN PERFORM gl_post_capital(p_id);
      WHEN 'cash' THEN PERFORM gl_post_cash_misc();
      WHEN 'stock' THEN PERFORM gl_post_stock_adjustments();
      WHEN 'reversal' THEN PERFORM gl_reverse_source(p_id);
      WHEN 'bill_gst_expense' THEN PERFORM gl_post_bill_gst('expense', p_id);
      WHEN 'bill_gst_purchase' THEN PERFORM gl_post_bill_gst('purchase', p_id);
      ELSE RAISE EXCEPTION 'Unknown kind of ledger posting: %', p_kind;
    END CASE;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_message = MESSAGE_TEXT, v_hint = PG_EXCEPTION_HINT;
    IF v_hint = 'books_closed' THEN RAISE EXCEPTION '%', v_message USING HINT = 'books_closed'; END IF;
    INSERT INTO gl_posting_errors (kind, source_id, error) VALUES (p_kind, p_id, v_message);
  END;
END;
$$;

-- ───────────────────────────── Every money function now posts to the ledger ─────────────────────────────
-- The functions below are exactly as they were, with one added line each: the call to gl_auto()
-- that posts the matching voucher in the same transaction.

CREATE OR REPLACE FUNCTION public.admit_resident(p_application_id uuid, p_bed_id uuid, p_check_in_date date, p_monthly_rent numeric, p_deposit numeric, p_advance_received boolean DEFAULT true, p_advance_account_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    PERFORM gl_auto('advance', v_id);
  END IF;

  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('admit_resident', 'residents', v_id,
    jsonb_build_object('application_id', p_application_id, 'bed_id', p_bed_id, 'rent', p_monthly_rent, 'deposit', v_deposit), auth.uid());

  RETURN v_id;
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
    PERFORM gl_auto('advance', p_resident_id);
  END IF;
END;
$function$;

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
  PERFORM gl_auto('rent_payment', v_row.id);
  RETURN v_row;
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
  PERFORM gl_auto('reversal', p_payment_id);
  INSERT INTO audit_log (action, table_name, record_id, old_values, new_values, performed_by)
  VALUES ('delete_rent_payment', 'payments', p_payment_id, to_jsonb(v_pay),
    jsonb_build_object('receipt_no', v_pay.receipt_no, 'amount', v_pay.amount, 'reason', v_reason), auth.uid());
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
  PERFORM gl_auto('cash');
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
  IF v_diff <> 0 THEN PERFORM gl_auto('cash'); END IF;
  RETURN v_diff;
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
  PERFORM gl_auto('expense', v_id);
  RETURN v_id;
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
  PERFORM gl_auto('reversal', p_expense_id);
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('cancel_expense', 'expenses', p_expense_id, jsonb_build_object('amount', v_exp.amount, 'reason', v_reason), auth.uid());
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_bill_gst(p_bill_type text, p_bill_id uuid, p_gst_amount numeric, p_gst_rate numeric, p_is_igst boolean, p_itc_eligible boolean, p_supplier_gstin text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  PERFORM gl_auto('bill_gst_' || p_bill_type, p_bill_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_purchase(p_vendor_id uuid, p_invoice_no text, p_paid_from text, p_items jsonb, p_purchase_date date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  PERFORM gl_auto('purchase', v_purchase);
  RETURN v_purchase;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_sale(p_items jsonb, p_payment_mode sale_payment_mode, p_resident_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  PERFORM gl_auto('sale', v_sale);
  RETURN v_sale;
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
  PERFORM gl_auto('reversal', p_sale_id);
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('void_sale', 'sales', p_sale_id, jsonb_build_object('total', v_sale.total, 'reason', v_reason), auth.uid());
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
  PERFORM gl_auto('store_account', p_resident_id);
  RETURN store_account_due(p_resident_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.vacate_resident(p_resident_id uuid, p_vacate_date date, p_reason text, p_notes text, p_pending_dues numeric, p_deductions numeric, p_settlement_amount numeric, p_settlement_type text, p_account_id uuid, p_payment_mode text, p_rent_breakdown jsonb, p_deductions_breakdown jsonb, p_amount_in_words text)
 RETURNS checkout_receipts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

  PERFORM gl_auto('checkout', v_vacated);
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('vacate_resident', 'residents', p_resident_id,
    jsonb_build_object('receipt_no', v_receipt_no, 'settlement_type', p_settlement_type, 'amount', p_settlement_amount), auth.uid());

  RETURN v_receipt;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_capital_entry(p_party_id uuid, p_kind text, p_entry_date date, p_amount numeric, p_account_id uuid, p_reference text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS capital_entries
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

  PERFORM gl_auto('capital', v_row.id);
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('record_capital_entry', 'capital_entries', v_row.id, to_jsonb(v_row), auth.uid());
  RETURN v_row;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_capital_entry(p_entry_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  PERFORM gl_auto('reversal', v_row.id);
  INSERT INTO audit_log (action, table_name, record_id, old_values, new_values, performed_by)
  VALUES ('cancel_capital_entry', 'capital_entries', p_entry_id, to_jsonb(v_row), jsonb_build_object('reason', v_reason), auth.uid());
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_stock_count(p_product_id uuid, p_counted_qty integer, p_reason text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  IF v_diff <> 0 THEN PERFORM gl_auto('stock'); END IF;
  RETURN v_diff;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_stock_writeoff(p_product_id uuid, p_qty integer, p_type text, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  PERFORM gl_auto('stock');
END;
$function$;

-- ───────────────────────────── Catching up ─────────────────────────────

-- Posts everything the ledger does not hold yet. Used once when the books are set up, and from
-- the Books screen if a posting ever failed. Safe to run again and again: what is posted is skipped.
CREATE OR REPLACE FUNCTION gl_sync_all(p_use_suspense BOOLEAN DEFAULT TRUE)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ct cash_transactions%ROWTYPE;
  r RECORD;
  v_count INTEGER := 0;
  v_message TEXT;
BEGIN
  UPDATE gl_posting_errors SET resolved_at = now() WHERE resolved_at IS NULL;

  FOR v_ct IN SELECT * FROM gl_unposted_cash(NULL, NULL, TRUE) LOOP
    -- It may have gone in together with an earlier line of the same document
    IF EXISTS (SELECT 1 FROM journal_lines WHERE cash_txn_id = v_ct.id) THEN CONTINUE; END IF;
    BEGIN
      CASE v_ct.source::TEXT
        WHEN 'rent_payment' THEN PERFORM gl_post_rent_payment(v_ct.source_id);
        WHEN 'advance' THEN PERFORM gl_post_advance(v_ct.source_id);
        WHEN 'expense' THEN PERFORM gl_post_expense(v_ct.source_id);
        WHEN 'stock_purchase' THEN PERFORM gl_post_purchase(v_ct.source_id);
        WHEN 'store_sale' THEN PERFORM gl_post_sale(v_ct.source_id);
        WHEN 'checkout' THEN PERFORM gl_post_checkout(v_ct.source_id);
        WHEN 'store_account' THEN
          IF EXISTS (SELECT 1 FROM vacated_residents WHERE id = v_ct.source_id) THEN PERFORM gl_post_checkout(v_ct.source_id);
          ELSE PERFORM gl_post_store_account(v_ct.source_id);
          END IF;
        WHEN 'capital' THEN PERFORM gl_post_capital(v_ct.source_id);
        WHEN 'loan' THEN PERFORM gl_post_capital(v_ct.source_id);
        WHEN 'transfer' THEN
          IF v_ct.source_id IS NOT NULL THEN PERFORM gl_post_checkout(v_ct.source_id);
          ELSE PERFORM gl_post_cash_misc();
          END IF;
        WHEN 'top_up' THEN PERFORM gl_post_cash_misc();
        WHEN 'adjustment' THEN PERFORM gl_post_cash_misc();
        WHEN 'reversal' THEN PERFORM gl_reverse_source(v_ct.source_id);
        ELSE NULL;
      END CASE;
      -- Whatever could not be matched to a document is parked in Suspense, so the ledger and the
      -- cash book still agree and the entry is there to be classified
      IF p_use_suspense AND NOT EXISTS (SELECT 1 FROM journal_lines WHERE cash_txn_id = v_ct.id) THEN
        PERFORM gl_post_cash_vs(v_ct, gl_account('suspense'), 'unclassified', v_ct.source_id, NULL,
          COALESCE(v_ct.note, 'Cash book entry') || ' (to be classified)');
      END IF;
      IF EXISTS (SELECT 1 FROM journal_lines WHERE cash_txn_id = v_ct.id) THEN v_count := v_count + 1; END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_message = MESSAGE_TEXT;
      INSERT INTO gl_posting_errors (kind, source_id, error) VALUES ('sync:' || v_ct.source::TEXT, v_ct.source_id, v_message);
    END;
  END LOOP;

  -- Documents that move no money
  FOR r IN
    SELECT 'sale' AS kind, s.id FROM sales s
     WHERE s.payment_mode::TEXT = 'on_account' AND s.total > 0 AND s.voided_at IS NULL AND s.sale_date >= books_start()
       AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_kind = 'sale' AND je.source_id = s.id)
    UNION ALL
    SELECT 'void', s.id FROM sales s
     WHERE s.payment_mode::TEXT = 'on_account' AND s.voided_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_id = s.id AND je.reverses_id IS NULL AND je.reversed_by_id IS NULL)
    UNION ALL
    SELECT 'checkout', v.id FROM vacated_residents v
     WHERE v.vacate_date >= books_start()
       AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_kind = 'checkout' AND je.source_id = v.id)
    UNION ALL
    SELECT 'bill_gst_expense', e.id FROM expenses e WHERE e.gst_amount > 0 AND e.expense_date >= books_start()
    UNION ALL
    SELECT 'bill_gst_purchase', p.id FROM stock_purchases p WHERE p.gst_amount > 0 AND p.purchase_date >= books_start()
    UNION ALL
    SELECT 'stock', NULL::UUID
  LOOP
    BEGIN
      CASE r.kind
        WHEN 'sale' THEN PERFORM gl_post_sale(r.id);
        WHEN 'void' THEN PERFORM gl_reverse_source(r.id);
        WHEN 'checkout' THEN PERFORM gl_post_checkout(r.id);
        WHEN 'bill_gst_expense' THEN PERFORM gl_post_bill_gst('expense', r.id);
        WHEN 'bill_gst_purchase' THEN PERFORM gl_post_bill_gst('purchase', r.id);
        ELSE PERFORM gl_post_stock_adjustments();
      END CASE;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_message = MESSAGE_TEXT;
      INSERT INTO gl_posting_errors (kind, source_id, error) VALUES ('sync:' || r.kind, r.id, v_message);
    END;
  END LOOP;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION gl_post_missing()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can post to the ledger'; END IF;
  RETURN gl_sync_all(TRUE);
END;
$$;

-- ───────────────────────────── Chart of accounts: add and edit ─────────────────────────────

CREATE OR REPLACE FUNCTION save_ledger_account(
  p_id UUID, p_code TEXT, p_name TEXT, p_account_type TEXT, p_subgroup TEXT, p_note TEXT DEFAULT NULL, p_is_active BOOLEAN DEFAULT TRUE
) RETURNS ledger_accounts LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_row ledger_accounts;
  v_old ledger_accounts;
  v_code TEXT := trim(COALESCE(p_code, ''));
  v_name TEXT := regexp_replace(trim(COALESCE(p_name, '')), '\s+', ' ', 'g');
  v_sub TEXT := regexp_replace(trim(COALESCE(p_subgroup, '')), '\s+', ' ', 'g');
  v_note TEXT := NULLIF(trim(COALESCE(p_note, '')), '');
  v_active BOOLEAN := COALESCE(p_is_active, TRUE);
  v_digit TEXT;
  v_other TEXT;
  v_balance NUMERIC;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can change the chart of accounts'; END IF;
  IF length(v_name) < 2 THEN RAISE EXCEPTION 'Enter the account name'; END IF;
  IF length(v_name) > 80 THEN RAISE EXCEPTION 'The account name is too long'; END IF;
  IF COALESCE(p_account_type, '') NOT IN ('asset', 'liability', 'equity', 'income', 'expense') THEN RAISE EXCEPTION 'Choose the account type'; END IF;
  IF length(v_sub) < 2 THEN RAISE EXCEPTION 'Choose or enter the group this account belongs to'; END IF;
  IF v_code !~ '^[0-9]{4,6}$' THEN RAISE EXCEPTION 'The account code is 4 to 6 digits'; END IF;
  v_digit := CASE p_account_type WHEN 'asset' THEN '1' WHEN 'liability' THEN '2' WHEN 'equity' THEN '3' WHEN 'income' THEN '4' ELSE '5' END;
  IF left(v_code, 1) <> v_digit THEN
    RAISE EXCEPTION 'Codes for % accounts start with %', CASE p_account_type WHEN 'equity' THEN 'equity' ELSE p_account_type END, v_digit;
  END IF;

  IF p_id IS NULL THEN
    SELECT name INTO v_other FROM ledger_accounts WHERE code = v_code;
    IF v_other IS NOT NULL THEN RAISE EXCEPTION 'Account code % is already used by %', v_code, v_other; END IF;
    IF EXISTS (SELECT 1 FROM ledger_accounts WHERE lower(name) = lower(v_name)) THEN RAISE EXCEPTION 'An account named % already exists', v_name; END IF;
    INSERT INTO ledger_accounts (code, name, account_type, subgroup, note, is_active, created_by_name)
    VALUES (v_code, v_name, p_account_type, v_sub, v_note, TRUE, current_staff_name())
    RETURNING * INTO v_row;
  ELSE
    SELECT * INTO v_old FROM ledger_accounts WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'This account could not be found'; END IF;
    IF v_old.system_key IS NOT NULL OR v_old.cash_account_id IS NOT NULL OR v_old.expense_category_id IS NOT NULL OR v_old.capital_party_id IS NOT NULL THEN
      -- Accounts the automatic entries rely on keep their code, name and type
      IF v_code <> v_old.code OR v_name <> v_old.name OR p_account_type <> v_old.account_type OR NOT v_active
         OR (v_old.cash_account_id IS NOT NULL AND v_sub <> v_old.subgroup) THEN
        RAISE EXCEPTION 'This account is used by the app''s automatic entries. Only its % can be changed.',
          CASE WHEN v_old.cash_account_id IS NULL THEN 'group and note' ELSE 'note' END;
      END IF;
    ELSE
      IF (v_code <> v_old.code OR p_account_type <> v_old.account_type)
         AND EXISTS (SELECT 1 FROM journal_lines WHERE account_id = p_id) THEN
        RAISE EXCEPTION 'This account already has entries, so its code and type cannot be changed';
      END IF;
      SELECT name INTO v_other FROM ledger_accounts WHERE code = v_code AND id <> p_id;
      IF v_other IS NOT NULL THEN RAISE EXCEPTION 'Account code % is already used by %', v_code, v_other; END IF;
      IF EXISTS (SELECT 1 FROM ledger_accounts WHERE lower(name) = lower(v_name) AND id <> p_id) THEN RAISE EXCEPTION 'An account named % already exists', v_name; END IF;
      IF v_old.is_active AND NOT v_active THEN
        SELECT COALESCE(SUM(debit - credit), 0) INTO v_balance FROM journal_lines WHERE account_id = p_id;
        IF v_balance <> 0 THEN
          RAISE EXCEPTION '% still has a balance of ₹%. Move it with a journal voucher before closing the account.',
            v_old.name, trim(to_char(abs(v_balance), 'FM99,99,99,99,990.00'));
        END IF;
      END IF;
    END IF;
    UPDATE ledger_accounts SET code = v_code, name = v_name, account_type = p_account_type, subgroup = v_sub, note = v_note, is_active = v_active
     WHERE id = p_id RETURNING * INTO v_row;
  END IF;
  INSERT INTO audit_log (action, table_name, record_id, old_values, new_values, performed_by)
  VALUES ('save_ledger_account', 'ledger_accounts', v_row.id, CASE WHEN p_id IS NULL THEN NULL ELSE to_jsonb(v_old) END, to_jsonb(v_row), auth.uid());
  RETURN v_row;
END;
$$;

-- ───────────────────────────── Journal vouchers ─────────────────────────────

-- A manual double-entry voucher. Total debits must equal total credits or nothing is saved.
-- p_lines: [{"account_id": "...", "debit": 100, "credit": 0, "note": "..."}, ...]
CREATE OR REPLACE FUNCTION post_journal_voucher(p_entry_date DATE, p_entry_type TEXT, p_narration TEXT, p_lines JSONB)
RETURNS journal_entries LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID := gen_random_uuid();
  v_no TEXT;
  v_narration TEXT := NULLIF(regexp_replace(trim(COALESCE(p_narration, '')), '\s+', ' ', 'g'), '');
  v_line JSONB;
  v_ord INTEGER;
  v_acc ledger_accounts%ROWTYPE;
  v_d NUMERIC;
  v_c NUMERIC;
  v_dr NUMERIC := 0;
  v_cr NUMERIC := 0;
  v_n INTEGER := 0;
  v_cash UUID[];
  v_pass INTEGER;
  v_out JSONB := '[]'::JSONB;
  v_row journal_entries;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can post journal vouchers'; END IF;
  IF COALESCE(p_entry_type, '') NOT IN ('journal', 'depreciation', 'accrual', 'reclassification') THEN RAISE EXCEPTION 'Choose the type of voucher'; END IF;
  IF p_entry_date IS NULL THEN RAISE EXCEPTION 'Enter the voucher date'; END IF;
  IF p_entry_date > hostel_today() THEN RAISE EXCEPTION 'The voucher date cannot be in the future'; END IF;
  PERFORM gl_assert_open(p_entry_date, p_entry_type);
  IF v_narration IS NULL OR length(v_narration) < 3 THEN RAISE EXCEPTION 'Write a narration saying what this voucher is for'; END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) < 2 THEN RAISE EXCEPTION 'A voucher needs at least two lines'; END IF;
  IF jsonb_array_length(p_lines) > 100 THEN RAISE EXCEPTION 'A voucher can have at most 100 lines'; END IF;

  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_d := round(COALESCE(NULLIF(v_line->>'debit', '')::NUMERIC, 0), 2);
    v_c := round(COALESCE(NULLIF(v_line->>'credit', '')::NUMERIC, 0), 2);
    IF v_d < 0 OR v_c < 0 THEN RAISE EXCEPTION 'Amounts cannot be negative'; END IF;
    IF v_d > 0 AND v_c > 0 THEN RAISE EXCEPTION 'A line is either a debit or a credit, not both'; END IF;
    IF v_d = 0 AND v_c = 0 THEN RAISE EXCEPTION 'Every line needs a debit or a credit amount'; END IF;
    IF GREATEST(v_d, v_c) > 1000000000 THEN RAISE EXCEPTION 'That amount is too large'; END IF;
    SELECT * INTO v_acc FROM ledger_accounts WHERE id = NULLIF(v_line->>'account_id', '')::UUID;
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose an account for every line'; END IF;
    IF NOT v_acc.is_active THEN RAISE EXCEPTION '% is a closed account. Choose an active account.', v_acc.name; END IF;
    v_n := v_n + 1;
    v_dr := v_dr + v_d;
    v_cr := v_cr + v_c;
  END LOOP;
  IF v_dr <> v_cr THEN
    RAISE EXCEPTION 'Total debits (₹%) and total credits (₹%) must be equal. The difference is ₹%.',
      trim(to_char(v_dr, 'FM99,99,99,99,990.00')), trim(to_char(v_cr, 'FM99,99,99,99,990.00')),
      trim(to_char(abs(v_dr - v_cr), 'FM99,99,99,99,990.00'));
  END IF;

  v_no := 'JV-' || lpad(nextval('journal_voucher_seq')::TEXT, 5, '0');
  v_cash := array_fill(NULL::UUID, ARRAY[v_n]);
  -- Lines on a cash or bank account also go into the cash book: money in first, then money out,
  -- and money cannot leave an account that does not hold it
  FOR v_pass IN 1..2 LOOP
    FOR v_line, v_ord IN SELECT value, ordinality FROM jsonb_array_elements(p_lines) WITH ORDINALITY LOOP
      v_d := round(COALESCE(NULLIF(v_line->>'debit', '')::NUMERIC, 0), 2);
      v_c := round(COALESCE(NULLIF(v_line->>'credit', '')::NUMERIC, 0), 2);
      SELECT * INTO v_acc FROM ledger_accounts WHERE id = (v_line->>'account_id')::UUID;
      IF v_acc.cash_account_id IS NULL THEN CONTINUE; END IF;
      IF v_pass = 1 AND v_d > 0 THEN
        v_cash[v_ord] := gl_cash_line(v_acc.cash_account_id, p_entry_date, TRUE, v_d, 'journal', v_id, v_no || ' - ' || v_narration);
      ELSIF v_pass = 2 AND v_c > 0 THEN
        PERFORM require_funds(v_acc.cash_account_id, v_c);
        v_cash[v_ord] := gl_cash_line(v_acc.cash_account_id, p_entry_date, FALSE, v_c, 'journal', v_id, v_no || ' - ' || v_narration);
      END IF;
    END LOOP;
  END LOOP;
  FOR v_line, v_ord IN SELECT value, ordinality FROM jsonb_array_elements(p_lines) WITH ORDINALITY LOOP
    v_out := v_out || gl_line((v_line->>'account_id')::UUID, NULLIF(v_line->>'debit', '')::NUMERIC, NULLIF(v_line->>'credit', '')::NUMERIC,
                              v_cash[v_ord], v_line->>'note');
  END LOOP;

  PERFORM gl_post(p_entry_date, p_entry_type, v_narration, v_out, NULL, NULL, NULL, NULL, v_id, v_no);
  SELECT * INTO v_row FROM journal_entries WHERE id = v_id;
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('post_journal_voucher', 'journal_entries', v_id,
    jsonb_build_object('voucher_no', v_no, 'date', p_entry_date, 'type', p_entry_type, 'total', v_dr), auth.uid());
  RETURN v_row;
END;
$$;

-- A posted voucher is never edited: a mistake is undone by a second voucher with the sides swapped
CREATE OR REPLACE FUNCTION reverse_journal_voucher(p_entry_id UUID, p_reason TEXT, p_date DATE DEFAULT NULL)
RETURNS journal_entries LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_e journal_entries%ROWTYPE;
  v_l RECORD;
  v_id UUID := gen_random_uuid();
  v_no TEXT;
  v_reason TEXT := NULLIF(regexp_replace(trim(COALESCE(p_reason, '')), '\s+', ' ', 'g'), '');
  v_date DATE := COALESCE(p_date, hostel_today());
  v_cash UUID;
  v_lines JSONB := '[]'::JSONB;
  v_pass INTEGER;
  v_map JSONB := '{}'::JSONB;
  v_row journal_entries;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can reverse a voucher'; END IF;
  SELECT * INTO v_e FROM journal_entries WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This voucher could not be found'; END IF;
  IF v_e.reverses_id IS NOT NULL THEN RAISE EXCEPTION '% is itself a reversal and cannot be reversed', v_e.voucher_no; END IF;
  IF v_e.reversed_by_id IS NOT NULL THEN RAISE EXCEPTION '% has already been reversed', v_e.voucher_no; END IF;
  IF v_e.source_kind IS NOT NULL OR v_e.entry_type NOT IN ('journal', 'depreciation', 'accrual', 'reclassification') THEN
    RAISE EXCEPTION '% was posted automatically. Cancel the receipt, expense or entry it came from instead.', v_e.voucher_no;
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 THEN RAISE EXCEPTION 'Say why this voucher is being reversed'; END IF;
  IF v_date > hostel_today() THEN RAISE EXCEPTION 'The reversal date cannot be in the future'; END IF;
  IF v_date < v_e.entry_date THEN RAISE EXCEPTION 'The reversal cannot be dated before the voucher itself (%)', to_char(v_e.entry_date, 'DD Mon YYYY'); END IF;
  PERFORM gl_assert_open(v_date, v_e.entry_type);

  v_no := 'JV-' || lpad(nextval('journal_voucher_seq')::TEXT, 5, '0');
  -- Cash book lines for the money going back: money in first, then money out
  FOR v_pass IN 1..2 LOOP
    FOR v_l IN
      SELECT jl.*, la.cash_account_id FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.account_id
       WHERE jl.entry_id = p_entry_id AND la.cash_account_id IS NOT NULL ORDER BY jl.line_no
    LOOP
      IF v_pass = 1 AND v_l.credit > 0 THEN
        v_cash := gl_cash_line(v_l.cash_account_id, v_date, TRUE, v_l.credit, 'reversal', v_id, v_no || ' - Reversal of ' || v_e.voucher_no || ': ' || v_reason);
        v_map := v_map || jsonb_build_object(v_l.id::TEXT, v_cash);
      ELSIF v_pass = 2 AND v_l.debit > 0 THEN
        PERFORM require_funds(v_l.cash_account_id, v_l.debit);
        v_cash := gl_cash_line(v_l.cash_account_id, v_date, FALSE, v_l.debit, 'reversal', v_id, v_no || ' - Reversal of ' || v_e.voucher_no || ': ' || v_reason);
        v_map := v_map || jsonb_build_object(v_l.id::TEXT, v_cash);
      END IF;
    END LOOP;
  END LOOP;
  FOR v_l IN SELECT * FROM journal_lines WHERE entry_id = p_entry_id ORDER BY line_no LOOP
    v_lines := v_lines || gl_line(v_l.account_id, v_l.credit, v_l.debit, (v_map->>(v_l.id::TEXT))::UUID, v_l.note);
  END LOOP;

  PERFORM gl_post(v_date, v_e.entry_type, 'Reversal of ' || v_e.voucher_no || ': ' || v_reason, v_lines,
                  NULL, NULL, NULL, p_entry_id, v_id, v_no, v_reason);
  UPDATE journal_entries SET reversed_by_id = v_id WHERE id = p_entry_id;
  SELECT * INTO v_row FROM journal_entries WHERE id = v_id;
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('reverse_journal_voucher', 'journal_entries', p_entry_id,
    jsonb_build_object('voucher_no', v_e.voucher_no, 'reversed_by', v_no, 'reason', v_reason), auth.uid());
  RETURN v_row;
END;
$$;

-- ───────────────────────────── Opening balances ─────────────────────────────

-- What each balance sheet account opened with on the day before the books began, plus figures
-- the app can work out from its own records as a starting suggestion. Amounts are debit-positive.
CREATE OR REPLACE FUNCTION get_opening_balances()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_start DATE := books_start();
  v_accounts JSONB;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can see the opening balances'; END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.code), '[]'::JSONB) INTO v_accounts FROM (
    SELECT la.id, la.code, la.name, la.account_type, la.subgroup, la.system_key, (la.cash_account_id IS NOT NULL) AS is_cash,
      COALESCE((SELECT SUM(jl.debit - jl.credit) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
                 WHERE jl.account_id = la.id AND je.entry_date < v_start), 0) AS opening,
      CASE
        WHEN la.system_key = 'advances_held' THEN -(
          SELECT COALESCE(SUM(r.deposit_amount), 0) FROM residents r
           WHERE r.advance_received AND r.deposit_amount > 0 AND r.check_in_date < v_start
             AND (r.status::TEXT IN ('active', 'notice') OR r.check_out_date >= v_start)
             AND NOT EXISTS (SELECT 1 FROM cash_transactions ct WHERE ct.source = 'advance' AND ct.source_id = r.id AND ct.txn_date >= v_start))
        WHEN la.system_key = 'store_dues' THEN
          (SELECT COALESCE(SUM(s.total), 0) FROM sales s WHERE s.payment_mode::TEXT = 'on_account' AND s.voided_at IS NULL AND s.sale_date < v_start)
          - (SELECT COALESCE(SUM(sp.amount), 0) FROM store_account_payments sp WHERE sp.paid_on < v_start)
        WHEN la.system_key = 'store_stock' THEN
          (SELECT COALESCE(SUM(q.qty * COALESCE(p.cost_price, 0)), 0)
             FROM (SELECT product_id, SUM(qty) AS qty FROM stock_movements WHERE date < v_start GROUP BY product_id) q
             JOIN products p ON p.id = q.product_id)
        WHEN la.party_role = 'capital' THEN -(
          SELECT COALESCE(SUM(ce.amount), 0) FROM capital_entries ce
           WHERE ce.party_id = la.capital_party_id AND ce.kind = 'contribution' AND ce.cancelled_at IS NULL AND ce.entry_date < v_start)
        WHEN la.party_role = 'drawings' THEN (
          SELECT COALESCE(SUM(ce.amount), 0) FROM capital_entries ce
           WHERE ce.party_id = la.capital_party_id AND ce.kind = 'withdrawal' AND ce.cancelled_at IS NULL AND ce.entry_date < v_start)
        WHEN la.party_role = 'loan' THEN -(
          SELECT COALESCE(SUM(CASE WHEN ce.kind = 'loan_received' THEN ce.amount ELSE -ce.amount END), 0) FROM capital_entries ce
           WHERE ce.party_id = la.capital_party_id AND ce.cancelled_at IS NULL AND ce.entry_date < v_start)
        ELSE NULL
      END AS suggested
    FROM ledger_accounts la
    WHERE la.account_type IN ('asset', 'liability', 'equity') AND la.is_active AND COALESCE(la.system_key, '') <> 'suspense'
  ) x;
  RETURN jsonb_build_object(
    'opening_date', v_start - 1,
    'books_start', v_start,
    'can_edit', books_locked_until() IS NULL OR books_locked_until() < v_start,
    'entered', EXISTS (SELECT 1 FROM journal_entries WHERE entry_type = 'opening' AND source_kind IS NULL),
    'accounts', v_accounts);
END;
$$;

-- Sets the opening balance of each listed account to the figure given (accounts left out keep
-- what they have). The other side of every change goes to Opening balance equity, so the opening
-- position always balances. For a cash or bank account the cash book is brought to the same figure.
-- p_balances: [{"account_id": "...", "debit": 5000, "credit": 0}, ...]
CREATE OR REPLACE FUNCTION save_opening_balances(p_balances JSONB)
RETURNS journal_entries LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_start DATE := books_start();
  v_date DATE := books_start() - 1;
  v_id UUID := gen_random_uuid();
  v_no TEXT;
  v_item JSONB;
  v_acc ledger_accounts%ROWTYPE;
  v_d NUMERIC;
  v_c NUMERIC;
  v_target NUMERIC;
  v_current NUMERIC;
  v_delta NUMERIC;
  v_net NUMERIC := 0;
  v_cash UUID;
  v_seen UUID[] := '{}';
  v_lines JSONB := '[]'::JSONB;
  v_equity UUID := gl_account('opening_equity');
  v_narration TEXT;
  v_row journal_entries;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can enter opening balances'; END IF;
  IF p_balances IS NULL OR jsonb_typeof(p_balances) <> 'array' OR jsonb_array_length(p_balances) = 0 THEN
    RAISE EXCEPTION 'Enter at least one opening balance';
  END IF;
  PERFORM gl_assert_open(v_date, 'opening');
  v_narration := 'Opening balances as at ' || to_char(v_date, 'DD Mon YYYY')
    || CASE WHEN EXISTS (SELECT 1 FROM journal_entries WHERE entry_type = 'opening' AND source_kind IS NULL) THEN ' (revised)' ELSE '' END;
  v_no := 'JV-' || lpad(nextval('journal_voucher_seq')::TEXT, 5, '0');

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_balances) LOOP
    SELECT * INTO v_acc FROM ledger_accounts WHERE id = NULLIF(v_item->>'account_id', '')::UUID;
    IF NOT FOUND THEN RAISE EXCEPTION 'One of the accounts could not be found'; END IF;
    IF v_acc.id = ANY (v_seen) THEN RAISE EXCEPTION '% is listed twice', v_acc.name; END IF;
    v_seen := v_seen || v_acc.id;
    IF v_acc.account_type NOT IN ('asset', 'liability', 'equity') THEN
      RAISE EXCEPTION '% is an income or expense account. Only assets, liabilities and equity have opening balances.', v_acc.name;
    END IF;
    IF v_acc.id = v_equity THEN RAISE EXCEPTION 'Opening balance equity is worked out from the other figures'; END IF;
    v_d := round(COALESCE(NULLIF(v_item->>'debit', '')::NUMERIC, 0), 2);
    v_c := round(COALESCE(NULLIF(v_item->>'credit', '')::NUMERIC, 0), 2);
    IF v_d < 0 OR v_c < 0 THEN RAISE EXCEPTION 'Amounts cannot be negative. Use the other column instead.'; END IF;
    IF v_d > 0 AND v_c > 0 THEN RAISE EXCEPTION '% has both a debit and a credit. Enter one of them.', v_acc.name; END IF;
    IF GREATEST(v_d, v_c) > 1000000000 THEN RAISE EXCEPTION 'That amount is too large'; END IF;
    v_target := v_d - v_c;
    IF v_acc.cash_account_id IS NOT NULL AND v_target < 0 THEN RAISE EXCEPTION '% cannot open with less than ₹0', v_acc.name; END IF;
    SELECT COALESCE(SUM(jl.debit - jl.credit), 0) INTO v_current
      FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
     WHERE jl.account_id = v_acc.id AND je.entry_date < v_start;
    v_delta := v_target - v_current;
    IF v_delta = 0 THEN CONTINUE; END IF;
    v_cash := NULL;
    IF v_acc.cash_account_id IS NOT NULL THEN
      v_cash := gl_cash_line(v_acc.cash_account_id, v_date, v_delta > 0, abs(v_delta), 'opening', v_id, v_no || ' - ' || v_narration);
    END IF;
    v_lines := v_lines || gl_line(v_acc.id, GREATEST(v_delta, 0), GREATEST(-v_delta, 0), v_cash);
    v_net := v_net + v_delta;
  END LOOP;
  IF jsonb_array_length(v_lines) = 0 THEN RAISE EXCEPTION 'Nothing has changed: these are already the opening balances'; END IF;
  v_lines := v_lines || gl_line(v_equity, GREATEST(-v_net, 0), GREATEST(v_net, 0), NULL, 'Balancing figure');

  PERFORM gl_post(v_date, 'opening', v_narration, v_lines, NULL, NULL, NULL, NULL, v_id, v_no);
  SELECT * INTO v_row FROM journal_entries WHERE id = v_id;
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('save_opening_balances', 'journal_entries', v_id, jsonb_build_object('voucher_no', v_no, 'total', v_row.total), auth.uid());
  RETURN v_row;
END;
$$;

-- ───────────────────────────── Period lock and year-end ─────────────────────────────

CREATE OR REPLACE FUNCTION gl_save_books_settings(p_changes JSONB)
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE app_settings SET value = value || p_changes, updated_at = now(), updated_by = auth.uid() WHERE key = 'books_settings';
$$;

-- Nothing can be posted on or before the lock date. Pass NULL to remove the lock.
CREATE OR REPLACE FUNCTION set_books_lock(p_locked_until DATE)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_current DATE := books_locked_until();
  v_closed DATE;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can lock the accounts'; END IF;
  SELECT MAX(d::DATE) INTO v_closed FROM jsonb_array_elements_text(COALESCE(books_settings()->'closed_years', '[]'::JSONB)) d;
  IF v_current IS NOT NULL AND (p_locked_until IS NULL OR p_locked_until < v_current) AND NOT is_admin() THEN
    RAISE EXCEPTION 'Only an admin can reopen a locked period';
  END IF;
  IF v_closed IS NOT NULL AND (p_locked_until IS NULL OR p_locked_until < v_closed) THEN
    RAISE EXCEPTION 'The year ending % is closed. Reopen that year first.', to_char(v_closed, 'DD Mon YYYY');
  END IF;
  IF p_locked_until IS NOT NULL AND p_locked_until >= hostel_today() THEN RAISE EXCEPTION 'Choose a lock date before today'; END IF;
  IF p_locked_until IS NOT NULL AND p_locked_until < books_start() THEN
    RAISE EXCEPTION 'The books start on %; choose a later date', to_char(books_start(), 'DD Mon YYYY');
  END IF;
  PERFORM gl_save_books_settings(jsonb_build_object('locked_until', p_locked_until));
  INSERT INTO audit_log (action, table_name, record_id, old_values, new_values, performed_by)
  VALUES ('set_books_lock', 'app_settings', NULL, jsonb_build_object('locked_until', v_current),
          jsonb_build_object('locked_until', p_locked_until), auth.uid());
END;
$$;

-- Year-end: income and expense accounts are brought back to zero and the profit or loss for the
-- year moves to Retained earnings. Assets, liabilities and equity simply carry forward.
CREATE OR REPLACE FUNCTION close_financial_year(p_year_end DATE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s JSONB := books_settings();
  v_month INTEGER := COALESCE((s->>'fy_start_month')::INTEGER, 4);
  v_closed JSONB := COALESCE(s->'closed_years', '[]'::JSONB);
  v_lines JSONB := '[]'::JSONB;
  v_profit NUMERIC := 0;
  v_label TEXT;
  v_id UUID;
  v_no TEXT;
  r RECORD;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can close the year'; END IF;
  IF p_year_end IS NULL OR EXTRACT(MONTH FROM p_year_end + 1) <> v_month OR EXTRACT(DAY FROM p_year_end + 1) <> 1 THEN
    RAISE EXCEPTION 'The financial year ends on 31 March. Choose a 31 March date.';
  END IF;
  IF p_year_end < books_start() THEN RAISE EXCEPTION 'The books had not started by %', to_char(p_year_end, 'DD Mon YYYY'); END IF;
  IF p_year_end >= hostel_today() THEN RAISE EXCEPTION 'The year ending % is not over yet', to_char(p_year_end, 'DD Mon YYYY'); END IF;
  IF v_closed ? p_year_end::TEXT THEN RAISE EXCEPTION 'The year ending % is already closed', to_char(p_year_end, 'DD Mon YYYY'); END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_closed) d WHERE d::DATE > p_year_end) THEN
    RAISE EXCEPTION 'A later year is already closed';
  END IF;
  v_label := 'FY ' || to_char(p_year_end - INTERVAL '1 year' + INTERVAL '1 day', 'YYYY') || '-' || to_char(p_year_end, 'YY');

  FOR r IN
    SELECT la.id, SUM(jl.debit - jl.credit) AS bal
      FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id JOIN ledger_accounts la ON la.id = jl.account_id
     WHERE la.account_type IN ('income', 'expense') AND je.entry_date <= p_year_end
     GROUP BY la.id, la.code HAVING SUM(jl.debit - jl.credit) <> 0 ORDER BY la.code
  LOOP
    v_lines := v_lines || gl_line(r.id, GREATEST(-r.bal, 0), GREATEST(r.bal, 0));
    v_profit := v_profit - r.bal;
  END LOOP;
  IF v_profit <> 0 THEN
    v_lines := v_lines || gl_line(gl_account('retained_earnings'), GREATEST(-v_profit, 0), GREATEST(v_profit, 0), NULL,
                                  CASE WHEN v_profit > 0 THEN 'Net profit for the year' ELSE 'Net loss for the year' END);
  END IF;
  IF jsonb_array_length(v_lines) >= 2 THEN
    v_id := gl_post(p_year_end, 'closing', 'Year-end closing ' || v_label || ': profit or loss moved to retained earnings',
                    v_lines, 'year_close', NULL, v_label);
    SELECT voucher_no INTO v_no FROM journal_entries WHERE id = v_id;
  END IF;

  PERFORM gl_save_books_settings(jsonb_build_object(
    'closed_years', v_closed || to_jsonb(p_year_end::TEXT),
    'locked_until', GREATEST(COALESCE(books_locked_until(), p_year_end), p_year_end)));
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('close_financial_year', 'journal_entries', v_id, jsonb_build_object('year_end', p_year_end, 'profit', v_profit, 'voucher_no', v_no), auth.uid());
  RETURN jsonb_build_object('year_end', p_year_end, 'label', v_label, 'profit', v_profit, 'voucher_no', v_no);
END;
$$;

CREATE OR REPLACE FUNCTION reopen_financial_year(p_year_end DATE)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_closed JSONB := COALESCE(books_settings()->'closed_years', '[]'::JSONB);
  v_latest DATE;
  v_previous DATE;
  v_e journal_entries%ROWTYPE;
  v_lines JSONB;
  v_new UUID;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Only an admin can reopen a closed year'; END IF;
  SELECT MAX(d::DATE) INTO v_latest FROM jsonb_array_elements_text(v_closed) d;
  IF v_latest IS NULL OR p_year_end IS NULL OR NOT (v_closed ? p_year_end::TEXT) THEN RAISE EXCEPTION 'That year is not closed'; END IF;
  IF p_year_end <> v_latest THEN RAISE EXCEPTION 'Reopen the year ending % first', to_char(v_latest, 'DD Mon YYYY'); END IF;
  SELECT MAX(d::DATE) INTO v_previous FROM jsonb_array_elements_text(v_closed) d WHERE d::DATE < p_year_end;

  FOR v_e IN
    SELECT * FROM journal_entries
     WHERE entry_type = 'closing' AND entry_date = p_year_end AND reverses_id IS NULL AND reversed_by_id IS NULL
  LOOP
    SELECT jsonb_agg(gl_line(account_id, credit, debit, NULL, note) ORDER BY line_no) INTO v_lines FROM journal_lines WHERE entry_id = v_e.id;
    v_new := gl_post(p_year_end, 'closing', 'Year reopened: reversal of ' || v_e.voucher_no, v_lines, 'year_close', NULL, v_e.source_ref,
                     v_e.id, NULL, NULL, 'Year reopened');
    UPDATE journal_entries SET reversed_by_id = v_new WHERE id = v_e.id;
  END LOOP;

  PERFORM gl_save_books_settings(jsonb_build_object(
    'closed_years', (SELECT COALESCE(jsonb_agg(d), '[]'::JSONB) FROM jsonb_array_elements_text(v_closed) d WHERE d::DATE <> p_year_end),
    'locked_until', v_previous));
  INSERT INTO audit_log (action, table_name, record_id, new_values, performed_by)
  VALUES ('reopen_financial_year', 'app_settings', NULL, jsonb_build_object('year_end', p_year_end), auth.uid());
END;
$$;

-- ───────────────────────────── Reading the books ─────────────────────────────

-- One row per account. All figures are debit-positive:
--   opening         balance before the period
--   debit / credit  movement in the period, leaving out year-end closing vouchers
--   closing_debit / closing_credit   year-end closing vouchers in the period
-- Balance at the end = opening + debit - credit + closing_debit - closing_credit.
CREATE OR REPLACE FUNCTION gl_trial_balance(p_from DATE, p_to DATE)
RETURNS TABLE (
  account_id UUID, code TEXT, name TEXT, account_type TEXT, subgroup TEXT, is_active BOOLEAN, is_system BOOLEAN, is_cash BOOLEAN, note TEXT,
  opening NUMERIC, debit NUMERIC, credit NUMERIC, closing_debit NUMERIC, closing_credit NUMERIC
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can see the books'; END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN RAISE EXCEPTION 'Choose a valid period'; END IF;
  RETURN QUERY
  SELECT la.id, la.code, la.name, la.account_type, la.subgroup, la.is_active,
         (la.system_key IS NOT NULL OR la.cash_account_id IS NOT NULL OR la.expense_category_id IS NOT NULL OR la.capital_party_id IS NOT NULL),
         (la.cash_account_id IS NOT NULL), la.note,
         COALESCE(t.opening, 0), COALESCE(t.debit, 0), COALESCE(t.credit, 0), COALESCE(t.closing_debit, 0), COALESCE(t.closing_credit, 0)
    FROM ledger_accounts la
    LEFT JOIN (
      SELECT jl.account_id AS acc,
             SUM(jl.debit - jl.credit) FILTER (WHERE je.entry_date < p_from) AS opening,
             SUM(jl.debit) FILTER (WHERE je.entry_date >= p_from AND je.entry_type <> 'closing') AS debit,
             SUM(jl.credit) FILTER (WHERE je.entry_date >= p_from AND je.entry_type <> 'closing') AS credit,
             SUM(jl.debit) FILTER (WHERE je.entry_date >= p_from AND je.entry_type = 'closing') AS closing_debit,
             SUM(jl.credit) FILTER (WHERE je.entry_date >= p_from AND je.entry_type = 'closing') AS closing_credit
        FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
       WHERE je.entry_date <= p_to
       GROUP BY jl.account_id
    ) t ON t.acc = la.id
   ORDER BY la.code;
END;
$$;

-- Every line on one account in a period, oldest first, with the balance brought forward
CREATE OR REPLACE FUNCTION gl_account_ledger(p_account_id UUID, p_from DATE, p_to DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_acc ledger_accounts%ROWTYPE;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can see the books'; END IF;
  SELECT * INTO v_acc FROM ledger_accounts WHERE id = p_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'This account could not be found'; END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN RAISE EXCEPTION 'Choose a valid period'; END IF;
  RETURN jsonb_build_object(
    'account', to_jsonb(v_acc),
    'opening', COALESCE((SELECT SUM(jl.debit - jl.credit) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
                          WHERE jl.account_id = p_account_id AND je.entry_date < p_from), 0),
    'lines', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'line_id', jl.id, 'entry_id', je.id, 'voucher_no', je.voucher_no, 'entry_date', je.entry_date, 'entry_type', je.entry_type,
               'narration', je.narration, 'source_kind', je.source_kind, 'source_ref', je.source_ref, 'note', jl.note,
               'debit', jl.debit, 'credit', jl.credit, 'is_reversal', je.reverses_id IS NOT NULL, 'reversed', je.reversed_by_id IS NOT NULL)
             ORDER BY je.entry_date, je.created_at, je.voucher_no, jl.line_no)
        FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
       WHERE jl.account_id = p_account_id AND je.entry_date BETWEEN p_from AND p_to), '[]'::JSONB));
END;
$$;

-- Vouchers in a period, newest first. p_kind: 'manual' (entered by hand), 'auto' (posted by the app) or 'all'.
CREATE OR REPLACE FUNCTION gl_list_vouchers(p_from DATE, p_to DATE, p_kind TEXT DEFAULT 'all', p_limit INTEGER DEFAULT 500)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can see the books'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(x) ORDER BY x.entry_date DESC, x.created_at DESC, x.voucher_no DESC) FROM (
      SELECT je.id, je.voucher_no, je.entry_date, je.entry_type, je.narration, je.source_kind, je.source_ref, je.total,
             je.posted_by_name, je.created_at, je.reverses_id, je.reversed_by_id, je.reversal_reason,
             (SELECT COUNT(*) FROM journal_lines jl WHERE jl.entry_id = je.id) AS line_count
        FROM journal_entries je
       WHERE je.entry_date BETWEEN p_from AND p_to
         AND (COALESCE(p_kind, 'all') = 'all'
              OR (p_kind = 'manual' AND je.entry_type <> 'system' AND COALESCE(je.source_kind, '') <> 'cash_brought_forward')
              OR (p_kind = 'auto' AND (je.entry_type = 'system' OR je.source_kind = 'cash_brought_forward')))
       ORDER BY je.entry_date DESC, je.created_at DESC, je.voucher_no DESC
       LIMIT LEAST(GREATEST(COALESCE(p_limit, 500), 1), 2000)
    ) x), '[]'::JSONB);
END;
$$;

-- One voucher with its lines
CREATE OR REPLACE FUNCTION gl_voucher(p_entry_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_e journal_entries%ROWTYPE;
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can see the books'; END IF;
  SELECT * INTO v_e FROM journal_entries WHERE id = p_entry_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'This voucher could not be found'; END IF;
  RETURN to_jsonb(v_e) || jsonb_build_object(
    'reverses_no', (SELECT voucher_no FROM journal_entries WHERE id = v_e.reverses_id),
    'reversed_by_no', (SELECT voucher_no FROM journal_entries WHERE id = v_e.reversed_by_id),
    'lines', (SELECT jsonb_agg(jsonb_build_object('id', jl.id, 'line_no', jl.line_no, 'account_id', jl.account_id, 'code', la.code,
                'name', la.name, 'account_type', la.account_type, 'debit', jl.debit, 'credit', jl.credit, 'note', jl.note,
                'is_cash', la.cash_account_id IS NOT NULL) ORDER BY jl.line_no)
                FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.account_id WHERE jl.entry_id = p_entry_id));
END;
$$;

-- The state of the books: dates, locks, and whether the ledger agrees with the cash book
CREATE OR REPLACE FUNCTION gl_books_status()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s JSONB := books_settings();
BEGIN
  IF NOT is_accounts() THEN RAISE EXCEPTION 'Only an admin or the accounts department can see the books'; END IF;
  RETURN jsonb_build_object(
    'start_date', books_start(),
    'opening_date', books_start() - 1,
    'fy_start_month', COALESCE((s->>'fy_start_month')::INTEGER, 4),
    'locked_until', books_locked_until(),
    'closed_years', COALESCE(s->'closed_years', '[]'::JSONB),
    'auto_post', COALESCE((s->>'auto_post')::BOOLEAN, TRUE),
    'today', hostel_today(),
    'opening_entered', EXISTS (SELECT 1 FROM journal_entries WHERE entry_type = 'opening' AND source_kind IS NULL),
    'voucher_count', (SELECT COUNT(*) FROM journal_entries),
    'unposted_count', (SELECT COUNT(*) FROM gl_unposted_cash(NULL, NULL, TRUE)),
    'suspense_balance', COALESCE((SELECT SUM(debit - credit) FROM journal_lines WHERE account_id = gl_account('suspense')), 0),
    'cash_accounts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('cash_account_id', a.id, 'account_id', la.id, 'code', la.code, 'name', a.name,
               'cash_book', cash_balance(a.id),
               'ledger', COALESCE((SELECT SUM(debit - credit) FROM journal_lines WHERE account_id = la.id), 0)) ORDER BY la.code)
        FROM cash_accounts a JOIN ledger_accounts la ON la.cash_account_id = a.id), '[]'::JSONB),
    'errors', COALESCE((
      SELECT jsonb_agg(to_jsonb(e) ORDER BY e.created_at DESC) FROM (
        SELECT kind, source_id, error, created_at FROM gl_posting_errors WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 20) e), '[]'::JSONB));
END;
$$;

-- ───────────────────────────── Access rules ─────────────────────────────

ALTER TABLE ledger_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_posting_errors ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  fn RECORD;
  t TEXT;
BEGIN
  -- The accounts department and admins can read the books; nobody writes to them directly
  FOREACH t IN ARRAY ARRAY['ledger_accounts', 'journal_entries', 'journal_lines', 'gl_posting_errors'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'Accounts read ' || t) THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (is_accounts())', 'Accounts read ' || t, t);
    END IF;
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['ledger_accounts', 'journal_entries'] LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    EXCEPTION WHEN duplicate_object THEN NULL;
              WHEN undefined_object THEN NULL;
    END;
  END LOOP;

  -- Everything new is closed by default; only the functions the screens call are opened
  FOR fn IN
    SELECT p.oid::regprocedure AS signature, p.proname
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prokind = 'f'
       AND (p.proname LIKE 'gl\_%' OR p.proname IN (
             'books_settings', 'books_start', 'books_locked_until', 'journal_lines_frozen', 'journal_entries_frozen',
             'journal_entry_must_balance', 'save_ledger_account', 'post_journal_voucher', 'reverse_journal_voucher',
             'get_opening_balances', 'save_opening_balances', 'set_books_lock', 'close_financial_year', 'reopen_financial_year'))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.signature);
    IF fn.proname IN ('save_ledger_account', 'post_journal_voucher', 'reverse_journal_voucher', 'get_opening_balances',
                      'save_opening_balances', 'set_books_lock', 'close_financial_year', 'reopen_financial_year',
                      'gl_trial_balance', 'gl_account_ledger', 'gl_list_vouchers', 'gl_voucher', 'gl_books_status', 'gl_post_missing') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn.signature);
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON SEQUENCE journal_voucher_seq FROM PUBLIC, anon, authenticated;

-- ───────────────────────────── Bringing the books up to date ─────────────────────────────

DO $$
DECLARE
  r RECORD;
  v_lines JSONB := '[]'::JSONB;
  v_total NUMERIC := 0;
BEGIN
  -- What each cash and bank account held in the cash book the day before the books began
  IF NOT EXISTS (SELECT 1 FROM journal_entries WHERE source_kind = 'cash_brought_forward') THEN
    FOR r IN
      SELECT ct.account_id, SUM(CASE WHEN ct.direction = 'in' THEN ct.amount ELSE -ct.amount END) AS bal
        FROM cash_transactions ct WHERE ct.txn_date < books_start()
       GROUP BY ct.account_id HAVING SUM(CASE WHEN ct.direction = 'in' THEN ct.amount ELSE -ct.amount END) <> 0
    LOOP
      v_lines := v_lines || gl_line(gl_cash_ledger(r.account_id), GREATEST(r.bal, 0), GREATEST(-r.bal, 0));
      v_total := v_total + r.bal;
    END LOOP;
    v_lines := v_lines || gl_line(gl_account('opening_equity'), GREATEST(-v_total, 0), GREATEST(v_total, 0), NULL, 'Balancing figure');
    IF (SELECT COUNT(*) FROM jsonb_array_elements(v_lines) l WHERE (l->>'debit')::NUMERIC <> 0 OR (l->>'credit')::NUMERIC <> 0) >= 2 THEN
      PERFORM gl_post(books_start() - 1, 'opening', 'Cash book balances brought forward on ' || to_char(books_start() - 1, 'DD Mon YYYY'),
                      v_lines, 'cash_brought_forward');
    END IF;
  END IF;
  -- Everything recorded since the books began
  PERFORM gl_sync_all(TRUE);
END;
$$;

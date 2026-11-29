-- Migration 024: clearer labels for cash book entries
--
-- "Adjustment" was used for advances, checkout settlements and cash-count differences alike,
-- and stock purchases were labelled "Expense". These values let each kind be told apart.
-- They are added in their own migration because PostgreSQL cannot use a new enum value in the
-- transaction that adds it (025 uses them).

ALTER TYPE cash_source ADD VALUE IF NOT EXISTS 'advance';
ALTER TYPE cash_source ADD VALUE IF NOT EXISTS 'checkout';
ALTER TYPE cash_source ADD VALUE IF NOT EXISTS 'stock_purchase';
ALTER TYPE cash_source ADD VALUE IF NOT EXISTS 'store_account';
ALTER TYPE cash_source ADD VALUE IF NOT EXISTS 'reversal';

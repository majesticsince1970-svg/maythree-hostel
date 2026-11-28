-- Migration 021: enum values used by the app
--
-- PostgreSQL does not allow a new enum value to be used in the same transaction that adds it,
-- so these live in their own migration and must be applied (committed) before 022.

ALTER TYPE application_status ADD VALUE IF NOT EXISTS 'pending_approval';
ALTER TYPE resident_status ADD VALUE IF NOT EXISTS 'vacated';
ALTER TYPE cash_account_kind ADD VALUE IF NOT EXISTS 'bank';
ALTER TYPE cash_account_kind ADD VALUE IF NOT EXISTS 'upi';

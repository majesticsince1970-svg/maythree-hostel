-- Migration 030: new role and cash book sources for the accounts department
--
-- Enum values must be added in their own migration before anything uses them.
-- Safe to run more than once.

ALTER TYPE staff_role ADD VALUE IF NOT EXISTS 'accountant';
ALTER TYPE cash_source ADD VALUE IF NOT EXISTS 'capital';
ALTER TYPE cash_source ADD VALUE IF NOT EXISTS 'loan';

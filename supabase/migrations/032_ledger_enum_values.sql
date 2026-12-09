-- Migration 032: cash book source for journal vouchers
--
-- Enum values must be added in their own migration before anything uses them.
-- Safe to run more than once.

ALTER TYPE cash_source ADD VALUE IF NOT EXISTS 'journal';

# Security status and required actions

Last reviewed: 28 November 2026.

This file records what the application protects today, what it does not, and the steps
needed to close each gap. Items under "Open" need a decision or action by the hostel
owner; they cannot be fixed by a code change alone.

## Open: must be fixed before real resident data is entered

### 1. Staff login does not actually protect the data

How it works today (`src/contexts/AuthContext.tsx`, `src/lib/authStore.ts`):

- Staff usernames are built into the app. Passwords are checked in the browser against a
  list kept in that browser's storage.
- An account that has no password stored on a device accepts **any** password of 8 or more
  characters on that device, and keeps it. On a new phone or browser, anyone who knows a
  username can therefore sign in.
- After any successful sign-in the app signs in to the database with one shared account,
  `admin@maythree.com`, whose password is written in the app's source code. Anyone who
  downloads the app's JavaScript can use that password to read and change everything in
  the database directly: applications, ID numbers, phone numbers, uploaded ID documents.
- That password is also in this repository's history and in `scripts/seed_supabase_users.cjs`.

What is needed:

1. Change the password of `admin@maythree.com` in Supabase (Authentication → Users). The
   current one must be treated as public.
2. Give every staff member their own Supabase Auth account (email + password), each with a
   row in `staff_profiles` carrying their role.
3. Replace the in-browser password check with `supabase.auth.signInWithPassword` using the
   staff member's own account, and delete the shared sign-in and `authStore.ts`.
4. Create new staff accounts from a server-side function (a Supabase Edge Function using
   the service role key), never from the browser.

Steps 3 and 4 are code changes that must ship together with steps 1 and 2, otherwise staff
would be locked out. Until then, treat the login screen as a convenience, not a lock.

### 2. Money, residents and stock are stored only on the device that entered them

Only applications (and now their documents) reliably reach the database. Residents,
payments, expenses, the cash book, store sales and stock live in each browser's local
storage. Writes to the database for these are attempted but most are rejected because the
app's ids and account codes do not match the database schema, and the failures are silent.

Consequences: two staff phones show different money; clearing browser data or losing the
phone loses the records; there is no backup.

What is needed: make the database the source of truth for these tables (per the project
rule "all data access through Supabase with RLS") and read them with `@tanstack/react-query`.
This is a substantial change and should be done table by table, starting with residents and
payments. The app now shows a red warning banner if a device can no longer save.

### 3. Database migrations 014–020 are not applied to the live project

The live database is at migration 013. Notably:

- `015` adds the `pending_approval` application status used by the app.
- `018` adds the bank and UPI cash accounts.
- `020` (new) removes anonymous access to everything except submitting an application,
  restricts the departure log and checkout receipts to staff, stops anonymous callers from
  running `allocate_bed` / `check_out`, and deletes passwords that were copied into
  `audit_log`.

`017` creates an `app_users` table that exposes every staff password to anyone. If it is
ever applied, apply `020` immediately after it; `020` removes that access.

`020` was tested against a local PostgreSQL 16 database with migrations 001–019 applied
(excluding the auth-seeding files 008–010).

## Fixed in this review

- The public application form reported success even when nothing reached the hostel; it
  now shows an error and keeps the applicant's answers.
- Uploaded photos and ID proofs were never saved to the database.
- Staff passwords were shown in plain text in Settings and pre-filled into edit forms; an
  account edited without a password silently received the password `admin123`.
- The signed-in session record kept the staff password in browser storage.
- The entrance kiosk had an "Exit Kiosk" button that opened the staff screens for anyone;
  leaving the kiosk now needs the staff password. The PIN lockout survives a page reload.
- The login page offered a "reset lockout" button to anyone; lockouts now persist and grow.
- Store staff could open hostel screens by typing the address; routes are now checked by role.
- Resident entrance PINs were shown in clear on the checkout screen.
- CSV exports could carry spreadsheet formulas typed into the public form.

## Known limits that remain

- Lockouts (login and kiosk) are enforced in the browser only. They slow casual guessing;
  they are not a server-side control.
- Applicant documents are stored as base64 text in the `documents` table rather than in
  Supabase Storage. They are covered by row level security, but Storage with signed URLs
  would be the better home.
- Leaked-password protection is switched off in Supabase Auth (Authentication → Policies).

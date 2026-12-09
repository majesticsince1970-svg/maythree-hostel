# Security and data: how the system works

Last updated: 9 December 2026.

## Sign-in

- Every staff member has their own Supabase Auth account (email + password). There is no shared
  login and no password anywhere in the app's code.
- A staff member may type just the first part of a hostel address: `warden` means
  `warden@maythree.com`. The address does not need to be a real mailbox.
- What a person can see and do is decided by their row in `staff_profiles`
  (`admin`, `staff`, `accountant` or `store_staff`) and enforced by row level security in the database, not by
  the screens.
- A password that someone else chose (a new account, or a reset by an admin) must be replaced by
  its owner at the next sign-in (`staff_profiles.must_change_password`).
- Admins create accounts, change roles and reset passwords under Settings → Staff accounts. Those
  actions run in the `staff-admin` Edge Function (`supabase/functions/staff-admin`), which holds
  the admin key on the server and checks on every call that the caller is an admin.

## Data

- The database is the only place records are kept. Nothing is stored in the browser, so every
  phone, tablet and computer shows the same residents, money and stock.
- Each operation that moves money, stock or a bed is one database function (migration 022):
  `admit_resident`, `record_rent_payment`, `record_expense`, `cash_top_up`, `record_cash_count`,
  `record_sale`, `record_purchase`, `record_stock_count`, `record_stock_writeoff`,
  `vacate_resident`, `record_attendance`. The function checks the caller's role, the amounts,
  dates, stock and account balance, and writes all of its rows — including the cash book line —
  in a single transaction. Staff cannot insert into those tables directly.
- Balances and stock levels are never stored; they are summed from the cash book and the stock
  movements (`v_cash_balances`, `v_stock_levels`).
- The public admission form is not signed in. It can only call `submit_application` and
  `add_application_document` and read `v_public_room_options`. It cannot read any table.

## Things the owner should do

1. **Change the first admin password.** `admin@maythree.com` used a password that was written in
   older versions of the code and is in this repository's history. The app forces a new password
   at the first sign-in; do this before anyone else uses the system.
2. **Give each person their own account** (Settings → Staff accounts) and remove accounts nobody
   uses. Do not share one account between people: receipts and the cash book record who did what.
3. In Supabase → Authentication, turn on leaked-password protection.

## Known limits

- Sign-in and kiosk lockouts after wrong attempts are enforced in the browser; Supabase Auth
  applies its own rate limits on the server.
- Applicant documents are stored as base64 text in the `documents` table, protected by row level
  security. Supabase Storage with signed URLs would be a better home when volumes grow.
- The entrance kiosk runs inside a staff session on the tablet, and verifies resident PINs in the
  browser. Leaving the kiosk requires the staff password.
- Deleting a rent receipt (migration 028) is admin only and goes through `delete_rent_payment()`;
  staff never see the action and the function refuses them. The row is kept, marked as deleted,
  with a reversing cash book entry. Rows are not erased through the API on purpose: that would
  leave the cash book and the rent records disagreeing. The roles are admin, staff, accounts
  and store staff; there is no separate super-admin.
- The accounts role (`accountant`, migrations 030 and 031) owns the books: rent receipts, expenses
  from any account, cash and bank top-ups, transfers and counts, cancelling receipts, expenses and
  store sales, capital and loan entries, GST details and the reports. It can read residents, beds
  and store records to do that, but cannot admit, reserve, move or check out a resident, change a
  joining date, or read ID documents, attendance or the audit log. Hostel staff keep what they
  could do before; capital, loans and GST are visible to admin and accounts only.
- Capital put in or taken out by owners and loans received or repaid (`capital_entries`) are
  written only by `record_capital_entry()` and `cancel_capital_entry()`, which post the matching
  cash book line in the same transaction.
- GST is off until the hostel's GSTIN is saved under Accounts → GST → GST setup. From then on a
  database trigger stamps each new rent receipt and store bill line with the GST inside the amount
  collected, at the rate in force that day; earlier receipts are never changed. The GST on a
  supplier's bill is typed in by accounts (`set_bill_gst()`) and does not change the amount paid.
- A rent receipt, an expense or a store sale can be cancelled by an admin or accounts (migration 025). Nothing
  is deleted: the entry is marked cancelled with a reason and a matching cash book entry reverses
  the money. Receipts created by a checkout, and entries of residents who have already checked
  out, cannot be cancelled this way.
- Rent for every month is worked out in one place (`src/lib/rentLedger.ts`): the dues list, the
  payment form and the checkout settlement use it, and `record_rent_payment` refuses more than
  one month's rent for the same month. Rent runs from the joining day each month (migration 029);
  only an admin can change a joining date (`change_join_date()`), and the change is written to the
  audit log.
- Holding a bed for someone joining later (`reserve_bed()`), releasing it and moving a resident to
  another bed (`transfer_resident()`) are database functions too; the bed's state is always worked
  out from who holds it.

## Migrations

`supabase/migrations` is applied in order. Notes for anyone setting up a new project:

- `017_create_app_users.sql` is obsolete (the table it creates exposed passwords and is no longer
  used). Skip it; if it was applied, `020` removes the public access.
- `021_enum_values.sql` must be applied and committed before `022`, because PostgreSQL cannot use
  a new enum value in the transaction that adds it. For the same reason apply `021` before
  `015` and `018` when each file runs in a single transaction.
- On the live project `014`–`016` and `018` were never run as separate files: everything they add
  is also created by `021` and `022`, which were applied instead (order used: `021`, `019`, `020`,
  then `022` in four consecutive parts). `017` was never applied there.
- `023`–`025` were applied to the live project as written (`025` in four consecutive parts).
  `026` (the real room and bed layout) was not run there: the live rooms and beds had already
  been corrected by hand and match it.
- `027` adds `import_register_resident()`, used once to bring in the residents who were already
  staying (register of 30 Nov 2026). It cannot be called through the API. The residents' details
  were passed to it directly and are not stored in this repository. Rent paid before the app is
  kept as receipts numbered `REG-…` with no cash book lines.
- The `staff-admin` Edge Function is deployed with gateway JWT verification off, because it checks
  the caller's session and admin role itself on every request.

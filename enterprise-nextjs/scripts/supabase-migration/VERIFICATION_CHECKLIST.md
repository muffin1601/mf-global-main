# Verification checklist: Mumbai is NOT "migrated" until every box below is ticked

Record the date, who ran it, and the report file names. Any failed item blocks cutover.
Run sections A–D against a **Mumbai preview deployment** (`SUPABASE_ACTIVE_PROJECT=mumbai` + approval token in the preview environment only), never first on production.

## A. Automated (exit code 0 required)

- [ ] `selftest.mjs`: all checks pass (tooling sanity)
- [ ] `audit.mjs` on Tokyo and on Mumbai: reports saved (`scripts/supabase-migration/reports/`)
- [ ] `restore.ps1 ... -Apply`: every stage completed, no rollback messages
- [ ] `verify.mjs` → "RESULT: database checks passed". It covers:
  - [ ] object counts + definitions: tables, columns, constraints (PK/FK/unique/check), indexes, functions, triggers, views/matviews, enums, sequences, extensions, publications, pg_cron jobs, applied Prisma migrations
  - [ ] **row count of every table** identical, **content checksum of every table** identical
  - [ ] sequences in Mumbai are not behind Tokyo (new inserts can't collide with restored IDs)
  - [ ] **no orphan rows for any foreign key**; all constraints validated
  - [ ] **RLS flags identical on every table**, no `public` table without RLS, **policies identical**, **grants identical**, `anon`/`authenticated` not broader than Tokyo
  - [ ] Auth: user count, IDs, emails, **password hashes**, metadata, confirmed/banned, identities; every `users.auth_user_id` resolves
  - [ ] bucket existence, visibility, limits, MIME lists, object counts and total bytes
- [ ] `storage-migration.mjs --verify` → "all N object(s) match byte-for-byte" and **no private object readable anonymously**
- [ ] `with-mumbai-env.mjs -- npx tsx scripts/provision-storage.ts --verify` → "verification passed"
- [ ] `npm run check` (lint + typecheck + build) and `npm test` green on the code as deployed to the preview

Spot checks `verify.mjs` can't do, by hand in the Mumbai SQL editor: pick 3 leads, 1 vendor, 1 quotation (with items) and 1 career application from Tokyo and compare every column; confirm the newest `created_at` in `leads`/`activity_logs` equals Tokyo's at freeze time.

## B. Database / application (preview on Mumbai)

- [ ] Dashboard loads with the same lead/vendor/product totals as Tokyo
- [ ] Leads: list, search (trigram search on name/company/phone/email), filter, sort, paginate
- [ ] Leads CRUD: create, edit, delete; duplicate-phone rule (`lead_phone_key`) still rejects duplicates; `created_at` immutability trigger still blocks changes
- [ ] Lead assignment + per-user permissions: an employee sees only assigned leads; admin sees all
- [ ] Lead import (CSV/Excel) end to end incl. job history/report
- [ ] Vendors CRUD incl. contacts, addresses, products, price tiers, documents, evaluations
- [ ] Products/categories CRUD; quotation create, edit, PDF download; totals correct
- [ ] Reports and exports (Excel/CSV) match Tokyo for the same filters
- [ ] Activities/follow-ups, saved views, activity log entries are written
- [ ] Public site APIs: careers jobs + apply (with resume), blog list + comments, contact form (email delivered)
- [ ] Careers admin PIN flow
- [ ] Inserts get new IDs without conflicts (sequence check in practice)

## C. Auth (use real test accounts: admin, employee, disabled)

- [ ] Login with the **existing Tokyo password** works (no reset required)
- [ ] Wrong password and disabled account are rejected
- [ ] Logout ends the session; protected `/crm/*` pages redirect to login
- [ ] A browser holding a **Tokyo session cookie** is treated as signed out on Mumbai (no mixing), then signs in normally
- [ ] Password recovery: email arrives (Mumbai SMTP/template), link → `/auth/callback` → `/crm/reset-password`, new password works, old one doesn't
- [ ] Change password from profile; admin user management: create user, change role, disable/enable, reset password
- [ ] Role permissions identical to Tokyo (admin vs user menus and API access)
- [ ] Redirect URLs configured for production and preview origins

## D. Storage

- [ ] Upload + download for each bucket through the app: resume (careers apply), vendor document, avatar, blog image, product image
- [ ] **Private buckets** (`career-resumes`, `vendor-documents`, `user-avatars`): direct unauthenticated `…/object/public/<bucket>/<file>` fails; app download requires authorisation; signed URLs expire
- [ ] **Public buckets** (`blog-media`, `product-images`): marketing site images render from Mumbai URLs
- [ ] Existing records that reference file paths (avatars, vendor documents, resumes, product images) open correctly
- [ ] Size limit and MIME allow-list enforced (try an oversize file and a wrong type)

## E. Realtime, Edge Functions, scheduled work

- [ ] Realtime: none used by the app; `audit.mjs` shows no publication tables beyond defaults
- [ ] Edge Functions: none in repo; dashboard shows none that production depends on
- [ ] `GET /api/health` OK; `/api/cron/tradeindia` (with `CRON_SECRET`) responds as expected while `INTEGRATIONS_ENABLED=false`; after cutover, one real pull creates records in **Mumbai** only
- [ ] Inbound lead webhooks (Coachingpromo/Giftaguru/Printkee) create leads in Mumbai only

## F. Performance (measured, not assumed)

- [ ] `benchmark.mjs` run from the relevant network; JSON saved with the cutover record
- [ ] App deployed near its database region; end-to-end `/api/health` and a typical CRM page compared Tokyo vs Mumbai
- [ ] Improvement claimed **only** if the saved numbers show it

## G. Safety sign-off

- [ ] Tokyo still running and unchanged (row counts equal the pre-migration audit, apart from normal usage before the freeze)
- [ ] No secret or backup folder committed (`git status` clean of `backups/`, `.env*`)
- [ ] Rollback tested on the preview: setting `SUPABASE_ACTIVE_PROJECT=tokyo` returns the app to Tokyo
- [ ] Tokyo retained for ≥ 14 days after cutover; deletion is a separate, later, explicit decision

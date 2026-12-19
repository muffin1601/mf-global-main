# Supabase migration: Tokyo (`ap-northeast-1`) → Mumbai (`ap-south-1`)

**Status: prepared, not executed.** Nothing has been migrated, Tokyo is untouched and remains the default. The
application can already target either project, but Mumbai stays inactive until you set the switch (section 5).

Everything below is run from the `enterprise-nextjs/` folder in PowerShell. Replace `<ts>` with the backup folder name.

---

## 1. Inventory of the existing Supabase integration

Found by reading the whole repository (backend, frontend, API routes, server actions, scripts, tests, deployment config).

| Area | What exists | Migrated by |
|---|---|---|
| **Projects** | One Supabase project (Tokyo), referenced only through environment variables. No hardcoded URL, project ref or key exists in any tracked file (regex scan of the repo; re-run with `audit.mjs --code-scan`). One committed report, `migration-reports/reconciliation-*.json`, contains a pooler *hostname* (not a credential). | n/a |
| **Database** | PostgreSQL accessed **only through server-side Prisma** (`@prisma/adapter-pg` + `pg` Pool, `src/lib/prisma/client.ts`) using `DATABASE_URL` (transaction pooler). Browsers never query the database (no Data API use). 47 tables in `public` (leads, users, vendors, products, quotations, careers, blogs, activity, settings, …), 8 Prisma migrations (`prisma/migrations/`), ledger in `public._prisma_migrations`. | `backup.ps1` → `restore.ps1` |
| **Enums / PK / FK / indexes** | 12 enums, UUID PKs, many FKs with cascades, GIN indexes incl. `pg_trgm` trigram indexes. | schema dump |
| **Functions / triggers / extensions** | `prevent_lead_created_at_change()` + trigger `leads_created_at_immutable`; `lead_phone_key(text)`; extension `pg_trgm` (plus whatever Supabase pre-installs). No views, materialized views, custom schemas or custom roles are defined in the repo (the audit reports any that exist live). | schema dump + `00-extensions.sql` |
| **RLS / grants** | `supabase/storage-and-database-security.sql`: `REVOKE ALL` from `anon`/`authenticated` on tables and sequences (and default privileges), **RLS enabled on every `public` table with no policies** (deny-by-default; Prisma connects as the database owner). No `storage.objects` policies by design. | schema dump (ACLs + RLS flags); `verify.mjs` compares them |
| **Auth** | Supabase Auth, **email + password only** (`signInWithPassword`, `resetPasswordForEmail`, `updateUser`, `admin.updateUserById`, admin user provisioning). No OAuth/social/magic-link/MFA code. App users link to Auth via `public.users.auth_user_id` (UUID, no FK). Browser clients exist only on the forgot/reset-password pages; everything else uses the cookie-based server client (`@supabase/ssr`) and the proxy session refresh (`src/proxy.ts`). | `restore.ps1 -IncludeAuth` (see `auth-migration.md`) |
| **Storage** | 5 buckets (`scripts/provision-storage.ts`, `src/lib/storage.ts`): `career-resumes` (private), `vendor-documents` (private), `user-avatars` (private), `blog-media` (public), `product-images` (public). All access is server-side with the secret key; no browser policies. | `storage-migration.mjs` |
| **Edge Functions / Realtime / DB webhooks** | None in the repo (no `supabase/functions`, no `.channel()`, no `functions.invoke`, no `supabase_functions` hooks). Confirm in the dashboard that none were created by hand (the audit reports publications and webhook triggers). | n/a |
| **Cron / scheduled jobs** | No `pg_cron`. `vercel.json` has `"crons": []`. Scheduled work is HTTP: `/api/cron/tradeindia` (and `indiamart`) guarded by `CRON_SECRET`, run by an external scheduler against the app URL. They use whichever project the app is switched to. Lead webhooks (`coachinpromo`, `giftaguru`, `printkee`) also call the app and so follow the switch. | follows the app switch |
| **Other integrations touching the project** | Resend, IndiaMART, TradeIndia use their own credentials, independent of Supabase. The CSP allows `https://*.supabase.co` (covers Mumbai). Auth emails (recovery) are sent by Supabase Auth: SMTP/template/redirect settings live in the dashboard. | manual (section 4, step 6) |
| **Scripts reading Supabase env** | `provision-storage.ts`, `provision-auth-users.ts`, `upload-product-images.ts`, `migrate-mongodb/*`, `prisma.config.ts` (`DIRECT_URL`), staging tests. They read the plain names (= Tokyo). Run them against Mumbai only through `with-mumbai-env.mjs`. | n/a |

### Environment variables discovered (names only)

| Variable | Scope | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | browser-safe | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | browser-safe | publishable (anon-equivalent) key |
| `SUPABASE_SECRET_KEY` | server only | secret key: admin Auth + Storage |
| `DATABASE_URL` | server only | pooled Postgres (6543) for Prisma at runtime |
| `DIRECT_URL` | server/tools | session/direct Postgres (5432) for Prisma Migrate and tools |
| `NEXT_PUBLIC_APP_URL` | browser-safe | app origin |
| `RESEND_API_KEY`, `CONTACT_EMAIL_FROM/TO`, `CAREERS_NOTIFICATION_EMAILS/FROM`, `CAREERS_ADMIN_PIN_HASH` | server | email |
| `IP_HASH_SALT`, `CRON_SECRET` | server | abuse protection / cron auth |
| `INTEGRATIONS_ENABLED`, `ENABLE_INDIAMART_SYNC`, `INDIAMART_API_KEY`, `TRADEINDIA_*`, `COACHINGPROMO_API_KEY` | server | lead integrations |
| `LEGACY_MONGODB_URI/DATABASE`, `MIGRATION_REPORT_DIR` | tools | legacy Mongo top-up |
| `ALLOW_PRODUCTION_WRITE` | tools (guard) | write guard in `scripts/lib/safe-write-target.ts` |

### New variables added (all empty; Tokyo variables untouched)

`SUPABASE_ACTIVE_PROJECT=tokyo` · `SUPABASE_MUMBAI_CUTOVER_APPROVED=` · `NEXT_PUBLIC_SUPABASE_URL_MUMBAI` ·
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY_MUMBAI` · `SUPABASE_SECRET_KEY_MUMBAI` · `DATABASE_URL_MUMBAI` (pooled 6543, runtime) ·
`SUPABASE_DB_URL_MUMBAI` (direct/session 5432, tools). Added to `.env.example`, `.env.local.example` and your local `.env`
(git-ignored; I never read or printed its values). `.gitignore` also excludes `backups/`, `reports/`, `.env.staging/.mumbai/.production`.
**Production environment variables were not changed.**

---

## 2. What the tools do and do not cover

A `pg_dump` of the database does **not** carry: Storage files (the `storage.objects` rows are only metadata), Edge
Functions, Auth/SMTP/provider settings, JWT secret, redirect URLs, email templates, project settings, secrets or custom roles.

| File | Purpose |
|---|---|
| `audit.mjs` | Read-only inventory of any project (objects, row counts, RLS, grants, Auth counts, buckets) + optional `--code-scan` |
| `backup.ps1` | Read-only dump of Tokyo: extensions, schema, data, optional `auth.users/identities` + manifest with SHA-256 |
| `restore.ps1` | Plan-by-default, staged, single-transaction, re-runnable restore into Mumbai; refuses non-empty/unknown targets; never deletes |
| `verify.mjs` | Tokyo vs Mumbai: objects, definitions, RLS, grants, row counts, per-table content checksums, sequences, FK orphans, Auth, bucket metadata. Exit 1 on any failure |
| `storage-migration.mjs` | `--plan` (default) / `--apply` / `--verify` (SHA-256 of every object, private-bucket exposure test) |
| `auth-migration.md` | Auth procedure, limits, fallbacks |
| `benchmark.mjs` | Tokyo vs Mumbai latency measurements |
| `with-mumbai-env.mjs` | Runs existing scripts (e.g. `provision-storage.ts --verify`) against Mumbai |
| `selftest.mjs` | Proves audit/verify/benchmark behave correctly on two disposable local Postgres servers |
| `VERIFICATION_CHECKLIST.md` | Manual + automated acceptance checklist |

---

## 3. One-time prerequisites

1. **PostgreSQL client tools** (`pg_dump`, `psql`), same or newer major version than the Tokyo server (e.g. `scoop install postgresql`
   or the EDB installer, client only). Check: `pg_dump --version`. *(The machine this was prepared on does not have them, so
   `backup.ps1`/`restore.ps1` could be parse-checked and their helpers unit-exercised but **not run end-to-end**: see section 9.)*
2. Mumbai project created on the **same or newer Postgres major version** as Tokyo, and **empty**: do not run
   `prisma migrate deploy`, the security SQL, or `provision-*` scripts on it. The dump already carries all of that, including `_prisma_migrations`.
3. Fill **only** these in `.env` (Mumbai dashboard → Project Settings → API / Database): `NEXT_PUBLIC_SUPABASE_URL_MUMBAI`,
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY_MUMBAI`, `SUPABASE_SECRET_KEY_MUMBAI`, `DATABASE_URL_MUMBAI`, `SUPABASE_DB_URL_MUMBAI`.
   Leave `SUPABASE_ACTIVE_PROJECT=tokyo` and `SUPABASE_MUMBAI_CUTOVER_APPROVED` empty.
   URL-encode special characters in database passwords.

## 4. Step-by-step

```powershell
# 0. Prove the tooling works (disposable local databases only; never touches Supabase)
node scripts/supabase-migration/selftest.mjs

# 1. Audit Tokyo (read-only) and keep the report
node --env-file=.env scripts/supabase-migration/audit.mjs --code-scan

# 2. Back up Tokyo (read-only on Tokyo). Writes scripts\supabase-migration\backups\<ts>\
powershell -ExecutionPolicy Bypass -File scripts/supabase-migration/backup.ps1 -IncludeAuth

# 3. PLAN the restore (no writes): checks backup hashes, destination identity, versions, emptiness
powershell -ExecutionPolicy Bypass -File scripts/supabase-migration/restore.ps1 -BackupDir scripts\supabase-migration\backups\<ts> -IncludeAuth

# 4. Apply to Mumbai (only after you've read the plan output and approved)
powershell -ExecutionPolicy Bypass -File scripts/supabase-migration/restore.ps1 -BackupDir scripts\supabase-migration\backups\<ts> -IncludeAuth -Apply

# 5. Storage: plan, copy, then verify bytes
node --env-file=.env scripts/supabase-migration/storage-migration.mjs
node --env-file=.env scripts/supabase-migration/storage-migration.mjs --apply
node --env-file=.env scripts/supabase-migration/storage-migration.mjs --verify

# 6. Mumbai dashboard settings (manual, not in any dump): see auth-migration.md "Settings you must recreate"

# 7. Database verification: every check must PASS
node --env-file=.env scripts/supabase-migration/verify.mjs

# 8. Mumbai storage configuration drift check using the app's own spec
node --env-file=.env scripts/supabase-migration/with-mumbai-env.mjs -- npx tsx scripts/provision-storage.ts --verify

# 9. Work through VERIFICATION_CHECKLIST.md against a Mumbai PREVIEW deployment (section 5)

# 10. Measure (run from the network your users/servers are on)
node --env-file=.env scripts/supabase-migration/benchmark.mjs --runs 30 --tokyo-app-url https://<tokyo-app> --mumbai-app-url https://<mumbai-preview>
```

Re-running: backup never overwrites (new folder each time); restore skips completed stages and **refuses** anything that
would merge into existing data; storage `--apply` skips objects already present and reports size conflicts without overwriting.

**Data freshness.** The restore is a snapshot. A rehearsal restore proves the process; the *final* restore must be taken
during a write freeze (step 5.3) so Mumbai contains the latest data. Because restore refuses non-empty targets, the final
run needs an empty Mumbai: either create a second fresh Mumbai project for the real run (cleanest, no deletes at all), or
empty the rehearsal one yourself. If you choose the latter, in the Mumbai SQL editor only — **destructive, Mumbai only, double-check the project ref first**:
`drop schema public cascade; create schema public;` then re-apply the default Supabase grants on `public`,
and delete the Auth users (`delete from auth.users;`) and the Storage objects/buckets you copied. A fresh project is simpler and safer.

## 5. Application switching (code is in place; Mumbai is NOT active)

`src/lib/supabase/project.ts` is the single server-side resolver for Auth URL/keys, Storage and the Prisma database URL.

* **Default = Tokyo**, using the existing variables. With the new variables unset or `SUPABASE_ACTIVE_PROJECT=tokyo`, behaviour is byte-for-byte what it was.
* **Mumbai only if all of**: `SUPABASE_ACTIVE_PROJECT=mumbai`, `SUPABASE_MUMBAI_CUTOVER_APPROVED=I_APPROVE_MUMBAI_CUTOVER`, and all four runtime `*_MUMBAI` values present and different from Tokyo's. Otherwise the app **throws at request time** (naming only the missing variable): it never silently falls back to Tokyo and never serves from a half-configured Mumbai.
* **Database + Auth + Storage switch together** (one resolver feeds `serverEnv()`, the server/admin Supabase clients, the proxy, and Prisma), so one deployment can't read Tokyo data with Mumbai identities. API routes, cron routes, lead webhooks and server actions all go through these, so they follow the selection.
* **Sessions never mix**: Supabase auth cookies are named after the project ref (`sb-<ref>-auth-token`); a Tokyo cookie is never sent to Mumbai as a valid session. After switching, everyone signs in once more (also because the JWT secret differs). On rollback, Tokyo cookies still in browsers become valid again until they expire.
* **Browser** receives only URL + publishable key as props from a server component (`forgot-password`, `reset-password`); it has no `NEXT_PUBLIC_*_MUMBAI` lookup and never sees the secret key or DB URL.

To exercise Mumbai **without** touching production, set the four-variable set plus `SUPABASE_ACTIVE_PROJECT=mumbai` and the approval token in a **Preview** deployment's (or local `.env.local`) environment only.

### Cutover (only when you explicitly approve)

1. Pre-checks: `verify.mjs` green, storage `--verify` green, `VERIFICATION_CHECKLIST.md` complete on a Mumbai preview, Auth dashboard settings recreated, benchmark numbers recorded.
2. Freeze writes: put the app in maintenance, set `INTEGRATIONS_ENABLED=false`, pause external webhooks/cron callers (TradeIndia, IndiaMART, Coachingpromo, Giftaguru, Printkee).
3. Final snapshot into an empty Mumbai (section 4 steps 2–8), `verify.mjs` green again.
4. In the hosting provider's **Production** variables: add the Mumbai values, then set `SUPABASE_ACTIVE_PROJECT=mumbai` and `SUPABASE_MUMBAI_CUTOVER_APPROVED=I_APPROVE_MUMBAI_CUTOVER`; redeploy. Consider moving the function region next to the database (e.g. Vercel `regions: ["bom1"]` in `vercel.json`, *not* changed here). The app server's distance to the DB matters as much as the DB region.
5. Smoke test (checklist sections A–D), re-enable integrations, lift maintenance.
6. **Keep Tokyo, unchanged, for at least 14 days.** Never delete it as part of this work.

## 6. Rollback

* **Before cutover**: nothing to undo. Mumbai is unused; Tokyo is unmodified. Discard the backup folder securely when done.
* **During/after cutover**: set `SUPABASE_ACTIVE_PROJECT=tokyo` (or remove it), leave Tokyo variables as they are, redeploy. The app is back on Tokyo within one deploy; Tokyo sessions in browsers resume.
* **Data written to Mumbai after cutover is not in Tokyo.** If the window was short and writes were few, re-enter them. For a longer window, export the Mumbai-only rows (compare with `audit.mjs --target mumbai` row counts / by `created_at`) and load them into Tokyo yourself before reopening: there is deliberately no automatic reverse sync. This is the main reason to freeze writes during cutover and to monitor early.
* Auth: users who changed their password on Mumbai will have the old password back on Tokyo.
* Storage: files uploaded to Mumbai after cutover must be copied back (`storage-migration.mjs` has no reverse mode by design; swap the variable roles via a scratch `.env` if you need it, after review).

## 7. Performance comparison

`benchmark.mjs` reports connect time, `SELECT 1`, a simple list query, a join/aggregate, temp-table insert/update (rolled back,
so no data is created) and `/api/health` timings for the two app URLs, as min/p50/p95/max over N runs. It measures from
where it is run. No improvement should be claimed unless these numbers, taken from the users'/servers' network, show it.

## 8. Values you must fill in manually

| Where | Value |
|---|---|
| `.env` (local) | the five Mumbai variables in section 3 |
| Hosting provider **Preview** env (for testing) | the Mumbai variables + `SUPABASE_ACTIVE_PROJECT=mumbai` + approval token |
| Hosting provider **Production** env (at cutover only) | same, when you approve |
| Mumbai dashboard → Auth → URL Configuration | Site URL = `NEXT_PUBLIC_APP_URL`; redirect URLs including `<app>/auth/callback` (and your preview origins) |
| Mumbai dashboard → Auth → Providers/SMTP/Templates | mirror Tokyo (email provider on, **sign-ups off** if Tokyo has them off, SMTP, templates, password rules, rate limits, JWT expiry) |
| Mumbai dashboard → Database | extensions you rely on; any custom roles reported by `backup.ps1` |
| Mumbai dashboard → API | confirm Data API exposure matches Tokyo (the app doesn't use it) |
| Tokyo/Mumbai dashboards | confirm no Edge Functions, webhooks or Realtime publications exist beyond what `audit.mjs` shows |
| External schedulers | no change needed: they call the app URL, which follows the switch |

## 9. What was verified here, and what was not

Verified (run locally, no Supabase contact): `tsc --noEmit` clean; eslint clean on changed files; resolver logic checks
(default Tokyo, typo rejected, approval required, missing var named without leaking values, Tokyo-as-Mumbai refused);
`selftest.mjs` passes 12 checks (verify fails on empty destination, passes after faithful copy, catches a changed row,
a private bucket made public, missing rows, refuses same source/destination; audit/benchmark run and leave no residue; storage tool refuses same URL); PowerShell scripts parse and their URL/env helpers behave; no secrets in tracked files.

**Not verified** (cannot be from here, say so before relying on them): `backup.ps1`/`restore.ps1` against real databases
(no `pg_dump`/`psql`/Docker installed here); `storage-migration.mjs` against real Storage APIs; the full Next.js build and the
repo's vitest suite (the vitest runner in this environment fails on even a trivial test before reaching any code, with or without these changes, so
the new `tests/supabase-project.test.ts` could only be type-checked, linted and its logic checked by an equivalent script).
Run `npm run check` and `npm test` on your machine. The first real run is the Mumbai rehearsal in section 4, which is safe to repeat.

**The migration is not successful until `verify.mjs`, `storage-migration.mjs --verify` and the checklist all pass.**

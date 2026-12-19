# Auth user migration: Tokyo → Mumbai

Scope: this app uses **email + password only** (no OAuth/social/magic link/MFA code paths). App users link to Auth via
`public.users.auth_user_id`, and the migration keeps those IDs.

## Supported process (preserves IDs, emails, password hashes, metadata)

Supabase stores users in `auth.users` / `auth.identities` inside your project's database. Copying those rows copies the
bcrypt password hashes, so **users keep their current passwords and no reset is needed.**

1. `backup.ps1 -IncludeAuth` dumps the data of `auth.users` and `auth.identities` (`03-auth-data.sql`; generated columns such as `confirmed_at` are recomputed by Mumbai).
2. `restore.ps1 -IncludeAuth -Apply` loads it into Mumbai **only if `auth.users` there is empty** (it refuses to merge), in a single transaction.
3. Run `verify.mjs`. The `auth` section checks: user count, identical user IDs, identical emails, **identical password-hash fingerprint**, identical
   user/app metadata, confirmed/banned counts, identities per provider, and that every `public.users.auth_user_id` exists in Mumbai `auth.users`.
   (It compares aggregate fingerprints only; no email or hash is ever printed.)
4. Recreate the dashboard settings below.

The backup folder then contains password hashes: keep it private, never commit it (it is git-ignored), delete it securely after cutover.

## What cannot be carried over (unavoidable)

| Item | Consequence |
|---|---|
| **JWT signing secret differs per project** | All existing sessions/refresh tokens are invalid on Mumbai. Every user must **sign in once** after cutover. Their *passwords still work*. |
| Outstanding recovery/confirmation links and OTPs | Invalid after cutover; users request a new recovery link. |
| `auth.sessions`, `auth.refresh_tokens`, `auth.mfa_*`, one-time tokens, audit log | Not copied. The app uses no MFA; confirm none are enabled in Tokyo (Auth → MFA). |
| Anon/publishable/secret API keys | New per project; the app reads them from env (`*_MUMBAI`). |

## Settings you must recreate in the Mumbai dashboard (not in any database dump)

Authentication → **URL Configuration**: Site URL = your app origin; Redirect URLs must include `https://<app>/auth/callback`
(the recovery flow uses `…/auth/callback?next=/crm/reset-password`) and any preview origins you test on.
Authentication → **Providers**: Email enabled; **sign-ups disabled if Tokyo has them disabled** (users are provisioned by admins via the Admin API);
no external OAuth providers are used by the code, but check Tokyo's list and mirror anything enabled.
Authentication → **SMTP / Email templates**: custom SMTP sender, recovery template, subject lines.
Authentication → **Password / rate limits / session / JWT expiry** settings.
Project settings → anything custom (CAPTCHA, network restrictions, custom domain).

## If the SQL copy fails (e.g. auth schema versions differ)

The restore stage is a single transaction: a failure leaves Mumbai's `auth.users` empty. Options, in order of preference:

1. **Admin API with hashes**: export `id, email, encrypted_password, email_confirmed_at, raw_user_meta_data, raw_app_meta_data` from Tokyo with SQL, then for each user call
   `supabase.auth.admin.createUser({ id, email, password_hash, email_confirm: true, user_metadata, app_metadata })` against Mumbai.
   `password_hash` accepts the bcrypt hash, so passwords are preserved and IDs are kept via `id`. (The Admin API on Tokyo cannot return hashes, which is why SQL is the source.)
2. **Last resort: `scripts/provision-auth-users.ts` via `with-mumbai-env.mjs`.** It creates Auth users for `public.users` rows, but it
   **cannot preserve passwords, and may assign new Auth IDs**, which would require re-linking `users.auth_user_id`. This forces password resets for everyone.
   Use only if options above are impossible, tell users first, and re-run `verify.mjs`.

## Testing Auth on Mumbai (checklist section C)

Sign in as an admin and as a non-admin; wrong password rejected; disabled user rejected; sign out; forgot-password email arrives from the
configured SMTP and the link lands on `/crm/reset-password`; password change works; the user's lead permissions are unchanged.

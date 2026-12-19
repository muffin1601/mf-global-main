#!/usr/bin/env node
// Self-test of audit.mjs / verify.mjs against TWO DISPOSABLE LOCAL Postgres servers (embedded-postgres).
// Never touches Supabase. Run: node scripts/supabase-migration/selftest.mjs
// "Tokyo" = migrated schema + seed rows + stand-in auth/storage schemas. "Mumbai" = migrated schema, empty.
// The restore is simulated with row copies (pg_dump/psql are not needed for this test); the tools under test are
// verify.mjs (must FAIL on the empty destination, PASS after the copy, FAIL again after tampering) and audit.mjs.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { rmSync } from "node:fs";
import pg from "pg";
import { startTestDatabase } from "../test-db.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const reports = join(here, "reports-selftest");
let failures = 0;
const expect = (name, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failures++; };
const run = (script, env, extra = []) => spawnSync(process.execPath, [join(here, script), "--out", reports, ...extra], { env: { ...process.env, ...env }, encoding: "utf8" });

const withClient = async (url, fn) => { const c = new pg.Client({ connectionString: url }); await c.connect(); try { return await fn(c); } finally { await c.end(); } };

const tokyo = await startTestDatabase();
process.env.TEST_DB_PORT = ""; // force a different free port for the second server
delete process.env.TEST_DB_PORT;
const mumbai = await startTestDatabase();
try {
  // Stand-ins for Supabase-managed schemas so the Auth and Storage checks are exercised.
  const supabaseSchemas = `
    create schema auth; create schema storage;
    create table auth.users (id uuid primary key, email text, encrypted_password text, email_confirmed_at timestamptz, banned_until timestamptz, raw_user_meta_data jsonb, raw_app_meta_data jsonb);
    create table auth.identities (id uuid primary key, user_id uuid references auth.users(id), provider text);
    create table storage.buckets (id text primary key, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, metadata jsonb);`;
  for (const db of [tokyo, mumbai]) await withClient(db.url, (c) => c.query(supabaseSchemas));

  const U1 = "11111111-1111-4111-8111-111111111111", U2 = "22222222-2222-4222-8222-222222222222";
  await withClient(tokyo.url, async (c) => {
    await c.query(`insert into auth.users values ('${U1}','a@example.test','$2a$10$hash1',now(),null,'{"n":1}','{"provider":"email"}'),('${U2}','b@example.test','$2a$10$hash2',now(),null,'{}','{}')`);
    await c.query(`insert into auth.identities values (gen_random_uuid(),'${U1}','email'),(gen_random_uuid(),'${U2}','email')`);
    await c.query(`insert into storage.buckets values ('career-resumes',false,5242880,'{application/pdf}'),('blog-media',true,5242880,'{image/png}')`);
    await c.query(`insert into storage.objects(bucket_id,name,metadata) values ('career-resumes','a.pdf','{"size":10}'),('blog-media','b.png','{"size":20}')`);
    await c.query(`insert into users(id,user_id,name,email,auth_user_id,updated_at) values (gen_random_uuid(),'U-1','Alice','a@example.test','${U1}',now()),(gen_random_uuid(),'U-2','Bob','b@example.test','${U2}',now())`);
    await c.query(`insert into leads(id,name,company,phone,created_by_id,updated_at) select gen_random_uuid(),'Lead '||g,'Co '||g,'9000000'||lpad(g::text,3,'0'),(select id from users where user_id='U-1'),now() from generate_series(1,25) g`);
    await c.query(`insert into lead_assignments(id,lead_id,user_id) select gen_random_uuid(),l.id,(select id from users where user_id='U-2') from leads l limit 5`);
  });

  const env = { DIRECT_URL: tokyo.url, SUPABASE_DB_URL_MUMBAI: mumbai.url };

  // 1) empty destination must FAIL verification
  let r = run("verify.mjs", env);
  expect("verify FAILS against an empty destination", r.status === 1);
  expect("verify output never contains the connection password", !/:test@/.test(r.stdout + r.stderr));

  // 2) simulated restore: copy every table (session_replication_role=replica skips FK ordering/triggers), then sequences
  await withClient(tokyo.url, (src) => withClient(mumbai.url, async (dst) => {
    await dst.query("set session_replication_role = replica");
    // The stand-in destination was created with `prisma migrate deploy`; a real Mumbai project must NOT be (see guide).
    await dst.query("delete from _prisma_migrations");
    const tables = (await src.query(`select quote_ident(schemaname)||'.'||quote_ident(tablename) t from pg_tables where schemaname in ('public','auth','storage') order by 1`)).rows.map((x) => x.t);
    for (const t of tables) {
      // Columns are copied as text so timestamps keep microsecond precision (like COPY does).
      const colNames = (await src.query(`select a.attname::text n from pg_attribute a where a.attrelid='${t}'::regclass and a.attnum>0 and not a.attisdropped and a.attgenerated='' order by a.attnum`)).rows.map((x) => x.n);
      const rows = (await src.query(`select ${colNames.map((c) => `"${c}"::text as "${c}"`).join(",")} from ${t}`)).rows; if (!rows.length) continue;
      for (const row of rows) await dst.query(`insert into ${t} (${colNames.map((c) => `"${c}"`).join(",")}) values (${colNames.map((_, i) => `$${i + 1}`).join(",")}) on conflict do nothing`, colNames.map((c) => row[c]));
    }
  }));
  r = run("verify.mjs", env);
  if (r.status !== 0) console.log(r.stdout.split("\n").filter((l) => l.startsWith("FAIL")).join("\n"));
  expect("verify PASSES after a faithful copy", r.status === 0);

  // 3) tamper: a changed row, a deleted row, and a public bucket flipped must each be caught
  await withClient(mumbai.url, async (c) => {
    await c.query(`update leads set remarks='tampered' where id=(select id from leads order by id limit 1)`);
    await c.query(`update storage.buckets set public=true where id='career-resumes'`);
  });
  r = run("verify.mjs", env);
  expect("verify catches a modified row (checksum) and an exposed private bucket", r.status === 1 && /FAIL.*leads content checksum/.test(r.stdout) && /FAIL.*career-resumes exists with same visibility/.test(r.stdout));
  await withClient(mumbai.url, async (c) => { await c.query(`delete from lead_assignments`); });
  r = run("verify.mjs", env, ["--no-checksums"]);
  expect("verify catches missing rows (row counts)", r.status === 1 && /FAIL.*lead_assignments row count/.test(r.stdout));

  // 4) audit works and is read-only
  r = run("audit.mjs", { ...env }, ["--target", "tokyo"]);
  expect("audit runs on Tokyo stand-in and lists tables", r.status === 0 && /public\.leads/.test(r.stdout));
  r = run("audit.mjs", { ...env }, ["--target", "mumbai", "--no-checksums"]);
  expect("audit runs on Mumbai stand-in", r.status === 0);
  const rows = await withClient(tokyo.url, async (c) => (await c.query("select count(*)::int n from leads")).rows[0].n);
  expect("source data untouched (25 leads)", rows === 25);

  // 5) identical URLs are refused
  r = run("verify.mjs", { DIRECT_URL: tokyo.url, SUPABASE_DB_URL_MUMBAI: tokyo.url });
  expect("verify refuses source == destination", r.status === 2 && /same database/.test(r.stderr));

  // 6) benchmark runs (read-only + rolled-back temp-table writes) and leaves data alone
  r = run("benchmark.mjs", env, ["--runs", "5"]);
  expect("benchmark runs against both stand-ins and reports Tokyo + Mumbai", r.status === 0 && /Tokyo/.test(r.stdout) && /Mumbai/.test(r.stdout));
  expect("benchmark left no rows or tables behind", await withClient(mumbai.url, async (c) => (await c.query("select count(*)::int n from pg_tables where tablename='_latency_probe'")).rows[0].n === 0));

  // 7) storage tool refuses identical source/destination before any network call
  r = run("storage-migration.mjs", { NEXT_PUBLIC_SUPABASE_URL: "https://same.supabase.co", NEXT_PUBLIC_SUPABASE_URL_MUMBAI: "https://same.supabase.co", SUPABASE_SECRET_KEY: "x", SUPABASE_SECRET_KEY_MUMBAI: "y" }, ["--apply"]);
  expect("storage-migration refuses source == destination", r.status === 2 && /identical/.test(r.stderr));
} finally {
  await tokyo.server.stop(); await mumbai.server.stop();
  rmSync(reports, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} self-test check(s) FAILED` : "\nall self-tests passed");
process.exit(failures ? 1 : 0);

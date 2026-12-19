#!/usr/bin/env node
// Compares Tokyo (source) with Mumbai (destination). Read-only on BOTH sides. Exit code 0 only if every check passes.
//   node --env-file=.env scripts/supabase-migration/verify.mjs [--no-checksums] [--skip-auth] [--skip-storage-meta] [--out dir]
// Source: DIRECT_URL (or DATABASE_URL).  Destination: SUPABASE_DB_URL_MUMBAI.
// Storage FILE CONTENTS are verified by storage-migration.mjs --verify (byte hashes); here only bucket metadata/counts.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, dbUrlFor, hostOf, connect, snapshot, foreignKeyOrphans, setDiff, assertDistinctTargets } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = parseArgs();
const results = [];
const check = (area, name, ok, detail = "") => { results.push({ area, name, ok: !!ok, detail }); };
const list = (arr) => arr.slice(0, 8).join("; ") + (arr.length > 8 ? ` ... (+${arr.length - 8} more)` : "");

function compareSets(area, name, a, b) {
  const d = setDiff(a, b);
  check(area, `${name}: ${a.length} source / ${b.length} destination`, !d.missing.length && !d.extra.length,
    [d.missing.length && `missing in Mumbai: ${list(d.missing)}`, d.extra.length && `unexpected in Mumbai: ${list(d.extra)}`].filter(Boolean).join(" | "));
}

async function main() {
  const src = dbUrlFor("tokyo"), dst = dbUrlFor("mumbai");
  assertDistinctTargets(src.url, dst.url);
  console.log(`Source (Tokyo) host ${hostOf(src.url)} -> Destination (Mumbai) host ${hostOf(dst.url)}; both READ ONLY.`);
  const a = await connect(src.url), b = await connect(dst.url);
  try {
    const opts = { checksums: !args["no-checksums"] };
    const [S, D] = [await snapshot(a, opts), await snapshot(b, opts)];
    // Supabase-managed helper present on every new project; not part of the application.
    for (const snap of [S, D]) snap.functions = snap.functions.filter((f) => !f.startsWith("public.rls_auto_enable("));

    // --- schema objects
    compareSets("schema", "application schemas", S.appSchemas, D.appSchemas);
    compareSets("schema", "extensions (by name)", S.extensionNames, D.extensionNames);
    compareSets("schema", "tables", S.tables.map((t) => t.name), D.tables.map((t) => t.name));
    compareSets("schema", "columns (type/null/default)", S.columns, D.columns);
    compareSets("schema", "constraints (PK/FK/unique/check)", S.constraints, D.constraints);
    compareSets("schema", "indexes", S.indexes, D.indexes);
    compareSets("schema", "functions (definition hash)", S.functions, D.functions);
    compareSets("schema", "triggers (definition hash)", S.triggers, D.triggers);
    compareSets("schema", "views/materialized views", S.views, D.views);
    compareSets("schema", "enum types", S.enums, D.enums);
    compareSets("schema", "sequences", S.sequences.map((x) => x.name), D.sequences.map((x) => x.name));
    if (S.cronJobs || D.cronJobs) compareSets("schema", "pg_cron jobs", S.cronJobs ?? [], D.cronJobs ?? []);
    compareSets("schema", "publications (Realtime)", S.publications, D.publications);
    if (S.prismaMigrations) compareSets("schema", "applied Prisma migrations", S.prismaMigrations, D.prismaMigrations ?? []);

    // --- security
    compareSets("security", "RLS policies", S.policies, D.policies);
    compareSets("security", "table grants for anon/authenticated/service_role", S.grants, D.grants);
    const dMap = new Map(D.tables.map((t) => [t.name, t]));
    const rlsDrift = S.tables.filter((t) => { const x = dMap.get(t.name); return x && (x.rls !== t.rls || x.forceRls !== t.forceRls); }).map((t) => t.name);
    check("security", "RLS enabled/forced flags identical on every table", !rlsDrift.length, rlsDrift.length ? `differs: ${list(rlsDrift)}` : "");
    const publicNoRls = D.tables.filter((t) => t.name.startsWith("public.") && !t.rls).map((t) => t.name);
    check("security", "no public table in Mumbai has RLS disabled", !publicNoRls.length, list(publicNoRls));
    const exposed = D.grants.filter((g) => /^(anon|authenticated):/.test(g));
    const exposedSrc = S.grants.filter((g) => /^(anon|authenticated):/.test(g));
    check("security", `anon/authenticated table grants not broader than Tokyo (${exposedSrc.length} -> ${exposed.length})`, exposed.length <= exposedSrc.length);

    // --- data
    for (const t of S.tables) {
      const x = dMap.get(t.name);
      check("rows", `${t.name} row count`, x && x.rows === t.rows, x ? `${t.rows} -> ${x.rows}` : "table missing");
      if (opts.checksums && x) check("rows", `${t.name} content checksum`, x.checksum === t.checksum, x.checksum === t.checksum ? "" : "row contents differ");
    }
    const sMap = new Map(D.sequences.map((x) => [x.name, x.lastValue]));
    for (const s of S.sequences) {
      const dv = sMap.get(s.name);
      const ok = s.lastValue === null || (dv !== null && dv !== undefined && BigInt(dv) >= BigInt(s.lastValue));
      check("sequences", `${s.name} not behind source (${s.lastValue} -> ${dv})`, ok);
    }
    const orphans = (await foreignKeyOrphans(b)).filter((o) => o.orphans > 0);
    check("integrity", `no orphan rows for any foreign key in Mumbai (${(await foreignKeyOrphans(a)).filter((o) => o.orphans > 0).length} orphan FKs in Tokyo for reference)`, !orphans.length, orphans.map((o) => `${o.fk}=${o.orphans}`).join("; "));
    check("integrity", "all constraints validated in Mumbai", !D.notValidatedConstraints.length, list(D.notValidatedConstraints));

    // --- auth
    if (!args["skip-auth"]) {
      if (!S.auth || !D.auth) check("auth", "auth.users readable on both sides", false, "run with the postgres role / session-mode URL");
      else {
        check("auth", `user count ${S.auth.users} -> ${D.auth.users}`, S.auth.users === D.auth.users);
        check("auth", "user IDs identical", S.auth.ids === D.auth.ids);
        check("auth", "emails identical", S.auth.emails === D.auth.emails);
        check("auth", `password hashes identical (${S.auth.with_password} -> ${D.auth.with_password}); users keep their passwords`, S.auth.pwhashes === D.auth.pwhashes);
        check("auth", "user/app metadata identical", S.auth.metadata === D.auth.metadata);
        check("auth", `confirmed/banned counts identical (${S.auth.confirmed}/${S.auth.banned})`, S.auth.confirmed === D.auth.confirmed && S.auth.banned === D.auth.banned);
        check("auth", `identities by provider identical (${JSON.stringify(S.auth.identities)})`, JSON.stringify(S.auth.identities) === JSON.stringify(D.auth.identities));
      }
      try {
        const r = await b.query(`select count(*)::int n from public.users u where u.auth_user_id is not null and not exists (select 1 from auth.users a where a.id=u.auth_user_id)`);
        check("auth", "every public.users.auth_user_id exists in Mumbai auth.users", r.rows[0].n === 0, `${r.rows[0].n} unlinked`);
      } catch { check("auth", "public.users.auth_user_id link check", false, "query failed"); }
    }

    // --- storage metadata
    if (!args["skip-storage-meta"]) {
      if (!S.storage || !D.storage) check("storage", "storage schema readable on both sides", false);
      else {
        const dB = new Map(D.storage.buckets.map((x) => [x.id, x]));
        for (const bk of S.storage.buckets) {
          const x = dB.get(bk.id);
          check("storage", `bucket ${bk.id} exists with same visibility (${bk.public ? "public" : "PRIVATE"})`, x && x.public === bk.public, x ? "" : "bucket missing");
          if (x) {
            check("storage", `bucket ${bk.id} limits/MIME types identical`, x.fileSizeLimit === bk.fileSizeLimit && x.allowedMimeTypes === bk.allowedMimeTypes);
            check("storage", `bucket ${bk.id} objects ${bk.objects} -> ${x.objects}, bytes ${bk.bytes} -> ${x.bytes}`, x.objects === bk.objects && x.bytes === bk.bytes);
          }
        }
        compareSets("storage", "storage.objects policies", S.storage.policies, D.storage.policies);
        const nowPublic = D.storage.buckets.filter((x) => x.public && !S.storage.buckets.find((s) => s.id === x.id && s.public)).map((x) => x.id);
        check("storage", "no bucket is public in Mumbai that is private in Tokyo", !nowPublic.length, list(nowPublic));
      }
    }
  } finally { await a.closeSafely(); await b.closeSafely(); }

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  [${r.area}] ${r.name}${r.ok || !r.detail ? "" : `  -> ${r.detail}`}`);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  const outDir = args.out ?? join(here, "reports");
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `verify-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify({ passed: !failed.length, results }, null, 2));
  console.log(`Report written: ${relative(process.cwd(), file)}`);
  if (failed.length) { console.log("RESULT: FAILED. Do NOT mark the migration successful or switch traffic."); process.exit(1); }
  console.log("RESULT: database checks passed. Storage file hashes (storage-migration.mjs --verify) and the manual checklist are still required.");
}
main().catch((e) => { console.error("verify failed:", String(e?.message ?? e)); process.exit(2); });

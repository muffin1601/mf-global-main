#!/usr/bin/env node
// Read-only inventory of a Supabase project's database objects, Auth and Storage metadata.
//   node --env-file=.env scripts/supabase-migration/audit.mjs                 (Tokyo: DIRECT_URL)
//   node --env-file=.env scripts/supabase-migration/audit.mjs --target mumbai (SUPABASE_DB_URL_MUMBAI)
// Options: --no-checksums  skip per-table content checksums   --out <dir>  report directory   --code-scan  also scan the repo
// Output: console summary + JSON (names, counts, hashes only; never credentials or row data).
import { mkdirSync, writeFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, dbUrlFor, hostOf, connect, snapshot, foreignKeyOrphans } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = parseArgs();
const target = args.target ?? "tokyo";
const outDir = args.out ?? join(here, "reports");

function codeScan(root) {
  // Reports WHERE hardcoded project refs / key-shaped strings live, never the matched text.
  const findings = [];
  const skip = new Set(["node_modules", ".next", ".git", "generated", "reports", "backups", "migration-data", "test-artifacts"]);
  const patterns = [
    [/https:\/\/[a-z0-9]{20}\.supabase\.co/i, "hardcoded Supabase project URL"],
    [/\bsb_secret_[A-Za-z0-9_-]{16,}/, "secret key literal"],
    [/\bsb_publishable_[A-Za-z0-9_-]{16,}/, "publishable key literal"],
    [/\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./, "JWT-shaped literal (legacy anon/service key?)"],
    [/postgres(ql)?:\/\/[^\s'"`]+:[^\s'"`@]{3,}@[^\s'"`]*supabase/i, "database URL with password"],
  ];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (skip.has(name)) continue;
      const p = join(dir, name), st = statSync(p);
      if (st.isDirectory()) { walk(p); continue; }
      if (!/\.(ts|tsx|js|mjs|cjs|json|md|sql|ps1|yml|yaml|toml|env|example)$/.test(name) || st.size > 2_000_000 || name.startsWith(".env") && !name.endsWith("example")) continue;
      readFileSync(p, "utf8").split(/\r?\n/).forEach((line, i) => {
        for (const [re, what] of patterns) if (re.test(line)) findings.push({ file: relative(root, p).replace(/\\/g, "/"), line: i + 1, what });
      });
    }
  };
  walk(root);
  return findings;
}

async function main() {
  const { name, url } = dbUrlFor(target);
  console.log(`Auditing ${target} (host ${hostOf(url)}, via ${name}) in a READ ONLY transaction...`);
  const client = await connect(url);
  try {
    const snap = await snapshot(client, { checksums: !args["no-checksums"] });
    const orphans = await foreignKeyOrphans(client);
    const report = { target, host: hostOf(url), ...snap, foreignKeyOrphans: orphans.filter((o) => o.orphans > 0) };
    if (args["code-scan"]) report.codeScan = codeScan(join(here, "..", ".."));

    console.log(`\nPostgres ${snap.serverVersion}; application schemas: ${snap.appSchemas.join(", ") || "(none)"}`);
    console.log(`Extensions (${snap.extensions.length}): ${snap.extensionNames.join(", ")}`);
    const counts = { tables: snap.tables.length, columns: snap.columns.length, constraints: snap.constraints.length, indexes: snap.indexes.length, functions: snap.functions.length, triggers: snap.triggers.length, "views/matviews": snap.views.length, enums: snap.enums.length, sequences: snap.sequences.length, "RLS policies": snap.policies.length, "grants (anon/authenticated/service_role)": snap.grants.length, "cron jobs": snap.cronJobs?.length ?? "n/a (pg_cron not installed)", publications: snap.publications.length };
    console.table(counts);
    console.log("Row counts:");
    console.table(snap.tables.map((t) => ({ table: t.name, rows: t.rows, RLS: t.rls ? "on" : "OFF", forced: t.forceRls ? "yes" : "no" })));
    const noRls = snap.tables.filter((t) => !t.rls && t.name.startsWith("public.")).map((t) => t.name);
    if (noRls.length) console.log(`WARNING: public tables without RLS: ${noRls.join(", ")}`);
    if (snap.auth) console.log(`Auth: ${snap.auth.users} users (${snap.auth.with_password} with password hash, ${snap.auth.confirmed} confirmed, ${snap.auth.banned} banned); identities by provider: ${JSON.stringify(snap.auth.identities)}`);
    else console.log("Auth: auth.users not readable with this role");
    if (snap.storage) { console.log("Storage buckets:"); console.table(snap.storage.buckets); console.log(`Storage policies on storage.objects: ${snap.storage.policies.length}`); }
    console.log(`Foreign keys with orphan rows: ${report.foreignKeyOrphans.length}`);
    console.log(`Prisma migrations applied: ${snap.prismaMigrations?.length ?? "n/a"}`);
    if (report.codeScan) console.log(`Code scan: ${report.codeScan.length} finding(s)` + (report.codeScan.length ? "\n" + report.codeScan.map((f) => `  ${f.file}:${f.line} ${f.what}`).join("\n") : ""));
    console.log("\nNOT visible from SQL (check manually / with the CLI): Edge Functions (`supabase functions list`), Auth provider & SMTP settings, redirect URLs, email templates, JWT expiry, custom domains, network restrictions, Realtime settings, secrets, branching.");

    mkdirSync(outDir, { recursive: true });
    const file = join(outDir, `audit-${target}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(file, JSON.stringify(report, null, 2));
    console.log(`\nReport written: ${relative(process.cwd(), file)}`);
  } finally { await client.closeSafely(); }
}
main().catch((e) => { console.error("audit failed:", String(e?.message ?? e)); process.exit(2); });

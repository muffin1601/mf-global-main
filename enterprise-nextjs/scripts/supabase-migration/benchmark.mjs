#!/usr/bin/env node
// Measures Tokyo vs Mumbai from WHERE THIS SCRIPT RUNS. Run it from the network your users/servers are on, otherwise
// the numbers say nothing about them. Report only what is printed; no "improvement" claim without these numbers.
//   node --env-file=.env scripts/supabase-migration/benchmark.mjs [--runs 30] [--tokyo-app-url https://...] [--mumbai-app-url https://...]
// Safe for production: connections are READ ONLY except the write probe, which touches only a TEMP table inside a
// transaction that is rolled back (no application data is created or changed). Because temp tables skip the WAL, the
// write probe mostly measures network round trips; it is not a disk-throughput test.
import { performance } from "node:perf_hooks";
import { parseArgs, dbUrlFor, hostOf, connect, assertDistinctTargets } from "./lib.mjs";

const args = parseArgs();
const runs = Math.max(5, Number(args.runs ?? 30));
const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); const at = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]; return { n: s.length, minMs: +s[0].toFixed(1), p50Ms: +at(0.5).toFixed(1), p95Ms: +at(0.95).toFixed(1), maxMs: +s[s.length - 1].toFixed(1) }; };
async function time(fn, n = runs) { const out = []; for (let i = 0; i < n; i++) { const t = performance.now(); await fn(); out.push(performance.now() - t); } return stats(out); }

async function benchDb(label, url) {
  const connects = [];
  for (let i = 0; i < 5; i++) { const t = performance.now(); const c = await connect(url); connects.push(performance.now() - t); await c.closeSafely(); }
  const c = await connect(url);
  try {
    const r = { connect: stats(connects) };
    r.selectOne = await time(() => c.query("select 1"));
    r.simpleSelect = await time(() => c.query("select id, name from leads order by created_at desc limit 20").catch(() => c.query("select now()")));
    r.complexQuery = await time(() => c.query(`select l.status, count(*) c, count(distinct a.user_id) u from leads l left join lead_assignments a on a.lead_id=l.id group by l.status order by c desc`).catch(() => c.query("select count(*) from pg_class")), Math.max(5, Math.floor(runs / 3)));
    await c.closeSafely();
    const w = await connect(url, { readOnly: false });
    try {
      await w.query("begin"); await w.query("create temp table _latency_probe(id int primary key, v int) on commit drop");
      let id = 0;
      r.insert = await time(() => w.query("insert into _latency_probe values ($1, 0)", [++id]));
      r.update = await time(() => w.query("update _latency_probe set v = v + 1 where id = $1", [1 + Math.floor(Math.random() * id)]));
    } finally { await w.query("rollback").catch(() => {}); await w.end().catch(() => {}); }
    return { label, host: hostOf(url), ...r };
  } catch (e) { await c.closeSafely().catch(() => {}); throw e; }
}
async function benchApi(label, base) {
  if (!base) return null;
  const url = `${base.replace(/\/$/, "")}/api/health`;
  await fetch(url).catch(() => {}); // warm-up (TLS, cold start)
  const ok = []; let failures = 0;
  for (let i = 0; i < runs; i++) { const t = performance.now(); const res = await fetch(url).catch(() => null); const ms = performance.now() - t; if (res?.ok) ok.push(ms); else failures++; }
  return { label, url: `${new URL(url).origin}/api/health`, failures, ...(ok.length ? stats(ok) : {}) };
}

const src = dbUrlFor("tokyo"), dst = dbUrlFor("mumbai");
assertDistinctTargets(src.url, dst.url);
console.log(`Benchmark from this machine, ${runs} runs per probe. Read-only except a rolled-back TEMP-table write probe.`);
const result = { measuredAt: new Date().toISOString(), runs, database: [await benchDb("Tokyo", src.url), await benchDb("Mumbai", dst.url)], api: [await benchApi("Tokyo app", args["tokyo-app-url"]), await benchApi("Mumbai app", args["mumbai-app-url"])].filter(Boolean) };
for (const d of result.database) { console.log(`\n${d.label} (${d.host})`); console.table(Object.fromEntries(Object.entries(d).filter(([k]) => !["label", "host"].includes(k)))); }
if (result.api.length) { console.log("\nAPI /api/health"); console.table(result.api); }
console.log("\nJSON:\n" + JSON.stringify(result));
console.log("\nNote: an application server far from its database dominates page latency. Compare end-to-end API timings with the app deployed in the region next to each database.");

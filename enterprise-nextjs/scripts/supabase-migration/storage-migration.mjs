#!/usr/bin/env node
// Copies Supabase Storage buckets + objects from Tokyo (read-only) to Mumbai, and verifies BYTES, not names.
//   node --env-file=.env scripts/supabase-migration/storage-migration.mjs            plan only (default, no writes)
//   node --env-file=.env scripts/supabase-migration/storage-migration.mjs --apply    create buckets, copy missing objects
//   node --env-file=.env scripts/supabase-migration/storage-migration.mjs --verify   SHA-256 + size of every object, bucket
//                                                                                    settings, and private-bucket exposure test
// Options: --bucket <id> (repeatable via comma list)   --concurrency <n> (default 4)
// Safety: Tokyo is only ever read. Nothing is deleted on either side. Existing Mumbai objects are never overwritten
// (a size mismatch is reported as a CONFLICT). A bucket that exists in Mumbai with different visibility aborts the run;
// the script never flips a private bucket to public. Re-running is safe: objects already present with the same size are skipped.
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { parseArgs, need, hostOf } from "./lib.mjs";

const args = parseArgs();
const apply = args.apply === true, verify = args.verify === true;
const only = typeof args.bucket === "string" ? new Set(args.bucket.split(",")) : null;
const concurrency = Math.max(1, Number(args.concurrency ?? 4));
const opts = { auth: { autoRefreshToken: false, persistSession: false } };
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

async function listAll(client, bucket, prefix = "") {
  const files = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await client.storage.from(bucket).list(prefix, { limit: 100, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error(`list ${bucket}/${prefix} failed: ${error.message}`);
    for (const e of data) {
      const path = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.id === null) files.push(...await listAll(client, bucket, path)); // folder
      else if (e.name !== ".emptyFolderPlaceholder") files.push({ path, size: e.metadata?.size ?? null, mime: e.metadata?.mimetype, cache: e.metadata?.cacheControl });
    }
    if (data.length < 100) break;
  }
  return files;
}
async function download(client, bucket, path) {
  const { data, error } = await client.storage.from(bucket).download(path);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}
async function pool(items, worker) {
  let i = 0; const out = [];
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => { while (i < items.length) { const item = items[i++]; out.push(await worker(item)); } }));
  return out;
}

async function main() {
  const srcUrl = need("NEXT_PUBLIC_SUPABASE_URL"), dstUrl = need("NEXT_PUBLIC_SUPABASE_URL_MUMBAI");
  if (hostOf(srcUrl) === hostOf(dstUrl)) throw new Error("Source and destination Supabase URLs are identical. Refusing to continue.");
  const src = createClient(srcUrl, need("SUPABASE_SECRET_KEY"), opts);
  const dst = createClient(dstUrl, need("SUPABASE_SECRET_KEY_MUMBAI"), opts);
  console.log(`Storage ${verify ? "VERIFY" : apply ? "APPLY" : "PLAN"}: ${hostOf(srcUrl)} (read-only) -> ${hostOf(dstUrl)}`);

  const { data: srcBuckets, error: e1 } = await src.storage.listBuckets();
  if (e1) throw new Error(`cannot list Tokyo buckets: ${e1.message}`);
  const { data: dstBuckets, error: e2 } = await dst.storage.listBuckets();
  if (e2) throw new Error(`cannot list Mumbai buckets: ${e2.message}`);
  const dstById = new Map(dstBuckets.map((b) => [b.id, b]));
  const buckets = srcBuckets.filter((b) => !only || only.has(b.id));
  const sameMimes = (a, b) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());

  // Visibility conflicts abort BEFORE anything is written.
  for (const b of buckets) {
    const d = dstById.get(b.id);
    if (d && d.public !== b.public) throw new Error(`Bucket ${b.id}: visibility differs (Tokyo ${b.public ? "public" : "PRIVATE"}, Mumbai ${d.public ? "public" : "private"}). Fix it manually in the dashboard; this tool never changes visibility.`);
  }

  const totals = { buckets: 0, objects: 0, copied: 0, skipped: 0, conflicts: 0, missing: 0, mismatched: 0, bytes: 0, exposed: 0 };
  for (const b of buckets) {
    totals.buckets++;
    const settings = { public: b.public, fileSizeLimit: b.file_size_limit ?? undefined, allowedMimeTypes: b.allowed_mime_types ?? undefined };
    let d = dstById.get(b.id);
    if (!d) {
      console.log(`bucket ${b.id} (${b.public ? "public" : "PRIVATE"}): ${apply ? "creating in Mumbai" : verify ? "MISSING in Mumbai" : "would create in Mumbai"}`);
      if (verify) totals.missing++;
      if (apply) { const { error } = await dst.storage.createBucket(b.id, settings); if (error) throw new Error(`create bucket ${b.id} failed: ${error.message}`); d = { ...b }; }
    } else if (d.file_size_limit !== b.file_size_limit || !sameMimes(d.allowed_mime_types, b.allowed_mime_types)) {
      console.log(`bucket ${b.id}: limits/MIME allow-list differ from Tokyo${apply ? " (updating; visibility unchanged)" : ""}`);
      if (verify) totals.mismatched++;
      if (apply) { const { error } = await dst.storage.updateBucket(b.id, settings); if (error) throw new Error(`update bucket ${b.id} failed`); }
    }

    const objects = await listAll(src, b.id);
    const dstObjects = d ? new Map((await listAll(dst, b.id).catch(() => [])).map((o) => [o.path, o])) : new Map();
    console.log(`bucket ${b.id}: ${objects.length} object(s) in Tokyo, ${dstObjects.size} in Mumbai`);
    totals.objects += objects.length;

    await pool(objects, async (o) => {
      const have = dstObjects.get(o.path);
      if (verify) {
        if (!have) { totals.missing++; console.log(`  MISSING  ${b.id}/${o.path}`); return; }
        const [x, y] = await Promise.all([download(src, b.id, o.path), download(dst, b.id, o.path)]);
        if (!x || !y) { totals.mismatched++; console.log(`  UNREADABLE ${b.id}/${o.path}`); return; }
        if (x.length !== y.length || sha(x) !== sha(y)) { totals.mismatched++; console.log(`  MISMATCH ${b.id}/${o.path} (size ${x.length} vs ${y.length}, hash differs)`); }
        else { totals.bytes += x.length; }
        return;
      }
      if (have) {
        if (o.size !== null && have.size !== null && have.size !== o.size) { totals.conflicts++; console.log(`  CONFLICT ${b.id}/${o.path}: exists in Mumbai with a different size; not overwritten`); }
        else totals.skipped++;
        return;
      }
      if (!apply) { totals.copied++; return; } // "would copy" in plan mode
      const body = await download(src, b.id, o.path);
      if (!body) throw new Error(`could not download ${b.id}/${o.path} from Tokyo`);
      const { error } = await dst.storage.from(b.id).upload(o.path, body, { contentType: o.mime ?? "application/octet-stream", cacheControl: String(o.cache ?? "3600").replace(/^max-age=/, ""), upsert: false });
      if (error) throw new Error(`upload ${b.id}/${o.path} failed: ${error.message}`);
      totals.copied++; totals.bytes += body.length;
    });

    if (verify && !b.public) {
      // A private bucket must refuse anonymous reads on the public endpoint.
      for (const o of objects.slice(0, 3)) {
        const res = await fetch(`${dstUrl.replace(/\/$/, "")}/storage/v1/object/public/${b.id}/${o.path.split("/").map(encodeURIComponent).join("/")}`).catch(() => null);
        if (res && res.status === 200) { totals.exposed++; console.log(`  EXPOSED  private object readable anonymously: ${b.id}/${o.path}`); }
      }
    }
  }

  console.log("\n" + JSON.stringify(totals));
  if (verify) {
    const bad = totals.missing + totals.mismatched + totals.exposed;
    console.log(bad ? `RESULT: FAILED (${totals.missing} missing, ${totals.mismatched} mismatched, ${totals.exposed} exposed). Do not switch traffic.` : `RESULT: all ${totals.objects} object(s) match byte-for-byte (${totals.bytes} bytes hashed) and private buckets are not publicly readable.`);
    process.exit(bad ? 1 : 0);
  }
  console.log(apply ? `Done. Copied ${totals.copied}, skipped ${totals.skipped} already present, ${totals.conflicts} conflict(s). Now run with --verify.` : `Plan: ${totals.copied} object(s) would be copied, ${totals.skipped} already present, ${totals.conflicts} conflict(s). Re-run with --apply.`);
  if (totals.conflicts) process.exit(1);
}
main().catch((e) => { console.error("storage-migration failed:", String(e?.message ?? e)); process.exit(2); });

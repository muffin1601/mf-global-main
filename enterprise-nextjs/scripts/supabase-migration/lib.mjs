// Shared helpers for the Tokyo -> Mumbai migration tools. Read-only by design: every database call made through
// `connect()` runs inside a READ ONLY transaction. Nothing here prints credentials, connection strings or row data.
import pg from "pg";
import { createHash } from "node:crypto";

export const SYSTEM_SCHEMAS = [
  "information_schema", "auth", "storage", "extensions", "graphql", "graphql_public", "pgsodium", "pgsodium_masks",
  "realtime", "supabase_functions", "supabase_migrations", "vault", "pgbouncer", "net", "cron", "_realtime",
  "_analytics", "pgtle", "topology", "tiger", "tiger_data",
];

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { out._.push(a); continue; }
    const [k, inline] = a.slice(2).split("=");
    if (inline !== undefined) out[k] = inline;
    else if (argv[i + 1] && !argv[i + 1].startsWith("--")) out[k] = argv[++i];
    else out[k] = true;
  }
  return out;
}

/** Variable NAMES per target. Tokyo uses the application's existing variables; Mumbai uses the *_MUMBAI set. */
export const TARGETS = {
  tokyo: { dbUrl: ["DIRECT_URL", "DATABASE_URL"], url: "NEXT_PUBLIC_SUPABASE_URL", secret: "SUPABASE_SECRET_KEY", publishable: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY" },
  mumbai: { dbUrl: ["SUPABASE_DB_URL_MUMBAI"], url: "NEXT_PUBLIC_SUPABASE_URL_MUMBAI", secret: "SUPABASE_SECRET_KEY_MUMBAI", publishable: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY_MUMBAI" },
};

export function need(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
}

export function dbUrlFor(target) {
  const spec = TARGETS[target];
  if (!spec) throw new Error(`Unknown target "${target}" (use tokyo or mumbai)`);
  for (const name of spec.dbUrl) if (process.env[name]?.trim()) return { name, url: process.env[name].trim() };
  throw new Error(`Missing database URL for ${target}: set ${spec.dbUrl.join(" or ")}`);
}

export function hostOf(url) { try { return new URL(url).hostname; } catch { return "(invalid url)"; } }
export function isLocal(url) { return ["localhost", "127.0.0.1", "::1"].includes(hostOf(url)); }

/** Refuses to treat Tokyo and Mumbai as the same place (a copy/paste mistake would otherwise read and write one DB). */
export function assertDistinctTargets(srcUrl, dstUrl) {
  const a = new URL(srcUrl), b = new URL(dstUrl);
  const userRef = (u) => (u.username.split(".")[1] ?? "");
  if (a.hostname === b.hostname && a.port === b.port && a.pathname === b.pathname && userRef(a) === userRef(b)) {
    throw new Error("Source and destination database URLs point to the same database. Refusing to continue.");
  }
}

export async function connect(url, { readOnly = true } = {}) {
  const u = new URL(url);
  for (const p of ["pgbouncer", "connection_limit", "schema"]) u.searchParams.delete(p);
  const client = new pg.Client({
    connectionString: u.toString(),
    ssl: isLocal(url) ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15_000,
    statement_timeout: 120_000,
  });
  await client.connect();
  if (readOnly) await client.query("BEGIN READ ONLY");
  client.closeSafely = async () => { try { if (readOnly) await client.query("ROLLBACK"); } catch {} await client.end().catch(() => {}); };
  return client;
}

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const q = (ident) => `"${String(ident).replace(/"/g, '""')}"`;
export const qualified = (schema, name) => `${q(schema)}.${q(name)}`;

async function tryQuery(client, sql, params) {
  // Savepoint so one missing optional catalog (e.g. no pg_cron) doesn't poison the read-only transaction.
  await client.query("SAVEPOINT s");
  try { const r = await client.query(sql, params); await client.query("RELEASE SAVEPOINT s"); return r.rows; }
  catch (e) { await client.query("ROLLBACK TO SAVEPOINT s"); return null; }
}

/** Collects a comparable description of every migrated object class. Contains names, counts and hashes only. */
export async function snapshot(client, { checksums = true } = {}) {
  const sys = SYSTEM_SCHEMAS;
  const appSchemas = (await client.query(
    `select nspname from pg_namespace where nspname !~ '^pg_' and nspname <> all($1) order by 1`, [sys])).rows.map((r) => r.nspname);
  const inApp = [appSchemas];
  const snap = { collectedAt: new Date().toISOString(), serverVersion: (await client.query("show server_version")).rows[0].server_version, appSchemas };

  snap.extensions = (await client.query(
    `select e.extname||'@'||e.extversion||' ('||n.nspname||')' as k from pg_extension e join pg_namespace n on n.oid=e.extnamespace order by 1`)).rows.map((r) => r.k);
  // Extension versions can legitimately differ between projects; names are compared separately.
  snap.extensionNames = (await client.query(`select extname from pg_extension order by 1`)).rows.map((r) => r.extname);

  const tables = (await client.query(
    `select n.nspname s, c.relname t, c.relrowsecurity rls, c.relforcerowsecurity frls
       from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where c.relkind in ('r','p') and n.nspname = any($1) order by 1,2`, inApp)).rows;
  snap.tables = [];
  for (const t of tables) {
    const full = qualified(t.s, t.t);
    const count = Number((await client.query(`select count(*)::bigint c from ${full}`)).rows[0].c);
    let checksum = null;
    if (checksums) checksum = (await client.query(`select md5(coalesce(string_agg(h,'' order by h),'')) c from (select md5(x::text) h from ${full} x) s`)).rows[0].c;
    snap.tables.push({ name: `${t.s}.${t.t}`, rows: count, checksum, rls: t.rls, forceRls: t.frls });
  }

  snap.columns = (await client.query(
    `select n.nspname||'.'||c.relname||'.'||a.attname||':'||format_type(a.atttypid,a.atttypmod)||':'||(case when a.attnotnull then 'NN' else 'N' end)||':'||coalesce(pg_get_expr(d.adbin,d.adrelid),'')||':'||a.attgenerated::text||a.attidentity::text as k
       from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace
       left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
      where a.attnum>0 and not a.attisdropped and c.relkind in ('r','p') and n.nspname = any($1) order by 1`, inApp)).rows.map((r) => r.k);

  snap.constraints = (await client.query(
    `select n.nspname||'.'||c.relname||':'||k.conname||':'||pg_get_constraintdef(k.oid) as k
       from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace
      where n.nspname = any($1) order by 1`, inApp)).rows.map((r) => r.k);
  snap.notValidatedConstraints = (await client.query(
    `select n.nspname||'.'||c.relname||':'||k.conname as k from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace
      where not k.convalidated and n.nspname = any($1) order by 1`, inApp)).rows.map((r) => r.k);
  snap.indexes = (await client.query(`select schemaname||'.'||tablename||':'||indexname||':'||indexdef as k from pg_indexes where schemaname = any($1) order by 1`, inApp)).rows.map((r) => r.k);

  snap.functions = (await client.query(
    `select n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')#'||md5(pg_get_functiondef(p.oid)) as k
       from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where p.prokind in ('f','p','w') and n.nspname = any($1)
        and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e') order by 1`, inApp)).rows.map((r) => r.k);

  snap.triggers = (await client.query(
    `select n.nspname||'.'||c.relname||':'||t.tgname||'#'||md5(pg_get_triggerdef(t.oid)) as k
       from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
      where not t.tgisinternal and n.nspname = any($1) order by 1`, inApp)).rows.map((r) => r.k);

  snap.views = (await client.query(
    `select n.nspname||'.'||c.relname||' ['||c.relkind::text||']#'||md5(pg_get_viewdef(c.oid)) as k from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where c.relkind in ('v','m') and n.nspname = any($1) order by 1`, inApp)).rows.map((r) => r.k);

  snap.enums = (await client.query(
    `select n.nspname||'.'||t.typname||':'||string_agg(e.enumlabel,',' order by e.enumsortorder) as k
       from pg_type t join pg_enum e on e.enumtypid=t.oid join pg_namespace n on n.oid=t.typnamespace
      where n.nspname = any($1) group by n.nspname, t.typname order by 1`, inApp)).rows.map((r) => r.k);

  snap.sequences = (await client.query(
    `select schemaname||'.'||sequencename as name, last_value from pg_sequences where schemaname = any($1) order by 1`, inApp)).rows
    .map((r) => ({ name: r.name, lastValue: r.last_value === null ? null : String(r.last_value) }));

  snap.policies = (await client.query(
    `select schemaname||'.'||tablename||':'||policyname||':'||cmd||':'||array_to_string(roles,',')||':'||coalesce(qual,'')||':'||coalesce(with_check,'') as k
       from pg_policies where schemaname = any($1) order by 1`, inApp)).rows.map((r) => r.k);

  snap.grants = (await client.query(
    `select grantee||':'||table_schema||'.'||table_name||':'||privilege_type as k from information_schema.role_table_grants
      where table_schema = any($1) and grantee in ('anon','authenticated','service_role') order by 1`, inApp)).rows.map((r) => r.k);

  snap.cronJobs = (await tryQuery(client, `select jobname||':'||schedule||'#'||md5(command) as k from cron.job order by 1`))?.map((r) => r.k) ?? null;
  snap.publications = (await tryQuery(client, `select p.pubname||':'||coalesce(string_agg(t.schemaname||'.'||t.tablename,',' order by t.tablename),'') as k from pg_publication p left join pg_publication_tables t on t.pubname=p.pubname group by p.pubname order by 1`))?.map((r) => r.k) ?? [];

  snap.prismaMigrations = (await tryQuery(client, `select migration_name as k from public._prisma_migrations where finished_at is not null and rolled_back_at is null order by 1`))?.map((r) => r.k) ?? null;

  // Auth (supabase-managed schema): never print emails, hashes or metadata; only counts and aggregate fingerprints.
  const auth = await tryQuery(client, `select count(*)::int users,
      coalesce(md5(string_agg(id::text,',' order by id)),'') ids,
      coalesce(md5(string_agg(lower(coalesce(email,'')),',' order by id)),'') emails,
      coalesce(md5(string_agg(id::text||':'||coalesce(encrypted_password,''),',' order by id)),'') pwhashes,
      count(*) filter (where encrypted_password is not null and encrypted_password <> '')::int with_password,
      count(*) filter (where email_confirmed_at is not null)::int confirmed,
      count(*) filter (where banned_until is not null and banned_until > now())::int banned,
      coalesce(md5(string_agg(coalesce(raw_user_meta_data::text,'')||coalesce(raw_app_meta_data::text,''),',' order by id)),'') metadata
    from auth.users`);
  if (auth) {
    const identities = await tryQuery(client, `select provider, count(*)::int c from auth.identities group by 1 order by 1`);
    snap.auth = { ...auth[0], identities: Object.fromEntries((identities ?? []).map((r) => [r.provider, r.c])) };
  } else snap.auth = null;

  const buckets = await tryQuery(client, `select b.id, b.public, b.file_size_limit, coalesce(array_to_string(b.allowed_mime_types,','),'') mimes,
      (select count(*)::int from storage.objects o where o.bucket_id=b.id and o.name not like '%/.emptyFolderPlaceholder') objects,
      (select coalesce(sum((o.metadata->>'size')::bigint),0)::text from storage.objects o where o.bucket_id=b.id) bytes
    from storage.buckets b order by b.id`);
  snap.storage = buckets ? {
    buckets: buckets.map((b) => ({ id: b.id, public: b.public, fileSizeLimit: b.file_size_limit, allowedMimeTypes: b.mimes, objects: b.objects, bytes: b.bytes })),
    policies: (await tryQuery(client, `select policyname||':'||cmd||':'||array_to_string(roles,',')||':'||coalesce(qual,'')||':'||coalesce(with_check,'') as k from pg_policies where schemaname='storage' order by 1`) ?? []).map((r) => r.k),
  } : null;
  return snap;
}

/** Orphan check for every foreign key (single or composite, MATCH SIMPLE). Returns [{fk, orphans}]. */
export async function foreignKeyOrphans(client) {
  const fks = (await client.query(
    `select k.conname, k.conrelid::regclass::text child, k.confrelid::regclass::text parent,
            (select array_agg(a.attname::text order by u.ord) from unnest(k.conkey) with ordinality u(attnum,ord) join pg_attribute a on a.attrelid=k.conrelid and a.attnum=u.attnum) ccols,
            (select array_agg(a.attname::text order by u.ord) from unnest(k.confkey) with ordinality u(attnum,ord) join pg_attribute a on a.attrelid=k.confrelid and a.attnum=u.attnum) pcols
       from pg_constraint k join pg_namespace n on n.oid=k.connamespace
      where k.contype='f' and n.nspname <> all($1) and n.nspname !~ '^pg_' order by 1`, [SYSTEM_SCHEMAS])).rows;
  const results = [];
  for (const fk of fks) {
    const notNull = fk.ccols.map((c) => `c.${q(c)} is not null`).join(" and ");
    const match = fk.ccols.map((c, i) => `p.${q(fk.pcols[i])} = c.${q(c)}`).join(" and ");
    const orphans = Number((await client.query(`select count(*)::bigint n from ${fk.child} c where ${notNull} and not exists (select 1 from ${fk.parent} p where ${match})`)).rows[0].n);
    results.push({ fk: `${fk.child}.${fk.conname}`, orphans });
  }
  return results;
}

export function setDiff(a = [], b = []) {
  const A = new Set(a), B = new Set(b);
  return { missing: [...A].filter((x) => !B.has(x)), extra: [...B].filter((x) => !A.has(x)) };
}

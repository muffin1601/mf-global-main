// Guard for scripts that write to a database: refuses a Supabase (production) host unless the
// operator sets ALLOW_PRODUCTION_WRITE=I_HAVE_WRITTEN_APPROVAL. The error never echoes credentials.
export function assertSafeWriteTarget(databaseUrl: string, env: Record<string, string | undefined> = process.env) {
  let host = "";
  try { host = new URL(databaseUrl).hostname; } catch { throw new Error("DATABASE_URL is not a valid URL"); }
  const isSupabase = /(^|\.)supabase\.(co|com)$/.test(host) || host.includes("pooler.supabase");
  if (isSupabase && env.ALLOW_PRODUCTION_WRITE !== "I_HAVE_WRITTEN_APPROVAL") {
    throw new Error(`Refusing to write to a Supabase database (${host}) without ALLOW_PRODUCTION_WRITE=I_HAVE_WRITTEN_APPROVAL. Use an isolated staging database for rehearsals.`);
  }
  return { host, isSupabase };
}

import "server-only";

/**
 * Single, server-side source of truth for WHICH Supabase project (Auth + Storage + Postgres) this deployment uses.
 *
 * - Default is Tokyo: the existing, unsuffixed variables. Behaviour is identical to before this module existed.
 * - Mumbai is used only when SUPABASE_ACTIVE_PROJECT=mumbai AND SUPABASE_MUMBAI_CUTOVER_APPROVED carries the
 *   approval token AND every Mumbai variable is present. Anything less throws: it never falls back silently to
 *   Tokyo (split brain) and never points production at a half-configured or empty project.
 * - Database URL, Auth keys and Storage keys are chosen together, so one deployment can never mix projects.
 *   Auth cookies are named after the project ref (sb-<ref>-auth-token), so a Tokyo session is never presented to
 *   Mumbai and vice versa; after a switch users simply sign in again.
 * - The secret key and database URL are returned only from this server-only module. Browsers receive
 *   publicSupabaseConfig() (URL + publishable key) as props from a server component.
 */
export type SupabaseProjectName = "tokyo" | "mumbai";
export const MUMBAI_APPROVAL_VALUE = "I_APPROVE_MUMBAI_CUTOVER";

type Env = Record<string, string | undefined>;

export interface SupabaseProject {
  name: SupabaseProjectName;
  url: string | undefined;
  publishableKey: string | undefined;
  secretKey: string | undefined;
  databaseUrl: string | undefined;
}

const clean = (value: string | undefined) => (value && value.trim() ? value.trim() : undefined);

export function activeProjectName(env: Env = process.env): SupabaseProjectName {
  const raw = clean(env.SUPABASE_ACTIVE_PROJECT)?.toLowerCase();
  if (!raw || raw === "tokyo") return "tokyo";
  if (raw === "mumbai") return "mumbai";
  throw new Error('SUPABASE_ACTIVE_PROJECT must be "tokyo" or "mumbai"');
}

export function resolveSupabaseProject(env: Env = process.env): SupabaseProject {
  if (activeProjectName(env) === "tokyo") {
    return {
      name: "tokyo",
      url: clean(env.NEXT_PUBLIC_SUPABASE_URL),
      publishableKey: clean(env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY),
      secretKey: clean(env.SUPABASE_SECRET_KEY),
      databaseUrl: clean(env.DATABASE_URL),
    };
  }

  if (env.SUPABASE_MUMBAI_CUTOVER_APPROVED !== MUMBAI_APPROVAL_VALUE) {
    throw new Error(`SUPABASE_ACTIVE_PROJECT=mumbai requires SUPABASE_MUMBAI_CUTOVER_APPROVED=${MUMBAI_APPROVAL_VALUE}. Refusing to use the Mumbai project without explicit approval.`);
  }
  const mumbai = {
    NEXT_PUBLIC_SUPABASE_URL_MUMBAI: clean(env.NEXT_PUBLIC_SUPABASE_URL_MUMBAI),
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY_MUMBAI: clean(env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY_MUMBAI),
    SUPABASE_SECRET_KEY_MUMBAI: clean(env.SUPABASE_SECRET_KEY_MUMBAI),
    DATABASE_URL_MUMBAI: clean(env.DATABASE_URL_MUMBAI),
  };
  const missing = Object.entries(mumbai).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) throw new Error(`Mumbai Supabase project selected but variables are missing: ${missing.join(", ")}`);
  if (mumbai.NEXT_PUBLIC_SUPABASE_URL_MUMBAI === clean(env.NEXT_PUBLIC_SUPABASE_URL)) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL_MUMBAI equals the Tokyo URL; refusing to treat Tokyo as Mumbai");
  }
  if (!mumbai.DATABASE_URL_MUMBAI!.startsWith("postgresql://")) throw new Error("DATABASE_URL_MUMBAI must start with postgresql://");
  if (mumbai.DATABASE_URL_MUMBAI === clean(env.DATABASE_URL)) throw new Error("DATABASE_URL_MUMBAI equals the Tokyo DATABASE_URL");
  return {
    name: "mumbai",
    url: mumbai.NEXT_PUBLIC_SUPABASE_URL_MUMBAI,
    publishableKey: mumbai.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY_MUMBAI,
    secretKey: mumbai.SUPABASE_SECRET_KEY_MUMBAI,
    databaseUrl: mumbai.DATABASE_URL_MUMBAI,
  };
}

export interface PublicSupabaseConfig { url: string; publishableKey: string }

/** Safe to hand to the browser: never contains the secret key or the database URL. */
export function publicSupabaseConfig(env: Env = process.env): PublicSupabaseConfig {
  const project = resolveSupabaseProject(env);
  const missing = [!project.url && "NEXT_PUBLIC_SUPABASE_URL", !project.publishableKey && "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"].filter(Boolean);
  if (missing.length) throw new Error(`Missing or invalid environment variables: ${missing.join(", ")}`);
  return { url: project.url!, publishableKey: project.publishableKey! };
}

import { describe, expect, it } from "vitest";
import { MUMBAI_APPROVAL_VALUE, activeProjectName, publicSupabaseConfig, resolveSupabaseProject } from "@/lib/supabase/project";

const tokyo = {
  NEXT_PUBLIC_SUPABASE_URL: "https://tokyo.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_tokyo",
  SUPABASE_SECRET_KEY: "sb_secret_tokyo",
  DATABASE_URL: "postgresql://tokyo-db",
};
const mumbaiVars = {
  NEXT_PUBLIC_SUPABASE_URL_MUMBAI: "https://mumbai.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY_MUMBAI: "sb_publishable_mumbai",
  SUPABASE_SECRET_KEY_MUMBAI: "sb_secret_mumbai",
  DATABASE_URL_MUMBAI: "postgresql://mumbai-db",
};

describe("Supabase project switch (Tokyo default, Mumbai explicit)", () => {
  it("defaults to Tokyo, even when Mumbai variables are present", () => {
    const project = resolveSupabaseProject({ ...tokyo, ...mumbaiVars });
    expect(project).toMatchObject({ name: "tokyo", url: tokyo.NEXT_PUBLIC_SUPABASE_URL, databaseUrl: tokyo.DATABASE_URL, secretKey: tokyo.SUPABASE_SECRET_KEY });
    expect(activeProjectName({ ...tokyo, SUPABASE_ACTIVE_PROJECT: "  TOKYO " })).toBe("tokyo");
  });

  it("rejects an unknown selector instead of guessing", () => {
    expect(() => resolveSupabaseProject({ ...tokyo, SUPABASE_ACTIVE_PROJECT: "mumbay" })).toThrow(/must be "tokyo" or "mumbai"/);
  });

  it("refuses Mumbai without the explicit approval token", () => {
    expect(() => resolveSupabaseProject({ ...tokyo, ...mumbaiVars, SUPABASE_ACTIVE_PROJECT: "mumbai" })).toThrow(/APPROVED/);
    expect(() => resolveSupabaseProject({ ...tokyo, ...mumbaiVars, SUPABASE_ACTIVE_PROJECT: "mumbai", SUPABASE_MUMBAI_CUTOVER_APPROVED: "true" })).toThrow(/APPROVED/);
  });

  it("never falls back to Tokyo when a Mumbai variable is missing, and names only the variable", () => {
    const partial: Record<string, string> = { ...mumbaiVars };
    delete partial.SUPABASE_SECRET_KEY_MUMBAI;
    const attempt = () => resolveSupabaseProject({ ...tokyo, ...partial, SUPABASE_ACTIVE_PROJECT: "mumbai", SUPABASE_MUMBAI_CUTOVER_APPROVED: MUMBAI_APPROVAL_VALUE });
    expect(attempt).toThrow(/SUPABASE_SECRET_KEY_MUMBAI/);
    expect(attempt).not.toThrow(/sb_secret/);
  });

  it("selects URL, keys and database together when approved", () => {
    const project = resolveSupabaseProject({ ...tokyo, ...mumbaiVars, SUPABASE_ACTIVE_PROJECT: "mumbai", SUPABASE_MUMBAI_CUTOVER_APPROVED: MUMBAI_APPROVAL_VALUE });
    expect(project).toEqual({ name: "mumbai", url: mumbaiVars.NEXT_PUBLIC_SUPABASE_URL_MUMBAI, publishableKey: mumbaiVars.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY_MUMBAI, secretKey: mumbaiVars.SUPABASE_SECRET_KEY_MUMBAI, databaseUrl: mumbaiVars.DATABASE_URL_MUMBAI });
  });

  it("refuses a Mumbai config that is really Tokyo", () => {
    const env = { ...tokyo, ...mumbaiVars, SUPABASE_ACTIVE_PROJECT: "mumbai", SUPABASE_MUMBAI_CUTOVER_APPROVED: MUMBAI_APPROVAL_VALUE };
    expect(() => resolveSupabaseProject({ ...env, NEXT_PUBLIC_SUPABASE_URL_MUMBAI: tokyo.NEXT_PUBLIC_SUPABASE_URL })).toThrow(/equals the Tokyo URL/);
    expect(() => resolveSupabaseProject({ ...env, DATABASE_URL_MUMBAI: tokyo.DATABASE_URL })).toThrow(/equals the Tokyo DATABASE_URL/);
  });

  it("gives the browser only the URL and publishable key", () => {
    const config = publicSupabaseConfig({ ...tokyo, ...mumbaiVars, SUPABASE_ACTIVE_PROJECT: "mumbai", SUPABASE_MUMBAI_CUTOVER_APPROVED: MUMBAI_APPROVAL_VALUE });
    expect(config).toEqual({ url: mumbaiVars.NEXT_PUBLIC_SUPABASE_URL_MUMBAI, publishableKey: mumbaiVars.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY_MUMBAI });
    expect(JSON.stringify(config)).not.toMatch(/secret|postgresql/i);
  });
});

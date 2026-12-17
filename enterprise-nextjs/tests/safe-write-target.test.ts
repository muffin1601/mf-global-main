import { describe, expect, it } from "vitest";
import { assertSafeWriteTarget } from "../scripts/lib/safe-write-target";

describe("scripts: production write guard", () => {
  it("refuses Supabase hosts without the explicit written-approval flag", () => {
    expect(() => assertSafeWriteTarget("postgresql://u:p@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres", {})).toThrow(/Refusing/);
    expect(() => assertSafeWriteTarget("postgresql://u:p@db.abcd.supabase.co:5432/postgres", {})).toThrow(/Refusing/);
    expect(() => assertSafeWriteTarget("postgresql://u:p@db.abcd.supabase.co:5432/postgres", { ALLOW_PRODUCTION_WRITE: "yes" })).toThrow(/Refusing/);
  });
  it("allows isolated databases and an explicitly approved target", () => {
    expect(assertSafeWriteTarget("postgresql://postgres:test@127.0.0.1:54330/crm_test", {}).isSupabase).toBe(false);
    expect(assertSafeWriteTarget("postgresql://u:p@db.abcd.supabase.co:5432/postgres", { ALLOW_PRODUCTION_WRITE: "I_HAVE_WRITTEN_APPROVAL" }).isSupabase).toBe(true);
  });
  it("never echoes credentials in its error", () => {
    expect(() => assertSafeWriteTarget("postgresql://user:SuperSecret@db.abcd.supabase.co:5432/postgres", {})).toThrow(/^(?!.*SuperSecret)/s);
  });
});

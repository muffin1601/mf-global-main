import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as coachinpromo } from "@/app/api/coachinpromo/capture-lead/route";
import { POST as printkee } from "@/app/api/printkee/capture-lead/route";
import { POST as giftaguru } from "@/app/api/giftaguru/capture-lead/route";
import { vi } from "vitest";
import * as rateLimit from "@/lib/rate-limit";
import { filterWhere } from "@/server/leads/where";
import { parseLeadFilter } from "@/server/leads/filter-schema";
import { prisma, resetDb } from "./helpers/db";

const KEY = "test-webhook-key-123456";
const call = (handler: (r: Request) => Promise<Response>, body: unknown, key: string | null = KEY, ip = "10.0.0.1") =>
  handler(new Request("http://localhost/api/x", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip, ...(key ? { "x-api-key": key } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));

describe("webhooks: coachinpromo / printkee", () => {
  beforeEach(async () => { await resetDb(); process.env.COACHINGPROMO_API_KEY = KEY; });
  afterEach(() => { delete process.env.COACHINGPROMO_API_KEY; delete process.env.PRINTKEE_API_KEY; vi.restoreAllMocks(); });

  it("rejects missing and wrong keys with 403 and creates nothing", async () => {
    const body = { name: "A", phone: "9876543210" };
    expect((await call(coachinpromo, body, null)).status).toBe(403);
    expect((await call(coachinpromo, body, "wrong-key")).status).toBe(403);
    expect((await call(printkee, body, `${KEY}x`)).status).toBe(403);
    expect(await prisma.lead.count()).toBe(0);
  });

  it("fails closed when the server key is not configured (MERN accepted any caller)", async () => {
    delete process.env.COACHINGPROMO_API_KEY;
    expect((await call(coachinpromo, { phone: "9876543210" }, "undefined")).status).toBe(403);
    expect((await call(coachinpromo, { phone: "9876543210" }, null)).status).toBe(403);
  });

  it("coachinpromo: maps fields, source COACHINGPROMO, data type CoachingPromo (never WebPortals), unassigned", async () => {
    const res = await call(coachinpromo, { name: "Asha", companyname: "Acme", email: "A@Acme.com", location: "Pune", phone: "9876543210", message: "Need quote" });
    expect(res.status).toBe(201);
    const { data } = await res.json();
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: data.id }, include: { assignments: true } });
    expect(lead).toMatchObject({
      name: "Asha", company: "Acme", email: "a@acme.com", location: "Pune", phone: "9876543210", requirements: "Need quote",
      source: "COACHINGPROMO", dataType: "CoachingPromo", status: "New Lead", callStatus: "Not Called",
    });
    expect(lead.assignments).toHaveLength(0);
    expect(lead.inquiryDate).toBeTruthy();
  });

  it("printkee: product code kept in requirements; source PRINTKEE", async () => {
    const res = await call(printkee, { name: "B", company: "Beta", productCode: "PK-9", phone: "9876543211" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ source: "Printkee" });
    const lead = await prisma.lead.findFirstOrThrow({ where: { source: "PRINTKEE" } });
    expect(lead).toMatchObject({ company: "Beta", requirements: "Product code: PK-9", dataType: "Printkee" });
  });

  it("giftaguru: same payload as printkee, recorded as its own GIFTAGURU source", async () => {
    const res = await call(giftaguru, { name: "C", company: "Gamma", productCode: "GG-1", requirements: "Hampers", phone: "9876543212" });
    expect(res.status).toBe(201);
    const { data } = await res.json();
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: data.id } });
    expect(lead).toMatchObject({ company: "Gamma", requirements: "Hampers\nProduct code: GG-1", source: "GIFTAGURU", dataType: "Giftaguru", status: "New Lead" });
    expect(await prisma.lead.count({ where: { source: "PRINTKEE" } })).toBe(0);
  });

  it("giftaguru: requires the same API key", async () => {
    expect((await call(giftaguru, { phone: "9876543213" }, null)).status).toBe(403);
    expect((await call(giftaguru, { phone: "9876543213" }, "wrong")).status).toBe(403);
    expect(await prisma.lead.count()).toBe(0);
  });

  it("validates the body", async () => {
    expect((await call(coachinpromo, "not json")).status).toBe(400);
    expect((await call(coachinpromo, [1])).status).toBe(400);
    expect((await call(coachinpromo, { name: "x" })).status).toBe(400); // no phone or email
    expect((await call(coachinpromo, { email: "bad", phone: "9876543210" })).status).toBe(400);
    expect((await call(printkee, { phone: "9".repeat(31) })).status).toBe(400);
    expect(await prisma.lead.count()).toBe(0);
  });

  it("does not create a second lead for the same phone on the same website, but keeps the new enquiry on the existing lead", async () => {
    const first = await call(printkee, { phone: "9876543210", name: "A" });
    expect(first.status).toBe(201);
    const { data } = await first.json();
    const again = await call(printkee, { phone: "+91 98765 43210", name: "A", productName: "Steel bottle", requirements: "200 pcs" });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ duplicate: true, data: { id: data.id } });
    expect(await prisma.lead.count()).toBe(1);
    const acts = await prisma.activity.findMany({ where: { leadId: data.id } });
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ type: "NOTE", subject: "Repeat enquiry from Printkee", status: "OPEN" });
    expect(acts[0]!.body).toContain("Product: Steel bottle");
    expect(acts[0]!.body).toContain("200 pcs");
  });

  it("an enquiry on another website creates that website's own lead, even for a known phone", async () => {
    const gg = await call(giftaguru, { phone: "9876543210", name: "A" });
    expect(gg.status).toBe(201);
    const cp = await call(coachinpromo, { phone: "+91 98765 43210", name: "A", message: "Quote" });
    expect(cp.status).toBe(201);
    const pk = await call(printkee, { phone: "9876543210", name: "A" });
    expect(pk.status).toBe(201);
    const leads = await prisma.lead.findMany({ select: { source: true }, orderBy: { source: "asc" } });
    expect(leads.map((l) => l.source).sort()).toEqual(["COACHINGPROMO", "GIFTAGURU", "PRINTKEE"]);
    expect(await prisma.activity.count()).toBe(0);
  });

  it("maps the optional enquiry context and never drops it", async () => {
    const res = await call(giftaguru, {
      name: "D", company: "Delta", email: "d@delta.in", phone: "9876500001", location: "Delhi", requirements: "Diwali hampers",
      productName: "Premium Hamper", productCode: "HMP-1", category: "Hampers", quantity: "250", pageUrl: "https://giftaguru.com/products/premium-hamper",
      formName: "Product enquiry", externalId: "gg-lead-1", submittedAt: new Date().toISOString(), source: "PRINTKEE", ignoredField: "x",
    });
    expect(res.status).toBe(201);
    const lead = await prisma.lead.findFirstOrThrow({ where: { phone: "9876500001" } });
    expect(lead.source).toBe("GIFTAGURU"); // body "source" can never change the source
    expect(lead).toMatchObject({ category: "Hampers", externalKey: "giftaguru:gg-lead-1", location: "Delhi" });
    expect(Number(lead.quantity)).toBe(250);
    expect(lead.requirements).toBe("Diwali hampers\nProduct: Premium Hamper\nProduct code: HMP-1\nForm: Product enquiry\nPage: https://giftaguru.com/products/premium-hamper");
  });

  it("a retried submission (same externalId) is idempotent and adds no repeat-enquiry note", async () => {
    const body = { name: "E", phone: "9876500002", message: "Quote", externalId: "cp-77" };
    expect((await call(coachinpromo, body)).status).toBe(201);
    const retry = await call(coachinpromo, body);
    expect(retry.status).toBe(200);
    expect(await prisma.lead.count()).toBe(1);
    expect(await prisma.activity.count()).toBe(0);
  });

  it("keeps a non-numeric quantity as text", async () => {
    expect((await call(printkee, { phone: "9876500003", quantity: "100-250", requirements: "Mugs" })).status).toBe(201);
    const lead = await prisma.lead.findFirstOrThrow({ where: { phone: "9876500003" } });
    expect(lead.quantity).toBeNull();
    expect(lead.requirements).toBe("Mugs\nQuantity: 100-250");
  });

  it("a per-site key, when configured, is required for that site only", async () => {
    process.env.PRINTKEE_API_KEY = "printkee-only-key-123";
    expect((await call(printkee, { phone: "9876500004" }, KEY)).status).toBe(403);
    expect((await call(printkee, { phone: "9876500004" }, "printkee-only-key-123")).status).toBe(201);
    expect((await call(coachinpromo, { phone: "9876500005" }, "printkee-only-key-123")).status).toBe(403);
    expect((await call(coachinpromo, { phone: "9876500005" }, KEY)).status).toBe(201);
  });

  it("an unavailable rate limiter never loses an enquiry", async () => {
    vi.spyOn(rateLimit, "limitRequest").mockRejectedValue(new Error("relation rate_limit_buckets does not exist"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call(giftaguru, { phone: "9876500006", name: "F" });
    expect(res.status).toBe(201);
    expect(await prisma.lead.count({ where: { source: "GIFTAGURU" } })).toBe(1);
  });

  it("source filter: the three websites and Other / Unknown", async () => {
    await call(coachinpromo, { phone: "9000000001" });
    await call(printkee, { phone: "9000000002" });
    await call(giftaguru, { phone: "9000000003" });
    await prisma.lead.create({ data: { phone: "9000000004", source: "WEBHOOK", dataType: "WebPortals" } });
    await prisma.lead.create({ data: { phone: "9000000005", source: "MANUAL" } });
    const count = (qs: string) => prisma.lead.count({ where: filterWhere(parseLeadFilter(new URLSearchParams(qs))) });
    expect(await count("source=PRINTKEE")).toBe(1);
    expect(await count("source=giftaguru")).toBe(1);
    expect(await count("source=COACHINGPROMO&source=GIFTAGURU")).toBe(2);
    expect(await count("source=OTHER")).toBe(2);
    expect(await count("source=PRINTKEE&source=OTHER")).toBe(3);
    expect(await count("source=BOGUS")).toBe(5); // unknown values are ignored, never a 500
  });

  it("rate limits to 60 requests per minute per IP with 429 (before the key check)", async () => {
    for (let i = 0; i < 60; i++) expect((await call(coachinpromo, {}, "wrong", "10.9.9.9")).status).toBe(403);
    const limited = await call(coachinpromo, { phone: "9876543210" }, KEY, "10.9.9.9");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect((await call(coachinpromo, { phone: "9876543210" }, KEY, "10.8.8.8")).status).toBe(201); // other IP unaffected
  });
});

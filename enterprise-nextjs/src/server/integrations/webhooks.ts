import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/prisma/client";
import { limitRequest } from "@/lib/rate-limit";
import { LEAD_SOURCE_LABELS } from "@/lib/crm/lead-source";
import { createLead } from "@/server/leads/ingest";
import { safeEqual } from "./common";

export type WebhookKind = "coachinpromo" | "printkee" | "giftaguru";

const text = (max: number) => z.string().trim().max(max).optional().nullable();
const email = z.union([z.literal(""), z.string().trim().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Invalid email")]).optional().nullable();
const phone = z.string().trim().max(30).optional().nullable();

/**
 * One contract for all three websites. The original per-site fields are still accepted
 * (CoachingPromo: companyname/message, Printkee + Giftaguru: company/requirements/productCode),
 * plus optional enquiry context. Unknown keys are ignored. The SOURCE is never taken from the body:
 * it is fixed by the endpoint the website calls.
 */
const leadSchema = z.object({
  name: text(200), company: text(200), companyname: text(200), email, phone, location: text(200),
  message: text(5000), requirements: text(5000), requirement: text(5000),
  productCode: text(100), productName: text(300), category: text(200),
  quantity: z.union([z.number().finite().nonnegative(), z.string().trim().max(50)]).optional().nullable(),
  pageUrl: text(1000), formName: text(100),
  /** The website's own id for this enquiry: makes retries idempotent. */
  externalId: text(100),
  submittedAt: text(40),
});

const SOURCE_BY_KIND = { coachinpromo: "COACHINGPROMO", printkee: "PRINTKEE", giftaguru: "GIFTAGURU" } as const;
/** Optional per-site key; falls back to the shared COACHINGPROMO_API_KEY (historical name, used by all three). */
const KEY_ENV = { coachinpromo: "COACHINGPROMO_API_KEY", printkee: "PRINTKEE_API_KEY", giftaguru: "GIFTAGURU_API_KEY" } as const;

const json = (status: number, body: unknown) => Response.json(body, { status });

const isoOrNow = (v: string | null | undefined) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) && Math.abs(Date.now() - d.getTime()) < 7 * 86_400_000 ? d.toISOString() : new Date().toISOString();
};
const toQuantity = (v: string | number | null | undefined) => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) && n < 1e10 ? n : null;
};

type Parsed = z.infer<typeof leadSchema>;

/** Everything useful that has no first-class column, as readable lines (never discarded). */
function enquiryText(d: Parsed): string | null {
  const lines = [
    d.message || d.requirements || d.requirement,
    d.productName && `Product: ${d.productName}`,
    d.productCode && `Product code: ${d.productCode}`,
    d.quantity !== null && d.quantity !== undefined && d.quantity !== "" && toQuantity(d.quantity) === null && `Quantity: ${d.quantity}`,
    d.formName && `Form: ${d.formName}`,
    d.pageUrl && `Page: ${d.pageUrl}`,
  ].filter((x): x is string => typeof x === "string" && x.trim() !== "");
  return lines.length ? lines.join("\n").slice(0, 10_000) : null;
}

/**
 * Website enquiry capture for CoachingPromo, Printkee and Giftaguru.
 * Order: rate limit (60/min/IP), API key, validation, then insert through the single ingest path.
 * Every lead is stored with its business as the structured `source` and as its data type.
 */
export async function handleWebhook(kind: WebhookKind, request: Request): Promise<Response> {
  const source = SOURCE_BY_KIND[kind];
  const label = LEAD_SOURCE_LABELS[source]!;

  // The limiter is a safeguard, never a reason to lose an enquiry: if it is unavailable, log and continue.
  try {
    const limit = await limitRequest(request, "webhook-capture", 60, 60_000);
    if (!limit.allowed) {
      return Response.json({ error: "Rate limit exceeded." }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } });
    }
  } catch (e) {
    console.error("webhook capture: rate limiter unavailable, continuing", { kind, error: e instanceof Error ? e.message.slice(0, 200) : "unknown" });
  }

  // Fail closed when no key is configured.
  const expected = process.env[KEY_ENV[kind]] || process.env.COACHINGPROMO_API_KEY;
  if (!expected || !safeEqual(request.headers.get("x-api-key"), expected)) {
    console.warn("webhook capture: rejected API key", { kind });
    return json(403, { error: "Invalid API key" });
  }

  const raw: unknown = await request.json().catch(() => null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return json(400, { error: "Invalid request body" });
  const parsed = leadSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => i.path.join("."));
    console.warn("webhook capture: invalid lead data", { kind, issues });
    return json(400, { error: "Invalid lead data", issues });
  }
  const d = parsed.data;
  const phoneValue = d.phone?.trim() || null;
  const emailValue = d.email?.trim() || null;
  if (!phoneValue && !emailValue) return json(400, { error: "A phone or an email is required" });
  const requirements = enquiryText(d);

  try {
    const result = await createLead({
      name: d.name, company: d.company || d.companyname, email: emailValue, phone: phoneValue, location: d.location,
      category: d.category, quantity: toQuantity(d.quantity), requirements,
      inquiryDate: isoOrNow(d.submittedAt), callStatus: "Not Called", status: "New Lead", dataType: label,
    }, { source, externalKey: d.externalId ? `${kind}:${d.externalId}` : null, dedupe: { phone: true }, dedupeWithinSource: true });

    if (result.status === "duplicate") {
      // A retry of the same submission: nothing new to record.
      if (result.field !== "externalKey") {
        await recordRepeatEnquiry(result.existingId, label, d, requirements).catch((e: unknown) =>
          console.error("webhook capture: could not record repeat enquiry", { kind, leadId: result.existingId, error: e instanceof Error ? e.message.slice(0, 200) : "unknown" }));
      }
      const message = result.field === "externalKey" ? "Enquiry already received" : "Lead already exists; enquiry added to it";
      return json(200, { message, duplicate: true, source: label, data: { id: result.existingId } });
    }
    return json(201, { message: "Lead captured successfully", source: label, data: { id: result.leadId } });
  } catch (e) {
    console.error("webhook capture failed", { kind, error: e instanceof Error ? `${e.name}: ${e.message.slice(0, 200)}` : "unknown" });
    return json(500, { error: "Failed to capture lead" });
  }
}

/** A known customer (same phone) enquired again: keep the new enquiry on the existing lead instead of dropping it. */
async function recordRepeatEnquiry(leadId: string, label: string, d: Parsed, requirements: string | null) {
  const body = [
    `New enquiry received from ${label}.`,
    d.name && `Name: ${d.name}`, (d.company || d.companyname) && `Company: ${d.company || d.companyname}`,
    d.email && `Email: ${d.email}`, d.phone && `Phone: ${d.phone}`, d.location && `Location: ${d.location}`,
    d.category && `Category: ${d.category}`, toQuantity(d.quantity) !== null && `Quantity: ${d.quantity}`,
    requirements,
  ].filter(Boolean).join("\n");
  await prisma.$transaction([
    prisma.activity.create({ data: { type: "NOTE", subject: `Repeat enquiry from ${label}`, body, status: "OPEN", priority: "HIGH", leadId } }),
    prisma.lead.update({ where: { id: leadId }, data: { lastActivityAt: new Date() } }),
    prisma.activityLog.create({ data: { action: "lead.repeat_enquiry", entityType: "lead", entityId: leadId, details: { leadId, source: label } } }),
  ]);
}

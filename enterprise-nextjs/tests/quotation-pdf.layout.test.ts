import { describe, expect, it } from "vitest";
import { CONTENT_BOTTOM, CONTENT_TOP } from "@/server/quotations/pdf-layout/canvas";
import { loadFonts, loadLogo } from "@/server/quotations/pdf-layout/assets";
import { companyProfile, LEGACY_QUOTATION_CONTACT } from "@/server/quotations/pdf-layout/company";
import { amountInWords, formatDate, money, quotationFileName } from "@/server/quotations/pdf-layout/format";
import { stateCodeFromGstin, stateCodeFromText, taxBreakup } from "@/server/quotations/pdf-layout/gst";
import { buildQuotationModel, splitTerms } from "@/server/quotations/pdf-layout/model";
import { renderQuotationDocument } from "@/server/quotations/pdf-layout/render";
import { round2 } from "@/server/quotations/calc";
import { item, SAMPLE_SETTINGS, sampleQuotation, SCENARIOS } from "./fixtures/quotation-samples";

const company = companyProfile(SAMPLE_SETTINGS, {});
const sum = (xs: number[]) => round2(xs.reduce((a, b) => a + b, 0));

describe("format", () => {
  it("writes Indian amounts in words, including paise", () => {
    expect(amountInWords(0)).toBe("Indian Rupees Zero Only");
    expect(amountInWords(0.5)).toBe("Indian Rupees Zero and Fifty Paise Only");
    expect(amountInWords(1234.5)).toBe("Indian Rupees One Thousand Two Hundred Thirty-Four and Fifty Paise Only");
    expect(amountInWords(100000)).toBe("Indian Rupees One Lakh Only");
    expect(amountInWords(119175278.88)).toBe("Indian Rupees Eleven Crore Ninety-One Lakh Seventy-Five Thousand Two Hundred Seventy-Eight and Eighty-Eight Paise Only");
    expect(amountInWords(1e12)).toBe("Indian Rupees One Lakh Crore Only");
    expect(amountInWords(7678.85)).toContain("Seven Thousand Six Hundred Seventy-Eight and Eighty-Five Paise");
  });
  it("formats money with Indian grouping and the rupee sign", () => {
    expect(money(123456.7)).toBe("₹1,23,456.70");
    expect(money(-1500)).toBe("-₹1,500.00");
    expect(money(-0)).toBe("₹0.00");
  });
  it("formats IST dates and safe file names", () => {
    expect(formatDate("2026-11-23")).toBe("23 Nov 2026");
    expect(formatDate("garbage")).toBe("");
    expect(quotationFileName("MF/Q/25-26/1042")).toBe("MF_Global_Quotation_MF_Q_25-26_1042.pdf");
    expect(quotationFileName('../../"evil"\r\n')).toBe("MF_Global_Quotation_evil.pdf");
    expect(quotationFileName("")).toBe("MF_Global_Quotation_Draft.pdf");
  });
  it("splits terms into clauses and strips existing numbering", () => {
    expect(splitTerms("1. Pay first\n\n- Deliver in 7 days\n  \n3) Taxes extra")).toEqual(["Pay first", "Deliver in 7 days", "Taxes extra"]);
  });
});

describe("gst", () => {
  it("resolves state codes from GSTIN and free text, never guessing", () => {
    expect(stateCodeFromGstin("07ABCDE1234F1Z5")).toBe("07");
    expect(stateCodeFromGstin("99ABCDE1234F1Z5")).toBeNull();
    expect(stateCodeFromText("New Delhi")).toBe("07");
    expect(stateCodeFromText("27-Maharashtra")).toBe("27");
    expect(stateCodeFromText("Tamil Nadu (33)")).toBe("33");
    expect(stateCodeFromText("Jammu & Kashmir")).toBe("01");
    expect(stateCodeFromText("Atlantis")).toBeNull();
  });
  const lines = [{ taxRate: 18, taxAmount: 1171.35 }, { taxRate: 12, taxAmount: 661.21 }];
  it("splits intra-state tax into CGST + SGST that sum exactly to the stored total", () => {
    const b = taxBreakup({ totalTax: 1832.56, lines, companyState: "07", supplyState: "07" });
    expect(b.supply).toBe("intra");
    expect(b.lines.map((l) => l.label)).toEqual(["CGST @ 6%", "SGST @ 6%", "CGST @ 9%", "SGST @ 9%"]);
    expect(sum(b.lines.map((l) => l.amount))).toBe(1832.56);
  });
  it("uses IGST inter-state, UTGST in UTs without legislature, and a plain GST line when unknown", () => {
    expect(taxBreakup({ totalTax: 1832.56, lines, companyState: "07", supplyState: "27" }).lines.map((l) => l.label)).toEqual(["IGST @ 12%", "IGST @ 18%"]);
    expect(taxBreakup({ totalTax: 1832.56, lines, companyState: "04", supplyState: "04" }).lines[1]!.label).toBe("UTGST @ 6%");
    expect(taxBreakup({ totalTax: 1832.56, lines, companyState: null, supplyState: "27" }).lines.map((l) => l.label)).toEqual(["GST @ 12%", "GST @ 18%"]);
  });
  it("falls back to one aggregate when line items do not reproduce the stored total (migrated data)", () => {
    const b = taxBreakup({ totalTax: 2000, lines, companyState: "07", supplyState: "07" });
    expect(b.lines).toEqual([{ label: "CGST", amount: 1000 }, { label: "SGST", amount: 1000 }]);
  });
});

describe("model", () => {
  it("prints stored totals, never recomputed ones", () => {
    const q = sampleQuotation({ items: [item(0)] });
    q.totals = { ...q.totals, grandTotal: 99999.99 }; // a migrated quotation whose stored total differs
    const m = buildQuotationModel(q, company);
    expect(m.grandTotal).toBe("₹99,999.99");
    expect(m.amountInWords).toContain("Ninety-Nine Thousand Nine Hundred Ninety-Nine and Ninety-Nine Paise");
  });
  it("tax and discount lines reconcile to the grand total", () => {
    const q = SCENARIOS["02-five-items-inter-state"]!.q;
    const m = buildQuotationModel(q, company);
    const value = (label: string) => Number(m.totals.find((t) => t.label === label)!.value.replace(/[^0-9.-]/g, ""));
    const igst = m.totals.filter((t) => t.label.startsWith("IGST")).map((t) => Number(t.value.replace(/[^0-9.]/g, "")));
    expect(sum(igst)).toBe(q.totals.totalTax);
    expect(round2(value("Taxable Amount") + sum(igst) + value("Additional Charges") + value("Discount") + value("Round Off"))).toBe(q.totals.grandTotal);
  });
  it("hides placeholders and the company's own PAN from the customer block", () => {
    const q = sampleQuotation({ items: [item(0)] });
    q.party = { ...q.party, company: "Unnamed Company", phone: "—" };
    const m = buildQuotationModel(q, company);
    expect(m.billTo.title).toBe("Rahul Verma");
    expect(m.billTo.fields.map((f) => f.label)).not.toContain("PAN");
    expect(m.billTo.fields.map((f) => f.label)).not.toContain("Phone");
    expect(m.shipTo.lines).toEqual(["Same as billing address"]);
  });
  it("drops HSN / discount columns when no item uses them", () => {
    const m = buildQuotationModel(sampleQuotation({ items: [item(1, { hsn: "", discount: 0 })] }), company);
    expect(m.columns).toEqual({ hsn: false, discount: false });
  });
  it("takes company identity from settings and contact details from the legacy quotation config", () => {
    expect(companyProfile(null, {})).toMatchObject({ name: "MF Global Services", phone: LEGACY_QUOTATION_CONTACT.phone, gstin: "" });
    expect(companyProfile(SAMPLE_SETTINGS, { QUOTATION_COMPANY_EMAIL: "x@y.test" }).email).toBe("x@y.test");
  });
});

describe("render", async () => {
  const fonts = await loadFonts();
  const logo = await loadLogo();

  for (const [name, s] of Object.entries(SCENARIOS)) {
    it(`${name}: every section stays inside the page and nothing overlaps`, async () => {
      const images = s.q.items.map((_, i) => (s.images && i % 3 === 0 ? logo : null));
      const m = buildQuotationModel(s.q, companyProfile(s.settings === undefined ? SAMPLE_SETTINGS : s.settings, {}), images.map(Boolean));
      const r = await renderQuotationDocument(m, fonts, { logo: s.logo === false ? null : logo, qr: null, items: images });

      expect(r.buffer.subarray(0, 5).toString()).toBe("%PDF-");
      expect((r.buffer.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length).toBe(r.pages);
      for (const b of r.layout) {
        expect(b.top, `${b.kind} p${b.page}`).toBeGreaterThanOrEqual(CONTENT_TOP - 8);
        expect(b.bottom, `${b.kind} p${b.page}`).toBeLessThanOrEqual(CONTENT_BOTTOM + 0.01);
      }
      // Row-level boxes on one page never overlap (table header, rows, summary, terms, signature).
      const flow = r.layout.filter((b) => !["table", "header"].includes(b.kind));
      for (let p = 1; p <= r.pages; p++) {
        const boxes = flow.filter((b) => b.page === p).sort((a, b) => a.top - b.top);
        for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.top, `${boxes[i]!.kind} after ${boxes[i - 1]!.kind} p${p}`).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom - 0.01);
        // No blank pages: every page carries content beyond its running header.
        expect(boxes.some((b) => b.kind !== "running-header"), `page ${p} is blank`).toBe(true);
      }
      // Every item is drawn exactly once; every page holding rows starts with a table header.
      expect(r.layout.filter((b) => b.kind === "row")).toHaveLength(s.q.items.length);
      for (const p of new Set(r.layout.filter((b) => b.kind.startsWith("row")).map((b) => b.page))) {
        expect(r.layout.some((b) => b.kind === "table-header" && b.page === p)).toBe(true);
      }
      // The summary is a single unbroken block, and the signature never sits alone on a page.
      expect(r.layout.filter((b) => b.kind === "summary")).toHaveLength(1);
      const sig = r.layout.find((b) => b.kind === "signature")!;
      expect(r.layout.filter((b) => b.page === sig.page && !["signature", "running-header"].includes(b.kind)).length).toBeGreaterThan(0);
    });
  }

  it("is deterministic for the same quotation", async () => {
    const m = buildQuotationModel(SCENARIOS["01-single-item-intra-state"]!.q, company);
    const [a, b] = await Promise.all([1, 2].map(() => renderQuotationDocument(m, fonts, { logo, qr: null, items: [] })));
    expect(a!.pages).toBe(b!.pages);
    expect(a!.layout).toEqual(b!.layout);
  });

  it("survives a corrupt logo and product image by falling back", async () => {
    const m = buildQuotationModel(sampleQuotation({ items: [item(0)] }), company, [true]);
    const junk = Buffer.from("not an image");
    const r = await renderQuotationDocument(m, fonts, { logo: junk, qr: junk, items: [junk] });
    expect(r.pages).toBe(1);
  });
});

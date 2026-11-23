// Pure: QuotationDto + company profile -> everything the PDF prints, already formatted.
// Totals are read from the stored DTO (the authoritative values); line maths reuse calculateLineItem, the same module
// the quotation form uses for its live preview, so the PDF can never disagree with the screen.
import { calculateLineItem, round2 } from "../calc";
import type { QuotationDto } from "../service";
import { quotationNumber } from "../number";
import { amount, amountInWords, formatDate, money, percent, quantity, str } from "./format";
import { stateCodeFromGstin, stateCodeFromText, stateName, taxBreakup } from "./gst";

export type CompanyProfile = { name: string; address: string; phone: string; email: string; website: string; gstin: string; pan: string };
export type Field = { label: string; value: string };
export type PartyBlock = { heading: string; title: string; lines: string[]; fields: Field[] };
export type ItemRow = {
  index: number; name: string; description: string; hsn: string; qty: string; rate: string; discount: string;
  taxRate: string; taxAmount: string; total: string; image: number | null;
};
export type TotalLine = { label: string; value: string; tone?: "muted" | "negative" };
export type QuotationDocModel = {
  number: string;
  company: CompanyProfile;
  meta: Field[];
  billTo: PartyBlock;
  shipTo: PartyBlock;
  items: ItemRow[];
  columns: { hsn: boolean; discount: boolean };
  totals: TotalLine[];
  grandTotal: string;
  afterTotal: TotalLine[];
  amountInWords: string;
  bank: Field[];
  terms: string[];
  notes: string;
  metadata: { title: string; subject: string; author: string; keywords: string; created: Date };
};

/** Values the lead picker inserts when a field is unknown; printing them would look like real data. */
const PLACEHOLDERS = new Set(["unnamed company", "unnamed contact", "—", "-", "n/a", "na"]);
const clean = (v: unknown) => { const s = str(v).replace(/[ \t]+/g, " "); return PLACEHOLDERS.has(s.toLowerCase()) ? "" : s; };
const same = (a: string, b: string) => a.replace(/\s+/g, " ").toLowerCase() === b.replace(/\s+/g, " ").toLowerCase();
const fields = (pairs: [string, string][]): Field[] => pairs.filter(([, v]) => v).map(([label, value]) => ({ label, value }));
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Terms are stored as one text block; each non-empty line is a clause. Existing "1." / "-" markers are stripped (we number them). */
export function splitTerms(terms: string): string[] {
  return terms.split(/\r?\n/).map((t) => t.replace(/^\s*(?:\d{1,2}[.)]|[-*•·])\s+/, "").trim()).filter(Boolean);
}

export function buildQuotationModel(q: QuotationDto, company: CompanyProfile, imageSlots: (boolean | null)[] = []): QuotationDocModel {
  const number = quotationNumber(q.invoiceDetails);
  const inv = q.invoiceDetails;
  const party = q.party;
  const ship = obj(party.selectedShippingAddress);

  // ---- customer ----
  const name = clean(party.name);
  const companyName = clean(party.company);
  const title = companyName || name || "Customer";
  const billAddress = clean(party.billToAddress);
  const state = clean(party.state);
  // Older records copy the issuing company's PAN into the party; never print our PAN as the customer's.
  const partyPan = clean(party.pan);
  const customerPan = partyPan && !same(partyPan, company.pan) ? partyPan : "";
  const customerGstin = clean(party.gstin ?? party.gst ?? party.gstNumber);
  const billTo: PartyBlock = {
    heading: "Bill To",
    title,
    lines: [companyName && name && !same(name, companyName) ? `Attn: ${name}` : "", billAddress].filter(Boolean),
    fields: fields([["State", state], ["Phone", clean(party.phone)], ["Email", clean(party.email)], ["GSTIN", customerGstin], ["PAN", customerPan]]),
  };
  const shipAddress = clean(ship.address);
  const shipState = clean(ship.state);
  const shipLabel = clean(ship.name);
  const shipIsBilling = !shipAddress || (same(shipAddress, billAddress) && (!shipState || same(shipState, state)));
  const shipTo: PartyBlock = shipIsBilling
    ? { heading: "Ship To", title, lines: ["Same as billing address"], fields: [] }
    : {
      heading: "Ship To",
      title: shipLabel && !/^(billing|shipping) address$/i.test(shipLabel) ? shipLabel : title,
      lines: [shipAddress], fields: fields([["State", shipState]]),
    };

  // ---- GST place of supply ----
  const placeOfSupply = clean(inv.placeOfSupply) || shipState || state;
  const supplyState = stateCodeFromText(placeOfSupply);
  const companyState = stateCodeFromGstin(company.gstin);
  const posLabel = supplyState ? `${stateName(supplyState)} (${supplyState})` : placeOfSupply;

  const meta = fields([
    ["Quotation No.", number],
    ["Date", formatDate(inv.date || q.createdAt)],
    ["Valid Until", formatDate(inv.validityDate)],
    ["PO No.", clean(inv.poNo)],
    ["Place of Supply", posLabel],
  ]);

  // ---- items ----
  const lines = q.items.map((it) => ({ it, li: calculateLineItem(it) }));
  const items: ItemRow[] = lines.map(({ it, li }, i) => {
    const description = str(it.description);
    return {
      index: i + 1,
      name: str(it.name).replace(/\s+/g, " ") || description.split(/\r?\n/)[0] || `Item ${i + 1}`,
      description: description && !same(description, str(it.name)) ? description : "",
      hsn: clean(it.hsn),
      qty: quantity(li.qty),
      rate: amount(li.price),
      discount: li.discountPct ? percent(li.discountPct) : "",
      taxRate: percent(li.taxRate),
      taxAmount: amount(li.taxAmount),
      total: amount(li.total),
      image: imageSlots[i] ? i : null,
    };
  });

  // ---- totals (stored values only) ----
  const t = q.totals;
  const totals: TotalLine[] = [];
  const gross = round2(lines.reduce((s, { li }) => s + li.amount, 0));
  const lineDiscount = round2(lines.reduce((s, { li }) => s + li.discountAmount, 0));
  // Show the gross / item-discount reconciliation only when it reproduces the stored taxable subtotal exactly.
  if (lineDiscount > 0 && round2(gross - lineDiscount) === round2(t.subtotal)) {
    totals.push({ label: "Gross Amount", value: money(gross) }, { label: "Item Discount", value: `-${money(lineDiscount)}`, tone: "negative" });
  }
  totals.push({ label: "Taxable Amount", value: money(t.subtotal) });
  const tax = taxBreakup({ totalTax: t.totalTax, lines: lines.map(({ li }) => li), companyState, supplyState });
  for (const l of tax.lines) totals.push({ label: l.label, value: money(l.amount) });
  if (!tax.lines.length) totals.push({ label: "GST", value: money(0), tone: "muted" });
  if (t.additionalCharges) totals.push({ label: "Additional Charges", value: money(t.additionalCharges) });
  if (t.totalDiscount) totals.push({ label: "Discount", value: `-${money(t.totalDiscount)}`, tone: "negative" });
  if (t.roundOff) totals.push({ label: "Round Off", value: t.roundOff > 0 ? `+${money(t.roundOff)}` : money(t.roundOff) });
  const afterTotal: TotalLine[] = t.amountReceived
    ? [{ label: "Amount Received", value: money(t.amountReceived) }, { label: "Balance Due", value: money(t.balanceAmount) }]
    : [];

  // ---- payment ----
  const b = q.bankDetails;
  const bank = fields([
    ["Beneficiary", clean(b.accountHolder)], ["Bank", clean(b.bankName)], ["Account No.", clean(b.accountNumber)],
    ["IFSC", clean(b.ifscCode).toUpperCase()], ["Branch", clean(b.branch)], ["UPI ID", clean(b.upiId)],
  ]);

  const customer = companyName || name;
  return {
    number, company, meta, billTo, shipTo, items,
    columns: { hsn: items.some((i) => i.hsn), discount: items.some((i) => i.discount) },
    totals, grandTotal: money(t.grandTotal), afterTotal, amountInWords: amountInWords(t.grandTotal), bank,
    terms: splitTerms(q.terms ?? ""), notes: str(q.notes),
    metadata: {
      title: `Quotation ${number}`,
      subject: customer ? `Quotation ${number} for ${customer}` : `Quotation ${number}`,
      author: company.name,
      keywords: ["Quotation", number, customer].filter(Boolean).join(", "),
      created: new Date(q.updatedAt || q.createdAt),
    },
  };
}

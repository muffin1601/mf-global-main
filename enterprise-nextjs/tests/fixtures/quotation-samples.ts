// Synthetic quotations for PDF regression tests and scripts/quotation-pdf-samples.ts.
// Every customer, address, GSTIN and bank value here is fictitious test data.
import { calculateQuotationTotals, type SummaryInput } from "../../src/server/quotations/calc";
import type { QuotationDto } from "../../src/server/quotations/service";

type Item = QuotationDto["items"][number];

export const SAMPLE_SETTINGS = { companyName: "MF Global Services", address: "F-901, Okhla Industrial Area Phase 1, New Delhi, 110025", gst: "07ABCDE1234F1Z5", pan: "ABCDE1234F" };

export const SAMPLE_BANK = { accountHolder: "MF Global Services (TEST)", bankName: "Sample Bank Ltd (TEST)", accountNumber: "000012345678", ifscCode: "SMPL0000001", upiId: "" };

const PRODUCTS = [
  ["Ergonomic Mesh Office Chair with Adjustable Lumbar Support", "9401", 6850, 18],
  ["Modular Workstation 4-Seater (1200 x 600 mm)", "9403", 38500, 18],
  ["Stainless Steel Water Dispenser, 3-Tap", "8418", 14200, 18],
  ["A4 Copier Paper 75 GSM (Box of 5 Reams)", "4802", 1450, 12],
  ["LED Panel Light 36W Square", "9405", 980, 12],
  ["Fire Extinguisher ABC Type 6 kg", "8424", 2650, 18],
  ["Industrial Floor Cleaning Machine", "8479", 124000, 28],
  ["First Aid Kit (Workplace, 50 Persons)", "3006", 1850, 5],
  ["Biometric Attendance Terminal", "8471", 9800, 18],
  ["Annual Maintenance Service Visit", "998719", 4500, 18],
] as const;

export function item(i: number, overrides: Partial<Item> = {}): Item {
  const [name, hsn, price, tax] = PRODUCTS[i % PRODUCTS.length]!;
  const set = Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined));
  return { name, description: `Model MF-${100 + i}. Finish: standard. Warranty as per manufacturer.`, hsn, image: "", qty: (i % 4) + 1, price, discount: i % 3 === 0 ? 5 : 0, tax, ...set };
}

const LONG_TERMS = [
  "Payment Terms: 70% Advance at the time of order, Rest Amount at the time of Delivery.",
  "Delivery Time: 7-10 days.",
  "Logistic Cost extra as per transportation.",
  ...Array.from({ length: 14 }, (_, k) => `Clause ${k + 4}: Synthetic long-form condition used to test how terms flow across pages. ` +
    "Goods once sold will be governed by the applicable warranty of the manufacturer; installation, unloading, and site readiness are the responsibility of the buyer unless agreed in writing. ".repeat(k % 3 + 1)),
].join("\n");

export function sampleQuotation(opts: {
  number?: string; items: Item[]; summary?: SummaryInput; placeOfSupply?: string; state?: string; longAddress?: boolean; ship?: boolean;
  terms?: string; notes?: string; bank?: Record<string, string> | null; poNo?: string; gstin?: string; email?: string;
}): QuotationDto {
  const summary = { discount: 0, discountType: "₹", additionalCharges: 0, autoRoundOff: false, roundOffSign: "+", roundOffAmount: 0, amountReceived: 0, ...opts.summary };
  const address = opts.longAddress
    ? "Plot No. 1234-B, Phase III, Sector 62, Behind the Electronic City Metro Station, Opposite Industrial Training Institute Gate No. 4, Synthetic Industrial Estate, Near Fictional Logistics Park, Noida, Gautam Buddh Nagar, Uttar Pradesh - 201309, India"
    : "221B Test Avenue, Andheri East, Mumbai 400069";
  const state = opts.state ?? "Maharashtra";
  const shipping = opts.ship ? { name: "Site Office", address: "Warehouse 7, Fictional Logistics Park, Bhiwandi, Thane 421302", state } : { name: "Billing Address", address, state };
  return {
    id: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", ownerName: "Test User",
    party: {
      name: "Rahul Verma", company: "Acme Industrial Supplies Pvt. Ltd. (TEST)", phone: "+91 90000 00000", billToAddress: address, state, pan: SAMPLE_SETTINGS.pan,
      ...(opts.gstin ? { gstin: opts.gstin } : {}), ...(opts.email ? { email: opts.email } : {}),
      shippingAddresses: [shipping], selectedShippingAddress: shipping,
    },
    bankDetails: opts.bank === null ? {} : (opts.bank ?? SAMPLE_BANK),
    invoiceDetails: { prefix: "MF/Q/25-26/", number: opts.number ?? "1042", date: "2026-11-23", validityDays: "30", validityDate: "2026-12-23", poNo: opts.poNo ?? "", placeOfSupply: opts.placeOfSupply ?? state },
    terms: opts.terms ?? "Payment Terms: 70% Advance at the time of order, Rest Amount at the time of Delivery.\nDelivery Time: 7-10 days.\nLogistic Cost extra as per transportation.",
    notes: opts.notes ?? "SYNTHETIC TEST DATA - not a real quotation.",
    summary, totals: calculateQuotationTotals(opts.items, summary),
    createdAt: "2026-11-23T05:30:00.000Z", updatedAt: "2026-11-23T05:30:00.000Z",
    items: opts.items,
  };
}

const items = (n: number, f?: (i: number) => Partial<Item>) => Array.from({ length: n }, (_, i) => item(i, f?.(i)));

/** Named scenarios covering the layout matrix: sizes, long text, tax types and edge cases. */
export const SCENARIOS: Record<string, { q: QuotationDto; logo?: boolean; images?: boolean; settings?: typeof SAMPLE_SETTINGS | null }> = {
  "01-single-item-intra-state": { q: sampleQuotation({ number: "1001", items: items(1), state: "Delhi", gstin: "07AAAAA0000A1Z5", email: "purchase@acme.test" }) },
  "02-five-items-inter-state": {
    q: sampleQuotation({ number: "1002", items: items(5), poNo: "PO/ACME/7781", ship: true, gstin: "27AAAAA0000A1Z5",
      summary: { discount: 1500, discountType: "₹", additionalCharges: 2500, autoRoundOff: true, roundOffSign: "-", roundOffAmount: 0.4 } }),
  },
  "03-fifteen-items-mixed-rates": { q: sampleQuotation({ number: "1003", items: items(15), state: "Delhi", summary: { discount: 2, discountType: "%" } }), images: true },
  "04-thirty-items": { q: sampleQuotation({ number: "1004", items: items(30), state: "Karnataka" }) },
  "05-fifty-five-items": { q: sampleQuotation({ number: "1005", items: items(55), state: "Chandigarh", summary: { amountReceived: 50000 } }), images: true },
  "06-long-text": {
    q: sampleQuotation({
      number: "1006", longAddress: true, ship: true, state: "Uttar Pradesh", terms: LONG_TERMS,
      notes: "SYNTHETIC TEST DATA - not a real quotation.\n\n" + "Long note paragraph to verify wrapping and page flow. ".repeat(30),
      items: items(8, (i) => ({
        name: i === 2 ? "Heavy-Duty Industrial Racking System with Galvanised Steel Uprights, Adjustable Beams and Mesh Decking for Warehouse Storage (Custom Configuration)" : undefined,
        description: i === 4 ? "Detailed specification. " + "Every component is powder coated, load tested to 500 kg per level, and supplied with anchoring hardware, safety pins and installation drawings. ".repeat(48) : undefined,
      })),
    }),
  },
  "07-edge-no-logo-no-gstin-no-bank-large-values": {
    q: sampleQuotation({
      number: "1007", bank: null, state: "Tamil Nadu", terms: "",
      items: [item(6, { qty: 750, price: 124000.55, discount: 0 }), item(1, { qty: 3.5, price: 38500.25, discount: 0, tax: 0 })],
    }),
    logo: false, settings: { ...SAMPLE_SETTINGS, gst: "" },
  },
};

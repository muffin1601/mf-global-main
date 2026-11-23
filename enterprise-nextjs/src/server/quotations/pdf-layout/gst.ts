// Presentation-only GST breakup. It never changes a stored total: the components it returns always sum exactly to the
// quotation's stored `totalTax`. When the supply type cannot be determined it falls back to a single "GST" line.
import { round2 } from "../calc";
import { percent } from "./format";

/** GST state / UT codes (first two digits of a GSTIN). */
const STATES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
  "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland",
  "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand",
  "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
  "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
};
/** Union territories without a legislature levy UTGST instead of SGST. */
const UTGST = new Set(["04", "26", "31", "35", "38"]);
const ALIASES: Record<string, string> = {
  newdelhi: "07", nctofdelhi: "07", delhincr: "07", orissa: "21", pondicherry: "34", uttaranchal: "05",
  damananddiu: "26", dadraandnagarhaveli: "26", andamanandnicobar: "35",
};
const key = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
const BY_NAME = new Map<string, string>([...Object.entries(STATES).map(([code, name]) => [key(name), code] as const), ...Object.entries(ALIASES)]);

export const stateName = (code: string | null) => (code ? STATES[code] ?? null : null);

/** "07AAACM1234A1Z5" -> "07" when it is a known state code. */
export function stateCodeFromGstin(gstin: string): string | null {
  const m = /^\s*(\d{2})[A-Z0-9]{13}\s*$/i.exec(gstin);
  return m && STATES[m[1]!] ? m[1]! : null;
}

/** Accepts "Delhi", "07", "07-Delhi", "Delhi (07)", "NEW DELHI". Unknown text returns null (never guessed). */
export function stateCodeFromText(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  const code = /^(\d{2})\b/.exec(t)?.[1] ?? /\((\d{2})\)/.exec(t)?.[1];
  if (code && STATES[code]) return code;
  return BY_NAME.get(key(t.replace(/\(.*?\)|^\d{2}\s*[-–:]?\s*/g, ""))) ?? null;
}

export type SupplyType = "intra" | "inter" | "unknown";
export type TaxLine = { label: string; amount: number };
export type TaxBreakup = { supply: SupplyType; lines: TaxLine[] };

/**
 * Split the stored GST total into CGST+SGST/UTGST (intra-state) or IGST (inter-state).
 * Per-rate lines are shown only when the line items reproduce the stored total exactly (otherwise, e.g. for a
 * migrated quotation whose stored tax differs, one aggregate line per component is shown).
 */
export function taxBreakup(opts: { totalTax: number; lines: { taxRate: number; taxAmount: number }[]; companyState: string | null; supplyState: string | null }): TaxBreakup {
  const { totalTax, companyState, supplyState } = opts;
  const supply: SupplyType = companyState && supplyState ? (companyState === supplyState ? "intra" : "inter") : "unknown";
  if (!totalTax) return { supply, lines: [] };

  const groups = new Map<number, number>();
  for (const l of opts.lines) if (l.taxAmount) groups.set(l.taxRate, round2((groups.get(l.taxRate) ?? 0) + l.taxAmount));
  const consistent = round2([...groups.values()].reduce((a, b) => a + b, 0)) === round2(totalTax);
  const perRate = consistent && groups.size > 0 && groups.size <= 3;
  const buckets: [number | null, number][] = perRate ? [...groups.entries()].sort((a, b) => a[0] - b[0]) : [[null, totalTax]];
  const at = (rate: number | null) => (rate === null ? "" : ` @ ${percent(rate)}`);

  const lines: TaxLine[] = [];
  for (const [rate, tax] of buckets) {
    if (supply === "intra") {
      const central = round2(tax / 2);
      const half = rate === null ? null : rate / 2;
      lines.push({ label: `CGST${at(half)}`, amount: central });
      lines.push({ label: `${UTGST.has(supplyState!) ? "UTGST" : "SGST"}${at(half)}`, amount: round2(tax - central) });
    } else {
      lines.push({ label: `${supply === "inter" ? "IGST" : "GST"}${at(rate)}`, amount: tax });
    }
  }
  return { supply, lines };
}

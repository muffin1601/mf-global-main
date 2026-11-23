// Pure formatting helpers for the quotation PDF. No server-only imports, so tests and the sample script can use them.

const INR = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const QTY = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
const PCT = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });

/** 123456.7 -> "1,23,456.70" (Indian digit grouping, always two decimals). Negative zero prints as 0.00. */
export const amount = (n: number) => INR.format(Object.is(n, -0) ? 0 : n);
/** 123456.7 -> "₹1,23,456.70"; negatives as "-₹1,234.00". */
export const money = (n: number) => (n < 0 ? `-₹${amount(-n)}` : `₹${amount(n)}`);
export const quantity = (n: number) => QTY.format(n);
export const percent = (n: number) => `${PCT.format(n)}%`;

export const str = (v: unknown): string => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());

/** "2026-11-23" or an ISO timestamp -> "23 Nov 2026" in IST. Empty for missing/invalid. */
export function formatDate(v: unknown): string {
  const s = str(v);
  if (!s) return "";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00+05:30` : s);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen",
  "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function below100(n: number): string {
  if (n < 20) return ONES[n]!;
  const t = TENS[Math.floor(n / 10)]!;
  return n % 10 ? `${t}-${ONES[n % 10]}` : t;
}
function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : "", r ? below100(r) : ""].filter(Boolean).join(" ");
}
/** Indian numbering (Crore / Lakh / Thousand). Crores recurse, so 1,00,00,00,00,000 reads "One Lakh Crore". */
function indianWords(n: number): string {
  if (n === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7);
  if (crore) parts.push(`${indianWords(crore)} Crore`);
  let rest = n % 1e7;
  const lakh = Math.floor(rest / 1e5);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  rest %= 1e5;
  const thousand = Math.floor(rest / 1000);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  rest %= 1000;
  if (rest) parts.push(below1000(rest));
  return parts.join(" ");
}

/** 1234.5 -> "Indian Rupees One Thousand Two Hundred Thirty-Four and Fifty Paise Only". Uses the decimal string, never float maths. */
export function amountInWords(value: number): string {
  if (!Number.isFinite(value)) return "";
  const [rupeeText, paiseText = "00"] = Math.abs(value).toFixed(2).split(".");
  const rupees = Number(rupeeText);
  const paise = Number(paiseText);
  const sign = value < 0 && (rupees || paise) ? "Minus " : "";
  const paisePart = paise ? ` and ${below100(paise)} Paise` : "";
  if (!rupees && paise) return `Indian Rupees ${sign}Zero${paisePart} Only`;
  return `Indian Rupees ${sign}${indianWords(rupees)}${paisePart} Only`;
}

/** Safe, professional download name: MF_Global_Quotation_MF_Q_25-26_123.pdf */
export function quotationFileName(number: string): string {
  const safe = number.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/_+/g, "_").replace(/^[._]+|[._]+$/g, "").slice(0, 80);
  return `MF_Global_Quotation_${safe || "Draft"}.pdf`;
}

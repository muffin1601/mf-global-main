// Static assets for the quotation PDF, read from the project directory (traced into the server bundle via
// outputFileTracingIncludes in next.config.ts). No server-only import, so scripts and tests can load them too.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { PdfFonts } from "./render";

const root = () => process.cwd();
let fontCache: Promise<PdfFonts> | null = null;

/** Noto Sans (SIL OFL 1.1, see assets/fonts/OFL.txt): full Unicode Latin incl. the ₹ sign, which the PDF base-14 fonts lack. */
export function loadFonts(): Promise<PdfFonts> {
  fontCache ??= Promise.all(["Regular", "SemiBold", "Bold"].map((w) => readFile(path.join(root(), "assets", "fonts", `NotoSans-${w}.ttf`))))
    .then(([regular, semibold, bold]) => ({ regular: regular!, semibold: semibold!, bold: bold! }))
    .catch((e: unknown) => { fontCache = null; throw e; });
  return fontCache;
}

/** Company logo; null when absent (the PDF then prints a monogram instead). */
export async function loadLogo(): Promise<Buffer | null> {
  try { return await readFile(path.join(root(), "public", "assets", "quotation-logo.png")); } catch { return null; }
}

export async function loadPaymentQr(): Promise<Buffer | null> {
  try { return await readFile(path.join(root(), "public", "QR.png")); } catch { return null; }
}

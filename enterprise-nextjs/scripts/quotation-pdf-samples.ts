// Render the synthetic quotation scenarios to PDF for visual QA.
//   npx tsx scripts/quotation-pdf-samples.ts [outDir]     (default: ../test-artifacts/quotation-pdf)
// Prints page counts and any layout-bound violations. Uses no database and no network.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { CONTENT_BOTTOM } from "../src/server/quotations/pdf-layout/canvas";
import { loadFonts, loadLogo, loadPaymentQr } from "../src/server/quotations/pdf-layout/assets";
import { companyProfile } from "../src/server/quotations/pdf-layout/company";
import { quotationFileName } from "../src/server/quotations/pdf-layout/format";
import { buildQuotationModel } from "../src/server/quotations/pdf-layout/model";
import { renderQuotationDocument } from "../src/server/quotations/pdf-layout/render";
import { quotationNumber } from "../src/server/quotations/number";
import { SAMPLE_SETTINGS, SCENARIOS } from "../tests/fixtures/quotation-samples";

async function main() {
const out = path.resolve(process.argv[2] ?? "../test-artifacts/quotation-pdf");
await mkdir(out, { recursive: true });
const [fonts, logo, qr] = await Promise.all([loadFonts(), loadLogo(), loadPaymentQr()]);

for (const [name, s] of Object.entries(SCENARIOS)) {
  // Product thumbnails: reuse the logo as a stand-in image on every third row.
  const images = s.q.items.map((_, i) => (s.images && i % 3 === 0 ? logo : null));
  const model = buildQuotationModel(s.q, companyProfile(s.settings === undefined ? SAMPLE_SETTINGS : s.settings, {}), images.map(Boolean));
  const r = await renderQuotationDocument(model, fonts, { logo: s.logo === false ? null : logo, qr: name.startsWith("01") ? qr : null, items: images });
  const file = `${name}__${quotationFileName(quotationNumber(s.q.invoiceDetails))}`;
  await writeFile(path.join(out, file), r.buffer);
  const bad = r.layout.filter((b) => b.bottom > CONTENT_BOTTOM + 0.01 || b.top < 30);
  console.log(`${file}: ${r.pages} page(s), ${(r.buffer.length / 1024).toFixed(0)} KB${bad.length ? `, OUT OF BOUNDS: ${JSON.stringify(bad)}` : ""}`);
}
}

main().catch((e: unknown) => { console.error(e); process.exit(1); });

import "server-only";
import { BUCKETS, storage } from "@/lib/storage";
import { detectFileType } from "@/lib/files/signature";
import { prisma } from "@/lib/prisma/client";
import { isAdmin, type Actor } from "@/server/actor";
import { forbidden } from "@/server/errors";
import { objectPathOf } from "@/server/catalog/images";
import { loadFonts, loadLogo, loadPaymentQr } from "./pdf-layout/assets";
import { companyProfile } from "./pdf-layout/company";
import { quotationFileName } from "./pdf-layout/format";
import { buildQuotationModel } from "./pdf-layout/model";
import { renderQuotationDocument } from "./pdf-layout/render";
import { getQuotation, quotationNumber, type QuotationDto } from "./service";

/** The bundled public/QR.png encodes exactly this UPI payee; it is only printed on quotations paying that payee. */
const BUNDLED_QR_UPI = "0790176a0253328.bqr@kotak";

/** Product image bytes (JPEG/PNG only) from our own storage; never fetches arbitrary URLs and never throws. */
async function loadItemImage(image: string): Promise<Buffer | null> {
  try {
    if (!image) return null;
    const clean = /^[a-z]+:\/\//i.test(image) ? objectPathOf(image) : image.replace(/^\/+/, "").replace(/^uploads\/products\//, "");
    if (!clean || clean.includes("..")) return null;
    const body = await Promise.race([storage.download(BUCKETS.productImages, clean), new Promise<null>((r) => setTimeout(() => r(null), 4000))]);
    if (!body || body.length > 2_000_000) return null;
    const type = detectFileType(body);
    return type === "jpeg" || type === "png" ? body : null;
  } catch {
    return null;
  }
}

export async function renderQuotationPdf(q: QuotationDto): Promise<Buffer> {
  const [settings, fonts, logo, itemImages] = await Promise.all([
    prisma.companySettings.findFirst().catch(() => null),
    loadFonts(),
    loadLogo(),
    Promise.all(q.items.map((i) => loadItemImage(i.image))),
  ]);
  const qr = String(q.bankDetails.upiId ?? "").trim().toLowerCase() === BUNDLED_QR_UPI ? await loadPaymentQr() : null;
  const model = buildQuotationModel(q, companyProfile(settings), itemImages.map(Boolean));
  const { buffer } = await renderQuotationDocument(model, fonts, { logo, qr, items: itemImages });
  return buffer;
}

/** Authorise (owner or admin) then render. Returns the file name + bytes. */
export async function quotationPdf(actor: Actor, id: string) {
  const q = await getQuotation(actor, id);
  if (!isAdmin(actor) && q.userId !== actor.id) throw forbidden("Access denied");
  const body = await renderQuotationPdf(q);
  return { name: quotationFileName(quotationNumber(q.invoiceDetails)), body };
}

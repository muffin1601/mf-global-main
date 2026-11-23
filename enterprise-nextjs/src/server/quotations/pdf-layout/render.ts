import PDFDocument from "pdfkit";
import { Canvas, CONTENT_TOP, MARGIN_X, PAGE, type LayoutBox } from "./canvas";
import type { QuotationDocModel } from "./model";
import {
  drawContinuationHeader, drawHeader, drawItemsTable, drawParties, drawSignature, drawStationery, drawSummary, drawTerms,
  notesParagraphs, SIGNATURE_H, type Images,
} from "./sections";

export type PdfFonts = { regular: Buffer; semibold: Buffer; bold: Buffer };
export type RenderedQuotation = { buffer: Buffer; pages: number; layout: LayoutBox[] };

/** Lay out and render a quotation model to an A4 PDF. Deterministic for the same model and assets. */
export function renderQuotationDocument(m: QuotationDocModel, fonts: PdfFonts, images: Images): Promise<RenderedQuotation> {
  const doc = new PDFDocument({
    size: [PAGE.width, PAGE.height],
    // Bottom margin sits below the footer: our own pagination decides page breaks, never pdfkit.
    margins: { top: CONTENT_TOP, left: MARGIN_X, right: MARGIN_X, bottom: 12 },
    bufferPages: true,
    pdfVersion: "1.7",
    lang: "en-IN",
    displayTitle: true,
    info: {
      Title: m.metadata.title, Author: m.metadata.author, Subject: m.metadata.subject, Keywords: m.metadata.keywords,
      Creator: `${m.company.name} CRM`, Producer: `${m.company.name} CRM`, CreationDate: m.metadata.created, ModDate: m.metadata.created,
    },
  });
  doc.registerFont("R", fonts.regular);
  doc.registerFont("S", fonts.semibold);
  doc.registerFont("B", fonts.bold);
  doc.font("R");

  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const c = new Canvas(doc);
  c.onContinuation = () => drawContinuationHeader(c, m);
  drawHeader(c, m, images);
  drawParties(c, m);
  drawItemsTable(c, m, images);
  // The signature always shares a page with the content before it.
  const hasTail = m.terms.length > 0 || notesParagraphs(m.notes).length > 0;
  drawSummary(c, m, images, hasTail ? 0 : SIGNATURE_H);
  drawTerms(c, m, SIGNATURE_H);
  drawSignature(c, m);

  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    drawStationery(c, m, i + 1, range.count);
  }
  doc.end();
  return done.then((buffer) => ({ buffer, pages: range.count, layout: c.layout }));
}

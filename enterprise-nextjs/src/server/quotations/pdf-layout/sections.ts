// Reusable quotation PDF sections. Each one draws at the canvas cursor, keeps itself inside the content area
// (adding pages where needed), records its bounding box and advances the cursor.
import { Canvas, COLOR, CONTENT_BOTTOM, CONTENT_TOP, CONTENT_WIDTH, FOOTER_RULE_Y, MARGIN_X, PAGE, RIGHT, type TextStyle } from "./canvas";
import type { Field, ItemRow, PartyBlock, QuotationDocModel, TotalLine } from "./model";

export type Images = { logo: Buffer | null; qr: Buffer | null; items: (Buffer | null)[] };

const W = CONTENT_WIDTH;
const LABEL: TextStyle = { size: 7, font: "B", color: COLOR.navy, spacing: 0.8 };
const SMALL: TextStyle = { size: 8, color: COLOR.body, lineGap: 1.2 };

function safeImage(c: Canvas, img: Buffer, x: number, y: number, box: [number, number]): boolean {
  try { c.doc.image(img, x, y, { fit: box, align: "center", valign: "center" }); return true; } catch { return false; }
}

/** Monogram used when no logo is configured or the file cannot be decoded. */
function monogram(c: Canvas, name: string, x: number, y: number, size: number) {
  const words = name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w));
  // "MF Global Services" -> "MF" (a leading acronym is the brand); otherwise the first two initials.
  const initials = (/^[A-Z]{2,3}$/.test(words[0] ?? "") ? words[0]! : words.slice(0, 2).map((w) => w[0]!.toUpperCase()).join("")) || "Q";
  c.doc.save().roundedRect(x, y, size, size, 6).fill(COLOR.navy).restore();
  c.text(initials, x, y + size / 2 - 9, size, { size: 15, font: "B", color: COLOR.white }, "center");
}

// ---- header ------------------------------------------------------------------------------------------------

const LOGO = 58;
const META_W = 196;

export function drawHeader(c: Canvas, m: QuotationDocModel, images: Images) {
  const top = c.y;
  const co = m.company;
  if (!images.logo || !safeImage(c, images.logo, MARGIN_X, top, [LOGO, LOGO])) monogram(c, co.name, MARGIN_X, top, LOGO);

  // Company block
  const x = MARGIN_X + LOGO + 12;
  const width = RIGHT - META_W - 18 - x;
  let y = top + 2;
  y += c.text(co.name, x, y, width, { size: 15, font: "B", color: COLOR.navy }) + 3;
  y += c.text(co.address, x, y, width, SMALL) + 2;
  const contact = [co.phone && `Tel: ${co.phone}`, co.email].filter(Boolean).join("   |   ");
  y += c.text(contact, x, y, width, SMALL);
  y += c.text(co.website, x, y, width, SMALL);
  const ids = [co.gstin && `GSTIN: ${co.gstin}`, co.pan && `PAN: ${co.pan}`].filter(Boolean).join("   |   ");
  if (ids) y += 2 + c.text(ids, x, y + 2, width, { size: 8, font: "S", color: COLOR.ink });
  const leftEnd = Math.max(top + LOGO, y);

  // Title + meta panel
  const mx = RIGHT - META_W;
  c.text("QUOTATION", mx, top - 2, META_W, { size: 20, font: "B", color: COLOR.navy, spacing: 2 }, "right");
  let my = top + 30;
  const labelW = 74, valueW = META_W - labelW - 16;
  const rows = m.meta.map((f) => ({ f, h: Math.max(c.measure(f.value, valueW, { size: 8.5, font: "S" }), 11) }));
  const panelH = rows.reduce((s, r) => s + r.h + 5, 0) + 10;
  c.doc.save().roundedRect(mx, my, META_W, panelH, 3).fill(COLOR.navySoft).restore();
  my += 7;
  for (const { f, h } of rows) {
    c.text(f.label, mx + 8, my + 1, labelW, { size: 7.5, color: COLOR.muted });
    c.text(f.value, mx + 8 + labelW, my, valueW, { size: 8.5, font: "S", color: COLOR.ink }, "right");
    my += h + 5;
  }
  const bottom = Math.max(leftEnd, top + 30 + panelH) + 14;
  c.rule(bottom, COLOR.navy, 1);
  c.record("header", top - 2, bottom);
  c.y = bottom + 14;
}

/** Compact running header for pages 2+. Returns where content starts. */
export function drawContinuationHeader(c: Canvas, m: QuotationDocModel): number {
  const y = CONTENT_TOP - 4;
  c.line(m.company.name, MARGIN_X, y, W / 2, { size: 10, font: "B", color: COLOR.navy });
  c.line(`Quotation ${m.number}  (continued)`, MARGIN_X + W / 2, y + 1.5, W / 2, { size: 8.5, font: "S", color: COLOR.muted }, "right");
  c.rule(y + 19, COLOR.navy, 0.8);
  c.record("running-header", y, y + 19);
  return y + 31;
}

// ---- customer ----------------------------------------------------------------------------------------------

const PARTY_PAD = 10;
const FIELD_LABEL_W = 44;

function partyHeight(c: Canvas, p: PartyBlock, width: number) {
  const inner = width - 2 * PARTY_PAD;
  let h = 18 + c.measure(p.title, inner, { size: 9.5, font: "S" }) + 2;
  for (const l of p.lines) h += c.measure(l, inner, SMALL) + 1;
  for (const f of p.fields) h += Math.max(c.measure(f.value, inner - FIELD_LABEL_W, SMALL), 10) + 1.5;
  return h + PARTY_PAD + 2;
}

function drawParty(c: Canvas, p: PartyBlock, x: number, y: number, width: number, height: number) {
  const inner = width - 2 * PARTY_PAD;
  c.doc.save().roundedRect(x, y, width, height, 3).lineWidth(0.6).strokeColor(COLOR.hairline).stroke().restore();
  c.doc.save().rect(x, y + 3, 2.2, 12).fill(COLOR.navy).restore();
  c.text(p.heading.toUpperCase(), x + PARTY_PAD, y + 6, inner, LABEL);
  let cy = y + 20;
  cy += c.text(p.title, x + PARTY_PAD, cy, inner, { size: 9.5, font: "S", color: COLOR.ink }) + 2;
  for (const l of p.lines) cy += c.text(l, x + PARTY_PAD, cy, inner, SMALL) + 1;
  for (const f of p.fields) {
    c.text(f.label, x + PARTY_PAD, cy + 0.5, FIELD_LABEL_W, { size: 7.5, color: COLOR.muted });
    cy += Math.max(c.text(f.value, x + PARTY_PAD + FIELD_LABEL_W, cy, inner - FIELD_LABEL_W, SMALL), 10) + 1.5;
  }
}

export function drawParties(c: Canvas, m: QuotationDocModel) {
  const gap = 14;
  const width = (W - gap) / 2;
  const height = Math.max(partyHeight(c, m.billTo, width), partyHeight(c, m.shipTo, width));
  c.ensure(height);
  const top = c.y;
  drawParty(c, m.billTo, MARGIN_X, top, width, height);
  drawParty(c, m.shipTo, MARGIN_X + width + gap, top, width, height);
  c.record("parties", top, top + height);
  c.y = top + height + 16;
}

// ---- items table -------------------------------------------------------------------------------------------

type Col = { key: keyof ItemRow | "gst"; title: string; width: number; align: "left" | "right" | "center" };

export function tableColumns(m: QuotationDocModel): Col[] {
  const cols: Col[] = [
    { key: "index", title: "#", width: 22, align: "center" },
    { key: "name", title: "Item & Description", width: 0, align: "left" },
    ...(m.columns.hsn ? [{ key: "hsn", title: "HSN/SAC", width: 48, align: "left" } as Col] : []),
    { key: "qty", title: "Qty", width: 36, align: "right" },
    { key: "rate", title: "Rate (₹)", width: 62, align: "right" },
    ...(m.columns.discount ? [{ key: "discount", title: "Disc.", width: 36, align: "right" } as Col] : []),
    { key: "gst", title: "GST", width: 58, align: "right" },
    { key: "total", title: "Amount (₹)", width: 74, align: "right" },
  ];
  cols[1]!.width = W - cols.reduce((s, col) => s + col.width, 0);
  return cols;
}

const PAD_X = 5, PAD_Y = 5, HEAD_H = 22, THUMB = 28;
const NAME: TextStyle = { size: 8.5, font: "S", color: COLOR.ink, lineGap: 0.5 };
const DESC: TextStyle = { size: 7.5, color: COLOR.muted, lineGap: 1 };
const CELL: TextStyle = { size: 8.5, color: COLOR.ink };
const SUB: TextStyle = { size: 7, color: COLOR.muted };
const CONT: TextStyle = { size: 7, font: "S", color: COLOR.muted };

function tableHeader(c: Canvas, cols: Col[]) {
  const y = c.y;
  c.doc.save().rect(MARGIN_X, y, W, HEAD_H).fill(COLOR.navy).restore();
  let x = MARGIN_X;
  for (const col of cols) {
    c.text(col.title, x + PAD_X, y + 7, col.width - 2 * PAD_X, { size: 7.5, font: "S", color: COLOR.white }, col.align);
    x += col.width;
  }
  c.record("table-header", y, y + HEAD_H);
  c.y = y + HEAD_H;
}

/** Space a table needs on a fresh continuation page before any row: running header + table header. */
const freshPageRoom = () => CONTENT_BOTTOM - (CONTENT_TOP + 27) - HEAD_H;

export function drawItemsTable(c: Canvas, m: QuotationDocModel, images: Images) {
  const cols = tableColumns(m);
  const nameCol = cols[1]!;
  const tableTop = c.y;
  // Keep the header with at least one short row.
  c.ensure(HEAD_H + 34);
  tableHeader(c, cols);
  const previousContinuation = c.onContinuation;
  c.onContinuation = () => { const y = previousContinuation(); c.y = y; tableHeader(c, cols); return c.y; };

  m.items.forEach((row, i) => {
    const img = row.image !== null ? images.items[row.image] ?? null : null;
    const textX = img ? THUMB + 6 : 0;
    const textW = nameCol.width - 2 * PAD_X - textX;
    const nameH = c.measure(row.name, textW, NAME);
    const gstH = c.measure(row.taxRate, 60, CELL) + 1 + c.measure(row.taxAmount, 60, SUB);
    const minBody = Math.max(nameH, img ? THUMB : 0, gstH);
    let desc = row.description;
    const descFull = desc ? c.measure(desc, textW, DESC) + 2 : 0;
    const fullH = Math.max(minBody, nameH + descFull) + 2 * PAD_Y;

    // Whole row fits on this page, or on a fresh one: never split it.
    if (fullH > c.room && fullH <= freshPageRoom()) c.newPage();
    // Row taller than a page (very long description): start where at least the name and two description lines fit.
    else if (fullH > c.room && c.room < minBody + 2 * PAD_Y + 24) c.newPage();

    // Continuation slices carry no figures, so their text spans the full width right of the "#" column.
    const wideW = W - cols[0]!.width - 2 * PAD_X;
    const contLabel = `${row.name} (continued)`;
    const contH = c.measure(contLabel, wideW, CONT);
    let first = true;
    while (first || desc) {
      const top = c.y;
      const avail = CONTENT_BOTTOM - top - 2 * PAD_Y;
      const headH = (first ? nameH : contH) + 2;
      const chunkW = first ? textW : wideW;
      let chunk = desc;
      if (desc) {
        const [head, rest] = c.fit(desc, chunkW, DESC, avail - headH);
        chunk = head; desc = rest;
      }
      const chunkH = chunk ? c.measure(chunk, chunkW, DESC) : 0;
      const h = Math.max(first ? minBody : 0, headH + chunkH) + 2 * PAD_Y;
      if (i % 2 === 1) c.doc.save().rect(MARGIN_X, top, W, h).fill(COLOR.zebra).restore();

      let x = MARGIN_X;
      for (const col of cols) {
        const cx = x + PAD_X, cw = col.width - 2 * PAD_X, cy = top + PAD_Y;
        if (col.key === "name") {
          if (first && img) safeImage(c, img, cx, cy, [THUMB, THUMB]);
          if (first) c.text(row.name, cx + textX, cy, textW, NAME);
          else c.text(contLabel, cx, cy, wideW, CONT);
          if (chunk) c.text(chunk, first ? cx + textX : cx, cy + headH, chunkW, DESC);
        } else if (first) {
          if (col.key === "gst") {
            const rh = c.text(row.taxRate, cx, cy, cw, CELL, "right");
            c.text(row.taxAmount, cx, cy + rh + 1, cw, SUB, "right");
          } else {
            const value = String(row[col.key]);
            c.text(value, cx, cy, cw, col.key === "total" ? { ...CELL, font: "S" } : col.key === "index" || col.key === "hsn" ? { ...CELL, size: 8, color: COLOR.body } : CELL, col.align);
          }
        }
        x += col.width;
      }
      c.rule(top + h);
      c.record(first ? "row" : "row-continued", top, top + h);
      c.y = top + h;
      first = false;
      if (desc) c.newPage();
    }
  });

  c.onContinuation = previousContinuation;
  c.rule(c.y, COLOR.navy, 0.8);
  c.record("table", tableTop, c.y);
  c.y += 14;
}

// ---- totals, amount in words, bank ---------------------------------------------------------------------------

const TOTALS_W = 236;
const ROW_H = 15.5;
const GRAND_H = 30;

function fieldsHeight(c: Canvas, fs: Field[], width: number, labelW: number) {
  return fs.reduce((s, f) => s + Math.max(c.measure(f.value, width - labelW, SMALL), 10) + 2, 0);
}

/** `keepWith`: height of what must follow on the same page (the signature, when there are no terms or notes). */
export function drawSummary(c: Canvas, m: QuotationDocModel, images: Images, keepWith = 0) {
  const leftW = W - TOTALS_W - 22;
  const qr = images.qr;
  const bankLabelW = 62;
  const bankW = qr ? leftW - 82 : leftW;
  const wordsH = 12 + c.measure(m.amountInWords, leftW, { size: 8.5, font: "S", lineGap: 1 });
  const bankH = m.bank.length ? 22 + Math.max(fieldsHeight(c, m.bank, bankW, bankLabelW), qr ? 76 : 0) : 0;
  const leftH = wordsH + bankH;
  const rightH = (m.totals.length + m.afterTotal.length) * ROW_H + GRAND_H + 6;
  const height = Math.max(leftH, rightH);
  c.ensure(height + 18 + keepWith <= CONTENT_BOTTOM - CONTENT_TOP - 40 ? height + 18 + keepWith : height);
  const top = c.y;

  // Totals (right)
  const tx = RIGHT - TOTALS_W;
  let ty = top;
  const totalRow = (t: TotalLine) => {
    c.line(t.label, tx + 8, ty + 3.5, TOTALS_W - 120, { size: 8.5, color: t.tone === "muted" ? COLOR.muted : COLOR.body });
    c.line(t.value, tx + TOTALS_W - 118, ty + 3.5, 110, { size: 8.5, font: "S", color: t.tone === "muted" ? COLOR.muted : COLOR.ink }, "right");
    ty += ROW_H;
    c.rule(ty, COLOR.hairline, 0.4, tx, RIGHT);
  };
  m.totals.forEach(totalRow);
  ty += 3;
  c.doc.save().roundedRect(tx, ty, TOTALS_W, GRAND_H, 3).fill(COLOR.navy).restore();
  c.line("Grand Total", tx + 10, ty + 9.5, 90, { size: 10, font: "B", color: COLOR.white });
  c.line(m.grandTotal, tx + 100, ty + 8, TOTALS_W - 110, { size: 12, font: "B", color: COLOR.white }, "right");
  ty += GRAND_H + 3;
  m.afterTotal.forEach(totalRow);

  // Amount in words + bank (left)
  let ly = top;
  c.text("AMOUNT IN WORDS", MARGIN_X, ly, leftW, LABEL);
  ly += 12;
  ly += c.text(m.amountInWords, MARGIN_X, ly, leftW, { size: 8.5, font: "S", color: COLOR.ink, lineGap: 1 });
  if (m.bank.length) {
    ly += 12;
    c.text("BANK DETAILS", MARGIN_X, ly, leftW, LABEL);
    ly += 10;
    c.rule(ly, COLOR.hairline, 0.5, MARGIN_X, MARGIN_X + leftW);
    ly += 5;
    const bankTop = ly;
    for (const f of m.bank) {
      c.text(f.label, MARGIN_X, ly + 0.5, bankLabelW, { size: 7.5, color: COLOR.muted });
      ly += Math.max(c.text(f.value, MARGIN_X + bankLabelW, ly, bankW - bankLabelW, { ...SMALL, color: COLOR.ink }), 10) + 2;
    }
    if (qr) {
      const qx = MARGIN_X + leftW - 72;
      safeImage(c, qr, qx, bankTop, [66, 66]);
      c.text("Scan to pay (UPI)", qx - 4, bankTop + 67, 74, { size: 6.5, color: COLOR.muted }, "center");
    }
  }
  const bottom = top + height;
  c.record("summary", top, bottom);
  c.y = bottom + 18;
}

// ---- terms and notes ----------------------------------------------------------------------------------------

const CLAUSE: TextStyle = { size: 8.5, color: COLOR.body, lineGap: 1.5 };

/** `keep`: height that should stay with the heading (its first paragraph, plus the signature for a one-paragraph tail section). */
function sectionTitle(c: Canvas, title: string, keep: number) {
  // Never strand a heading at the foot of a page; ask for everything in `keep` when that fits on a page at all.
  c.ensure(24 + (keep <= CONTENT_BOTTOM - CONTENT_TOP - 80 ? keep : 40));
  c.text(title, MARGIN_X, c.y, W, { size: 9.5, font: "B", color: COLOR.navy });
  c.rule(c.y + 15, COLOR.hairline, 0.6);
  c.y += 22;
}

/**
 * Flow paragraphs, splitting long ones across pages; `numbered` numbers clauses. `keepWith` is the height of the
 * block that must follow the last paragraph (the signature): a last paragraph that fits on one page moves with it.
 */
function flow(c: Canvas, kind: string, paragraphs: string[], numbered: boolean, keepWith = 0) {
  const indent = numbered ? 16 : 0;
  const width = W - indent;
  paragraphs.forEach((p, i) => {
    let rest = p;
    let first = true;
    if (keepWith && i === paragraphs.length - 1) {
      const need = c.measure(p, width, CLAUSE) + 14 + keepWith;
      if (need > c.room && need <= CONTENT_BOTTOM - CONTENT_TOP - 40) c.newPage();
    }
    while (rest) {
      if (c.room < 14) c.newPage();
      const [head, tail] = c.fit(rest, width, CLAUSE, c.room);
      if (!head) { c.newPage(); continue; }
      const top = c.y;
      if (numbered && first) c.text(`${i + 1}.`, MARGIN_X, top, indent, { ...CLAUSE, font: "S", color: COLOR.navy });
      const h = c.text(head, MARGIN_X + indent, top, width, CLAUSE);
      c.record(kind, top, top + h);
      c.y = top + h + 4;
      rest = tail;
      first = false;
      if (rest) c.newPage();
    }
  });
  c.y += 10;
}

export const notesParagraphs = (notes: string) => notes.split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter(Boolean);

export function drawTerms(c: Canvas, m: QuotationDocModel, keepWith = 0) {
  const notes = notesParagraphs(m.notes);
  const keep = (paragraphs: string[], width: number, tail: boolean) => {
    const first = c.measure(paragraphs[0]!, width, CLAUSE);
    return tail && paragraphs.length === 1 ? first + 14 + keepWith : Math.min(first, 40);
  };
  if (m.terms.length) {
    sectionTitle(c, "Terms & Conditions", keep(m.terms, W - 16, !notes.length));
    flow(c, "terms", m.terms, true, notes.length ? 0 : keepWith);
  }
  if (notes.length) {
    sectionTitle(c, "Notes", keep(notes, W, true));
    flow(c, "notes", notes, false, keepWith);
  }
}

// ---- signature ----------------------------------------------------------------------------------------------

export const SIGNATURE_H = 64;

/** Signature space for a hand or digital signature. No signature image is configured, so none is drawn. */
export function drawSignature(c: Canvas, m: QuotationDocModel) {
  const width = 210;
  c.ensure(SIGNATURE_H);
  const top = c.y;
  const x = RIGHT - width;
  c.line(`For ${m.company.name}`, x, top, width, { size: 9, font: "S", color: COLOR.ink }, "right");
  c.rule(top + 46, COLOR.body, 0.6, x + 50, RIGHT);
  c.line("Authorised Signatory", x, top + 51, width, { size: 8, color: COLOR.muted }, "right");
  c.record("signature", top, top + 62);
  c.y = top + SIGNATURE_H;
}

// ---- footer / page stationery -------------------------------------------------------------------------------

/** Applied to every page after layout, when the total page count is known. */
export function drawStationery(c: Canvas, m: QuotationDocModel, pageNo: number, pages: number) {
  const doc = c.doc;
  const saved = doc.page.margins.bottom;
  doc.page.margins.bottom = 0; // writing in the footer band must never trigger pdfkit's automatic page break
  doc.save().rect(0, 0, PAGE.width, 4).fill(COLOR.navy).restore();
  c.rule(FOOTER_RULE_Y, COLOR.hairline, 0.6);
  const co = m.company;
  const left = [co.name, co.website, co.email].filter(Boolean).join("   ·   ");
  const y = FOOTER_RULE_Y + 8;
  c.line(left, MARGIN_X, y, W - 170, { size: 7, color: COLOR.muted });
  c.line(`${m.number}   ·   Page ${pageNo} of ${pages}`, RIGHT - 165, y, 165, { size: 7, font: "S", color: COLOR.body }, "right");
  doc.page.margins.bottom = saved;
}

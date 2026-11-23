// Page geometry, theme and a pagination-aware drawing cursor on top of pdfkit.
// All pagination is explicit: content never goes below CONTENT_BOTTOM, and pdfkit's own bottom margin sits under the
// footer so it can never insert a surprise page.

export const PAGE = { width: 595.28, height: 841.89 } as const; // A4 portrait in points (210 x 297 mm)
export const MARGIN_X = 40;
export const CONTENT_TOP = 40;
export const CONTENT_BOTTOM = PAGE.height - 60;
export const FOOTER_RULE_Y = PAGE.height - 44;
export const CONTENT_WIDTH = PAGE.width - 2 * MARGIN_X;
export const RIGHT = MARGIN_X + CONTENT_WIDTH;

export const COLOR = {
  navy: "#14284B",
  navySoft: "#EEF2F8",
  ink: "#1B2430",
  body: "#3A4654",
  muted: "#6B7785",
  hairline: "#DCE2EA",
  zebra: "#F7F9FC",
  white: "#FFFFFF",
} as const;

export type FontName = "R" | "S" | "B"; // Regular, SemiBold, Bold
export type TextStyle = { size: number; font?: FontName; color?: string; lineGap?: number; spacing?: number };
export type LayoutBox = { page: number; kind: string; top: number; bottom: number };

type Doc = PDFKit.PDFDocument;

export class Canvas {
  y = CONTENT_TOP;
  page = 1;
  readonly layout: LayoutBox[] = [];
  /** Draws the running header on a continuation page and returns the y where content may start. */
  onContinuation: () => number = () => CONTENT_TOP;

  constructor(readonly doc: Doc) {}

  get room() { return CONTENT_BOTTOM - this.y; }

  style(s: TextStyle) {
    this.doc.font(s.font ?? "R").fontSize(s.size).fillColor(s.color ?? COLOR.body);
    return this.doc;
  }

  measure(text: string, width: number, s: TextStyle): number {
    if (!text) return 0;
    return this.style(s).heightOfString(text, { width, lineGap: s.lineGap ?? 0, characterSpacing: s.spacing ?? 0 });
  }

  widthOf(text: string, s: TextStyle): number {
    return this.style(s).widthOfString(text, { characterSpacing: s.spacing ?? 0 });
  }

  /** Draw wrapped text at an absolute position; returns its height. Never moves the cursor. */
  text(text: string, x: number, y: number, width: number, s: TextStyle, align: "left" | "right" | "center" = "left"): number {
    if (!text) return 0;
    const h = this.measure(text, width, s);
    this.style(s).text(text, x, y, { width, align, lineGap: s.lineGap ?? 0, characterSpacing: s.spacing ?? 0 });
    return h;
  }

  /** Single line, truncated with an ellipsis to fit `width`. */
  line(text: string, x: number, y: number, width: number, s: TextStyle, align: "left" | "right" = "left") {
    let t = text;
    if (this.widthOf(t, s) > width) {
      while (t.length > 1 && this.widthOf(`${t}…`, s) > width) t = t.slice(0, -1);
      t = `${t.trimEnd()}…`;
    }
    this.style(s).text(t, x, y, { width, align, lineBreak: false, characterSpacing: s.spacing ?? 0 });
  }

  rule(y: number, color: string = COLOR.hairline, weight = 0.6, x1 = MARGIN_X, x2 = RIGHT) {
    this.doc.save().moveTo(x1, y).lineTo(x2, y).lineWidth(weight).strokeColor(color).stroke().restore();
  }

  newPage() {
    this.doc.addPage();
    this.page++;
    this.y = this.onContinuation();
  }

  /** Start a new page unless `height` fits below the cursor. Returns true when a page was added. */
  ensure(height: number): boolean {
    if (this.y + height <= CONTENT_BOTTOM) return false;
    this.newPage();
    return true;
  }

  record(kind: string, top: number, bottom: number) {
    this.layout.push({ page: this.page, kind, top, bottom });
  }

  /**
   * Split `text` so the head fits in `maxHeight` at `width`. Splits on whitespace (keeping line breaks).
   * Returns ["", text] when not even one word fits.
   */
  fit(text: string, width: number, s: TextStyle, maxHeight: number): [string, string] {
    if (this.measure(text, width, s) <= maxHeight) return [text, ""];
    const tokens = text.split(/(\s+)/);
    let lo = 0, hi = tokens.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (this.measure(tokens.slice(0, mid).join("").trimEnd(), width, s) <= maxHeight) lo = mid; else hi = mid - 1;
    }
    if (lo === 0) return ["", text];
    return [tokens.slice(0, lo).join("").trimEnd(), tokens.slice(lo).join("").trimStart()];
  }
}

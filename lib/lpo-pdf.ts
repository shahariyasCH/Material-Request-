// The LPO as a real PDF, drawn by the app itself (pdfkit): it needs no Chrome, so it also works on shared hosting.
// Same content and order as the LPO on screen (lpoHtml in lib/lpo.ts); both read the same facts.
import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { UPLOAD_DIR } from "./db";

export type LpoDoc = {
  number: string; date: string; company: string; watermark: string;
  supplier: string; supplierLine: string; trn: string;
  lines: { description: string; qty: string; unit: string; price: string; amount: string }[];
  total: string; vatRate: string; vat: string; grand: string; words: string;
  project: string; terms: string; delivery: string; quotation: string; contact: string; signer: string;
  letterhead: string | null; signature: string | null; stamp: string | null;
};

const M = 34; // page margin (12 mm)
const W = 595.28 - 2 * M;
const BOTTOM = 841.89 - 40;
export const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
// What the PDF's built-in fonts can write; anything else (Arabic, ≥, Ø with accents…) uses the DejaVu font in assets/fonts.
export const PLAIN = /^[\x20-\x7e\xa0-\xff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u20ac\u2122]*$/;
export const FONT_DIR = path.join(process.cwd(), "assets", "fonts");

/** An uploaded picture, made small and plain (any type, any size) when the server can; else as it is if a PDF can hold it. */
async function picture(rel: string | null): Promise<Buffer | null> {
  if (!rel) return null;
  const file = path.join(UPLOAD_DIR, rel);
  if (!file.startsWith(UPLOAD_DIR) || !fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file);
  try {
    const sharp = (await import("sharp")).default;
    return await sharp(raw).rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).png().toBuffer();
  } catch {
    return /\.(png|jpe?g)$/i.test(rel) ? raw : null;
  }
}

/** Words of a line in the order they are drawn: Arabic words run right to left, Latin words and numbers keep their order. */
export function visualOrder(line: string): string {
  return RTL.test(line) ? orderWords(line.split(" "), (w) => w).join(" ") : line;
}
export function orderWords<T>(words: T[], text: (w: T) => string): T[] {
  const rtlLine = RTL.test(words.map(text).join(" ").match(/[A-Za-z\u0590-\u08ff]/)?.[0] || "");
  const runs: { rtl: boolean; w: T[] }[] = [];
  for (const w of words) {
    const rtl = RTL.test(text(w));
    const last = runs[runs.length - 1];
    if (last && last.rtl === rtl) last.w.push(w); else runs.push({ rtl, w: [w] });
  }
  const parts = runs.map((r) => (r.rtl ? r.w.reverse() : r.w));
  return (rtlLine ? parts.reverse() : parts).flat();
}

export async function lpoPdfBuffer(d: LpoDoc): Promise<Buffer> {
  const [letter, sig, stamp] = await Promise.all([picture(d.letterhead), picture(d.signature), picture(d.stamp)]);
  const doc = new PDFDocument({ size: "A4", margin: 0, bufferPages: true, info: { Title: d.number, Author: d.company } });
  const out: Buffer[] = [];
  const done = new Promise<Buffer>((ok, bad) => {
    doc.on("data", (b: Buffer) => out.push(b));
    doc.on("end", () => ok(Buffer.concat(out)));
    doc.on("error", bad);
  });

  const own = fs.existsSync(path.join(FONT_DIR, "DejaVuSans.ttf")) && fs.existsSync(path.join(FONT_DIR, "DejaVuSans-Bold.ttf"));
  type Face = "bold" | "plain" | "italic" | "serif";
  const FACES: Record<Face, string> = { bold: "Helvetica-Bold", plain: "Helvetica", italic: "Helvetica-Oblique", serif: "Times-Bold" };
  /** Picks the font for a text and returns the text as that font can write it. */
  const use = (text: string, face: Face, size: number): string => {
    if (PLAIN.test(text)) { doc.font(FACES[face]).fontSize(size); return text; }
    if (own) { doc.font(path.join(FONT_DIR, face === "bold" || face === "serif" ? "DejaVuSans-Bold.ttf" : "DejaVuSans.ttf")).fontSize(size * 0.92); return text; }
    doc.font(FACES[face]).fontSize(size);
    return [...text].map((c) => (PLAIN.test(c) ? c : "?")).join("");
  };
  const clean = (s: string) => s.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/[\x00-\x09\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\ufeff]/g, "");
  /** Text cut into lines that fit the width; a word longer than the line is cut too. */
  const wrap = (raw: string, width: number, face: Face, size: number): string[] => {
    const lines: string[] = [];
    for (const para of clean(raw).split("\n")) {
      const text = use(para, face, size);
      let cur = "";
      for (let word of text.split(/ +/)) {
        if (cur && doc.widthOfString(`${cur} ${word}`) <= width) { cur += ` ${word}`; continue; }
        if (cur) { lines.push(cur); cur = ""; }
        while (doc.widthOfString(word) > width && word.length > 1) {
          let n = word.length - 1;
          while (n > 1 && doc.widthOfString(word.slice(0, n)) > width) n--;
          lines.push(word.slice(0, n));
          word = word.slice(n);
        }
        cur = word;
      }
      lines.push(cur);
    }
    return lines;
  };
  const lead = (size: number) => size * 1.25;
  const put = (lines: string[], x: number, y: number, width: number, face: Face, size: number, align: "left" | "center" | "right" = "left") => {
    for (const l of lines) {
      const t = visualOrder(use(l, face, size));
      // Arabic is drawn word by word: written as one text, the spaces land on the wrong side of the words.
      const parts = RTL.test(t) ? t.split(" ") : [t];
      const space = parts.length > 1 ? doc.widthOfString(" ") : 0;
      const sizes = parts.map((p) => (p ? doc.widthOfString(p) : 0));
      const w = sizes.reduce((a, b) => a + b, 0) + space * (parts.length - 1);
      let at = align === "center" ? x + (width - w) / 2 : align === "right" ? x + width - w : x;
      parts.forEach((p, i) => { if (p) doc.text(p, at, y, { lineBreak: false }); at += sizes[i] + space; });
      y += lead(size);
    }
  };
  type Cell = { t: string; w: number; align?: "left" | "center" | "right"; size?: number; face?: Face };
  const rowHeight = (cells: Cell[], pad: number, min: number) =>
    Math.max(min, ...cells.map((c) => wrap(c.t, c.w - 8, c.face || "bold", c.size || 9).length * lead(c.size || 9) + pad * 2));
  const row = (cells: Cell[], y: number, h: number) => {
    let x = M;
    for (const c of cells) {
      const size = c.size || 9, face = c.face || "bold";
      const lines = wrap(c.t, c.w - 8, face, size);
      doc.lineWidth(0.7).strokeColor("#000").rect(x, y, c.w, h).stroke();
      doc.fillColor("#000");
      put(lines, x + 4, y + (h - lines.length * lead(size)) / 2 + size * 0.14, c.w - 8, face, size, c.align || "center");
      x += c.w;
    }
  };
  let y = 28;
  const room = (h: number, again?: () => void) => {
    if (y + h <= BOTTOM) return;
    doc.addPage();
    y = 34;
    again?.();
  };
  const image = (buf: Buffer, x: number, top: number, maxW: number, maxH: number, center = false): number => {
    try {
      const img = (doc as any).openImage(buf);
      const k = Math.min(maxW / img.width, maxH / img.height);
      const w = img.width * k, h = img.height * k;
      doc.image(img, center ? x + (maxW - w) / 2 : x, top, { width: w, height: h });
      return h;
    } catch (e: any) {
      console.error(`[lpo-pdf] a picture could not be used in ${d.number}: ${e?.message || e}`);
      return 0;
    }
  };
  const para = (t: string, face: Face, size: number, before = 0) => {
    y += before;
    const lines = wrap(t, W, face, size);
    put(lines, M, y, W, face, size, "center");
    y += lines.length * lead(size);
  };

  // Letterhead, or a dark band with the company name
  const used = letter ? image(letter, M, y, W, 105, true) : 0;
  if (used) y += used;
  else {
    const lines = wrap(d.company.toUpperCase(), W - 20, "bold", 18);
    const h = lines.length * lead(18) + 18;
    doc.rect(M, y, W, h).fill("#231f20");
    doc.fillColor("#fff");
    put(lines, M + 10, y + 11, W - 20, "bold", 18, "center");
    doc.fillColor("#000");
    y += h;
  }
  para("LOCAL PURCHASE ORDER", "bold", 14, 11);
  y += 8;

  // Number and date
  const boxH = 36, no = `LPO No. ${d.number.replace(/^LPO-/, "")}`;
  doc.lineWidth(0.7).strokeColor("#000").rect(M, y, W * 0.36, boxH).stroke().rect(M + W * 0.7, y, W * 0.3, boxH).stroke();
  put([no], M, y + 12.5, W * 0.36, "bold", 10.5, "center");
  put([d.date], M + W * 0.7, y + 12.5, W * 0.3, "bold", 10.5, "center");
  y += boxH + 14;

  // Supplier
  para(d.supplier.toUpperCase(), "serif", 11);
  if (d.supplierLine) para(d.supplierLine, "serif", 9.5, 5);
  if (d.trn) para(`TRN: ${d.trn}`, "serif", 9.5, 3);
  y += 16;

  // Items; the heading is repeated on every page
  const cw = [0.07, 0.42, 0.1, 0.1, 0.14, 0.17].map((x) => x * W);
  const head = () => {
    const h = 28;
    row(["No.", "Description", "Qty.", "Unit", "Unit Price\nDhs.", "Amount\nDhs."].map((t, i) => ({ t, w: cw[i], size: 9.5 })), y, h);
    y += h;
  };
  const item = (v: string[]): Cell[] => v.map((t, i) => ({ t, w: cw[i], align: i === 5 ? "right" : i === 1 && v[0] === "" ? "left" : "center" }));
  room(60);
  head();
  d.lines.forEach((l, i) => {
    const cells = item([String(i + 1), l.description, l.qty, l.unit, l.price, l.amount]);
    const h = rowHeight(cells, 3, 17);
    room(h, head);
    row(cells, y, h);
    y += h;
  });
  for (let i = 0; i < Math.max(1, 3 - d.lines.length); i++) {
    if (y + 17 * 6 > BOTTOM) break;
    row(item(["", "", "", "", "", ""]), y, 17);
    y += 17;
  }
  const words: Cell = { t: `TOTAL : ${d.words}`, w: W, align: "left" };
  const wordsH = rowHeight([words], 4, 19);
  room(17 * 3 + wordsH);
  for (const [label, v] of [["TOTAL :", d.total], [`VAT : ${d.vatRate}%`, d.vat], ["GT :", d.grand]]) {
    row(item(["", label, "", "", "", v]), y, 17);
    y += 17;
  }
  row([words], y, wordsH);
  y += wordsH + 22;

  // Project, terms, delivery, contact
  const info: [string, string, number][] = [["Project Name", d.project, 11.5], ["Payment Terms", d.terms, 10], ["Delivery Date", d.delivery, 10]];
  if (d.quotation) info.push(["Quotation Ref", d.quotation, 10]);
  info.push(["Contact Person", d.contact, 10]);
  for (const [k, v, size] of info) {
    const cells: Cell[] = [{ t: k, w: W * 0.45, size: 10 }, { t: v, w: W * 0.55, size, face: size > 11 ? "bold" : "plain" }];
    const h = rowHeight(cells, 7, 28);
    room(h);
    row(cells, y, h);
    y += h;
  }

  // Signature and stamp
  room(90);
  y += 10;
  if (sig) image(sig, M, y, 160, 50);
  if (stamp) image(stamp, M + 185, y - 4, 150, 84);
  doc.fillColor("#000");
  put(wrap(d.signer, 170, "italic", 10), M, y + 54, 170, "italic", 10);

  // On every page: the watermark, and the page number when there is more than one page
  const pages = doc.bufferedPageRange().count;
  for (let i = 0; i < pages; i++) {
    doc.switchToPage(i);
    if (d.watermark) {
      doc.save().rotate(-24, { origin: [297, 400] }).fillColor("#dc2626").fillOpacity(0.18);
      put([d.watermark], 0, 370, 595, "bold", 54, "center");
      doc.restore().fillOpacity(1);
    }
    if (pages > 1) {
      doc.fillColor("#555");
      put([d.number], M, 815, W, "plain", 8);
      put([`Page ${i + 1} of ${pages}`], M, 815, W, "plain", 8, "right");
    }
  }
  doc.end();
  return done;
}

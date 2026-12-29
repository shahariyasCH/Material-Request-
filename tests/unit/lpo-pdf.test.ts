import { TEST_DIR } from "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { lpoPdfBuffer, visualOrder, type LpoDoc } from "../../lib/lpo-pdf";
import { filePdf, printPage } from "../../lib/pdf";

const base: LpoDoc = {
  number: "LPO-2026-0001", date: "December 29, 2026", company: "Madar Alwadi Contracting", watermark: "",
  supplier: "Al Noor Building Materials LLC", supplierLine: "04 123 4567 Al Quoz, Dubai", trn: "100123456700003",
  lines: [{ description: "Cement OPC 50 kg", qty: "100", unit: "bag", price: "18.00", amount: "1,800.00" }],
  total: "1,800.00", vatRate: "5", vat: "90.00", grand: "1,890.00", words: "One Thousand Eight Hundred Ninety Dirhams Only",
  project: "JVC SCHOOL SITE", terms: "30 days", delivery: "Friday, 1st January 2027", quotation: "", contact: "Store keeper\n050 000 0000", signer: "Purchase Officer",
  letterhead: null, signature: null, stamp: null,
};
const pages = (b: Buffer) => (b.toString("latin1").match(/\/Type \/Page\b(?!s)/g) || []).length;
const save = (name: string, b: Buffer) => { if (process.env.MR_PDF_OUT) fs.writeFileSync(path.join(process.env.MR_PDF_OUT, name), b); };

test("LPO PDF: one page, without Chrome", async () => {
  process.env.MR_CHROME_PATH = "off";
  const b = (await filePdf({ filename: "LPO.pdf", html: "", lpo: base }))!;
  assert.equal(b.subarray(0, 5).toString(), "%PDF-");
  assert.equal(pages(b), 1);
  save("one.pdf", b);
});

test("LPO PDF: many long lines go on over more pages; Arabic, symbols and very long words do not break it", async () => {
  const lines = Array.from({ length: 70 }, (_, i) => ({ ...base.lines[0], description: i === 2 ? "أسمنت بورتلاندي عادي 50 kg" : i === 3 ? "Pipe ≥ 3⁄4″ " + "x".repeat(140) : i % 5 ? "Hollow block 20 x 20 x 40 cm" : "Waterproofing membrane 4 mm, torch applied, with primer and accessories as per the approved sample" }));
  const b = await lpoPdfBuffer({ ...base, supplier: "شركة النور لمواد البناء", watermark: "NOT APPROVED", quotation: "Q-77 dated December 20, 2026", lines });
  assert.ok(pages(b) >= 3 && pages(b) <= 6, `${pages(b)} pages`);
  save("many.pdf", b);
});

test("LPO PDF: letterhead, signature and stamp in any picture type; a broken picture is left out", async () => {
  const sharp = (await import("sharp")).default;
  const dir = path.join(TEST_DIR, "uploads");
  fs.mkdirSync(dir, { recursive: true });
  const pic = (w: number, h: number, bg: string) => sharp({ create: { width: w, height: h, channels: 4, background: bg } });
  await pic(3000, 500, "#1d4ed8").webp().toFile(path.join(dir, "head.webp"));
  await pic(400, 150, "#111827").png().toFile(path.join(dir, "sig.png"));
  fs.writeFileSync(path.join(dir, "stamp.jpg"), "not a picture");
  const b = await lpoPdfBuffer({ ...base, letterhead: "head.webp", signature: "sig.png", stamp: "stamp.jpg" });
  assert.equal(pages(b), 1);
  assert.equal((b.toString("latin1").match(/\/Subtype \/Image/g) || []).length >= 2, true);
  save("pictures.pdf", b);
});

test("Arabic words are put in reading order, Latin words keep theirs", () => {
  assert.equal(visualOrder("Cement 50 kg"), "Cement 50 kg");
  assert.equal(visualOrder("أ ب ج"), "ج ب أ");
  assert.equal(visualOrder("أ ب 50 kg"), "50 kg ب أ");
  assert.equal(visualOrder("Pipe أ ب end"), "Pipe ب أ end");
});

test("the phone page of an LPO has a button for the real PDF", () => {
  const p = printPage("<div class=\"mr-rt\"></div>", "LPO-1", {}, "/api/pdf/po/1?n=0&dl=1");
  assert.match(p, /<a class="dl" href="\/api\/pdf\/po\/1\?n=0&amp;dl=1" download>Download PDF<\/a>/);
});

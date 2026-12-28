// The printed LPO (lib/lpo.ts) and the PO totals behind it (poTotals in lib/queries.ts): totals, VAT rounding,
// amount in words, watermark, dates, supplier block, quotation, contact, signature/stamp/letterhead images.
import { TEST_DIR, freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { imageData, lpoHtml } from "../../lib/lpo";
import { UPLOAD_DIR, run, val } from "../../lib/db";
import { money } from "../../lib/shared";

let H: Awaited<ReturnType<typeof helpers>>;
beforeEach(async () => {
  await freshDb();
  H = await helpers();
});
const alnoor = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", H.madar));
const raise = async (lines: any[], o: Record<string, unknown> = {}, draft = false) =>
  (await mr.createPo(await H.coord(), { site_id: await H.site("JVC"), supplier_id: await alnoor(), payment_terms: "30 days", ...o }, lines, draft)).id!;
const gloves = [{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }];
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");

// ---------------------------------------------------------------- poTotals
test("poTotals: total, VAT and grand total (LPO 0001 of the flow: 8,210 + 5% = 8,620.50)", () => {
  assert.deepEqual(q.poTotals([{ qty: 3, unit_price: 2550 }, { qty: 20, unit_price: 28 }], 5), { total: 8210, vat: 410.5, grand: 8620.5 });
  assert.deepEqual(q.poTotals([], 5), { total: 0, vat: 0, grand: 0 });
  assert.deepEqual(q.poTotals([{ qty: 4, unit_price: 25 }], 0), { total: 100, vat: 0, grand: 100 });
  assert.deepEqual(q.poTotals([{ qty: 1, unit_price: 100 }], 100), { total: 100, vat: 100, grand: 200 });
});

test("poTotals: VAT is rounded to the fils, half up", () => {
  assert.equal(q.poTotals([{ qty: 1, unit_price: 10.3 }], 5).vat, 0.52); // 0.515
  assert.equal(q.poTotals([{ qty: 1, unit_price: 10.1 }], 5).vat, 0.51); // 0.505
  assert.equal(q.poTotals([{ qty: 1, unit_price: 1.01 }], 5).vat, 0.05); // 0.0505
  assert.equal(q.poTotals([{ qty: 1, unit_price: 0.29 }], 5).vat, 0.01); // 0.0145
  const t = q.poTotals([{ qty: 7, unit_price: 12.345 }], 7.5); // 86.415, 6.481125
  assert.equal(t.vat, 6.48);
  assert.equal(t.grand, 92.9);
  // every 2-decimal subtotal up to 200 AED: VAT = exact 5% rounded to fils
  for (let fils = 1; fils <= 20000; fils++) {
    const v = q.poTotals([{ qty: 1, unit_price: fils / 100 }], 5).vat;
    assert.equal(Math.round(v * 100), Math.round((fils * 5) / 100), `subtotal ${fils / 100}`);
  }
});

test("poTotals: quantities and prices given as strings are summed as numbers", () => {
  assert.deepEqual(q.poTotals([{ qty: "2" as any, unit_price: "1.5" as any }, { qty: "1" as any, unit_price: "3" as any }], 5), { total: 6, vat: 0.3, grand: 6.3 });
});

test("printed LPO: TOTAL + VAT always adds up to GT (3-decimal prices / decimal quantities)",
  () => {
    for (const [qty, price] of [[1, 0.955], [1, 2.135], [2.5, 0.99]]) {
      const t = q.poTotals([{ qty, unit_price: price }], 5);
      const shown = Math.round((Number(money(t.total).replace(/,/g, "")) + Number(money(t.vat).replace(/,/g, ""))) * 100) / 100;
      assert.equal(money(shown), money(t.grand), `qty ${qty} × ${price}: TOTAL ${money(t.total)} + VAT ${money(t.vat)} ≠ GT ${money(t.grand)}`);
    }
  });

// ---------------------------------------------------------------- lpoHtml
test("lpoHtml: empty for an unknown PO or a PO of another company", async () => {
  const id = await raise(gloves);
  assert.equal(await lpoHtml(99999, H.madar), "");
  assert.equal(await lpoHtml(id, await H.company("AL MANKHOOL")), "");
});

test("lpoHtml: title, number without the LPO- prefix, US date, company banner when no letterhead", async () => {
  const id = await raise(gloves);
  await run("UPDATE mr_pos SET created_at='2026-12-18 10:00:00' WHERE id=?", id);
  const html = await lpoHtml(id, H.madar);
  const num = String((await q.getPo(id, H.madar)).number);
  assert.match(html, /LOCAL PURCHASE ORDER/);
  assert.ok(html.includes(`LPO No. ${num.replace(/^LPO-/, "")}`));
  assert.ok(!html.includes(`LPO No. LPO-`));
  assert.ok(html.includes("December 18, 2026"));
  assert.ok(html.includes("MADAR ALWADI"), "company name in capitals as the banner");
  assert.ok(!html.includes('alt="Letterhead"'));
});

test("lpoHtml: lines, line amounts, totals, VAT % and amount in words", async () => {
  const id = await raise([{ description: "Steel rebar 12mm", unit: "ton", qty: 3, unit_price: 2550 }, { description: "Bitumen primer", unit: "pail", qty: 20, unit_price: 28 }], { vat_rate: 5 });
  const t = text(await lpoHtml(id, H.madar));
  for (const s of ["Steel rebar 12mm", "Bitumen primer", "2,550.00", "7,650.00", "28.00", "560.00", "TOTAL : 8,210.00", "VAT : 5% 410.50", "GT : 8,620.50", "TOTAL : Eight Thousand Six Hundred Twenty dirhams and Fifty fils only"]) {
    assert.ok(t.includes(s), `missing “${s}”`);
  }
});

test("lpoHtml: decimal VAT rate shown as typed; 0% VAT", async () => {
  const a = await raise([{ description: "Bolts", unit: "box", qty: 7, unit_price: 12.345 }], { vat_rate: 7.5 });
  const ta = text(await lpoHtml(a, H.madar));
  assert.ok(ta.includes("VAT : 7.5% 6.48"));
  assert.ok(ta.includes("GT : 92.90"));
  assert.ok(ta.includes("Ninety Two dirhams and Ninety fils only"));
  const b = await raise([{ description: "Bolts", unit: "box", qty: 1, unit_price: 3045 }], { vat_rate: 0 });
  const tb = text(await lpoHtml(b, H.madar));
  assert.ok(tb.includes("VAT : 0% 0.00"));
  assert.ok(tb.includes("Three Thousand Forty Five dirhams only"));
});

test("lpoHtml: empty filler rows keep at least 3 rows (and always one blank row)", async () => {
  const blank = (h: string) => (h.match(/<tr class="mr-empty">/g) || []).length;
  assert.equal(blank(await lpoHtml(await raise(gloves), H.madar)), 2);
  const two = [...gloves, { description: "Helmets", unit: "pcs", qty: 1, unit_price: 1 }];
  assert.equal(blank(await lpoHtml(await raise(two), H.madar)), 1);
  const five = Array.from({ length: 5 }, (_, i) => ({ description: `Item ${i}`, unit: "pcs", qty: 1, unit_price: 1 }));
  assert.equal(blank(await lpoHtml(await raise(five), H.madar)), 1);
});

test("lpoHtml: watermark by status — DRAFT, NOT APPROVED (pending / rejected), none once approved, CANCELLED", async () => {
  const wm = async (id: number) => /class="mr-wm"[^>]*>([^<]*)</.exec(await lpoHtml(id, H.madar))?.[1] ?? "";
  const d = await raise(gloves, {}, true);
  assert.equal(await wm(d), "DRAFT");
  const p = await raise(gloves);
  assert.equal(await wm(p), "NOT APPROVED");
  const r = await raise(gloves);
  await mr.decidePo(await H.buyer(), r, false, "no");
  assert.equal(await wm(r), "NOT APPROVED");
  const a = await raise(gloves);
  await mr.decidePo(await H.buyer(), a, true, "");
  assert.equal(await wm(a), "");
  for (const st of ["sent", "confirmed"] as const) { await mr.poTransition(await H.coord(), a, st); assert.equal(await wm(a), ""); }
  await mr.poTransition(await H.coord(), a, "cancelled");
  assert.equal(await wm(a), "CANCELLED");
});

test("lpoHtml: supplier name, phone + address line and TRN; supplier text is escaped", async () => {
  const id = await raise(gloves);
  await run("UPDATE co_suppliers SET trn='100234567800003' WHERE id=?", await alnoor());
  const html = await lpoHtml(id, H.madar);
  assert.ok(html.includes("Al Noor Building Materials LLC"));
  assert.ok(html.includes("+971 4 555 0101 Al Quoz Industrial 3, Dubai"));
  assert.ok(html.includes("TRN: 100234567800003"));
  await run("UPDATE co_suppliers SET name='<script>x</script> & Co', trn=NULL, phone=NULL, address=NULL WHERE id=?", await alnoor());
  const h2 = await lpoHtml(id, H.madar);
  assert.ok(!h2.includes("<script>"));
  assert.ok(h2.includes("&lt;script&gt;x&lt;/script&gt; &amp; Co"));
  assert.ok(!h2.includes("TRN:"), "no TRN line when blank");
});

test("lpoHtml: descriptions are escaped", async () => {
  const id = await raise([{ description: `Pipe 1/2" <PVC> & fittings`, unit: "pcs", qty: 1, unit_price: 1 }]);
  const html = await lpoHtml(id, H.madar);
  assert.ok(html.includes("Pipe 1/2&quot; &lt;PVC&gt; &amp; fittings"));
  assert.ok(!html.includes("<PVC>"));
});

test("lpoHtml: project, payment terms, delivery date with weekday and ordinal, contact person on several lines", async () => {
  const id = await raise(gloves, { delivery_date: "2026-12-18", contact_person: "Rashid\n050 123 4567" });
  const html = await lpoHtml(id, H.madar);
  const t = text(html);
  assert.ok(t.includes("Project Name JVC SCHOOL PROJECT"));
  assert.ok(t.includes("Payment Terms 30 days"));
  assert.ok(t.includes("Delivery Date Friday, 18th December 2026"));
  assert.ok(html.includes("Rashid<br>050 123 4567"));
  const ord = async (d: string) => /Delivery Date<\/td><td[^>]*>([^<]*)</.exec(await lpoHtml(await raise(gloves, { delivery_date: d }), H.madar))![1];
  assert.equal(await ord("2026-12-01"), "Tuesday, 1st December 2026");
  assert.equal(await ord("2026-12-02"), "Wednesday, 2nd December 2026");
  assert.equal(await ord("2026-12-03"), "Thursday, 3rd December 2026");
  assert.equal(await ord("2026-12-11"), "Friday, 11th December 2026");
  assert.equal(await ord("2026-12-12"), "Saturday, 12th December 2026");
  assert.equal(await ord("2026-12-13"), "Sunday, 13th December 2026");
  assert.equal(await ord("2026-12-21"), "Monday, 21st December 2026");
  assert.equal(await ord("2026-12-22"), "Tuesday, 22nd December 2026");
  assert.equal(await ord("2026-12-23"), "Wednesday, 23rd December 2026");
  assert.equal(await ord("2026-12-31"), "Thursday, 31st December 2026");
  assert.equal(await ord(""), "&nbsp;", "no date: empty cell");
});

test("lpoHtml: quotation row only with a reference; dated when given", async () => {
  assert.ok(!text(await lpoHtml(await raise(gloves), H.madar)).includes("Quotation Ref"));
  assert.ok(text(await lpoHtml(await raise(gloves, { quotation_ref: "Q-77" }), H.madar)).includes("Quotation Ref Q-77 "));
  assert.ok(text(await lpoHtml(await raise(gloves, { quotation_ref: "Q-78", quotation_date: "2026-11-05" }), H.madar)).includes("Quotation Ref Q-78 dated November 5, 2026"));
  assert.ok(!text(await lpoHtml(await raise(gloves, { quotation_date: "2026-11-05" }), H.madar)).includes("Quotation Ref"), "a date alone shows nothing");
});

test("lpoHtml: signer title from settings (default Purchase Officer)", async () => {
  const id = await raise(gloves);
  assert.ok((await lpoHtml(id, H.madar)).includes("Purchase Officer"));
  await run("UPDATE mr_settings SET value='Procurement Manager' WHERE company_id=? AND name='signer_title'", H.madar);
  assert.ok((await lpoHtml(id, H.madar)).includes("Procurement Manager"));
  await run("UPDATE mr_settings SET value='' WHERE company_id=? AND name='signer_title'", H.madar);
  assert.ok((await lpoHtml(id, H.madar)).includes("Purchase Officer"), "blank falls back");
});

// ---------------------------------------------------------------- images
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
function upload(rel: string, data: Buffer = PNG) {
  const f = path.join(UPLOAD_DIR, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, data);
  return rel;
}

test("imageData: data URL by extension; null for blank, missing or outside the uploads folder", () => {
  assert.ok(UPLOAD_DIR.startsWith(TEST_DIR), "test uploads live in the temp folder");
  assert.equal(imageData(null), null);
  assert.equal(imageData(""), null);
  assert.equal(imageData("nope.png"), null);
  assert.equal(imageData(upload("c1/a.png")), `data:image/png;base64,${PNG.toString("base64")}`);
  assert.match(imageData(upload("c1/b.JPG"))!, /^data:image\/jpeg;base64,/);
  assert.match(imageData(upload("c1/b.jpeg"))!, /^data:image\/jpeg;base64,/);
  assert.match(imageData(upload("c1/c.webp"))!, /^data:image\/webp;base64,/);
  assert.match(imageData(upload("c1/d.gif"))!, /^data:application\/octet-stream;base64,/);
  fs.writeFileSync(path.join(TEST_DIR, "secret.png"), PNG);
  assert.equal(imageData("../secret.png"), null, "no way out of the uploads folder");
});

test("QUESTION: imageData's folder check is a string prefix, so a sibling folder starting with “uploads” is readable", () => {
  fs.mkdirSync(path.join(TEST_DIR, "uploads-other"), { recursive: true });
  fs.writeFileSync(path.join(TEST_DIR, "uploads-other", "x.png"), PNG);
  assert.notEqual(imageData("../uploads-other/x.png"), null);
});

test("lpoHtml: letterhead always; signature and stamp only once the purchase is approved", async () => {
  await run("UPDATE mr_settings SET value=? WHERE company_id=? AND name='signer_title'", "Purchase Officer", H.madar);
  for (const [k, rel] of [["lpo_letterhead", "h.png"], ["lpo_signature", "s.png"], ["lpo_stamp", "t.png"]]) {
    upload(rel);
    await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)", H.madar, k, rel);
  }
  const id = await raise(gloves);
  let html = await lpoHtml(id, H.madar);
  assert.ok(html.includes('alt="Letterhead"'));
  assert.ok(!html.includes("MADAR ALWADI"), "letterhead replaces the name banner");
  assert.ok(!html.includes('alt="Signature"') && !html.includes('alt="Stamp"'), "not signed before approval");
  await mr.decidePo(await H.buyer(), id, true, "");
  html = await lpoHtml(id, H.madar);
  assert.ok(html.includes('alt="Signature"') && html.includes('alt="Stamp"'));
  await mr.poTransition(await H.coord(), id, "cancelled");
  html = await lpoHtml(id, H.madar);
  assert.ok(!html.includes('alt="Signature"'), "a cancelled LPO is not signed");
});

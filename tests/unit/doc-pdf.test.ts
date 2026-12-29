// lib/doc-pdf.ts: the MRF, GIN, GRN, stock lists and reports as a real PDF without Chrome (shared hosting).
import { freshDb, helpers } from "./_setup";
import { test, before } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { docPdfBuffer, parseDoc } from "../../lib/doc-pdf";
import { mrfFooter, mrfHtml } from "../../lib/mrf";
import { ginHtml } from "../../lib/gin";
import { reportPdf, stockPdf } from "../../lib/listpdf";
import { drawnPdf, printPage } from "../../lib/pdf";
import { one } from "../../lib/db";

/** The text of each page (Helvetica only: other fonts store glyph numbers). */
function pagesOf(b: Buffer): string[] {
  const s = b.toString("latin1");
  assert.equal(s.slice(0, 5), "%PDF-");
  assert.match(s.slice(-10), /%%EOF/);
  const out: string[] = [];
  for (const m of s.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let t = "";
    try { t = zlib.inflateSync(Buffer.from(m[1], "latin1")).toString("latin1"); } catch { continue; }
    if (!/\bBT\b/.test(t)) continue;
    out.push([...t.matchAll(/\[([^\]]*)\]\s*TJ/g)].map((x) => [...x[1].matchAll(/<([\da-f]+)>/gi)].map((h) => Buffer.from(h[1], "hex").toString("latin1")).join("")).join(" "));
  }
  return out;
}
const draw = async (html: string, o: { landscape?: boolean; footer?: string } = {}) => pagesOf(await docPdfBuffer(html, { title: "Test.pdf", ...o }));
const td = 'style="border:1px solid #ccc;padding:4px 6px;vertical-align:top"';
const table = (rows: string[][]) => `<table style="width:100%;border-collapse:collapse"><tr><th ${td}>No.</th><th ${td}>Item</th><th ${td}>Note</th></tr>${rows.map((r) => `<tr>${r.map((c) => `<td ${td}>${c}</td>`).join("")}</tr>`).join("")}</table>`;

let H: Awaited<ReturnType<typeof helpers>>;
let rid = 0;
before(async () => {
  await freshDb();
  H = await helpers();
  rid = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Cement OPC 50kg", unit: "bag", qty: 7, est_price: 0 }])).id!;
  await mr.submitRequest(await H.eng(), rid);
  await mr.stockCheck(await H.store(), (await q.getLines(rid))[0].id, { result: "auto" });
});

test("the MRF: every heading and value, on several pages with a footer", async () => {
  const r = (await q.getRequest(rid, H.madar))!;
  const p = await draw(await mrfHtml(rid, H.madar, { reference: true }), { landscape: true, footer: mrfFooter(r) });
  const all = p.join(" ");
  assert.ok(p.length >= 2 && p.length <= 4, `${p.length} pages`);
  for (const w of ["Material", "Request", "(MRF)", String(r.number), "Cement", "OPC", "Offloading", "Approval", "Shelf"]) assert.ok(all.includes(w), w);
  p.forEach((t, i) => assert.ok(t.includes(`Page ${i + 1} of ${p.length}`), `footer of page ${i + 1}: ${t.slice(-80)}`));
});

test("a GIN, a stock list and every report section can be drawn", async () => {
  const l = (await q.getLines(rid))[0];
  await mr.issueGin(await H.store(), { request_id: rid, location: "Block A", received_by: "Raju", lines: [{ line_id: l.id }] });
  const g = (await one<any>("SELECT * FROM mr_gins WHERE request_id=?", rid))!;
  const gin = await draw(await ginHtml(g.id, H.madar));
  assert.equal(gin.length, 1);
  for (const w of [g.number, "GOODS", "SIGN-OFF", "Raju"]) assert.ok(gin[0].includes(w), w);
  const stock = (await stockPdf(H.madar, "balances", {}))!;
  assert.ok((await draw(stock.html, { landscape: true, footer: stock.footer })).join(" ").includes("Plywood"));
  for (const s of ["all", "status", "project", "requests", "stale", "tools", "suppliers", "projects", "months", "history", "low", "activity"]) {
    const r = (await reportPdf(H.madar, s, {}))!;
    assert.ok((await draw(r.html, { landscape: true, footer: r.footer })).length >= 1, s);
  }
});

test("a long list: nothing lost, the heading on every page, and other people are not held up", async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => [`N${i}`, `Item ${i}`, `Counted at the gate by the store keeper Z${i}`]);
  let worst = 0, last = Date.now();
  const beat = setInterval(() => { worst = Math.max(worst, Date.now() - last); last = Date.now(); }, 5);
  const p = await draw(table(rows), { landscape: true });
  clearInterval(beat);
  assert.ok(p.length > 20);
  for (const t of p) assert.ok(t.includes("No.") && t.includes("Note"), "heading row");
  const words = new Set(p.join(" ").split(/\s+/));
  for (const r of rows) assert.ok(words.has(r[0]), r[0]);
  assert.ok(worst < 1500, `${worst} ms without a pause`);
});

test("a very long note goes on over the next pages; a word longer than its column is cut, not lost", async () => {
  const note = Array.from({ length: 2500 }, (_, i) => `w${i}`).join(" ");
  const p = await draw(table([["1", "First", "ok"], ["2", "x".repeat(400), note], ["3", "After", "END"]]));
  assert.ok(p.length >= 2);
  assert.ok(p[0].includes("w0"), "starts on the first page");
  const all = p.join(" "), words = new Set(all.split(/\s+/));
  for (let i = 0; i < 2500; i++) assert.ok(words.has(`w${i}`), `w${i}`);
  assert.equal((all.match(/x/g) || []).length, 400);
  assert.ok(words.has("END"));
});

test("Arabic, symbols, emoji, empty tables, hidden labels, bad pictures and odd HTML do not break it", async () => {
  const p = await draw(`<div style="background:#fff">${table([["1", "أسمنت 50 كجم", "≥ 3/4″ ✓ 😀 सीमेंट"], ["", "", ""]])}<table></table><p>A &amp; B &lt;C&gt; &#8212; &nbsp;&bogus; 5 < 6</p>
    <span style="display:none">HIDDEN</span><img src="data:image/png;base64,AAAA" style="height:38px"><img src="http://x/y.png"><b>Unclosed</div></i>`, { footer: "Madar · شركة" });
  assert.equal(p.length, 1);
  assert.ok(p[0].includes("Unclosed") && !p[0].includes("HIDDEN"));
  assert.ok(p[0].includes("<C>"));
  assert.equal((await docPdfBuffer("", { title: "" })).subarray(0, 5).toString(), "%PDF-");
  assert.equal(parseDoc("<div><p>a<br>b</p></div>").kids.length, 1);
});

test("the weekly report (a whole web page) is drawn like the others: no page code, its tables as tables", async () => {
  const { reportHtml } = await import("../../lib/report");
  const all = (await draw(await reportHtml(H.madar), {})).join(" ");
  assert.ok(!/doctype|charset/i.test(all), all.slice(0, 200));
  for (const w of ["Requests", "Age"]) assert.ok(all.split(/\s+/).includes(w), w);
});

test("a stock list with many stores: numbers are never cut in two", async () => {
  const { run, all: rows } = await import("../../lib/db");
  for (let i = 0; i < 8; i++) await run("INSERT INTO mr_sites (company_id, code, name, store_name) VALUES (?,?,?,?)", H.madar, `Z${i}`, `Business Bay Tower ${i}`, "Business Bay Tower Store");
  const item = await H.item("Cement OPC 50kg");
  for (const s of await rows<any>("SELECT id FROM mr_sites WHERE code LIKE 'Z%'")) await run("INSERT INTO mr_stock_ledger (company_id,item_id,site_id,movement,qty,created_at) VALUES (?,?,?,'adjust',12345.75,'2026-12-01 08:00:00')", H.madar, item, s.id);
  const l = (await stockPdf(H.madar, "balances", {}))!;
  const words = (await draw(l.html, { landscape: true })).join(" ").split(/\s+/);
  assert.equal(words.filter((w) => w.replace(/,/g, "") === "12345.75").length, 8);
});

test("a signature is drawn as a picture", async () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const b = await docPdfBuffer(`<table><tr><td>Sign</td><td><img alt="" src="data:image/png;base64,${png}" style="height:38px;max-width:180px"></td></tr></table>`, { title: "s" });
  assert.match(b.toString("latin1"), /\/Subtype \/Image/);
});

test("drawnPdf gives the file, and the phone page offers it for every document", async () => {
  assert.equal((await drawnPdf("<p>x</p>", "x.pdf", { landscape: true }))!.subarray(0, 5).toString(), "%PDF-");
  assert.match(printPage("<p>x</p>", "Stock", { landscape: true }, "/api/pdf/stock/balances?tab=tools&dl=1"), /href="\/api\/pdf\/stock\/balances\?tab=tools&amp;dl=1" download>Download PDF</);
});

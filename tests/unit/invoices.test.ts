// Tax invoices from our side: the store keeper at delivery, one per part delivery, and what Accounts is told.
import { freshDb, helpers, refuses } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { invoiceState, invoiceSums } from "../../lib/invoices";
import { grnLog } from "../../lib/receiving";
import { all, one, run, val } from "../../lib/db";

let H: Awaited<ReturnType<typeof helpers>>;
let id = 0, pl = 0;
/** 100 bags at AED 10 + 5% VAT = AED 1,050, sent to the supplier. */
beforeEach(async () => {
  await freshDb(); H = await helpers();
  const sup = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? ORDER BY id LIMIT 1", H.madar));
  id = (await mr.createPo(await H.coord(), { site_id: H.jvc, supplier_id: sup, payment_terms: "Cash", vat_rate: 5 }, [{ description: "Plaster", unit: "bag", qty: 100, unit_price: 10 } as any])).id!;
  await run("UPDATE mr_pos SET status='sent', sent_at='2026-01-01 00:00:00' WHERE id=?", id);
  pl = (await q.getPoLines(id))[0].id;
});
const recv = async (qty: number, tax?: object) => mr.receive(await H.store(), id, { location: "Yard", tax: tax as any }, [{ po_line_id: pl, qty }]);
const mails = async () => all<any>("SELECT subject, html FROM mr_mail_log WHERE subject LIKE '%ax invoice received%' ORDER BY id");
const sums = async () => invoiceSums(await q.getPoLines(id), await q.poDocs(id), 5);

test("part delivery with its part tax invoice, then the rest", async () => {
  const r = await recv(40, { file: "ti-a.jpg", doc_ref: "TI-1", amount: "420" });
  assert.match(r.notice!, /PART delivery.*Tax invoice saved/);
  const d = (await q.poDocs(id))[0];
  assert.deepEqual([d.kind, d.doc_ref, Number(d.amount), d.grn_id], ["tax_invoice", "TI-1", 420, r.id]);
  let m = (await mails()).at(-1);
  assert.match(m.subject, /^Part tax invoice received/);
  assert.match(m.html, /40 bag Plaster/); assert.match(m.html, /AED 420\.00 of AED 1,050\.00/); assert.match(m.html, /part invoice/); assert.doesNotMatch(m.html, /Check:/);
  assert.equal((await grnLog(H.madar, [H.jvc]))[0].tax_n, 1);
  await recv(60, { file: "ti-b.jpg", doc_ref: "TI-2", amount: 630 });
  m = (await mails()).at(-1);
  assert.match(m.subject, /^Tax invoice received/); assert.doesNotMatch(m.html, /Check:|part invoice/);
  const t = await sums(); assert.deepEqual([t.invoiced, t.delivered, t.total, t.count], [1050, 1050, 1050, 2]);
});

test("a wrong amount is pointed out; the same invoice from the supplier counts once; too much is flagged", async () => {
  await recv(40, { file: "ti-a.jpg", doc_ref: "TI-1", amount: 1050 });
  assert.match((await mails()).at(-1).html, /AED 1,050\.00\) is not the value of this delivery at the LPO prices \(AED 420\.00\)/);
  await mr.uploadProforma(await H.acc(), id, { kind: "tax_invoice", file: "ti-c.pdf", doc_ref: " ti-1 ", amount: 1050 });
  assert.equal((await sums()).invoiced, 1050);
  await mr.uploadProforma(await H.coord(), id, { kind: "tax_invoice", file: "ti-d.pdf", doc_ref: "TI-9", amount: 100 });
  assert.match((await mails()).at(-1).html, /add up to AED 1,150\.00, more than the LPO total/);
});

test("no invoice is fine; a number without a photo is not saved; without an amount Accounts is told to read it", async () => {
  await refuses(() => recv(10, { file: "", doc_ref: "TI-1", amount: "" }), /photo of the tax invoice/);
  assert.equal(await val("SELECT COUNT(*) FROM mr_grns"), 0, "nothing half saved");
  await recv(10, { file: "", doc_ref: "", amount: "" });
  assert.equal((await q.poDocs(id)).length, 0);
  await recv(10, { file: "ti-x.jpg", doc_ref: "", amount: "" });
  assert.match((await mails()).at(-1).html, /no amount was written/);
});

test("the store keeper adds it later on the delivery; not a proforma, not for another store, not for another LPO's delivery", async () => {
  const g = (await recv(40)).id!, sk = await H.store();
  await mr.uploadProforma(sk, id, { kind: "tax_invoice", file: "ti-l.jpg", doc_ref: "TI-5", amount: 420, grn_id: g });
  assert.equal((await one<any>("SELECT grn_id FROM mr_po_docs"))!.grn_id, g);
  await refuses(() => mr.uploadProforma(sk, id, { kind: "proforma", file: "pi.jpg" }), /Only whoever raises LPOs/);
  await refuses(async () => mr.uploadProforma(await H.eng(), id, { kind: "tax_invoice", file: "ti.jpg" }), /Only whoever raises LPOs/);
  await refuses(() => mr.uploadProforma(sk, id, { kind: "tax_invoice", file: "ti.jpg", grn_id: 9999 }), /delivery of this LPO/);
  const other = { ...sk, who: { ...sk.who, roles: (sk.who as any).roles?.map((r: any) => (typeof r === "object" ? { ...r, site_id: 9999 } : r)) } } as any;
  if (!q.keepsSite(other.who, H.jvc)) await refuses(() => mr.uploadProforma(other, id, { kind: "tax_invoice", file: "ti.jpg" }), /Only whoever raises LPOs/);
});

test("the whole order with no amount written is not called a part invoice", async () => {
  await recv(100, { file: "ti-w.jpg" });
  const m = (await mails()).at(-1);
  assert.match(m.subject, /^Tax invoice received/); assert.doesNotMatch(m.html, /part invoice|next delivery/); assert.match(m.html, /no amount was written/);
  assert.equal(invoiceState(await sums(), false), "no-amount");
});

test("an invoice for goods that were all turned away is pointed out", async () => {
  await mr.receive(await H.store(), id, { location: "Gate", tax: { file: "ti-r.jpg", doc_ref: "TI-7", amount: 1050 } }, [{ po_line_id: pl, qty: 0, rejected: 100, reject_reason: "wet" }]);
  assert.match((await mails()).at(-1).html, /nothing accepted[\s\S]*Check:[\s\S]*value of this delivery at the LPO prices \(AED 0\.00\)/);
});

test("closed after a part delivery: an invoice for the whole order is pointed out", async () => {
  await recv(40); await run("UPDATE mr_pos SET status='closed' WHERE id=?", id);
  const token = "tok_".padEnd(32, "x"); await run("UPDATE mr_pos SET supplier_token=? WHERE id=?", token, id);
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,'agent_accounts','1') ON DUPLICATE KEY UPDATE value='1'", H.madar);
  await mr.supplierUpload(token, "tax_invoice", { file: "ti-s.pdf", doc_ref: "TI-1", amount: 1050 });
  assert.match((await mails()).at(-1).html, /Check:[\s\S]*LPO is closed and goods for AED 420\.00 came, but AED 1,050\.00 is invoiced/);
  assert.equal(invoiceState(await sums(), true), "not-come");
});

test("copies count once: other spelling, or no number but the same amount; two deliveries of the same amount are two", () => {
  const d = (i: number, doc_ref: string, amount: number | null, grn_id: number | null = null) => ({ id: i, kind: "tax_invoice", doc_ref, amount, grn_id });
  const sum = (...docs: any[]) => { const s = invoiceSums([], docs, 5); return [s.invoiced, s.count, s.noAmount]; };
  assert.deepEqual(sum(d(1, "TI 1", 420), d(2, "ti-1", 420)), [420, 1, 0]);
  assert.deepEqual(sum(d(1, "", 420, 5), d(2, "TI-1", 420)), [420, 1, 0]);
  assert.deepEqual(sum(d(1, "TI-1", 420, 5), d(2, "", 420, 6)), [840, 2, 0]);
  assert.deepEqual(sum(d(1, "TI-1", null), d(2, "TI-1", 420)), [420, 1, 0]);
  // The driver's photo with nothing written, then the same invoice with its number and amount.
  assert.deepEqual(sum(d(1, "", null, 5), d(2, "TI-1", 420, 5)), [420, 1, 0]);
  assert.deepEqual(sum(d(1, "", null, 5), d(2, "TI-1", 420)), [420, 1, 0]);
  assert.deepEqual(sum(d(1, "", null, 5), d(2, "", 420, 5)), [420, 1, 0]);
  assert.deepEqual(sum(d(1, "", null, 5), d(2, "", null, 6), d(3, "TI-1", 420)), [420, 2, 1]);
  assert.deepEqual(sum(d(1, "", null, 6), d(2, "TI-1", 420, 5)), [420, 2, 1]);
  assert.deepEqual(sum(d(1, "", null), d(2, "TI-1", 420)), [420, 2, 1]);
  const st = (invoiced: number, delivered: number, closed = false, noAmount = 0) => invoiceState({ total: 1050, delivered, invoiced, noAmount }, closed);
  assert.deepEqual([st(1050, 1050), st(1100, 1050), st(420, 420), st(420, 420, true), st(420, 1050), st(0, 1050, false, 1)], ["full", "over", "part", "done", "short", "no-amount"]);
  assert.deepEqual([st(1050, 420, true), st(700, 420, true), st(700, 420), st(1050, 420)], ["not-come", "not-come", "part", "full"]);
});

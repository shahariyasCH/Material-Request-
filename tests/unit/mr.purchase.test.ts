// Purchase half of lib/mr.ts: raising and editing POs (from "to buy" lines and direct purchases), drafts,
// purchase approval / rejection, "send again", sent / confirmed / cancelled / closed, and payment.
// The flow: a request line is approved to buy once (after the stock check), so an LPO made only of such lines needs no
// second approval and goes straight to the supplier (Accounts get a copy). Only an LPO with a direct purchase (no request)
// waits for the purchase approver. Then: proforma invoice uploaded → Accounts emailed → payment logged → delivery.
import { freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { all, one, run, val } from "../../lib/db";
import { emailOffReason } from "../../lib/mail";
import { PO_STATUS } from "../../lib/shared";
import { year, daysFromToday } from "../../lib/time";

/** Synchronous rule-refusal check (MrError whose message matches re); any other error is rethrown. */
async function refuses(fn: () => unknown, re: RegExp) {
  await assert.rejects(async () => { await fn(); }, (e: unknown) => {
    if (!(e instanceof q.MrError)) throw e;
    assert.match(e.message, re);
    return true;
  });
}

let H: Awaited<ReturnType<typeof helpers>>;
beforeEach(async () => {
  await freshDb();
  H = await helpers();
});

const alnoor = async (cid = H.madar) => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", cid));
const poHeader = async (o: Record<string, unknown> = {}) => ({ site_id: await H.site("JVC"), supplier_id: await alnoor(), payment_terms: "30 days", delivery_date: daysFromToday(5), contact_person: "Site Eng", ...o });
const po = async (id: number) => await q.getPo(id, H.madar);
const reqLine = async (id: number) => await q.getLine(id, H.madar);
const hist = async (poId: number) => await all<any>("SELECT * FROM mr_history WHERE entity='po' AND entity_id=? ORDER BY id", poId);
const lastMail = async () => Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
const mailsSince = async (id: number) => await all<any>("SELECT * FROM mr_mail_log WHERE id>? ORDER BY id", id);
const SUPPLIER_MAIL = "sales@alnoor.example";
const GLOVES = { description: "Gloves", unit: "pair", qty: 2, unit_price: 5 };

/** A request line in "Approved – to buy": submitted, stock-checked by the store keeper (not in stock), then the one approval by Test. */
async function toBuy(o: { description?: string; unit?: string; qty?: number; approve?: number; site?: string } = {}) {
  const hdr = H.header(o.site ? { site_id: await H.site(o.site) } : {});
  const rid = (await mr.saveDraft(await H.eng(), null, hdr, [{ description: o.description ?? "Bitumen primer", unit: o.unit ?? "pail", qty: o.qty ?? 20, est_price: 30 }])).id!;
  await mr.submitRequest(await H.eng(), rid);
  const lid = (await q.getLines(rid))[0].id;
  await mr.stockCheck(await H.store(), lid, { result: "buy" });
  assert.equal((await reqLine(lid)).status, "pending_approval");
  await mr.approve(await H.test(), rid, [{ line_id: lid, action: "approve", qty: o.approve }]);
  const l = await reqLine(lid);
  assert.equal(l.status, "to_buy");
  return l;
}
const raise = async (lines: any[], o: Record<string, unknown> = {}, ctx?: Awaited<ReturnType<typeof H.coord>>, draft = false) => { ctx ??= await H.coord(); return (await mr.createPo(ctx, await poHeader(o), lines, draft)).id!; };
/** An approved PO: request-only POs are approved when raised; one with a direct purchase gets the one purchase approval. */
const approved = async (lines: any[], o: Record<string, unknown> = {}) => {
  const id = await raise(lines, o);
  if ((await po(id)).status === "pending_approval") await mr.decidePo(await H.buyer(), id, true, "");
  assert.equal((await po(id)).status, "approved");
  return id;
};
/** A PO that went out to the supplier (marked sent by hand: email is off in tests). */
const sentPo = async (lines?: any[], o: Record<string, unknown> = {}) => { lines ??= [{ request_line_id: (await toBuy()).id, qty: 20, unit_price: 28 }];
  const id = await approved(lines, o);
  await mr.poTransition(await H.coord(), id, "sent");
  return id;
};
/** Give the demo supplier an address a mail server could deliver to. */
const realSupplierEmail = async (email = "sales@alnoor-trading.ae") => await run("UPDATE co_suppliers SET email=? WHERE id=?", email, await alnoor());

/**
 * Runs fn with email ON (an SMTP login filled in), so “really delivered” is true for a real-looking address. Test mode
 * (MR_MAIL_TEST_TO) points every non-user recipient at a made-up address, so nothing is ever handed to the mail server
 * (no background delivery, no retries writing into a later test's database). Restores the environment afterwards.
 */
async function withEmail<T>(fn: () => T): Promise<T> {
  const keys = ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_PORT", "MR_MAIL_TEST_TO"] as const;
  const keep = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { SMTP_HOST: "127.0.0.1", SMTP_USER: "box@x.ae", SMTP_PASS: "x", SMTP_PORT: "1", MR_MAIL_TEST_TO: "outbox@sink.invalid" });
  const before = await lastMail();
  try {
    assert.equal(await emailOffReason(), null, "email is on");
    return await fn();
  } finally {
    for (const k of keys) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; }
    assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE id>? AND status NOT IN ('skipped','off')", before)), 0, "nothing was handed to the mail server");
  }
}

// ---------------------------------------------------------------- createPo
test("createPo: who may raise a PO", async () => {
  const l = await toBuy();
  const one_ = [{ request_line_id: l.id, qty: 1, unit_price: 10 }];
  for (const c of [await H.eng(), await H.store(), await H.acc()]) await refuses(async () => await mr.createPo(c, await poHeader(), one_), /Only a manager, a request approver or a purchase approver can raise a PO/);
  // coordinator, admin/request approver and purchase approver may
  for (const c of [await H.coord(), await H.test(), await H.buyer()]) {
    const id = (await mr.createPo(c, await poHeader(), [{ description: "Gloves", unit: "pair", qty: 1, unit_price: 1 }])).id!;
    assert.equal((await po(id)).created_by, c.who.id);
  }
});

test("createPo: number LPO-YYYY-0001, then 0002 (shared across companies); request lines only: approved (no second approval); line goes to PO Raised", async () => {
  const l = await toBuy();
  const r = await mr.createPo(await H.coord(), await poHeader(), [{ request_line_id: l.id, qty: 20, unit_price: 28 }]);
  const p = await po(r.id!);
  assert.equal(p.number, `LPO-${year()}-0001`);
  assert.equal(p.status, "approved", "lines already approved to buy: no purchase approval");
  assert.equal(p.decided_by, null);
  assert.equal(p.payment_terms, "30 days");
  assert.equal(p.contact_person, "Site Eng");
  assert.match(r.notice!, new RegExp(`^PO LPO-${year()}-0001 raised\\. .*press “Mark sent to supplier” once it has gone\\.$`));
  assert.equal((await reqLine(l.id)).status, "po_raised");
  const pl = await q.getPoLines(r.id!);
  assert.equal(pl.length, 1);
  assert.equal(pl[0].description, "Bitumen primer");
  assert.equal(pl[0].unit, "pail");
  assert.equal(pl[0].qty, 20);
  assert.equal(pl[0].unit_price, 28);
  assert.equal(pl[0].received_qty, 0);
  // the request history records the line going on the PO
  assert.ok((await q.history("request", l.request_id)).some((h: any) => h.action === "Line 1 on PO" && /LPO-\d{4}-0001: 20 pail @ AED 28/.test(h.note)));
  // other company: next number, never reused
  const mank = await H.company("AL MANKHOOL");
  const ctxM = await H.ctx("coordinator@demo.local", mank);
  const id2 = (await mr.createPo(ctxM, { site_id: await H.site("JVC", mank), supplier_id: await alnoor(mank) }, [{ description: "Gloves", unit: "pair", qty: 1, unit_price: 1 }])).id!;
  assert.equal((await q.getPo(id2, mank)).number, `LPO-${year()}-0002`);
  assert.equal(await q.getPo(id2, H.madar), undefined, "a PO of another company is not found");
});

test("createPo: the purchase approver is emailed with the LPO (NOT APPROVED)", async () => {
  const before = Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
  assert.deepEqual(m.map((x) => x.intended_to), ["purchase@demo.local"]);
  assert.match(m[0].subject, /^Purchase approval needed: LPO-/);
  assert.match(m[0].html, /NOT APPROVED/);
});

test("createPo: VAT rate — default from settings, 0 and 100 allowed, outside 0–100 or not a number refused", async () => {
  const g = [{ description: "Gloves", unit: "pair", qty: 1, unit_price: 1 }];
  assert.equal((await po(await raise(g))).vat_rate, 5);
  assert.equal((await po(await raise(g, { vat_rate: "" }))).vat_rate, 5);
  assert.equal((await po(await raise(g, { vat_rate: 0 }))).vat_rate, 0);
  assert.equal((await po(await raise(g, { vat_rate: "100" }))).vat_rate, 100);
  assert.equal((await po(await raise(g, { vat_rate: 7.5 }))).vat_rate, 7.5);
  for (const v of [-1, 100.01, "abc"]) await refuses(async () => await raise(g, { vat_rate: v }), /VAT rate must be between 0 and 100/);
  await mr.saveSettings(await H.test(), { vat_rate: "0" });
  assert.equal((await po(await raise(g))).vat_rate, 0, "company default changed");
});

test("createPo: site and supplier must be of this company", async () => {
  const g = [{ description: "Gloves", unit: "pair", qty: 1, unit_price: 1 }];
  const mank = await H.company("AL MANKHOOL");
  await refuses(async () => await raise(g, { site_id: await H.site("JVC", mank) }), /Choose a project, building or yard of this company/);
  await refuses(async () => await raise(g, { site_id: "" }), /Choose a project/);
  await refuses(async () => await raise(g, { supplier_id: await alnoor(mank) }), /Choose a supplier/);
  await refuses(async () => await raise(g, { supplier_id: "" }), /Choose a supplier/);
  await refuses(async () => await raise(g, { supplier_id: 99999 }), /Choose a supplier/);
});

test("createPo: at least one line; blank form rows are ignored", async () => {
  await refuses(async () => await raise([]), /Add at least one line/);
  await refuses(async () => await raise([{ description: "", unit: "", qty: "", unit_price: "" }]), /Add at least one line/);
  const l = await toBuy();
  // a request row left unticked (no qty, no price) is skipped, a filled direct row is kept
  const id = await raise([{ request_line_id: l.id, qty: "", unit_price: "" }, { description: "Gloves", unit: "pair", qty: 1, unit_price: 2 }]);
  assert.equal((await q.getPoLines(id)).length, 1);
  assert.equal((await reqLine(l.id)).status, "to_buy", "skipped row stays to buy");
});

test("createPo from request lines: status, approved quantity, price, site, company, duplicates", async () => {
  const l = await toBuy({ qty: 10, approve: 8 });
  const mk = (x: Record<string, unknown>) => [{ request_line_id: l.id, qty: 8, unit_price: 10, ...x }];
  await refuses(async () => await raise(mk({ qty: 9 })), /PO quantity cannot be more than the approved 8/);
  await refuses(async () => await raise(mk({ qty: 0 })), /line 1: PO quantity must be above 0/);
  await refuses(async () => await raise(mk({ qty: -2 })), /PO quantity must be above 0/);
  await refuses(async () => await raise(mk({ qty: "abc" })), /PO quantity must be above 0/);
  await refuses(async () => await raise(mk({ unit_price: 0 })), /a unit price in AED is required/);
  await refuses(async () => await raise(mk({ unit_price: -5 })), /a unit price in AED is required/);
  await refuses(async () => await raise(mk({ unit_price: "" })), /a unit price in AED is required/);
  await refuses(async () => await raise(mk({}), { site_id: await H.site("AYL") }), /one PO delivers to one site; this line is for another site/);
  await refuses(async () => await raise([...mk({}), { request_line_id: l.id, qty: 1, unit_price: 1 }]), /A line was picked twice/);
  await refuses(async () => await raise(mk({ request_line_id: 999999 })), /A line is not on a request of this company/);
  // a line of another company
  const mank = await H.company("AL MANKHOOL");
  await refuses(async () => await mr.createPo(await H.ctx("coordinator@demo.local", mank), { site_id: await H.site("JVC", mank), supplier_id: await alnoor(mank) }, mk({})), /not on a request of this company/);
  // the error names the request and line
  await refuses(async () => await raise(mk({ qty: 9 })), new RegExp(`^MRF-JVC-${year()}-\\d{4} line 1: `));
  // less than approved, decimals: fine
  const id = await raise(mk({ qty: 7.5, unit_price: 12.345 }));
  assert.equal((await q.getPoLines(id))[0].qty, 7.5);
  assert.equal((await q.getPoLines(id))[0].unit_price, 12.345);
  // already on a PO: refused on a second PO
  await refuses(async () => await raise(mk({ qty: 1 })), /only “Approved – to buy” lines can go on a PO/);
});

test("createPo: lines not yet at “to buy” are refused (draft, waiting for stock check, waiting for approval, in stock, rejected)", async () => {
  const rid = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Bitumen primer", unit: "pail", qty: 2, est_price: 3 }])).id!;
  const lid = (await q.getLines(rid))[0].id;
  const tryIt = async (id = lid) => await raise([{ request_line_id: id, qty: 1, unit_price: 1 }]);
  await refuses(async () => await tryIt(), /only “Approved – to buy”/); // draft
  await mr.submitRequest(await H.eng(), rid);
  assert.equal((await reqLine(lid)).status, "approved_stock_check");
  await refuses(async () => await tryIt(), /only “Approved – to buy”/); // waiting for the stock check
  await mr.stockCheck(await H.store(), lid, { result: "buy" });
  assert.equal((await reqLine(lid)).status, "pending_approval");
  await refuses(async () => await tryIt(), /only “Approved – to buy”/); // not in stock, waiting for the one approval
  await mr.approve(await H.test(), rid, [{ line_id: lid, action: "approve" }]);
  await tryIt(); // approved to buy: on the PO
  assert.equal((await reqLine(lid)).status, "po_raised");
  // in stock: ready to issue, never bought
  const r2 = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Cement OPC 50kg", unit: "bag", qty: 5, est_price: 20 }])).id!;
  await mr.submitRequest(await H.eng(), r2);
  const inStock = (await q.getLines(r2))[0].id;
  await mr.stockCheck(await H.store(), inStock, { result: "in_stock" });
  assert.equal((await reqLine(inStock)).status, "in_stock");
  await refuses(async () => await tryIt(inStock), /only “Approved – to buy”/);
  // rejected by the approver
  const r3 = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Bitumen primer", unit: "pail", qty: 2, est_price: 3 }])).id!;
  await mr.submitRequest(await H.eng(), r3);
  const rej = (await q.getLines(r3))[0].id;
  await mr.stockCheck(await H.store(), rej, { result: "buy" });
  await mr.approve(await H.test(), r3, [{ line_id: rej, action: "reject", reason: "no" }]);
  await refuses(async () => await tryIt(rej), /only “Approved – to buy”/);
});

test("createPo direct purchase: typed lines checked, numbered in errors", async () => {
  const d = (x: Record<string, unknown>) => [{ description: "Safety gloves", unit: "pair", qty: 10, unit_price: 5, ...x }];
  await refuses(async () => await raise(d({ unit: "" })), /^Direct line 1 \(Safety gloves\): choose a unit\.$/);
  await refuses(async () => await raise(d({ unit: "bucket" })), /choose a unit/);
  await refuses(async () => await raise(d({ qty: 0 })), /Direct line 1 \(Safety gloves\): PO quantity must be above 0/);
  await refuses(async () => await raise(d({ qty: -1 })), /PO quantity must be above 0/);
  await refuses(async () => await raise(d({ unit_price: 0 })), /a unit price in AED is required/);
  await refuses(async () => await raise(d({ unit_price: -0.01 })), /a unit price in AED is required/);
  await refuses(async () => await raise([...d({}), { description: "Helmets", unit: "pcs", qty: 2, unit_price: "" }]), /^Direct line 2 \(Helmets\): a unit price/);
  // a stock item of another company
  const mankItem = Number((await run("INSERT INTO mr_items (company_id, name, unit, created_at) VALUES (?,?,?,?)", await H.company("AL MANKHOOL"), "Foreign", "pcs", "2026-01-01")).id);
  await refuses(async () => await raise([{ item_id: mankItem, qty: 1, unit_price: 1 }]), /A stock item is not of this company/);
});

test("createPo direct purchase: stock item gives its name and unit; expiry flag; history counts direct lines", async () => {
  const cem = await H.item("Cement OPC 50kg");
  const id = await raise([
    { item_id: cem, unit: "kg", qty: 4, unit_price: 20 }, // the item's unit wins over a typed one
    { item_id: cem, description: "Cement (Lafarge)", qty: 1, unit_price: 20 },
    { description: "Tile adhesive", unit: "bag", qty: 3, unit_price: 12, has_expiry: "1" },
    { description: "Grout", unit: "bag", qty: 3, unit_price: 12, has_expiry: "0" },
    { description: "Sealant", unit: "pcs", qty: 3, unit_price: 12, has_expiry: "false" },
    { description: "Primer", unit: "pail", qty: 3, unit_price: 12, has_expiry: true },
  ]);
  const pl = await q.getPoLines(id);
  assert.equal(pl[0].description, "Cement OPC 50kg");
  assert.equal(pl[0].unit, "bag");
  assert.equal(pl[0].item_id, cem);
  assert.equal(pl[1].description, "Cement (Lafarge)", "a typed description is kept");
  assert.deepEqual(pl.map((l: any) => l.has_expiry), [0, 0, 1, 0, 0, 1]);
  assert.ok(pl.every((l: any) => l.request_line_id == null));
  const h = (await hist(id)).find((x) => x.action === "PO raised");
  assert.match(h.note, /^6 line\(s\), 6 bought directly \(no request\), waiting for purchase approval$/);
});

test("createPo: mixing a request line and a direct line on one PO", async () => {
  const l = await toBuy();
  const id = await raise([{ request_line_id: l.id, qty: 20, unit_price: 28 }, { description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  assert.match((await hist(id))[0].note, /^2 line\(s\), 1 bought directly \(no request\), waiting for purchase approval$/);
  assert.equal((await po(id)).status, "pending_approval", "one direct line is enough to need the one purchase approval");
  assert.equal((await reqLine(l.id)).status, "po_raised");
});

test("createPo as draft: status draft, nobody emailed, line still goes to PO Raised", async () => {
  const l = await toBuy();
  const before = Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  const r = await mr.createPo(await H.coord(), await poHeader(), [{ request_line_id: l.id, qty: 5, unit_price: 3 }], true);
  assert.equal((await po(r.id!)).status, "draft");
  assert.match(r.notice!, /saved as a draft\. Nobody is emailed/);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE id>?", before)), 0);
  assert.equal((await reqLine(l.id)).status, "po_raised");
  assert.equal((await hist(r.id!))[0].action, "PO saved as draft");
});

// ---------------------------------------------------------------- submitPoDraft
test("submitPoDraft: only a draft, only PO editors, needs lines; emails approvers", async () => {
  const id = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }], {}, await H.coord(), true);
  await refuses(async () => await mr.submitPoDraft(await H.eng(), id), /You cannot submit POs/);
  await refuses(async () => await mr.submitPoDraft(await H.coord(), 99999), /PO not found/);
  await refuses(async () => await mr.decidePo(await H.buyer(), id, true, ""), /not waiting for purchase approval/);
  await run("DELETE FROM mr_po_lines WHERE po_id=?", id);
  await refuses(async () => await mr.submitPoDraft(await H.coord(), id), /Add at least one line before submitting/);
  await run("INSERT INTO mr_po_lines (po_id, description, unit, qty, unit_price) VALUES (?,?,?,?,?)", id, "Gloves", "pair", 2, 5);
  const before = Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  assert.match((await mr.submitPoDraft(await H.coord(), id)).notice!, /^LPO-\d{4}-\d{4} submitted\. Waiting for purchase approval \(it has items bought directly/);
  assert.equal((await po(id)).status, "pending_approval");
  assert.equal((await hist(id)).at(-1).action, "Draft submitted for purchase approval");
  assert.deepEqual((await all<any>("SELECT intended_to FROM mr_mail_log WHERE id>?", before)).map((m) => m.intended_to), ["purchase@demo.local"]);
  await refuses(async () => await mr.submitPoDraft(await H.coord(), id), /Only a draft PO can be submitted/);
});

// ---------------------------------------------------------------- decidePo
test("decidePo: only the purchase approver when the company has one", async () => {
  const id = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  for (const c of [await H.coord(), await H.test(), await H.eng(), await H.store(), await H.acc()]) await refuses(async () => await mr.decidePo(c, id, true, ""), /Only a purchase approver decides purchases/);
  await refuses(async () => await mr.decidePo(await H.buyer(), 99999, true, ""), /PO not found/);
  const before = await lastMail();
  const r = await mr.decidePo(await H.buyer(), id, true, "");
  assert.match(r.notice!, /^Purchase approved\. .*press “Mark sent to supplier” once it has gone\./, "approved: it goes to the supplier (email off: ready to send)");
  assert.ok((await mailsSince(before)).some((m) => m.intended_to === SUPPLIER_MAIL && /^Local Purchase Order LPO-/.test(m.subject)), "the LPO email to the supplier is made");
  const p = await po(id);
  assert.equal(p.status, "approved");
  assert.equal(p.decided_by, (await H.buyer()).who.id);
  assert.ok(p.decided_at);
  assert.equal(p.reject_reason, null);
});

test("decidePo: with no purchase approver in the company, a request approver decides", async () => {
  await run("DELETE FROM mr_roles WHERE company_id=? AND role='purchase_approver'", H.madar);
  const id = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  await refuses(async () => await mr.decidePo(await H.coord(), id, true, ""), /Only a purchase approver/);
  await mr.decidePo(await H.test(), id, true, "");
  assert.equal((await po(id)).status, "approved");
});

test("decidePo: double approval refused; reject needs a reason and stores it; rejected cannot then be approved", async () => {
  const a = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  await mr.decidePo(await H.buyer(), a, true, "");
  await refuses(async () => await mr.decidePo(await H.buyer(), a, true, ""), /This PO is not waiting for purchase approval/);
  await refuses(async () => await mr.decidePo(await H.buyer(), a, false, "late"), /not waiting/);
  const b = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  await refuses(async () => await mr.decidePo(await H.buyer(), b, false, ""), /A reason is required to reject a purchase/);
  await refuses(async () => await mr.decidePo(await H.buyer(), b, false, "   "), /A reason is required/);
  const r = await mr.decidePo(await H.buyer(), b, false, "  Price too high ");
  assert.match(r.notice!, /^Purchase rejected\./);
  assert.equal((await po(b)).status, "rejected");
  assert.equal((await po(b)).reject_reason, "Price too high");
  await refuses(async () => await mr.decidePo(await H.buyer(), b, true, ""), /not waiting/);
  const h = (await hist(b)).at(-1);
  assert.equal(h.action, "Purchase rejected");
  assert.equal(h.note, "Price too high");
});

test("decidePo: via an email link is noted in the history; approving with a reason keeps the note but no reject reason", async () => {
  const id = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  await mr.decidePo(await H.buyer(), id, true, "ok", "email link");
  assert.equal((await po(id)).reject_reason, null);
  const h = (await hist(id)).at(-1);
  assert.equal(h.action, "Purchase approved");
  assert.equal(h.note, "ok (by email link)");
});

test("decidePo: the raiser and coordinators are told of the decision", async () => {
  const id = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }], {}, await H.test());
  const before = Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  await mr.decidePo(await H.buyer(), id, false, "No budget");
  const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
  assert.deepEqual(m.map((x) => x.intended_to).sort(), ["coordinator@demo.local", H.TEST].sort());
  assert.match(m[0].subject, /^Purchase rejected: LPO-/);
  assert.match(m[0].html, /Reason: No budget/);
});

// ---------------------------------------------------------------- resendPoEmail
test("resendPoEmail: PO editors or deciders, only while waiting for approval", async () => {
  const id = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  for (const c of [await H.eng(), await H.acc(), await H.store()]) await refuses(async () => await mr.resendPoEmail(c, id), /You cannot send PO emails/);
  await refuses(async () => await mr.resendPoEmail(await H.coord(), 99999), /PO not found/);
  const before = Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  await mr.resendPoEmail(await H.buyer(), id);
  const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
  assert.match(m[0].subject, /^Reminder — Purchase approval needed/);
  assert.equal((await hist(id)).at(-1).action, "Approval email sent again");
  await mr.decidePo(await H.buyer(), id, true, "");
  await refuses(async () => await mr.resendPoEmail(await H.coord(), id), /Only a PO waiting for purchase approval can be sent again/);
});

// ---------------------------------------------------------------- updatePo
test("updatePo: allowed in draft / pending / rejected / approved; refused once sent", async () => {
  assert.deepEqual(mr.PO_EDITABLE, ["draft", "pending_approval", "rejected", "approved"]);
  const g = [{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }];
  const id = await approved(g);
  await mr.updatePo(await H.coord(), id, await poHeader(), [{ ...g[0], unit_price: 4 }]);
  assert.equal((await po(id)).status, "pending_approval", "editing an approved PO sends it back");
  assert.equal((await po(id)).decided_by, null);
  assert.equal((await po(id)).decided_at, null);
  await mr.decidePo(await H.buyer(), id, true, "");
  await mr.poTransition(await H.coord(), id, "sent");
  await refuses(async () => await mr.updatePo(await H.coord(), id, await poHeader(), g), /A PO can be edited only until it is sent to the supplier/);
  await mr.poTransition(await H.coord(), id, "confirmed");
  await refuses(async () => await mr.updatePo(await H.coord(), id, await poHeader(), g), /only until it is sent/);
  const c = await raise(g);
  await mr.poTransition(await H.coord(), c, "cancelled");
  await refuses(async () => await mr.updatePo(await H.coord(), c, await poHeader(), g), /only until it is sent/);
});

test("updatePo: permissions, not found, site cannot change, draft-only save as draft", async () => {
  const g = [{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }];
  const id = await raise(g);
  await refuses(async () => await mr.updatePo(await H.eng(), id, await poHeader(), g), /You cannot edit POs/);
  await refuses(async () => await mr.updatePo(await H.coord(), 99999, await poHeader(), g), /PO not found/);
  await refuses(async () => await mr.updatePo(await H.coord(), id, await poHeader({ site_id: await H.site("AYL") }), g), /A PO's site cannot be changed/);
  await refuses(async () => await mr.updatePo(await H.coord(), id, await poHeader(), g, true), /Only a draft PO can be saved as a draft/);
  const mank = await H.company("AL MANKHOOL");
  await refuses(async () => await mr.updatePo(await H.ctx("coordinator@demo.local", mank), id, await poHeader(), g), /PO not found/);
});

test("updatePo: rejected PO edited → back to approval, reason cleared; changed fields logged", async () => {
  const id = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  await mr.decidePo(await H.buyer(), id, false, "Too dear");
  const gulf = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Gulf Steel Trading'", H.madar));
  const before = Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  const r = await mr.updatePo(await H.coord(), id, await poHeader({ supplier_id: gulf, notes: "Cheaper", vat_rate: 0 }), [{ description: "Gloves", unit: "pair", qty: 2, unit_price: 4 }]);
  assert.match(r.notice!, /^PO updated\. Waiting for purchase approval \(it has items bought directly/);
  const p = await po(id);
  assert.equal(p.status, "pending_approval");
  assert.equal(p.reject_reason, null);
  assert.equal(p.supplier_id, gulf);
  assert.equal(p.vat_rate, 0);
  assert.equal(p.notes, "Cheaper");
  assert.equal((await q.getPoLines(id))[0].unit_price, 4);
  const edits = (await hist(id)).filter((h) => h.action === "PO edited");
  assert.deepEqual(edits.map((h) => h.field).sort(), ["notes", "supplier_id", "vat_rate"]);
  assert.equal(edits.find((h) => h.field === "vat_rate").old_value, "5");
  assert.equal(edits.find((h) => h.field === "vat_rate").new_value, "0");
  assert.equal((await hist(id)).at(-1).action, "PO edited — sent for purchase approval");
  const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
  assert.match(m[0].subject, /^PO edited — Purchase approval needed/);
});

test("updatePo: lines taken off go back to “to buy”; lines kept stay on the PO; new to-buy lines can be added", async () => {
  const a = await toBuy({ description: "Bitumen primer" });
  const b = await toBuy({ description: "Waterproofing membrane", unit: "roll", qty: 4 });
  const c = await toBuy({ description: "Expansion joint", unit: "m", qty: 30 });
  const id = await raise([{ request_line_id: a.id, qty: 20, unit_price: 28 }, { request_line_id: b.id, qty: 4, unit_price: 100 }]);
  await mr.updatePo(await H.coord(), id, await poHeader(), [{ request_line_id: a.id, qty: 10, unit_price: 28 }, { request_line_id: c.id, qty: 30, unit_price: 2 }]);
  assert.equal((await reqLine(a.id)).status, "po_raised");
  assert.equal((await reqLine(b.id)).status, "to_buy", "taken off");
  assert.equal((await reqLine(c.id)).status, "po_raised", "added");
  assert.deepEqual((await q.getPoLines(id)).map((l: any) => [l.request_line_id, l.qty]), [[a.id, 10], [c.id, 30]]);
  assert.ok((await hist(id)).some((h) => h.action === "Line taken off" && /Waterproofing membrane — back to “to buy”/.test(h.note)));
  // the PO can raise back up to the approved quantity, never above
  await refuses(async () => await mr.updatePo(await H.coord(), id, await poHeader(), [{ request_line_id: a.id, qty: 21, unit_price: 28 }]), /cannot be more than the approved 20/);
  // a line that is on another PO cannot be moved onto this one
  const other = await raise([{ request_line_id: b.id, qty: 4, unit_price: 100 }]);
  await refuses(async () => await mr.updatePo(await H.coord(), id, await poHeader(), [{ request_line_id: b.id, qty: 4, unit_price: 100 }]), /only “Approved – to buy”/);
  assert.equal((await q.getPoLines(other)).length, 1);
  // all request lines off, a direct line only
  await mr.updatePo(await H.coord(), id, await poHeader(), [{ description: "Gloves", unit: "pair", qty: 1, unit_price: 1 }]);
  assert.equal((await reqLine(a.id)).status, "to_buy");
  assert.equal((await reqLine(c.id)).status, "to_buy");
  await refuses(async () => await mr.updatePo(await H.coord(), id, await poHeader(), []), /Add at least one line/);
});

test("updatePo: a refused edit changes nothing (one transaction)", async () => {
  const a = await toBuy();
  const id = await raise([{ request_line_id: a.id, qty: 20, unit_price: 28 }]);
  await refuses(async () => await mr.updatePo(await H.coord(), id, await poHeader(), [{ description: "Gloves", unit: "pair", qty: 1, unit_price: 1 }, { description: "X", unit: "pcs", qty: 1, unit_price: 0 }]), /Direct line 2/);
  assert.equal((await reqLine(a.id)).status, "po_raised");
  assert.equal((await q.getPoLines(id)).length, 1);
});

test("updatePo on a draft: save again as draft (no email), or submit (emails, 'raised')", async () => {
  const id = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }], {}, await H.coord(), true);
  const before = Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  const r1 = await mr.updatePo(await H.coord(), id, await poHeader({ notes: "x" }), [{ description: "Gloves", unit: "pair", qty: 3, unit_price: 5 }], true);
  assert.match(r1.notice!, /^Draft saved\. Nobody is emailed/);
  assert.equal((await po(id)).status, "draft");
  assert.equal((await hist(id)).at(-1).action, "Draft saved");
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE id>?", before)), 0);
  const r2 = await mr.updatePo(await H.coord(), id, await poHeader(), [{ description: "Gloves", unit: "pair", qty: 3, unit_price: 5 }]);
  assert.match(r2.notice!, /^PO submitted\. Waiting for purchase approval/);
  assert.equal((await po(id)).status, "pending_approval");
  assert.equal((await hist(id)).at(-1).action, "Draft submitted — sent for purchase approval");
  const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
  assert.match(m[0].subject, /^Purchase approval needed/, "a submitted draft is 'raised', not 'edited'");
});

// ---------------------------------------------------------------- poTransition
test("poTransition sent / confirmed: order enforced; timestamps; permissions", async () => {
  const id = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  await refuses(async () => await mr.poTransition(await H.coord(), id, "sent"), /“Sent” is refused until the purchase is approved/);
  await refuses(async () => await mr.poTransition(await H.coord(), id, "confirmed"), /Only a PO sent to the supplier can be confirmed/);
  await mr.decidePo(await H.buyer(), id, true, "");
  await refuses(async () => await mr.poTransition(await H.coord(), id, "confirmed"), /Only a PO sent/);
  for (const c of [await H.eng(), await H.store(), await H.acc()]) await refuses(async () => await mr.poTransition(c, id, "sent"), /You cannot change POs/);
  await refuses(async () => await mr.poTransition(await H.coord(), 99999, "sent"), /PO not found/);
  const before = await lastMail();
  const r = await mr.poTransition(await H.coord(), id, "sent", "by email");
  assert.ok(r.notice!.startsWith(`${(await po(id)).number}: Sent to supplier. `), r.notice);
  assert.match(r.notice!, /Not sent to Accounts \(demo\): not a real email address/, "Accounts get their copy (demo address: Outbox only)");
  assert.deepEqual((await mailsSince(before)).map((m) => [m.intended_to, m.subject]), [["accounts@demo.local", `LPO sent to supplier (for Accounts): ${(await po(id)).number} · Al Noor Building Materials LLC`]]);
  assert.equal((await po(id)).status, "sent");
  assert.ok((await po(id)).sent_at);
  assert.equal((await hist(id)).at(-1).note, "by email");
  await refuses(async () => await mr.poTransition(await H.coord(), id, "sent"), /refused until the purchase is approved/);
  await mr.poTransition(await H.coord(), id, "confirmed");
  assert.equal((await po(id)).status, "confirmed");
  assert.ok((await po(id)).confirmed_at);
  await refuses(async () => await mr.poTransition(await H.coord(), id, "confirmed"), /Only a PO sent/);
});

test("poTransition cancelled: from any open state; request lines go back to to-buy; not twice", async () => {
  // a direct line on it, so the PO goes through the purchase approval (pending → rejected / approved)
  const mk = async () => { const l = await toBuy(); return { l, id: await raise([{ request_line_id: l.id, qty: 5, unit_price: 1 }, GLOVES]) }; };
  const states: [string, (id: number) => unknown][] = [
    ["pending_approval", () => {}],
    ["rejected", async (id) => await mr.decidePo(await H.buyer(), id, false, "no")],
    ["approved", async (id) => await mr.decidePo(await H.buyer(), id, true, "")],
    ["sent", async (id) => { await mr.decidePo(await H.buyer(), id, true, ""); await mr.poTransition(await H.coord(), id, "sent"); }],
    ["confirmed", async (id) => { await mr.decidePo(await H.buyer(), id, true, ""); await mr.poTransition(await H.coord(), id, "sent"); await mr.poTransition(await H.coord(), id, "confirmed"); }],
  ];
  for (const [st, go] of states) {
    const { l, id } = await mk();
    await go(id);
    assert.equal((await po(id)).status, st);
    const r = await mr.poTransition(await H.coord(), id, "cancelled", "Supplier closed");
    assert.match(r.notice!, /PO cancelled\./);
    assert.equal((await po(id)).status, "cancelled");
    assert.ok((await po(id)).cancelled_at);
    assert.equal((await reqLine(l.id)).status, "to_buy", `line back to to-buy from ${st}`);
    await refuses(async () => await mr.poTransition(await H.coord(), id, "cancelled"), /This PO can no longer be cancelled/);
    await refuses(async () => await mr.poTransition(await H.coord(), id, "sent"), /refused until/);
  }
  // a request-only PO (approved when raised) can be cancelled too
  const l0 = await toBuy();
  const ready = await raise([{ request_line_id: l0.id, qty: 5, unit_price: 1 }]);
  assert.equal((await po(ready)).status, "approved");
  await mr.poTransition(await H.coord(), ready, "cancelled");
  assert.equal((await reqLine(l0.id)).status, "to_buy");
  // a draft can be cancelled too, and its line can then go on a new PO
  const l = await toBuy();
  const d = await raise([{ request_line_id: l.id, qty: 5, unit_price: 1 }], {}, await H.coord(), true);
  await mr.poTransition(await H.coord(), d, "cancelled");
  assert.equal((await reqLine(l.id)).status, "to_buy");
  await raise([{ request_line_id: l.id, qty: 5, unit_price: 1 }]);
  assert.equal((await reqLine(l.id)).status, "po_raised");
});

test("poTransition closed: only partly or fully delivered", async () => {
  const id = await approved([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  await refuses(async () => await mr.poTransition(await H.coord(), id, "closed"), /Only a partly or fully delivered PO can be closed/);
  await mr.poTransition(await H.coord(), id, "sent");
  await refuses(async () => await mr.poTransition(await H.coord(), id, "closed"), /Only a partly or fully delivered/);
});

// ---------------------------------------------------------------- logPayment
test("logPayment: Accounts or admin, only after sent, reference required; the first payment tells purchasing and the store, a correction does not", async () => {
  const id = await approved([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  await refuses(async () => await mr.logPayment(await H.acc(), id, "CHQ-1"), /A payment can be logged only after the PO was sent/);
  await mr.poTransition(await H.coord(), id, "sent");
  for (const c of [await H.coord(), await H.buyer(), await H.store(), await H.eng()]) await refuses(async () => await mr.logPayment(c, id, "CHQ-1"), /Only Accounts \(or an admin\) logs payments/);
  await refuses(async () => await mr.logPayment(await H.acc(), 99999, "CHQ-1"), /PO not found/);
  await refuses(async () => await mr.logPayment(await H.acc(), id, "  "), /Payment reference is required/);
  const before = await lastMail();
  const r = await mr.logPayment(await H.acc(), id, " CHQ-1 ");
  assert.match(r.notice!, /^Payment logged\. No paid email sent\. Not sent to Coordinator \(demo\), Store Keeper \(demo\): not a real email address/);
  assert.equal((await po(id)).payment_ref, "CHQ-1");
  assert.equal((await po(id)).paid_by, (await H.acc()).who.id);
  assert.ok((await po(id)).paid_at);
  // notifyPaid: whoever raised the LPO (the coordinator here), the coordinators and the site's store keepers, once each
  const paid = await mailsSince(before);
  assert.deepEqual(paid.map((m) => m.intended_to).sort(), ["coordinator@demo.local", "store@demo.local"]);
  for (const m of paid) {
    assert.equal(m.subject, `Paid — supplier can deliver: ${(await po(id)).number} · Al Noor Building Materials LLC`);
    assert.match(m.html, /reference CHQ-1/);
  }
  const b2 = await lastMail();
  assert.equal((await mr.logPayment(await H.test(), id, "TT-2")).notice, "Payment logged.", "admin may correct it; no second paid email");
  assert.equal(await lastMail(), b2);
  const h = (await hist(id)).filter((x) => x.field === "payment_ref");
  assert.deepEqual(h.map((x) => [x.action, x.old_value, x.new_value]), [["Payment logged", "", "CHQ-1"], ["Payment updated", "CHQ-1", "TT-2"]]);
  const c = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  await mr.poTransition(await H.coord(), c, "cancelled");
  await refuses(async () => await mr.logPayment(await H.acc(), c, "X"), /only after the PO was sent/);
  // a request-only LPO that is ready but not yet sent: no payment either
  const ready = await approved([{ request_line_id: (await toBuy()).id, qty: 1, unit_price: 1 }]);
  await refuses(async () => await mr.logPayment(await H.acc(), ready, "X"), /only after the PO was sent/);
});

// ---------------------------------------------------------------- questions (actual behaviour)
test("QUESTION: the purchase approver may raise a PO and then approve it themself (no self-approval rule for POs)", async () => {
  const id = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }], {}, await H.buyer());
  await mr.decidePo(await H.buyer(), id, true, "");
  assert.equal((await po(id)).status, "approved");
});

test("QUESTION: an inactive supplier (or an inactive site) is still accepted on a new PO by createPo", async () => {
  const gulf = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Gulf Steel Trading'", H.madar));
  await mr.setSupplierActive(await H.coord(), gulf, false);
  await run("UPDATE mr_sites SET active=0 WHERE id=?", await H.site("PPL"));
  const id = await raise([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }], { supplier_id: gulf, site_id: await H.site("PPL") });
  assert.equal((await po(id)).supplier_id, gulf);
  assert.equal((await one<any>("SELECT active FROM co_suppliers WHERE id=?", gulf)).active, 0);
});

// ---------------------------------------------------------------- the one approval: request-only LPOs go straight out
test("request-only LPO: no purchase approval; “Ready – email to supplier”; LPO email made for the supplier; stays ready while email is off", async () => {
  assert.equal(PO_STATUS.approved, "Ready – email to supplier");
  const l = await toBuy();
  const before = await lastMail();
  const id = await raise([{ request_line_id: l.id, qty: 20, unit_price: 28 }]);
  const p = await po(id);
  assert.equal(p.status, "approved");
  assert.equal(p.sent_at, null, "not really emailed (demo address, email off), so not Sent");
  const m = await mailsSince(before);
  assert.deepEqual(m.map((x) => x.intended_to), [SUPPLIER_MAIL], "only the supplier: no purchase approver, no Accounts copy yet");
  assert.equal(m[0].subject, `Local Purchase Order ${p.number} (deliver by ${daysFromToday(5)})`);
  assert.equal(m[0].status, "skipped", "made-up address: saved in the Outbox only");
  assert.match(m[0].html, /Please send your proforma invoice against this LPO by replying to this email/);
  assert.deepEqual(JSON.parse(m[0].attachments).map((f: any) => f.filename), [`${p.number}.pdf`]);
  assert.equal(m[0].from_name, "Coordinator (demo) via Procurement");
  assert.equal(m[0].reply_to, "coordinator@demo.local", "the proforma invoice comes back to whoever sent the LPO");
  assert.equal((await hist(id))[0].note, "1 line(s), lines already approved to buy, going to the supplier");
  assert.ok(!(await hist(id)).some((h) => h.action === "LPO emailed to supplier"));
  await refuses(async () => await mr.decidePo(await H.buyer(), id, true, ""), /not waiting for purchase approval/);
  await refuses(async () => await mr.resendPoEmail(await H.coord(), id), /Only a PO waiting for purchase approval/);
  // sent by hand: “Mark sent to supplier”
  await mr.poTransition(await H.coord(), id, "sent");
  assert.equal((await po(id)).status, "sent");
});

test("request-only LPO: a real supplier address with email off stays ready (the email is only in the Outbox); no supplier address at all says so", async () => {
  await realSupplierEmail();
  const l = await toBuy();
  const before = await lastMail();
  const r = await mr.createPo(await H.coord(), await poHeader(), [{ request_line_id: l.id, qty: 20, unit_price: 28 }]);
  assert.equal((await po(r.id!)).status, "approved");
  assert.match(r.notice!, /Email is off \(no mail server is set up in \.env\.local\): LPO email to Site Eng was not sent, only saved in the Outbox\. The LPO is ready to send/);
  assert.deepEqual((await mailsSince(before)).map((m) => [m.intended_to, m.status]), [["sales@alnoor-trading.ae", "off"]]);
  // no email address on the supplier
  await realSupplierEmail("");
  const l2 = await toBuy();
  const b2 = await lastMail();
  const r2 = await mr.createPo(await H.coord(), await poHeader(), [{ request_line_id: l2.id, qty: 20, unit_price: 28 }]);
  assert.equal((await po(r2.id!)).status, "approved");
  assert.match(r2.notice!, /Al Noor Building Materials LLC has no email address: add it on the supplier page and press “Email LPO to supplier”, or send the LPO yourself and press “Mark sent to supplier”\./);
  assert.equal(await lastMail(), b2, "nobody emailed");
});

test("email on: a request-only LPO is emailed to the supplier and marked Sent at once; Accounts (role + Settings addresses) get their copy", async () => {
  await mr.saveSettings(await H.test(), { accounts_emails: "ap@ainalreempro.com, cfo@ainalreempro.com" });
  await realSupplierEmail();
  const l = await toBuy();
  const before = await lastMail();
  const id = await withEmail(async () => await raise([{ request_line_id: l.id, qty: 20, unit_price: 28 }]));
  const p = await po(id);
  assert.equal(p.status, "sent");
  assert.ok(p.sent_at);
  const h = (await hist(id)).find((x) => x.action === "LPO emailed to supplier");
  assert.equal(h?.note, "sales@alnoor-trading.ae");
  const m = await mailsSince(before);
  assert.equal(m.filter((x) => x.intended_to === "sales@alnoor-trading.ae" && /Local Purchase Order /.test(x.subject)).length, 1);
  const acc = m.filter((x) => /LPO sent to supplier \(for Accounts\): /.test(x.subject));
  assert.deepEqual(acc.map((x) => x.intended_to).sort(), ["accounts@demo.local", "ap@ainalreempro.com", "cfo@ainalreempro.com"]);
  assert.ok(acc.every((x) => x.subject.endsWith(`${p.number} · Al Noor Building Materials LLC`)));
  assert.deepEqual(JSON.parse(acc[0].attachments).map((f: any) => f.filename), [`${p.number}.pdf`], "the LPO PDF is attached");
  assert.ok(!m.some((x) => x.intended_to === "purchase@demo.local"), "no purchase approval");
  // already sent: a proforma invoice and the payment can follow
  await mr.uploadProforma(await H.coord(), id, { file: "pi-1.pdf" });
  await mr.logPayment(await H.acc(), id, "TT-1");
  assert.equal((await po(id)).payment_ref, "TT-1");
});

test("Settings → Accounts team emails: checked as addresses; with no Accounts user and no address, nobody gets the copy", async () => {
  await refuses(async () => await mr.saveSettings(await H.test(), { accounts_emails: "ap@ainalreempro.com, nope" }), /Not an email address: nope/);
  const id = await approved([GLOVES]);
  await run("DELETE FROM mr_roles WHERE company_id=? AND role='accounts'", H.madar);
  const before = await lastMail();
  const r = await mr.poTransition(await H.coord(), id, "sent");
  assert.match(r.notice!, /No Accounts copy email sent: no Accounts user or Accounts team email is set \(Settings\)\./);
  assert.equal(await lastMail(), before);
  // the Settings box alone is enough
  await mr.saveSettings(await H.test(), { accounts_emails: " ap@ainalreempro.com ," });
  const id2 = await approved([GLOVES]);
  const b2 = await lastMail();
  await mr.poTransition(await H.coord(), id2, "sent");
  assert.deepEqual((await mailsSince(b2)).map((m) => [m.intended_to, m.status]), [["ap@ainalreempro.com", "off"]]);
});

test("direct purchase: the one purchase approval, then the LPO goes to the supplier; rejected goes nowhere", async () => {
  const before = await lastMail();
  const id = await raise([GLOVES]);
  assert.equal((await po(id)).status, "pending_approval");
  assert.deepEqual((await mailsSince(before)).map((m) => m.intended_to), ["purchase@demo.local"], "nothing to the supplier before the approval");
  const b2 = await lastMail();
  await mr.decidePo(await H.buyer(), id, true, "");
  assert.equal((await po(id)).status, "approved", "email off: ready to send");
  const m = await mailsSince(b2);
  assert.ok(m.some((x) => x.intended_to === SUPPLIER_MAIL && /^Local Purchase Order /.test(x.subject)));
  assert.ok(m.some((x) => /^Purchase approved — LPO goes to the supplier: /.test(x.subject)));
  // rejected: no supplier email
  const rej = await raise([GLOVES]);
  const b3 = await lastMail();
  await mr.decidePo(await H.buyer(), rej, false, "No budget");
  assert.ok(!(await mailsSince(b3)).some((x) => x.intended_to === SUPPLIER_MAIL));
  // email on: approving sends it out straight away, with the Accounts copy
  await realSupplierEmail();
  const id2 = await raise([GLOVES]);
  const b4 = await lastMail();
  await withEmail(async () => await mr.decidePo(await H.buyer(), id2, true, ""));
  assert.equal((await po(id2)).status, "sent");
  assert.ok((await po(id2)).sent_at);
  assert.deepEqual((await hist(id2)).slice(-2).map((h) => h.action), ["Purchase approved", "LPO emailed to supplier"]);
  assert.ok((await mailsSince(b4)).some((x) => x.intended_to === "accounts@demo.local" && /LPO sent to supplier \(for Accounts\)/.test(x.subject)));
});

test("submitPoDraft / updatePo: a request-only draft or edit is released without approval; adding a direct line sends it for approval", async () => {
  const l = await toBuy();
  const d = await raise([{ request_line_id: l.id, qty: 20, unit_price: 28 }], {}, await H.coord(), true);
  const before = await lastMail();
  const r = await mr.submitPoDraft(await H.coord(), d);
  assert.match(r.notice!, /^LPO-\d{4}-\d{4} submitted\. .*Mark sent to supplier/);
  assert.equal((await po(d)).status, "approved");
  assert.equal((await hist(d)).at(-1).action, "Draft submitted — going to the supplier");
  assert.deepEqual((await mailsSince(before)).map((m) => m.intended_to), [SUPPLIER_MAIL]);
  // editing a ready request-only PO keeps it ready and sends the new LPO
  const b2 = await lastMail();
  const u = await mr.updatePo(await H.coord(), d, await poHeader({ notes: "New price" }), [{ request_line_id: l.id, qty: 20, unit_price: 27 }]);
  assert.match(u.notice!, /^PO updated\. .*Mark sent to supplier/);
  assert.equal((await po(d)).status, "approved");
  assert.equal((await hist(d)).at(-1).action, "PO edited — going to the supplier");
  assert.deepEqual((await mailsSince(b2)).map((m) => m.intended_to), [SUPPLIER_MAIL]);
  // a direct line added: it now needs the one purchase approval
  const b3 = await lastMail();
  await mr.updatePo(await H.coord(), d, await poHeader(), [{ request_line_id: l.id, qty: 20, unit_price: 27 }, GLOVES]);
  assert.equal((await po(d)).status, "pending_approval");
  assert.equal((await hist(d)).at(-1).action, "PO edited — sent for purchase approval");
  assert.deepEqual((await mailsSince(b3)).map((m) => [m.intended_to, m.subject.split(":")[0]]), [["purchase@demo.local", "PO edited — Purchase approval needed"]]);
  // email on: a submitted request-only draft goes out as Sent
  await realSupplierEmail();
  const d2 = await raise([{ request_line_id: (await toBuy()).id, qty: 20, unit_price: 28 }], {}, await H.coord(), true);
  await withEmail(async () => await mr.submitPoDraft(await H.coord(), d2));
  assert.equal((await po(d2)).status, "sent");
});

// ---------------------------------------------------------------- emailPoToSupplier
test("emailPoToSupplier: PO editors only; a ready LPO is sent out, a sent one is sent again; other states refused", async () => {
  const l = await toBuy();
  const id = await raise([{ request_line_id: l.id, qty: 20, unit_price: 28 }]);
  for (const c of [await H.eng(), await H.store(), await H.acc()]) await refuses(async () => await mr.emailPoToSupplier(c, id), /You cannot send POs/);
  await refuses(async () => await mr.emailPoToSupplier(await H.coord(), 99999), /PO not found/);
  // ready (approved): runs the first send; with email off it stays ready
  const before = await lastMail();
  const r = await mr.emailPoToSupplier(await H.coord(), id);
  assert.match(r.notice!, /The LPO is ready to send: press “Mark sent to supplier”/);
  assert.equal((await po(id)).status, "approved");
  assert.deepEqual((await mailsSince(before)).map((m) => [m.intended_to, m.subject.startsWith("Local Purchase Order ")]), [[SUPPLIER_MAIL, true]]);
  // ready, email on: marked Sent, Accounts copy
  await realSupplierEmail();
  await withEmail(async () => await mr.emailPoToSupplier(await H.coord(), id));
  assert.equal((await po(id)).status, "sent");
  assert.ok((await hist(id)).some((h) => h.action === "LPO emailed to supplier"));
  // sent: again, as a copy
  for (const go of [() => {}, async () => await mr.poTransition(await H.coord(), id, "confirmed")]) {
    await go();
    const b = await lastMail();
    await withEmail(async () => await mr.emailPoToSupplier(await H.buyer(), id));
    const m = await mailsSince(b);
    assert.deepEqual(m.map((x) => x.intended_to), ["sales@alnoor-trading.ae"]);
    assert.match(m[0].subject, new RegExp(`^(\\[TEST\\] )?Copy — Local Purchase Order ${(await po(id)).number}`));
    assert.match(m[0].html, /Please find again our Local Purchase Order/);
    assert.equal((await hist(id)).at(-1).action, "LPO emailed to supplier again");
    assert.equal((await hist(id)).at(-1).note, "sales@alnoor-trading.ae");
  }
  assert.equal((await po(id)).status, "confirmed", "sending again does not change the status");
  // a sent LPO whose supplier has no address: refused
  await realSupplierEmail("");
  await refuses(async () => await mr.emailPoToSupplier(await H.coord(), id), /Al Noor Building Materials LLC has no email address\. Add it on the supplier page first\./);
  // a ready LPO with no supplier address: not an error, just the notice
  const id2 = await raise([{ request_line_id: (await toBuy()).id, qty: 1, unit_price: 1 }]);
  assert.match((await mr.emailPoToSupplier(await H.coord(), id2)).notice!, /has no email address: add it on the supplier page/);
  // draft, waiting for approval, rejected, cancelled, fully delivered: refused
  await realSupplierEmail();
  const states: [string, () => Promise<number>][] = [
    ["draft", async () => await raise([GLOVES], {}, await H.coord(), true)],
    ["pending_approval", async () => await raise([GLOVES])],
    ["rejected", async () => { const x = await raise([GLOVES]); await mr.decidePo(await H.buyer(), x, false, "no"); return x; }],
    ["cancelled", async () => { const x = await raise([GLOVES]); await mr.poTransition(await H.coord(), x, "cancelled"); return x; }],
    ["fully_delivered", async () => { const x = await sentPo([GLOVES]); await mr.receive(await H.store(), x, { location: "Store" }, [{ po_line_id: (await q.getPoLines(x))[0].id, qty: 2 }]); return x; }],
  ];
  for (const [st, mk] of states) {
    const x = await mk();
    assert.equal((await po(x)).status, st);
    await refuses(async () => await mr.emailPoToSupplier(await H.coord(), x), /Only an approved or sent LPO can be emailed to the supplier/);
  }
});

test("emailPoToSupplier again: the history does not say the LPO was emailed when it could not go out", async () => {
  const id = await sentPo();
  const r = await mr.emailPoToSupplier(await H.coord(), id);
  assert.match(r.notice!, /No LPO email sent/);
  assert.ok(!(await hist(id)).some((h) => h.action === "LPO emailed to supplier again"), "nothing was emailed");
});

// ---------------------------------------------------------------- proforma invoice
test("uploadProforma: LPO raisers and Accounts only; once the LPO went out; a file is required; amount empty or above 0", async () => {
  const id = await sentPo();
  const pi = { file: "pi-1.pdf" };
  for (const c of [await H.eng(), await H.store()]) await refuses(async () => await mr.uploadProforma(c, id, pi), /Only whoever raises LPOs, or Accounts, can upload a proforma invoice/);
  await refuses(async () => await mr.uploadProforma(await H.acc(), 99999, pi), /PO not found/);
  await refuses(async () => await mr.uploadProforma(await H.acc(), id, { file: "" }), /Choose the proforma invoice file \(PDF or photo\)/);
  for (const amount of [0, -5, "abc"]) await refuses(async () => await mr.uploadProforma(await H.acc(), id, { ...pi, amount }), /Proforma amount must be above 0 \(or leave it empty\)/);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_po_docs")), 0, "refused uploads save nothing");
  assert.equal((await po(id)).proforma_at, null);
  for (const c of [await H.coord(), await H.buyer(), await H.test(), await H.acc()]) await mr.uploadProforma(c, id, { ...pi, amount: " " });
  assert.ok((await all<any>("SELECT amount FROM mr_po_docs")).every((d) => d.amount === null), "blank amount saved as empty");
  // not yet out to the supplier: refused (ready, draft, waiting, rejected, cancelled)
  const ready = await approved([{ request_line_id: (await toBuy()).id, qty: 1, unit_price: 1 }]);
  const draft = await raise([GLOVES], {}, await H.coord(), true);
  const waiting = await raise([GLOVES]);
  const rejected = await raise([GLOVES]);
  await mr.decidePo(await H.buyer(), rejected, false, "no");
  const cancelled = await sentPo([GLOVES]);
  await mr.poTransition(await H.coord(), cancelled, "cancelled");
  for (const x of [ready, draft, waiting, rejected, cancelled]) await refuses(async () => await mr.uploadProforma(await H.acc(), x, pi), /A proforma invoice can be uploaded once the LPO has been sent to the supplier/);
  // confirmed, partly / fully delivered and closed: allowed
  const c = await sentPo([{ ...GLOVES, qty: 4 }]);
  await mr.poTransition(await H.coord(), c, "confirmed");
  await mr.uploadProforma(await H.acc(), c, pi);
  const pl = (await q.getPoLines(c))[0].id;
  await mr.receive(await H.store(), c, { location: "Store" }, [{ po_line_id: pl, qty: 1 }]);
  assert.equal((await po(c)).status, "partially_delivered");
  await mr.uploadProforma(await H.acc(), c, pi);
  await mr.receive(await H.store(), c, { location: "Store" }, [{ po_line_id: pl, qty: 3 }]);
  assert.equal((await po(c)).status, "fully_delivered");
  await mr.uploadProforma(await H.acc(), c, pi);
  await mr.poTransition(await H.coord(), c, "closed");
  await mr.uploadProforma(await H.acc(), c, pi);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_po_docs WHERE po_id=?", c)), 4);
});

test("uploadProforma: saved on the PO, logged, emailed to the Accounts team (role + Settings) with the file attached; a second one is “revised”", async () => {
  await mr.saveSettings(await H.test(), { accounts_emails: "ap@ainalreempro.com" });
  const id = await sentPo(); // 20 pail @ 28 + 5% VAT = AED 588.00
  const number = (await po(id)).number;
  const before = await lastMail();
  const r = await mr.uploadProforma(await H.coord(), id, { file: "po-7-ab12.pdf", original_name: "PI-7.pdf", doc_ref: " PI-7 ", amount: "588", notes: " Pay before Thursday " });
  assert.match(r.notice!, new RegExp(`^Proforma invoice saved on ${number}\\. `));
  const d = await one<any>("SELECT * FROM mr_po_docs WHERE po_id=?", id);
  assert.deepEqual(
    { company_id: d.company_id, kind: d.kind, file: d.file, original_name: d.original_name, doc_ref: d.doc_ref, amount: d.amount, notes: d.notes, uploaded_by: d.uploaded_by },
    { company_id: H.madar, kind: "proforma", file: "po-7-ab12.pdf", original_name: "PI-7.pdf", doc_ref: "PI-7", amount: 588, notes: "Pay before Thursday", uploaded_by: (await H.coord()).who.id },
  );
  assert.ok(d.uploaded_at);
  assert.ok((await po(id)).proforma_at);
  assert.equal((await po(id)).status, "sent", "the status does not change");
  const h = (await hist(id)).at(-1);
  assert.equal(h.action, "Proforma invoice uploaded");
  assert.equal(h.note, "No. PI-7 · AED 588.00 · PI-7.pdf");
  assert.equal((await q.poDocs(id))[0].uploaded_by_name, "Coordinator (demo)");
  const m = await mailsSince(before);
  assert.deepEqual(m.map((x) => x.intended_to).sort(), ["accounts@demo.local", "ap@ainalreempro.com"]);
  for (const x of m) {
    assert.equal(x.subject, `Proforma invoice to pay: ${number} · Al Noor Building Materials LLC · AED 588.00`);
    assert.deepEqual(JSON.parse(x.attachments), [{ filename: "PI-7.pdf", html: "", upload: "po-7-ab12.pdf" }], "the uploaded file itself is attached");
    assert.match(x.html, /Note: Pay before Thursday/);
    assert.doesNotMatch(x.html, /<b>Check:<\/b>/, "amount matches the LPO total");
  }
  // a second (revised) one: kept alongside, amount that differs from the LPO is flagged, no name → named after the LPO
  const b2 = await lastMail();
  await mr.uploadProforma(await H.acc(), id, { file: "po-7-cd34.jpg", amount: 600 });
  assert.equal((await hist(id)).at(-1).action, "Revised proforma invoice uploaded");
  assert.equal((await hist(id)).at(-1).note, "AED 600.00");
  assert.deepEqual((await q.poDocs(id)).map((x: any) => x.file), ["po-7-cd34.jpg", "po-7-ab12.pdf"], "newest first; the first one is kept");
  const m2 = await mailsSince(b2);
  assert.equal(m2.length, 2);
  assert.deepEqual(JSON.parse(m2[0].attachments), [{ filename: `${number}-proforma.jpg`, html: "", upload: "po-7-cd34.jpg" }]);
  assert.match(m2[0].html, /<b>Check:<\/b> the proforma amount \(AED 600\.00\) is not the LPO total \(AED 588\.00\)/);
  // no amount, no reference: subject without an amount, no note in the history
  const b3 = await lastMail();
  await mr.uploadProforma(await H.acc(), id, { file: "po-7-ef56.pdf" });
  assert.equal((await hist(id)).at(-1).note, null);
  assert.equal((await mailsSince(b3))[0].subject, `Proforma invoice to pay: ${number} · Al Noor Building Materials LLC`);
});

test("logPayment paid email: the LPO raiser, the coordinators and only the store keepers of the PO's site", async () => {
  await run("DELETE FROM mr_roles WHERE company_id=? AND role='store_keeper'", H.madar);
  await run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, await H.uid("store@demo.local"), "store_keeper", await H.site("AYL"), "2026-01-01");
  const id = await raise([GLOVES], {}, await H.buyer());
  await mr.decidePo(await H.buyer(), id, true, "");
  await mr.poTransition(await H.buyer(), id, "sent");
  const before = await lastMail();
  await mr.logPayment(await H.acc(), id, "TT-5");
  assert.deepEqual((await mailsSince(before)).map((m) => m.intended_to).sort(), ["coordinator@demo.local", "purchase@demo.local"], "store keeper of another site left out");
  // the JVC store keeper is told
  await run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, await H.uid("engineer@demo.local"), "store_keeper", await H.site("JVC"), "2026-01-01");
  const id2 = await sentPo([GLOVES]);
  const b2 = await lastMail();
  await mr.logPayment(await H.acc(), id2, "TT-6");
  assert.deepEqual((await mailsSince(b2)).map((m) => m.intended_to).sort(), ["coordinator@demo.local", "engineer@demo.local"]);
});

// ---------------------------------------------------------------- LPO CC
test("LPO CC: checked (addresses, not the supplier, at most 10); stored; each gets a copy with the PDF when the LPO goes out", async () => {
  await realSupplierEmail();
  const l = await toBuy();
  const line = [{ request_line_id: l.id, qty: 20, unit_price: 28 }];
  await refuses(async () => await mr.createPo(await H.coord(), await poHeader({ cc_emails: "pm@ainalreempro.com, nope" }), line), /CC: not an email address: nope/);
  await refuses(async () => await mr.createPo(await H.coord(), await poHeader({ cc_emails: "pm@ainalreempro.com; SALES@alnoor-trading.ae" }), line), /CC: sales@alnoor-trading\.ae is the supplier's email/);
  const eleven = Array.from({ length: 11 }, (_, i) => `p${i}@ainalreempro.com`).join(",");
  await refuses(async () => await mr.createPo(await H.coord(), await poHeader({ cc_emails: eleven }), line), /CC: at most 10 addresses/);
  assert.equal((await reqLine(l.id)).status, "to_buy", "a refused LPO changes nothing");

  const before = await lastMail();
  const id = await withEmail(async () => await raise(line, { cc_emails: " pm@ainalreempro.com;\nsite@ainalreempro.com , pm@ainalreempro.com, accounts@demo.local" }));
  const p = await po(id);
  assert.equal(p.cc_emails, "pm@ainalreempro.com, site@ainalreempro.com, accounts@demo.local", "cleaned and deduplicated");
  assert.equal(p.status, "sent");
  const m = await mailsSince(before);
  const cc = m.filter((x) => /^(\[TEST\] )?Copy — LPO sent to supplier: /.test(x.subject));
  assert.deepEqual(cc.map((x) => x.intended_to), ["pm@ainalreempro.com", "site@ainalreempro.com"], "separate copies; Accounts already have theirs");
  assert.ok(cc.every((x) => JSON.parse(x.attachments)[0].filename === `${p.number}.pdf`), "the LPO PDF is attached");
  const sup = m.filter((x) => x.intended_to === "sales@alnoor-trading.ae");
  assert.equal(sup.length, 1, "the supplier gets the LPO once");
  assert.ok(!/ainalreempro/.test(sup[0].html), "the supplier never sees the CC addresses");
});

test("LPO CC: kept on edit (and logged); copies go when it is marked sent by hand; empty CC sends nothing extra", async () => {
  const id = await raise([GLOVES], { cc_emails: "pm@ainalreempro.com" });
  assert.equal((await po(id)).status, "pending_approval");
  await mr.updatePo(await H.coord(), id, await poHeader({ cc_emails: "pm@ainalreempro.com, qs@ainalreempro.com" }), [GLOVES]);
  assert.ok((await hist(id)).some((h) => h.field === "cc_emails" && h.new_value === "pm@ainalreempro.com, qs@ainalreempro.com"));
  await mr.decidePo(await H.buyer(), id, true, "");
  const before = await lastMail();
  const r = await mr.poTransition(await H.coord(), id, "sent");
  assert.match(r.notice!, /CC copy email to pm@ainalreempro\.com, qs@ainalreempro\.com/);
  assert.deepEqual((await mailsSince(before)).filter((x) => x.subject.startsWith("Copy — ")).map((x) => x.intended_to), ["pm@ainalreempro.com", "qs@ainalreempro.com"]);
  const id2 = await approved([GLOVES]);
  const b2 = await lastMail();
  await mr.poTransition(await H.coord(), id2, "sent");
  assert.ok(!(await mailsSince(b2)).some((x) => x.subject.startsWith("Copy — ")));
});

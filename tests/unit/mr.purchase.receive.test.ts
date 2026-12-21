// Receiving goods on a PO (GRN): full and partial deliveries, over-receipt refusal, rejected goods, shelf life,
// direct purchases into the store, closing a delivered PO, and issuing delivered goods on a GIN.
import { freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { all, one, run, val } from "../../lib/db";
import { year, daysFromToday, today } from "../../lib/time";

function refuses(fn: () => unknown, re: RegExp) {
  assert.throws(fn, (e: unknown) => {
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

const alnoor = () => Number(val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", H.madar));
const hdr = (o: Record<string, unknown> = {}) => ({ site_id: H.site("JVC"), supplier_id: alnoor(), payment_terms: "Cash", ...o });
const po = (id: number) => q.getPo(id, H.madar);
const pls = (id: number) => q.getPoLines(id);
const reqLine = (id: number) => q.getLine(id, H.madar);

function toBuy(o: { description?: string; unit?: string; qty?: number; has_expiry?: string; type?: string } = {}) {
  const rid = mr.saveDraft(H.eng(), null, H.header(o.type ? { type: o.type } : {}), [{ description: o.description ?? "Bitumen primer", unit: o.unit ?? "pail", qty: o.qty ?? 20, est_price: 30, has_expiry: o.has_expiry }]).id!;
  mr.submitRequest(H.eng(), rid);
  const lid = q.getLines(rid)[0].id;
  // New flow: the store checks stock first; what is not in stock gets the one approval, to buy.
  mr.stockCheck(H.store(), lid, { result: "buy" });
  mr.approve(H.test(), rid, [{ line_id: lid, action: "approve" }]);
  const l = reqLine(lid);
  assert.equal(l.status, "to_buy");
  return l;
}
/** An approved PO (ready to receive). Request-only POs are approved when raised; one with a direct line needs the purchase approval. */
function approvedPo(lines: any[], o: Record<string, unknown> = {}) {
  const id = mr.createPo(H.coord(), hdr(o), lines).id!;
  if (po(id).status === "pending_approval") mr.decidePo(H.buyer(), id, true, "");
  assert.equal(po(id).status, "approved");
  return id;
}
const recv = (poId: number, lines: any[], head: Record<string, unknown> = {}, ctx = H.store()) => mr.receive(ctx, poId, { location: "Store room A", ...head }, lines);

test("receive: who may receive, and on which PO states", () => {
  const id = mr.createPo(H.coord(), hdr(), [{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }]).id!;
  const pl = pls(id)[0].id;
  refuses(() => recv(id, [{ po_line_id: pl, qty: 1 }]), /Goods can be received only on a PO that is approved, sent, confirmed or partly delivered/); // pending
  mr.decidePo(H.buyer(), id, true, "");
  for (const c of [H.eng(), H.acc(), H.buyer()]) refuses(() => recv(id, [{ po_line_id: pl, qty: 1 }], {}, c), /Only the store keeper of the PO's site, or a manager, can receive/);
  refuses(() => recv(99999, [{ po_line_id: pl, qty: 1 }]), /PO not found/);
  // a store keeper of another store only
  run("DELETE FROM mr_roles WHERE company_id=? AND role='store_keeper'", H.madar);
  run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, H.uid("store@demo.local"), "store_keeper", H.site("AYL"), "2026-01-01");
  refuses(() => recv(id, [{ po_line_id: pl, qty: 1 }]), /Only the store keeper of the PO's site/);
  run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, H.uid("store@demo.local"), "store_keeper", H.site("JVC"), "2026-01-01");
  recv(id, [{ po_line_id: pl, qty: 1 }]); // approved: yes
  mr.receive(H.coord(), id, { location: "Gate" }, [{ po_line_id: pl, qty: 1 }]); // a manager: yes
  mr.receive(H.test(), id, { location: "Gate" }, [{ po_line_id: pl, qty: 1 }]); // admin: yes
  assert.equal(pls(id)[0].received_qty, 3);
  // draft, rejected, cancelled, fully delivered, closed: refused
  const d = mr.createPo(H.coord(), hdr(), [{ description: "Gloves", unit: "pair", qty: 1, unit_price: 5 }], true).id!;
  refuses(() => recv(d, [{ po_line_id: pls(d)[0].id, qty: 1 }]), /only on a PO that is approved/);
  const r = mr.createPo(H.coord(), hdr(), [{ description: "Gloves", unit: "pair", qty: 1, unit_price: 5 }]).id!;
  mr.decidePo(H.buyer(), r, false, "no");
  refuses(() => recv(r, [{ po_line_id: pls(r)[0].id, qty: 1 }]), /only on a PO that is approved/);
  mr.poTransition(H.coord(), r, "cancelled");
  refuses(() => recv(r, [{ po_line_id: pls(r)[0].id, qty: 1 }]), /only on a PO that is approved/);
});

test("receive: works on sent and confirmed POs; PO of another company is not found", () => {
  const id = approvedPo([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  mr.poTransition(H.coord(), id, "sent");
  recv(id, [{ po_line_id: pls(id)[0].id, qty: 1 }]);
  const c = approvedPo([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  mr.poTransition(H.coord(), c, "sent");
  mr.poTransition(H.coord(), c, "confirmed");
  recv(c, [{ po_line_id: pls(c)[0].id, qty: 1 }]);
  const mank = H.company("AL MANKHOOL");
  refuses(() => mr.receive(H.ctx("store@demo.local", mank), c, { location: "X" }, [{ po_line_id: pls(c)[0].id, qty: 1 }]), /PO not found/);
});

test("receive before payment is allowed (warn, not block): a request-only LPO, ready or sent, unpaid", () => {
  const l = toBuy({ qty: 6 });
  const id = mr.createPo(H.coord(), hdr(), [{ request_line_id: l.id, qty: 6, unit_price: 10 }]).id!;
  assert.equal(po(id).status, "approved", "lines approved to buy: no second approval");
  assert.equal(po(id).paid_at, null);
  recv(id, [{ po_line_id: pls(id)[0].id, qty: 2 }]);
  assert.equal(po(id).status, "partially_delivered");
  // sent and not paid: also allowed; payment can come later
  const l2 = toBuy({ qty: 3 });
  const id2 = mr.createPo(H.coord(), hdr(), [{ request_line_id: l2.id, qty: 3, unit_price: 10 }]).id!;
  mr.poTransition(H.coord(), id2, "sent");
  recv(id2, [{ po_line_id: pls(id2)[0].id, qty: 3 }]);
  assert.equal(po(id2).status, "fully_delivered");
  assert.equal(po(id2).payment_ref, null);
  mr.logPayment(H.acc(), id2, "TT-1");
  assert.equal(po(id2).payment_ref, "TT-1");
});

test("receive: location and at least one quantity are required; the line must be on this PO", () => {
  const id = approvedPo([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  const other = approvedPo([{ description: "Helmets", unit: "pcs", qty: 10, unit_price: 5 }]);
  const pl = pls(id)[0].id;
  refuses(() => recv(id, [{ po_line_id: pl, qty: 1 }], { location: "  " }), /Say the exact unit, area or location where the goods were placed/);
  refuses(() => recv(id, []), /Enter a quantity received \(or rejected\) for at least one line/);
  refuses(() => recv(id, [{ po_line_id: pl, qty: "" }, { po_line_id: pl, qty: 0 }]), /at least one line/);
  refuses(() => recv(id, [{ po_line_id: pls(other)[0].id, qty: 1 }]), /A line is not on this PO/);
  refuses(() => recv(id, [{ po_line_id: pl, qty: "abc" }]), /Gloves: quantities cannot be negative/);
  refuses(() => recv(id, [{ po_line_id: pl, qty: -1, rejected: 1, reject_reason: "x" }]), /quantities cannot be negative/);
  refuses(() => recv(id, [{ po_line_id: pl, qty: 1, rejected: -1 }]), /quantities cannot be negative/);
  // nothing was written by the refused attempts
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_grns")), 0);
  assert.equal(pls(id)[0].received_qty, 0);
  assert.equal(po(id).status, "approved");
});

test("receive: over-receipt refused, also across several deliveries; exact remainder accepted", () => {
  const id = approvedPo([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  const pl = pls(id)[0].id;
  refuses(() => recv(id, [{ po_line_id: pl, qty: 10.001 }]), /^Gloves: only 10 pair is still to come\.$/);
  recv(id, [{ po_line_id: pl, qty: 6.5 }]);
  refuses(() => recv(id, [{ po_line_id: pl, qty: 3.6 }]), /only 3\.5 pair is still to come/);
  recv(id, [{ po_line_id: pl, qty: 3.5 }]);
  assert.equal(po(id).status, "fully_delivered");
  refuses(() => recv(id, [{ po_line_id: pl, qty: 1 }]), /only on a PO that is approved, sent, confirmed or partly delivered/);
});

test("receive: decimal partial deliveries sum correctly (0.1 + 0.2 = 0.3 counts as full)", () => {
  const id = approvedPo([{ description: "Steel wire", unit: "ton", qty: 0.3, unit_price: 2000 }]);
  const pl = pls(id)[0].id;
  recv(id, [{ po_line_id: pl, qty: 0.1 }]);
  assert.equal(po(id).status, "partially_delivered");
  recv(id, [{ po_line_id: pl, qty: 0.2 }]);
  assert.equal(po(id).status, "fully_delivered");
  assert.ok(Math.abs(pls(id)[0].received_qty - 0.3) < 1e-9);
});

test("receive request lines: GRN number, ledger in, request line partly then fully delivered, item created on receipt", () => {
  const l = toBuy({ description: "Bitumen primer", qty: 20 });
  assert.equal(l.item_id, null);
  const id = approvedPo([{ request_line_id: l.id, qty: 20, unit_price: 28 }]);
  const pl = pls(id)[0].id;
  const mail0 = Number(val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  const r1 = recv(id, [{ po_line_id: pl, qty: 8 }], { dn_ref: "DN-1" });
  // A part delivery says what is still to come (on screen, in the PO history and by email), so the next truck is expected.
  assert.match(r1.notice!, new RegExp(`^GRN-${year()}-0001 saved\\. PART delivery: still to come 12 pail Bitumen primer\\. `));
  assert.equal(po(id).status, "partially_delivered");
  assert.ok(all<any>("SELECT * FROM mr_history WHERE entity='po' AND entity_id=?", id).some((h) => h.action === "Part delivery: more to come" && /^Still to come: 12 pail Bitumen primer\./.test(h.note)));
  const partMail = all<any>("SELECT * FROM mr_mail_log WHERE id>?", mail0);
  assert.deepEqual(partMail.map((m) => m.intended_to).sort(), ["coordinator@demo.local", "engineer@demo.local", "store@demo.local"], "PO raiser/coordinators, the site's store keepers and the requester");
  assert.ok(partMail.every((m) => /^Part delivery — more to come: LPO-/.test(m.subject)));
  let rl = reqLine(l.id);
  assert.equal(rl.status, "partially_delivered");
  assert.equal(rl.received_qty, 8);
  assert.ok(rl.item_id, "stock item made from the line");
  assert.equal(one<any>("SELECT name FROM mr_items WHERE id=?", rl.item_id).name, "Bitumen primer");
  assert.equal(q.balance(rl.item_id, H.site("JVC")), 8);
  const g = one<any>("SELECT * FROM mr_grns WHERE id=?", r1.id!);
  assert.equal(g.number, `GRN-${year()}-0001`);
  assert.equal(g.dn_ref, "DN-1");
  assert.equal(g.location, "Store room A");
  assert.equal(g.received_by, H.store().who.id);
  assert.equal(g.gps_check, "none");
  const r2 = recv(id, [{ po_line_id: pl, qty: 12 }]);
  assert.match(r2.notice!, /GRN-\d{4}-0002 saved\. PO is now Fully Delivered\./);
  rl = reqLine(l.id);
  assert.equal(rl.status, "delivered");
  assert.equal(rl.received_qty, 20);
  assert.equal(q.balance(rl.item_id, H.site("JVC")), 20);
  const ledger = all<any>("SELECT * FROM mr_stock_ledger WHERE item_id=? ORDER BY id", rl.item_id);
  assert.deepEqual(ledger.map((x) => [x.movement, x.qty, x.ref_type, x.request_line_id]), [["in", 8, "grn", l.id], ["in", 12, "grn", l.id]]);
  const actions = q.history("request", l.request_id).map((h: any) => h.action);
  assert.ok(actions.includes("Line 1 partly delivered") && actions.includes("Line 1 delivered"));
});

test("receive: a PO with two lines is Fully Delivered only when both are in", () => {
  const id = approvedPo([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }, { description: "Helmets", unit: "pcs", qty: 3, unit_price: 5 }]);
  const [a, b] = pls(id);
  recv(id, [{ po_line_id: a.id, qty: 2 }]);
  assert.equal(po(id).status, "partially_delivered");
  recv(id, [{ po_line_id: b.id, qty: 3 }, { po_line_id: a.id, qty: "" }]);
  assert.equal(po(id).status, "fully_delivered");
});

test("receive: rejected goods need a reason, are logged, and do not count as received", () => {
  const id = approvedPo([{ description: "Cement bags", unit: "bag", qty: 10, unit_price: 18 }]);
  const pl = pls(id)[0].id;
  refuses(() => recv(id, [{ po_line_id: pl, qty: 8, rejected: 2 }]), /Cement bags: a rejected quantity needs a reason \(e\.g\. wet bags\)/);
  const r = recv(id, [{ po_line_id: pl, qty: 8, rejected: 2, reject_reason: "Wet bags" }]);
  const gl = one<any>("SELECT * FROM mr_grn_lines WHERE grn_id=?", r.id!);
  assert.equal(gl.qty_received, 8);
  assert.equal(gl.qty_rejected, 2);
  assert.equal(gl.reject_reason, "Wet bags");
  assert.equal(pls(id)[0].received_qty, 8);
  assert.equal(po(id).status, "partially_delivered", "2 still to come (replacement for the wet bags)");
  assert.match(String(val("SELECT note FROM mr_history WHERE entity='po' AND entity_id=? AND action LIKE 'Goods received%'", id)), /Cement bags: 8 received, 2 rejected \(Wet bags\) · placed at Store room A/);
  recv(id, [{ po_line_id: pl, qty: 2 }]);
  assert.equal(po(id).status, "fully_delivered");
});

test("receive: shelf-life lines need a batch or expiry date; expired refused; expiring today accepted", () => {
  const id = approvedPo([{ description: "Tile adhesive", unit: "bag", qty: 10, unit_price: 12, has_expiry: "1" }]);
  const pl = pls(id)[0].id;
  refuses(() => recv(id, [{ po_line_id: pl, qty: 2 }]), /Tile adhesive: shelf-life item — enter a batch\/manufacture date or an expiry date/);
  refuses(() => recv(id, [{ po_line_id: pl, qty: 2, expiry_date: daysFromToday(-1) }]), /expired goods \(expiry .*\) are refused/);
  recv(id, [{ po_line_id: pl, qty: 2, batch_date: daysFromToday(-30) }]);
  recv(id, [{ po_line_id: pl, qty: 2, expiry_date: today() }]);
  // rejecting only (none accepted) needs no dates
  recv(id, [{ po_line_id: pl, qty: 0, rejected: 1, reject_reason: "Torn bags" }]);
  const rows = all<any>("SELECT batch_date, expiry_date FROM mr_grn_lines ORDER BY id");
  assert.deepEqual(rows, [{ batch_date: daysFromToday(-30), expiry_date: null }, { batch_date: null, expiry_date: today() }, { batch_date: null, expiry_date: null }]);
  // a request line with shelf life asked on the MRF is checked the same way
  const l = toBuy({ description: "Waterproofing liquid", unit: "drum", qty: 4, has_expiry: "1" });
  const p2 = approvedPo([{ request_line_id: l.id, qty: 4, unit_price: 300 }]);
  refuses(() => recv(p2, [{ po_line_id: pls(p2)[0].id, qty: 4 }]), /shelf-life item/);
});

test("receive direct purchase: into the site's store; existing item matched; new item made once", () => {
  const cem = H.item("Cement OPC 50kg");
  const JVC = H.site("JVC");
  const before = q.balance(cem, JVC);
  const id = approvedPo([{ item_id: cem, qty: 4, unit_price: 20 }, { description: "cement opc 50kg", unit: "bag", qty: 1, unit_price: 20 }, { description: "Safety gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  const [a, b, c] = pls(id);
  recv(id, [{ po_line_id: a.id, qty: 4 }, { po_line_id: b.id, qty: 1 }, { po_line_id: c.id, qty: 6 }]);
  assert.equal(q.balance(cem, JVC), before + 5, "typed description matched the stock item, case-insensitive");
  const gloves = H.item("Safety gloves");
  assert.ok(gloves);
  assert.equal(q.balance(gloves, JVC), 6);
  assert.equal(pls(id)[2].item_id, gloves, "the PO line remembers the item it made");
  recv(id, [{ po_line_id: c.id, qty: 4 }]);
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_items WHERE company_id=? AND name='Safety gloves'", H.madar)), 1, "no second item");
  assert.equal(q.balance(gloves, JVC), 10);
  assert.equal(po(id).status, "fully_delivered");
  const reasons = all<any>("SELECT reason FROM mr_stock_ledger WHERE item_id=? ORDER BY id", gloves).map((x) => x.reason);
  assert.ok(reasons.every((x) => /^GRN-\d{4}-\d{4} on LPO-\d{4}-\d{4} \(direct purchase\)$/.test(x)));
});

test("receive: one refused line rolls back the whole delivery", () => {
  const id = approvedPo([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }, { description: "Helmets", unit: "pcs", qty: 3, unit_price: 5 }]);
  const [a, b] = pls(id);
  refuses(() => recv(id, [{ po_line_id: a.id, qty: 2 }, { po_line_id: b.id, qty: 4 }]), /Helmets: only 3 pcs is still to come/);
  assert.equal(pls(id)[0].received_qty, 0);
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_grns")), 0);
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_stock_ledger WHERE ref_type='grn'")), 0);
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_sequences WHERE key LIKE 'GRN-%'")), 0, "the GRN number is not used up");
});

test("receive: the same PO line twice in one delivery cannot exceed what was ordered",
  () => {
    const id = approvedPo([{ description: "Gloves", unit: "pair", qty: 3, unit_price: 5 }]);
    const pl = pls(id)[0].id;
    let threw = false;
    try { recv(id, [{ po_line_id: pl, qty: 3 }, { po_line_id: pl, qty: 3 }]); } catch (e) { threw = e instanceof q.MrError; }
    const gloves = Number(val("SELECT id FROM mr_items WHERE company_id=? AND name='Gloves'", H.madar));
    assert.ok(threw || q.balance(gloves, H.site("JVC")) <= 3, `store holds ${q.balance(gloves, H.site("JVC"))} pair against an order of 3`);
  });

test("receive GPS: no reading is allowed and marked; far from the pinned site needs a reason", () => {
  run("UPDATE mr_sites SET lat=25.0605, lng=55.2003, radius_m=250 WHERE id=?", H.site("JVC"));
  const id = approvedPo([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  const pl = pls(id)[0].id;
  refuses(() => recv(id, [{ po_line_id: pl, qty: 1 }], { gps: { lat: "25.2", lng: "55.3", accuracy: "10" } }), /km from JVC School Project \(allowed 250 m\)/);
  const r = recv(id, [{ po_line_id: pl, qty: 1 }], { gps: { lat: "25.2", lng: "55.3", accuracy: "10", reason: "Main yard" } });
  const g = one<any>("SELECT * FROM mr_grns WHERE id=?", r.id!);
  assert.equal(g.gps_check, "away");
  assert.equal(g.gps_reason, "Main yard");
  assert.ok(all<any>("SELECT action FROM mr_history WHERE entity='po' AND entity_id=?", id).some((h) => h.action === "Received away from the site"));
  const r2 = recv(id, [{ po_line_id: pl, qty: 1 }], { gps: { lat: "25.0606", lng: "55.2004", accuracy: "10" } });
  assert.equal(one<any>("SELECT gps_check FROM mr_grns WHERE id=?", r2.id!).gps_check, "on_site");
});

test("cancel is refused once goods arrived; close a partly delivered PO: received lines Delivered, the rest Cancelled", () => {
  const a = toBuy({ description: "Bitumen primer", qty: 10 });
  const b = toBuy({ description: "Waterproofing membrane", unit: "roll", qty: 4 });
  const id = approvedPo([{ request_line_id: a.id, qty: 10, unit_price: 28 }, { request_line_id: b.id, qty: 4, unit_price: 100 }, { description: "Gloves", unit: "pair", qty: 5, unit_price: 2 }]);
  const [pa, , pc] = pls(id);
  recv(id, [{ po_line_id: pa.id, qty: 6 }, { po_line_id: pc.id, qty: 1 }]);
  refuses(() => mr.poTransition(H.coord(), id, "cancelled"), /Cancel is refused once any goods arrived/);
  refuses(() => mr.poTransition(H.eng(), id, "closed"), /You cannot change POs/);
  const r = mr.poTransition(H.coord(), id, "closed");
  assert.match(r.notice!, /PO closed\./);
  assert.equal(po(id).status, "closed");
  assert.ok(po(id).closed_at);
  assert.equal(reqLine(a.id).status, "delivered");
  assert.equal(reqLine(a.id).received_qty, 6);
  assert.equal(reqLine(b.id).status, "cancelled", "nothing came: cancelled on the request");
  refuses(() => recv(id, [{ po_line_id: pa.id, qty: 1 }]), /only on a PO that is approved/);
  refuses(() => mr.poTransition(H.coord(), id, "closed"), /Only a partly or fully delivered PO can be closed/);
  refuses(() => mr.poTransition(H.coord(), id, "cancelled"), /once any goods arrived/);
  // payment can still be logged on a closed PO
  mr.logPayment(H.acc(), id, "TT-9");
  assert.equal(po(id).payment_ref, "TT-9");
});

test("close a fully delivered PO: request lines stay Delivered", () => {
  const a = toBuy({ qty: 5 });
  const id = approvedPo([{ request_line_id: a.id, qty: 5, unit_price: 2 }]);
  recv(id, [{ po_line_id: pls(id)[0].id, qty: 5 }]);
  mr.poTransition(H.coord(), id, "closed");
  assert.equal(reqLine(a.id).status, "delivered");
});

test("PO for less than approved: delivered line is issued for what came", () => {
  const a = toBuy({ description: "Bitumen primer", qty: 10 });
  const id = approvedPo([{ request_line_id: a.id, qty: 6, unit_price: 28 }]);
  recv(id, [{ po_line_id: pls(id)[0].id, qty: 6 }]);
  assert.equal(reqLine(a.id).status, "delivered");
  const r = mr.issueGin(H.store(), { request_id: a.request_id, location: "Basement B1", lines: [{ line_id: a.id }] });
  assert.match(r.notice!, new RegExp(`^Issued 6 pail to Basement B1\\. GIN-JVC-${year()}-0001 created\\.$`));
  const l = reqLine(a.id);
  assert.equal(l.status, "issued");
  assert.equal(l.issued_qty, 6);
  assert.equal(q.balance(l.item_id, H.site("JVC")), 0);
  const gl = one<any>("SELECT * FROM mr_gin_lines WHERE request_line_id=?", a.id);
  assert.equal(gl.qty_requested, 10);
  assert.equal(gl.qty_issued, 6);
  assert.equal(gl.balance, 4, "approved 10, issued 6");
});

test("issueGin of delivered goods: refused before delivery, while partly delivered, and twice", () => {
  const a = toBuy({ qty: 4 });
  refuses(() => mr.issueGin(H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] }), /Only lines that are In Stock or Delivered can be issued/);
  const id = approvedPo([{ request_line_id: a.id, qty: 4, unit_price: 2 }]);
  refuses(() => mr.issueGin(H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] }), /In Stock or Delivered/);
  recv(id, [{ po_line_id: pls(id)[0].id, qty: 1 }]);
  refuses(() => mr.issueGin(H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] }), /In Stock or Delivered/);
  recv(id, [{ po_line_id: pls(id)[0].id, qty: 3 }]);
  refuses(() => mr.issueGin(H.eng(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] }), /Only the store keeper of this site, or a manager, can issue/);
  refuses(() => mr.issueGin(H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }, { line_id: a.id }] }), /A line can be issued once, on its own request/);
  mr.issueGin(H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] });
  refuses(() => mr.issueGin(H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] }), /In Stock or Delivered/);
});

test("issueGin of delivered goods refused when the store no longer holds them", () => {
  const a = toBuy({ qty: 4 });
  const id = approvedPo([{ request_line_id: a.id, qty: 4, unit_price: 2 }]);
  recv(id, [{ po_line_id: pls(id)[0].id, qty: 4 }]);
  const itemId = reqLine(a.id).item_id;
  run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,?,?,?,?)", H.madar, itemId, H.site("JVC"), "adjust", -3, "damaged", "2026-01-01 00:00:00");
  refuses(() => mr.issueGin(H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] }), /JVC Store holds only 1 pail of Bitumen primer; line 1 needs 4/);
});

test("QUESTION: a delivery of only rejected goods makes the PO “Partially Delivered”, after which it cannot be cancelled (only closed)", () => {
  const l = toBuy({ description: "Cement bags", unit: "bag", qty: 10 });
  const id = approvedPo([{ request_line_id: l.id, qty: 10, unit_price: 18 }]);
  recv(id, [{ po_line_id: pls(id)[0].id, qty: 0, rejected: 10, reject_reason: "Wet bags" }]);
  assert.equal(pls(id)[0].received_qty, 0);
  assert.equal(po(id).status, "partially_delivered");
  assert.equal(reqLine(l.id).status, "po_raised", "the request line did not move");
  refuses(() => mr.poTransition(H.coord(), id, "cancelled"), /This PO can no longer be cancelled/);
  mr.poTransition(H.coord(), id, "closed");
  assert.equal(reqLine(l.id).status, "cancelled");
});

test("QUESTION: the rejected quantity is not limited by what was ordered", () => {
  const id = approvedPo([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  recv(id, [{ po_line_id: pls(id)[0].id, qty: 0, rejected: 500, reject_reason: "Damaged" }]);
  assert.equal(Number(val("SELECT qty_rejected FROM mr_grn_lines")), 500);
});

test("QUESTION: a negative received quantity on its own is silently dropped (not refused)", () => {
  const id = approvedPo([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }, { description: "Helmets", unit: "pcs", qty: 2, unit_price: 5 }]);
  const [a, b] = pls(id);
  recv(id, [{ po_line_id: a.id, qty: -5 }, { po_line_id: b.id, qty: 1 }]);
  assert.equal(pls(id)[0].received_qty, 0);
  assert.equal(pls(id)[1].received_qty, 1);
  refuses(() => recv(id, [{ po_line_id: a.id, qty: -5 }]), /Enter a quantity received/);
});

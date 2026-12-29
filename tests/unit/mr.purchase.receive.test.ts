// Receiving goods on a PO (GRN): full and partial deliveries, over-receipt refusal, rejected goods, shelf life,
// direct purchases into the store, closing a delivered PO, and issuing delivered goods on a GIN.
import { freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { issueQueue, waitingPos } from "../../lib/receiving";
import { all, one, run, val } from "../../lib/db";
import { year, daysFromToday, today } from "../../lib/time";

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

const alnoor = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", H.madar));
const hdr = async (o: Record<string, unknown> = {}) => ({ site_id: await H.site("JVC"), supplier_id: await alnoor(), payment_terms: "Cash", ...o });
const po = async (id: number) => await q.getPo(id, H.madar);
const pls = async (id: number) => await q.getPoLines(id);
const reqLine = async (id: number) => await q.getLine(id, H.madar);

async function toBuy(o: { description?: string; unit?: string; qty?: number; has_expiry?: string; type?: string } = {}) {
  const rid = (await mr.saveDraft(await H.eng(), null, H.header(o.type ? { type: o.type } : {}), [{ description: o.description ?? "Bitumen primer", unit: o.unit ?? "pail", qty: o.qty ?? 20, est_price: 30, has_expiry: o.has_expiry }])).id!;
  await mr.submitRequest(await H.eng(), rid);
  const lid = (await q.getLines(rid))[0].id;
  // New flow: the store checks stock first; what is not in stock gets the one approval, to buy.
  await mr.stockCheck(await H.store(), lid, { result: "buy" });
  await mr.approve(await H.test(), rid, [{ line_id: lid, action: "approve" }]);
  const l = await reqLine(lid);
  assert.equal(l.status, "to_buy");
  return l;
}
/** An approved PO (ready to receive). Request-only POs are approved when raised; one with a direct line needs the purchase approval. */
async function approvedPo(lines: any[], o: Record<string, unknown> = {}) {
  const id = (await mr.createPo(await H.coord(), await hdr(o), lines)).id!;
  if ((await po(id)).status === "pending_approval") await mr.decidePo(await H.buyer(), id, true, "");
  assert.equal((await po(id)).status, "approved");
  return id;
}
const recv = async (poId: number, lines: any[], head: Record<string, unknown> = {}, ctx?: Awaited<ReturnType<typeof H.store>>) => { ctx ??= await H.store(); return await mr.receive(ctx, poId, { location: "Store room A", ...head }, lines); };

test("receive: who may receive, and on which PO states", async () => {
  const id = (await mr.createPo(await H.coord(), await hdr(), [{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }])).id!;
  const pl = (await pls(id))[0].id;
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 1 }]), /Goods can be received only on a PO that is approved, sent, confirmed or partly delivered/); // pending
  await mr.decidePo(await H.buyer(), id, true, "");
  for (const c of [await H.eng(), await H.acc(), await H.buyer()]) await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 1 }], {}, c), /Only the store keeper of the PO's site, or a manager, can receive/);
  await refuses(async () => await recv(99999, [{ po_line_id: pl, qty: 1 }]), /PO not found/);
  // a store keeper of another store only
  await run("DELETE FROM mr_roles WHERE company_id=? AND role='store_keeper'", H.madar);
  await run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, await H.uid("store@demo.local"), "store_keeper", await H.site("AYL"), "2026-01-01");
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 1 }]), /Only the store keeper of the PO's site/);
  await run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, await H.uid("store@demo.local"), "store_keeper", await H.site("JVC"), "2026-01-01");
  await recv(id, [{ po_line_id: pl, qty: 1 }]); // approved: yes
  await mr.receive(await H.coord(), id, { location: "Gate" }, [{ po_line_id: pl, qty: 1 }]); // a manager: yes
  await mr.receive(await H.test(), id, { location: "Gate" }, [{ po_line_id: pl, qty: 1 }]); // admin: yes
  assert.equal((await pls(id))[0].received_qty, 3);
  // draft, rejected, cancelled, fully delivered, closed: refused
  const d = (await mr.createPo(await H.coord(), await hdr(), [{ description: "Gloves", unit: "pair", qty: 1, unit_price: 5 }], true)).id!;
  await refuses(async () => await recv(d, [{ po_line_id: (await pls(d))[0].id, qty: 1 }]), /only on a PO that is approved/);
  const r = (await mr.createPo(await H.coord(), await hdr(), [{ description: "Gloves", unit: "pair", qty: 1, unit_price: 5 }])).id!;
  await mr.decidePo(await H.buyer(), r, false, "no");
  await refuses(async () => await recv(r, [{ po_line_id: (await pls(r))[0].id, qty: 1 }]), /only on a PO that is approved/);
  await mr.poTransition(await H.coord(), r, "cancelled");
  await refuses(async () => await recv(r, [{ po_line_id: (await pls(r))[0].id, qty: 1 }]), /only on a PO that is approved/);
});

test("receive: works on sent and confirmed POs; PO of another company is not found", async () => {
  const id = await approvedPo([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  await mr.poTransition(await H.coord(), id, "sent");
  await recv(id, [{ po_line_id: (await pls(id))[0].id, qty: 1 }]);
  const c = await approvedPo([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  await mr.poTransition(await H.coord(), c, "sent");
  await mr.poTransition(await H.coord(), c, "confirmed");
  await recv(c, [{ po_line_id: (await pls(c))[0].id, qty: 1 }]);
  const mank = await H.company("AL MANKHOOL");
  await refuses(async () => await mr.receive(await H.ctx("store@demo.local", mank), c, { location: "X" }, [{ po_line_id: (await pls(c))[0].id, qty: 1 }]), /PO not found/);
});

test("receive before payment is allowed (warn, not block): a request-only LPO, ready or sent, unpaid", async () => {
  const l = await toBuy({ qty: 6 });
  const id = (await mr.createPo(await H.coord(), await hdr(), [{ request_line_id: l.id, qty: 6, unit_price: 10 }])).id!;
  assert.equal((await po(id)).status, "approved", "lines approved to buy: no second approval");
  assert.equal((await po(id)).paid_at, null);
  await recv(id, [{ po_line_id: (await pls(id))[0].id, qty: 2 }]);
  assert.equal((await po(id)).status, "partially_delivered");
  // sent and not paid: also allowed; payment can come later
  const l2 = await toBuy({ qty: 3 });
  const id2 = (await mr.createPo(await H.coord(), await hdr(), [{ request_line_id: l2.id, qty: 3, unit_price: 10 }])).id!;
  await mr.poTransition(await H.coord(), id2, "sent");
  await recv(id2, [{ po_line_id: (await pls(id2))[0].id, qty: 3 }]);
  assert.equal((await po(id2)).status, "fully_delivered");
  assert.equal((await po(id2)).payment_ref, null);
  await mr.logPayment(await H.acc(), id2, "TT-1");
  assert.equal((await po(id2)).payment_ref, "TT-1");
});

test("receive: location and at least one quantity are required; the line must be on this PO", async () => {
  const id = await approvedPo([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  const other = await approvedPo([{ description: "Helmets", unit: "pcs", qty: 10, unit_price: 5 }]);
  const pl = (await pls(id))[0].id;
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 1 }], { location: "  " }), /Say the exact unit, area or location where the goods were placed/);
  await refuses(async () => await recv(id, []), /Enter a quantity received \(or rejected\) for at least one line/);
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: "" }, { po_line_id: pl, qty: 0 }]), /at least one line/);
  await refuses(async () => await recv(id, [{ po_line_id: (await pls(other))[0].id, qty: 1 }]), /A line is not on this PO/);
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: "abc" }]), /Gloves: quantities cannot be negative/);
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: -1, rejected: 1, reject_reason: "x" }]), /quantities cannot be negative/);
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 1, rejected: -1 }]), /quantities cannot be negative/);
  // nothing was written by the refused attempts
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_grns")), 0);
  assert.equal((await pls(id))[0].received_qty, 0);
  assert.equal((await po(id)).status, "approved");
});

test("receive: over-receipt refused, also across several deliveries; exact remainder accepted", async () => {
  const id = await approvedPo([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  const pl = (await pls(id))[0].id;
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 10.001 }]), /^Gloves: only 10 pair is still to come\.$/);
  await recv(id, [{ po_line_id: pl, qty: 6.5 }]);
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 3.6 }]), /only 3\.5 pair is still to come/);
  await recv(id, [{ po_line_id: pl, qty: 3.5 }]);
  assert.equal((await po(id)).status, "fully_delivered");
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 1 }]), /only on a PO that is approved, sent, confirmed or partly delivered/);
});

test("receive: decimal partial deliveries sum correctly (0.1 + 0.2 = 0.3 counts as full)", async () => {
  const id = await approvedPo([{ description: "Steel wire", unit: "ton", qty: 0.3, unit_price: 2000 }]);
  const pl = (await pls(id))[0].id;
  await recv(id, [{ po_line_id: pl, qty: 0.1 }]);
  assert.equal((await po(id)).status, "partially_delivered");
  await recv(id, [{ po_line_id: pl, qty: 0.2 }]);
  assert.equal((await po(id)).status, "fully_delivered");
  assert.ok(Math.abs((await pls(id))[0].received_qty - 0.3) < 1e-9);
});

test("receive request lines: GRN number, ledger in, request line partly then fully delivered, item created on receipt", async () => {
  const l = await toBuy({ description: "Bitumen primer", qty: 20 });
  assert.equal(l.item_id, null);
  const id = await approvedPo([{ request_line_id: l.id, qty: 20, unit_price: 28 }]);
  const pl = (await pls(id))[0].id;
  const mail0 = Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  const r1 = await recv(id, [{ po_line_id: pl, qty: 8 }], { dn_ref: "DN-1" });
  // A part delivery says what is still to come (on screen, in the PO history and by email), so the next truck is expected.
  assert.match(r1.notice!, new RegExp(`^GRN-${year()}-0001 saved\\. PART delivery: still to come 12 pail Bitumen primer\\. `));
  assert.equal((await po(id)).status, "partially_delivered");
  assert.ok((await all<any>("SELECT * FROM mr_history WHERE entity='po' AND entity_id=?", id)).some((h) => h.action === "Part delivery: more to come" && /^Still to come: 12 pail Bitumen primer\./.test(h.note)));
  const partMail = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", mail0);
  assert.deepEqual(partMail.map((m) => m.intended_to).sort(), ["coordinator@demo.local", "engineer@demo.local", "store@demo.local"], "PO raiser/coordinators, the site's store keepers and the requester");
  assert.ok(partMail.every((m) => /^Part delivery — more to come: LPO-/.test(m.subject)));
  let rl = await reqLine(l.id);
  assert.equal(rl.status, "partially_delivered");
  assert.equal(rl.received_qty, 8);
  assert.ok(rl.item_id, "stock item made from the line");
  assert.equal((await one<any>("SELECT name FROM mr_items WHERE id=?", rl.item_id)).name, "Bitumen primer");
  assert.equal(await q.balance(rl.item_id, await H.site("JVC")), 8);
  const g = await one<any>("SELECT * FROM mr_grns WHERE id=?", r1.id!);
  assert.equal(g.number, `GRN-${year()}-0001`);
  assert.equal(g.dn_ref, "DN-1");
  assert.equal(g.location, "Store room A");
  assert.equal(g.received_by, (await H.store()).who.id);
  assert.equal(g.gps_check, "none");
  const r2 = await recv(id, [{ po_line_id: pl, qty: 12 }]);
  assert.match(r2.notice!, /GRN-\d{4}-0002 saved\. PO is now Fully Delivered\./);
  rl = await reqLine(l.id);
  assert.equal(rl.status, "delivered");
  assert.equal(rl.received_qty, 20);
  assert.equal(await q.balance(rl.item_id, await H.site("JVC")), 20);
  const ledger = await all<any>("SELECT * FROM mr_stock_ledger WHERE item_id=? ORDER BY id", rl.item_id);
  assert.deepEqual(ledger.map((x) => [x.movement, x.qty, x.ref_type, x.request_line_id]), [["in", 8, "grn", l.id], ["in", 12, "grn", l.id]]);
  const actions = (await q.history("request", l.request_id)).map((h: any) => h.action);
  assert.ok(actions.includes("Line 1 partly delivered") && actions.includes("Line 1 delivered"));
});

test("receive: a PO with two lines is Fully Delivered only when both are in", async () => {
  const id = await approvedPo([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }, { description: "Helmets", unit: "pcs", qty: 3, unit_price: 5 }]);
  const [a, b] = await pls(id);
  await recv(id, [{ po_line_id: a.id, qty: 2 }]);
  assert.equal((await po(id)).status, "partially_delivered");
  await recv(id, [{ po_line_id: b.id, qty: 3 }, { po_line_id: a.id, qty: "" }]);
  assert.equal((await po(id)).status, "fully_delivered");
});

test("receive: rejected goods need a reason, are logged, and do not count as received", async () => {
  const id = await approvedPo([{ description: "Cement bags", unit: "bag", qty: 10, unit_price: 18 }]);
  const pl = (await pls(id))[0].id;
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 8, rejected: 2 }]), /Cement bags: a rejected quantity needs a reason \(e\.g\. wet bags\)/);
  const r = await recv(id, [{ po_line_id: pl, qty: 8, rejected: 2, reject_reason: "Wet bags" }]);
  const gl = await one<any>("SELECT * FROM mr_grn_lines WHERE grn_id=?", r.id!);
  assert.equal(gl.qty_received, 8);
  assert.equal(gl.qty_rejected, 2);
  assert.equal(gl.reject_reason, "Wet bags");
  assert.equal((await pls(id))[0].received_qty, 8);
  assert.equal((await po(id)).status, "partially_delivered", "2 still to come (replacement for the wet bags)");
  assert.match(String(await val("SELECT note FROM mr_history WHERE entity='po' AND entity_id=? AND action LIKE 'Goods received%'", id)), /Cement bags: 8 received, 2 rejected \(Wet bags\) · placed at Store room A/);
  await recv(id, [{ po_line_id: pl, qty: 2 }]);
  assert.equal((await po(id)).status, "fully_delivered");
});

test("receive: shelf-life lines need a batch or expiry date; expired refused; expiring today accepted", async () => {
  const id = await approvedPo([{ description: "Tile adhesive", unit: "bag", qty: 10, unit_price: 12, has_expiry: "1" }]);
  const pl = (await pls(id))[0].id;
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 2 }]), /Tile adhesive: shelf-life item — enter a batch\/manufacture date or an expiry date/);
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 2, expiry_date: daysFromToday(-1) }]), /expired goods \(expiry .*\) are refused/);
  await recv(id, [{ po_line_id: pl, qty: 2, batch_date: daysFromToday(-30) }]);
  await recv(id, [{ po_line_id: pl, qty: 2, expiry_date: today() }]);
  // rejecting only (none accepted) needs no dates
  await recv(id, [{ po_line_id: pl, qty: 0, rejected: 1, reject_reason: "Torn bags" }]);
  const rows = await all<any>("SELECT batch_date, expiry_date FROM mr_grn_lines ORDER BY id");
  assert.deepEqual(rows, [{ batch_date: daysFromToday(-30), expiry_date: null }, { batch_date: null, expiry_date: today() }, { batch_date: null, expiry_date: null }]);
  // a request line with shelf life asked on the MRF is checked the same way
  const l = await toBuy({ description: "Waterproofing liquid", unit: "drum", qty: 4, has_expiry: "1" });
  const p2 = await approvedPo([{ request_line_id: l.id, qty: 4, unit_price: 300 }]);
  await refuses(async () => await recv(p2, [{ po_line_id: (await pls(p2))[0].id, qty: 4 }]), /shelf-life item/);
});

test("receive direct purchase: into the site's store; existing item matched; new item made once", async () => {
  const cem = await H.item("Cement OPC 50kg");
  const JVC = await H.site("JVC");
  const before = await q.balance(cem, JVC);
  const id = await approvedPo([{ item_id: cem, qty: 4, unit_price: 20 }, { description: "cement opc 50kg", unit: "bag", qty: 1, unit_price: 20 }, { description: "Safety gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  const [a, b, c] = await pls(id);
  await recv(id, [{ po_line_id: a.id, qty: 4 }, { po_line_id: b.id, qty: 1 }, { po_line_id: c.id, qty: 6 }]);
  assert.equal(await q.balance(cem, JVC), before + 5, "typed description matched the stock item, case-insensitive");
  const gloves = await H.item("Safety gloves");
  assert.ok(gloves);
  assert.equal(await q.balance(gloves, JVC), 6);
  assert.equal((await pls(id))[2].item_id, gloves, "the PO line remembers the item it made");
  await recv(id, [{ po_line_id: c.id, qty: 4 }]);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_items WHERE company_id=? AND name='Safety gloves'", H.madar)), 1, "no second item");
  assert.equal(await q.balance(gloves, JVC), 10);
  assert.equal((await po(id)).status, "fully_delivered");
  const reasons = (await all<any>("SELECT reason FROM mr_stock_ledger WHERE item_id=? ORDER BY id", gloves)).map((x) => x.reason);
  assert.ok(reasons.every((x) => /^GRN-\d{4}-\d{4} on LPO-\d{4}-\d{4} \(direct purchase\)$/.test(x)));
});

test("receive: one refused line rolls back the whole delivery", async () => {
  const id = await approvedPo([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }, { description: "Helmets", unit: "pcs", qty: 3, unit_price: 5 }]);
  const [a, b] = await pls(id);
  await refuses(async () => await recv(id, [{ po_line_id: a.id, qty: 2 }, { po_line_id: b.id, qty: 4 }]), /Helmets: only 3 pcs is still to come/);
  assert.equal((await pls(id))[0].received_qty, 0);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_grns")), 0);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_stock_ledger WHERE ref_type='grn'")), 0);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_sequences WHERE name LIKE 'GRN-%'")), 0, "the GRN number is not used up");
});

test("receive: the same PO line twice in one delivery cannot exceed what was ordered",
  async () => {
    const id = await approvedPo([{ description: "Gloves", unit: "pair", qty: 3, unit_price: 5 }]);
    const pl = (await pls(id))[0].id;
    let threw = false;
    try { await recv(id, [{ po_line_id: pl, qty: 3 }, { po_line_id: pl, qty: 3 }]); } catch (e) { threw = e instanceof q.MrError; }
    const gloves = Number(await val("SELECT id FROM mr_items WHERE company_id=? AND name='Gloves'", H.madar));
    assert.ok(threw || await q.balance(gloves, await H.site("JVC")) <= 3, `store holds ${await q.balance(gloves, await H.site("JVC"))} pair against an order of 3`);
  });

test("receive GPS: no reading is allowed and marked; far from the pinned site needs a reason", async () => {
  await run("UPDATE mr_sites SET lat=25.0605, lng=55.2003, radius_m=250 WHERE id=?", await H.site("JVC"));
  const id = await approvedPo([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }]);
  const pl = (await pls(id))[0].id;
  await refuses(async () => await recv(id, [{ po_line_id: pl, qty: 1 }], { gps: { lat: "25.2", lng: "55.3", accuracy: "10" } }), /km from JVC School Project \(allowed 250 m\)/);
  const r = await recv(id, [{ po_line_id: pl, qty: 1 }], { gps: { lat: "25.2", lng: "55.3", accuracy: "10", reason: "Main yard" } });
  const g = await one<any>("SELECT * FROM mr_grns WHERE id=?", r.id!);
  assert.equal(g.gps_check, "away");
  assert.equal(g.gps_reason, "Main yard");
  assert.ok((await all<any>("SELECT action FROM mr_history WHERE entity='po' AND entity_id=?", id)).some((h) => h.action === "Received away from the site"));
  const r2 = await recv(id, [{ po_line_id: pl, qty: 1 }], { gps: { lat: "25.0606", lng: "55.2004", accuracy: "10" } });
  assert.equal((await one<any>("SELECT gps_check FROM mr_grns WHERE id=?", r2.id!)).gps_check, "on_site");
});

test("cancel is refused once goods arrived; close a partly delivered PO: received lines Delivered, the rest Cancelled", async () => {
  const a = await toBuy({ description: "Bitumen primer", qty: 10 });
  const b = await toBuy({ description: "Waterproofing membrane", unit: "roll", qty: 4 });
  const id = await approvedPo([{ request_line_id: a.id, qty: 10, unit_price: 28 }, { request_line_id: b.id, qty: 4, unit_price: 100 }, { description: "Gloves", unit: "pair", qty: 5, unit_price: 2 }]);
  const [pa, , pc] = await pls(id);
  await recv(id, [{ po_line_id: pa.id, qty: 6 }, { po_line_id: pc.id, qty: 1 }]);
  await refuses(async () => await mr.poTransition(await H.coord(), id, "cancelled"), /Cancel is refused once any goods arrived/);
  await refuses(async () => await mr.poTransition(await H.eng(), id, "closed"), /You cannot change POs/);
  const r = await mr.poTransition(await H.coord(), id, "closed");
  assert.match(r.notice!, /PO closed\./);
  assert.equal((await po(id)).status, "closed");
  assert.ok((await po(id)).closed_at);
  assert.equal((await reqLine(a.id)).status, "delivered");
  assert.equal((await reqLine(a.id)).received_qty, 6);
  assert.equal((await reqLine(b.id)).status, "cancelled", "nothing came: cancelled on the request");
  await refuses(async () => await recv(id, [{ po_line_id: pa.id, qty: 1 }]), /only on a PO that is approved/);
  await refuses(async () => await mr.poTransition(await H.coord(), id, "closed"), /Only a partly or fully delivered PO can be closed/);
  await refuses(async () => await mr.poTransition(await H.coord(), id, "cancelled"), /once any goods arrived/);
  // payment can still be logged on a closed PO
  await mr.logPayment(await H.acc(), id, "TT-9");
  assert.equal((await po(id)).payment_ref, "TT-9");
});

test("close a fully delivered PO: request lines stay Delivered", async () => {
  const a = await toBuy({ qty: 5 });
  const id = await approvedPo([{ request_line_id: a.id, qty: 5, unit_price: 2 }]);
  await recv(id, [{ po_line_id: (await pls(id))[0].id, qty: 5 }]);
  await mr.poTransition(await H.coord(), id, "closed");
  assert.equal((await reqLine(a.id)).status, "delivered");
});

test("PO for less than approved: delivered line is issued for what came", async () => {
  const a = await toBuy({ description: "Bitumen primer", qty: 10 });
  const id = await approvedPo([{ request_line_id: a.id, qty: 6, unit_price: 28 }]);
  await recv(id, [{ po_line_id: (await pls(id))[0].id, qty: 6 }]);
  assert.equal((await reqLine(a.id)).status, "delivered");
  const r = await mr.issueGin(await H.store(), { request_id: a.request_id, location: "Basement B1", lines: [{ line_id: a.id }] });
  assert.match(r.notice!, new RegExp(`^Issued 6 pail to Basement B1\\. GIN-JVC-${year()}-0001 created\\.$`));
  const l = await reqLine(a.id);
  assert.equal(l.status, "issued");
  assert.equal(l.issued_qty, 6);
  assert.equal(await q.balance(l.item_id, await H.site("JVC")), 0);
  const gl = await one<any>("SELECT * FROM mr_gin_lines WHERE request_line_id=?", a.id);
  assert.equal(gl.qty_requested, 10);
  assert.equal(gl.qty_issued, 6);
  assert.equal(gl.balance, 4, "approved 10, issued 6");
});

test("issueGin of delivered goods: refused before delivery, and twice", async () => {
  const a = await toBuy({ qty: 4 });
  await refuses(async () => await mr.issueGin(await H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] }), /Only lines that are In Stock or Delivered can be issued/);
  const id = await approvedPo([{ request_line_id: a.id, qty: 4, unit_price: 2 }]);
  await refuses(async () => await mr.issueGin(await H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] }), /In Stock or Delivered/);
  await recv(id, [{ po_line_id: (await pls(id))[0].id, qty: 4 }]);
  await refuses(async () => await mr.issueGin(await H.eng(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] }), /Only the store keeper of this site, or a manager, can issue/);
  await refuses(async () => await mr.issueGin(await H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }, { line_id: a.id }] }), /A line can be issued once, on its own request/);
  await mr.issueGin(await H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] });
  await refuses(async () => await mr.issueGin(await H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] }), /In Stock or Delivered/);
});

test("issueGin of delivered goods refused when the store no longer holds them", async () => {
  const a = await toBuy({ qty: 4 });
  const id = await approvedPo([{ request_line_id: a.id, qty: 4, unit_price: 2 }]);
  await recv(id, [{ po_line_id: (await pls(id))[0].id, qty: 4 }]);
  const itemId = (await reqLine(a.id)).item_id;
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,?,?,?,?)", H.madar, itemId, await H.site("JVC"), "adjust", -3, "damaged", "2026-01-01 00:00:00");
  await refuses(async () => await mr.issueGin(await H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id }] }), /JVC Store holds only 1 pail of Bitumen primer; line 1 needs 4/);
});

test("a delivery of only rejected goods leaves the PO as it was: received again, or cancelled and back to buy", async () => {
  for (const before of ["approved", "sent", "confirmed"] as const) {
    const l = await toBuy({ description: "Cement bags", unit: "bag", qty: 10 });
    const id = await approvedPo([{ request_line_id: l.id, qty: 10, unit_price: 18 }]);
    if (before !== "approved") await mr.poTransition(await H.coord(), id, "sent");
    if (before === "confirmed") await mr.poTransition(await H.coord(), id, "confirmed");
    const pl = (await pls(id))[0].id;
    const mail0 = Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
    const r = await recv(id, [{ po_line_id: pl, qty: 0, rejected: 10, reject_reason: "Wet bags" }]);
    assert.match(r.notice!, /saved\. Nothing was accepted, so LPO-\S+ is still open/);
    assert.deepEqual((await all<any>("SELECT intended_to, subject FROM mr_mail_log WHERE id>?", mail0)).map((m) => [m.intended_to, m.subject.split(":")[0]]), [["coordinator@demo.local", "Delivery rejected"]]);
    // a truck came, so the supplier has the LPO even if nobody marked it sent
    assert.equal((await po(id)).status, before === "approved" ? "sent" : before);
    assert.ok((await po(id)).sent_at);
    assert.equal((await reqLine(l.id)).status, "po_raised", "the request line did not move");
    // not shown as "part already arrived"
    const w = (await waitingPos(H.madar, [await H.site("JVC")])).find((p: any) => p.id === id);
    assert.deepEqual([w.deliveries, w.got.length, w.open[0].rest], [0, 0, 10]);
    if (before === "sent") { // the replacement truck
      await recv(id, [{ po_line_id: pl, qty: 4 }]);
      assert.equal((await po(id)).status, "partially_delivered");
      await recv(id, [{ po_line_id: pl, qty: 0, rejected: 6, reject_reason: "Wet bags" }]);
      assert.equal((await po(id)).status, "partially_delivered", "something was accepted before");
      continue;
    }
    // its lines are on a goods-received note, so they are not replaced by an edit
    if (before === "approved") await refuses(async () => await mr.updatePo(await H.coord(), id, await hdr(), [{ request_line_id: l.id, qty: 5, unit_price: 18 }]), /can be edited only until it is sent|A delivery was already logged on this PO/);
    await mr.poTransition(await H.coord(), id, "cancelled");
    assert.equal((await reqLine(l.id)).status, "to_buy", "can be bought from someone else");
    assert.equal(Number(await val("SELECT COUNT(*) FROM mr_grn_lines gl JOIN mr_po_lines pl ON pl.id=gl.po_line_id WHERE pl.po_id=?", id)), 1, "the rejection stays on record");
  }
});

test("an older PO marked partly delivered by a rejected delivery can be cancelled too", async () => {
  const l = await toBuy({ qty: 10 });
  const id = await approvedPo([{ request_line_id: l.id, qty: 10, unit_price: 18 }]);
  await run("UPDATE mr_pos SET status='partially_delivered' WHERE id=?", id);
  await mr.poTransition(await H.coord(), id, "cancelled");
  assert.equal((await reqLine(l.id)).status, "to_buy");
});

test("QUESTION: the rejected quantity is not limited by what was ordered", async () => {
  const id = await approvedPo([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  await recv(id, [{ po_line_id: (await pls(id))[0].id, qty: 0, rejected: 500, reject_reason: "Damaged" }]);
  assert.equal(Number(await val("SELECT qty_rejected FROM mr_grn_lines")), 500);
});

test("QUESTION: a negative received quantity on its own is silently dropped (not refused)", async () => {
  const id = await approvedPo([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }, { description: "Helmets", unit: "pcs", qty: 2, unit_price: 5 }]);
  const [a, b] = await pls(id);
  await recv(id, [{ po_line_id: a.id, qty: -5 }, { po_line_id: b.id, qty: 1 }]);
  assert.equal((await pls(id))[0].received_qty, 0);
  assert.equal((await pls(id))[1].received_qty, 1);
  await refuses(async () => await recv(id, [{ po_line_id: a.id, qty: -5 }]), /Enter a quantity received/);
});

// ---------- a part delivery goes to the site before the rest comes ----------
const gin = async (a: any, location = "Basement B1") => await mr.issueGin(await H.store(), { request_id: a.request_id, location, lines: [{ line_id: a.id }] });
const queueOf = async (a: any) => (await issueQueue(H.madar, [await H.site("JVC")])).find((r: any) => r.id === a.request_id)?.lines.map((l: any) => l.ready) ?? [];
const JVC = async () => await H.site("JVC");

test("part delivery: issued in parts, stock down once per GIN, the line final only at the end", async () => {
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)", H.madar, "agent_close", "1");
  const a = await toBuy({ description: "Bitumen primer", qty: 20 });
  const id = await approvedPo([{ request_line_id: a.id, qty: 20, unit_price: 28 }]);
  const pl = (await pls(id))[0].id;
  assert.deepEqual(await queueOf(a), [], "nothing arrived yet");
  await recv(id, [{ po_line_id: pl, qty: 8, rejected: 2, reject_reason: "Damaged" }]);
  assert.deepEqual(await queueOf(a), [8], "only what was accepted");
  const item = (await reqLine(a.id)).item_id;
  assert.equal(await q.freeStock(item, await JVC()), 0, "all of it is kept for this line");

  await gin(a);
  let l = await reqLine(a.id);
  assert.deepEqual([l.status, l.received_qty, l.issued_qty], ["partially_delivered", 8, 8]);
  assert.equal(await q.balance(item, await JVC()), 0);
  assert.equal(await q.promised(item, await JVC()), 0, "nothing is kept for it any more");
  assert.deepEqual(await queueOf(a), [], "off the list until the rest comes");
  assert.equal((await q.getRequest(a.request_id, H.madar)).closed_at, null, "more is expected: not closed");
  await refuses(async () => await gin(a), /everything that arrived was already issued/);
  assert.equal(await q.balance(item, await JVC()), 0, "pressing twice takes nothing more");
  // other stock of the same item is free for others, and is not touched by this line
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,?,?,?,?)", H.madar, item, await JVC(), "opening", 5, "count", "2026-01-01 00:00:00");
  assert.equal(await q.freeStock(item, await JVC()), 5);

  await recv(id, [{ po_line_id: pl, qty: 7 }]);
  assert.equal(await q.freeStock(item, await JVC()), 5, "the new 7 are kept for this line");
  await recv(id, [{ po_line_id: pl, qty: 5 }]);
  l = await reqLine(a.id);
  assert.deepEqual([l.status, l.received_qty, l.issued_qty], ["delivered", 20, 8]);
  assert.deepEqual(await queueOf(a), [12]);
  assert.equal(await q.freeStock(item, await JVC()), 5);
  const r = await gin(a, "Roof");
  assert.match(r.notice!, /Issued 12 pail to Roof\..* closed MRF-/);
  l = await reqLine(a.id);
  assert.deepEqual([l.status, l.issued_qty], ["issued", 20]);
  assert.equal(await q.balance(item, await JVC()), 5);
  assert.ok((await q.getRequest(a.request_id, H.madar)).closed_at, "now everything is finished");
  assert.deepEqual((await all<any>("SELECT qty FROM mr_stock_ledger WHERE request_line_id=? AND movement='out' ORDER BY id", a.id)).map((x) => x.qty), [-8, -12]);
  assert.deepEqual(await all<any>("SELECT g.issue_status, l.qty_requested, l.qty_issued, l.balance, l.remarks FROM mr_gin_lines l JOIN mr_gins g ON g.id=l.gin_id ORDER BY l.id"), [
    { issue_status: "partial", qty_requested: 20, qty_issued: 8, balance: 12, remarks: "part delivery, more to come" },
    { issue_status: "full", qty_requested: 20, qty_issued: 12, balance: 0, remarks: "8 issued earlier" },
  ]);
});

test("part delivery: Close PO after issuing: all issued makes the line Issued, a rest in the store makes it Delivered", async () => {
  const a = await toBuy({ description: "Bitumen primer", qty: 10 });
  const b = await toBuy({ description: "Waterproofing membrane", unit: "roll", qty: 10 });
  const id = await approvedPo([{ request_line_id: a.id, qty: 10, unit_price: 28 }, { request_line_id: b.id, qty: 10, unit_price: 100 }]);
  const [pa, pb] = await pls(id);
  await recv(id, [{ po_line_id: pa.id, qty: 6 }, { po_line_id: pb.id, qty: 4 }]);
  await gin(a); await gin(b);
  await recv(id, [{ po_line_id: pb.id, qty: 3 }]);
  await mr.poTransition(await H.coord(), id, "closed");
  assert.equal((await reqLine(a.id)).status, "issued", "6 came, 6 went: finished");
  assert.equal((await reqLine(b.id)).status, "delivered", "3 are still in the store");
  assert.deepEqual([await queueOf(a), await queueOf(b)], [[], [3]]);
  // the 3 can go out, or stay
  await mr.notIssue(await H.store(), b.request_id, [b.id], "Not needed any more");
  const l = await reqLine(b.id);
  assert.deepEqual([l.status, l.issued_qty], ["kept_in_store", 4]);
  assert.equal(await q.freeStock(l.item_id, await JVC()), 3);
  assert.match(String(await val("SELECT note FROM mr_history WHERE entity='request' AND entity_id=? AND action='Line 1 not issued'", b.request_id)), /4 roll were issued before; the other 3 roll stay in JVC Store/);
});

test("part delivery: Not issue and Close request are refused while more is to come; a decimal rest is exact", async () => {
  const a = await toBuy({ description: "Steel wire", unit: "ton", qty: 0.3 });
  const id = await approvedPo([{ request_line_id: a.id, qty: 0.3, unit_price: 2000 }]);
  const pl = (await pls(id))[0].id;
  await recv(id, [{ po_line_id: pl, qty: 0.1 }]);
  await refuses(async () => await mr.notIssue(await H.store(), a.request_id, [a.id], "Not needed"), /still has goods to come on its LPO/);
  await refuses(async () => await mr.closeRequest(await H.store(), a.request_id), /still on its way/);
  await gin(a);
  await recv(id, [{ po_line_id: pl, qty: 0.2 }]);
  assert.deepEqual(await queueOf(a), [0.2]);
  await gin(a);
  assert.equal((await reqLine(a.id)).status, "issued");
  assert.ok(Math.abs(await q.balance((await reqLine(a.id)).item_id, await JVC())) < 1e-9);
});

test("part delivery of tools: issued only when all are in (they come back in one go)", async () => {
  const a = await toBuy({ description: "Laser level", unit: "pcs", qty: 3, type: "tool" });
  const id = await approvedPo([{ request_line_id: a.id, qty: 3, unit_price: 200 }]);
  const pl = (await pls(id))[0].id;
  await recv(id, [{ po_line_id: pl, qty: 1 }]);
  assert.deepEqual(await queueOf(a), []);
  await refuses(async () => await gin(a), /only a part of these tools has arrived/);
  await recv(id, [{ po_line_id: pl, qty: 2 }]);
  assert.deepEqual(await queueOf(a), [3]);
  await mr.issueGin(await H.store(), { request_id: a.request_id, location: "L1", lines: [{ line_id: a.id, expected_return: daysFromToday(3) }] });
  assert.equal((await reqLine(a.id)).status, "tools_out");
  await mr.returnTool(await H.store(), a.id, { condition: "good", photo: "ret-c1-t.jpg" });
  assert.equal(await q.balance((await reqLine(a.id)).item_id, await JVC()), 3);
});

test("a paid LPO cannot be cancelled; the lines stay on it", async () => {
  const a = await toBuy({ qty: 5 });
  const id = await approvedPo([{ request_line_id: a.id, qty: 5, unit_price: 2 }]);
  await mr.poTransition(await H.coord(), id, "sent");
  await mr.logPayment(await H.acc(), id, "TT-77");
  await refuses(async () => await mr.poTransition(await H.test(), id, "cancelled"), /^Accounts has already paid this LPO \(payment TT-77\), so it cannot be cancelled\./);
  assert.equal((await po(id)).status, "sent");
  assert.equal((await reqLine(a.id)).status, "po_raised");
});

test("part delivery: the line keeps every place it went to; a form opened before more came in is refused", async () => {
  const a = await toBuy({ description: "Bitumen primer", qty: 10 });
  const id = await approvedPo([{ request_line_id: a.id, qty: 10, unit_price: 28 }]);
  const pl = (await pls(id))[0].id;
  const go = async (location: string, shown_qty?: string) => await mr.issueGin(await H.store(), { request_id: a.request_id, location, lines: [{ line_id: a.id, shown_qty }] });
  await recv(id, [{ po_line_id: pl, qty: 4 }]);
  await go("Basement B1", "4");
  await recv(id, [{ po_line_id: pl, qty: 1 }]);
  await recv(id, [{ po_line_id: pl, qty: 2 }]);
  await refuses(async () => await go("Roof", "1"), /the quantity to issue is now 3 pail, not 1\. Check it, then issue again/);
  assert.equal((await reqLine(a.id)).issued_qty, 4, "nothing went out");
  await go("Roof", "3");
  await recv(id, [{ po_line_id: pl, qty: 3 }]);
  await go("Roof");
  const l = await reqLine(a.id);
  assert.deepEqual([l.status, l.issued_qty, l.issue_location], ["issued", 10, "Basement B1 + Roof"]);
  assert.deepEqual((await all<any>("SELECT g.location FROM mr_gins g WHERE g.request_id=? ORDER BY g.id", a.request_id)).map((g) => g.location), ["Basement B1", "Roof", "Roof"]);
});

test("part delivery: a part issued from another store leaves what arrived here free", async () => {
  const a = await toBuy({ description: "Bitumen primer", qty: 10 });
  const id = await approvedPo([{ request_line_id: a.id, qty: 10, unit_price: 28 }]);
  await recv(id, [{ po_line_id: (await pls(id))[0].id, qty: 4 }]);
  const item = (await reqLine(a.id)).item_id, ayl = await H.site("AYL");
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,?,?,?,?)", H.madar, item, ayl, "opening", 6, "count", "2026-01-01 00:00:00");
  await mr.issueGin(await H.test(), { request_id: a.request_id, location: "Roof", source_site_id: ayl, lines: [{ line_id: a.id }] });
  assert.deepEqual([await q.balance(item, ayl), await q.balance(item, await JVC()), await q.freeStock(item, await JVC())], [2, 4, 4]);
});

test("a paid LPO whose delivery is rejected: nobody is told to cancel it", async () => {
  const a = await toBuy({ qty: 5 });
  const id = await approvedPo([{ request_line_id: a.id, qty: 5, unit_price: 2 }]);
  await mr.poTransition(await H.coord(), id, "sent");
  await mr.logPayment(await H.acc(), id, "TT-78");
  const mail0 = Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  const r = await recv(id, [{ po_line_id: (await pls(id))[0].id, qty: 0, rejected: 5, reject_reason: "Damaged" }]);
  assert.doesNotMatch(r.notice!, /cancel/);
  const html = String(await val("SELECT html FROM mr_mail_log WHERE id>? AND subject LIKE 'Delivery rejected%' LIMIT 1", mail0));
  assert.match(html, /already paid, so it cannot be cancelled/);
});

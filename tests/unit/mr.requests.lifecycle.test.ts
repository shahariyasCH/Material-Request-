// Unit tests for changing a request after submit: amendLine, cancelRequest, deleteRequest, closeRequest.
import { freshDb, helpers, refuses } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { all, run, val } from "../../lib/db";

type H = Awaited<ReturnType<typeof helpers>>;
let h: H;
beforeEach(async () => {
  await freshDb();
  h = await helpers();
});

const L = (o: Partial<mr.LineIn> = {}): mr.LineIn => ({ description: "Cement OPC 50kg", unit: "bag", qty: 10, est_price: 18, ...o });
const lines = async (rid: number) => await q.getLines(rid);
const line = async (rid: number, no: number) => (await lines(rid)).find((l) => l.line_no === no)!;
const req = async (rid: number) => await q.getRequest(rid, h.madar);
const status = async (rid: number) => q.requestStatus(await req(rid), await lines(rid));
const draft = async (ls: mr.LineIn[] = [L()], who?: Awaited<ReturnType<typeof h.eng>>) => { who ??= await h.eng(); return (await mr.saveDraft(who, null, h.header(), ls)).id!; };
const submitted = async (ls: mr.LineIn[] = [L()], who?: Awaited<ReturnType<typeof h.eng>>) => { who ??= await h.eng();
  const id = await draft(ls, who);
  await mr.submitRequest(who, id);
  return id;
};
/** New flow: submit → stock check → (only what is not in stock) the one approval to buy. */
const check = async (rid: number, no: number, result = "auto") => await mr.stockCheck(await h.store(), (await line(rid, no)).id, { result });
/** Submitted and stock-checked as not in stock: every line waits for the approval to buy. */
const pending = async (ls: mr.LineIn[] = [L()]) => {
  const id = await submitted(ls);
  for (const l of await lines(id)) await mr.stockCheck(await h.store(), l.id, { result: "buy" });
  return id;
};
/** Approved to buy: every line is To buy (waiting for the LPO). */
const approved = async (ls: mr.LineIn[] = [L()]) => {
  const id = await pending(ls);
  await mr.approve(await h.test(), id, (await lines(id)).map((l) => ({ line_id: l.id, action: "approve" as const })));
  return id;
};
/** Found in stock at the stock check: In Stock, no approval. */
const inStock = async (ls: mr.LineIn[] = [L()]) => {
  const id = await submitted(ls);
  for (const l of await lines(id)) await mr.stockCheck(await h.store(), l.id, { result: "auto" });
  return id;
};
const lastMail = async () => Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
const mailsSince = async (id: number, subject: string) =>
  (await all<any>("SELECT intended_to FROM mr_mail_log WHERE id>? AND subject LIKE ? ORDER BY intended_to", id, subject)).map((m) => m.intended_to as string);
const setStatus = async (lineId: number, st: string) => await run("UPDATE mr_request_lines SET status=? WHERE id=?", st, lineId);
const cement = async () => await h.item("Cement OPC 50kg");
const JVC = async () => await h.site("JVC");
const supplier = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? ORDER BY id LIMIT 1", h.madar));

// ---------------------------------------------------------------- amend
test("amend: purpose / location / price only → stock check and approval kept, each field logged with old and new", async () => {
  const rid = await approved();
  const before = await line(rid, 1);
  const m = await lastMail();
  const r = await mr.amendLine(await h.eng(), before.id, { purpose: "Stairs", location_of_use: "GF", est_price: "19.5" }, "Better price");
  assert.equal(r.notice, "Line amended; stock check and approval kept.");
  assert.equal(r.id, rid);
  const after = await line(rid, 1);
  assert.equal(after.status, "to_buy");
  assert.equal(after.approved_qty, 10);
  assert.equal(after.approved_by, before.approved_by);
  assert.equal(after.stock_checked_at, before.stock_checked_at);
  assert.equal(after.est_price, 19.5);
  assert.equal(after.purpose, "Stairs");
  assert.deepEqual(await mailsSince(m, "%check stock%"), [], "nobody is asked to check again");
  const am = (await q.history("request", rid)).filter((x) => x.action === "Line 1 amended");
  assert.deepEqual(am.map((x) => x.field).sort(), ["est_price", "location_of_use", "purpose"]);
  const price = am.find((x) => x.field === "est_price");
  assert.equal(price.old_value, "18");
  assert.equal(price.new_value, "19.5");
  assert.equal(price.note, "Better price");
});

test("amend: quantity change sends the line back to the stock check and clears stock check and approval", async () => {
  const rid = await approved();
  const m = await lastMail();
  const r = await mr.amendLine(await h.eng(), (await line(rid, 1)).id, { qty: 12 }, "Recounted");
  assert.match(r.notice!, /^Line sent back to the store for a new stock check\./);
  const l = await line(rid, 1);
  assert.equal(l.status, "approved_stock_check");
  assert.equal(l.qty, 12);
  assert.equal(l.approved_qty, 12, "the new quantity goes to the stock check");
  assert.equal(l.approved_by, null);
  assert.equal(l.approved_at, null);
  assert.equal(l.stock_checked_by, null);
  assert.equal(l.stock_checked_at, null);
  assert.equal(l.to_buy_at, null);
  assert.equal(await status(rid), "approved_stock_check");
  assert.ok((await q.history("request", rid)).some((x) => x.action === "Line 1 sent back to the stock check"));
  assert.deepEqual(await mailsSince(m, `Amended — check stock again: ${(await req(rid)).number}%`), ["coordinator@demo.local", "store@demo.local"]);
  assert.deepEqual(await mailsSince(m, "%approval%"), [], "no approval email until the stock check is done again");
  // Checked again (still not enough): back to the one approval.
  const m2 = await lastMail();
  await check(rid, 1, "buy");
  assert.equal((await line(rid, 1)).status, "pending_approval");
  assert.deepEqual(await mailsSince(m2, "Low stock — approval to buy needed:%"), [h.TEST]);
});

test("amend: unit or item change also goes back to the stock check; the stock item is matched again", async () => {
  const rid = await approved();
  assert.equal((await line(rid, 1)).item_id, await cement());
  await mr.amendLine(await h.eng(), (await line(rid, 1)).id, { description: "Plywood 18mm", unit: "sheet" }, "Wrong item");
  assert.equal((await line(rid, 1)).item_id, await h.item("Plywood 18mm"));
  assert.equal((await line(rid, 1)).status, "approved_stock_check");
  await check(rid, 1); // no plywood in stock
  assert.equal((await line(rid, 1)).status, "pending_approval");
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]);
  await mr.amendLine(await h.eng(), (await line(rid, 1)).id, { unit: "pcs" }, "Unit");
  assert.equal((await line(rid, 1)).item_id, null, "no Plywood in pcs");
  assert.equal((await line(rid, 1)).status, "approved_stock_check");
});

test("amend: an In Stock line changed in quantity gives its stock back and is checked again", async () => {
  const rid = await inStock();
  assert.equal((await line(rid, 1)).status, "in_stock");
  assert.equal(await q.freeStock(await cement(), await JVC()), 110);
  await mr.amendLine(await h.eng(), (await line(rid, 1)).id, { qty: 15 }, "More needed");
  const l = await line(rid, 1);
  assert.equal(l.status, "approved_stock_check");
  assert.equal(l.stock_qty, null);
  assert.equal(l.stock_checked_by, null);
  assert.equal(await q.freeStock(await cement(), await JVC()), 120);
  await check(rid, 1);
  assert.deepEqual([(await line(rid, 1)).status, (await line(rid, 1)).stock_qty], ["in_stock", 15], "still in stock: no approval needed");
});

test("amend: an In Stock line changed only in price stays In Stock", async () => {
  const rid = await inStock();
  await mr.amendLine(await h.eng(), (await line(rid, 1)).id, { est_price: 20 }, "Price");
  assert.equal((await line(rid, 1)).status, "in_stock");
  assert.equal((await line(rid, 1)).stock_qty, 10);
});

test("amend: lines waiting for the stock check, for approval, and to buy can be amended", async () => {
  const rid = await submitted();
  await mr.amendLine(await h.eng(), (await line(rid, 1)).id, { qty: 3 }, "Less");
  assert.deepEqual([(await line(rid, 1)).qty, (await line(rid, 1)).approved_qty, (await line(rid, 1)).status], [3, 3, "approved_stock_check"]);
  const p = await pending();
  await mr.amendLine(await h.eng(), (await line(p, 1)).id, { purpose: "Slab" }, "Purpose");
  assert.equal((await line(p, 1)).status, "pending_approval", "a purpose change keeps it waiting for approval");
  await mr.amendLine(await h.eng(), (await line(p, 1)).id, { qty: 4 }, "Less");
  assert.equal((await line(p, 1)).status, "approved_stock_check", "a quantity change sends it back to the stock check, not to the approver");
  const b = await approved([L({ description: "Plywood 18mm", unit: "sheet" })]);
  assert.equal((await line(b, 1)).status, "to_buy");
  await mr.amendLine(await h.eng(), (await line(b, 1)).id, { purpose: "Formwork" }, "Purpose");
  assert.equal((await line(b, 1)).status, "to_buy");
});

test("amend: refusals — draft, wrong person, no reason, nothing changed, bad values", async () => {
  const d = await draft();
  await refuses(async () => await mr.amendLine(await h.eng(), (await line(d, 1)).id, { qty: 2 }, "x"), /^Edit the draft instead\.$/);
  const rid = await submitted();
  const id = (await line(rid, 1)).id;
  for (const who of [await h.store(), await h.acc(), await h.buyer()]) await refuses(async () => await mr.amendLine(who, id, { qty: 2 }, "x"), /Only the requester or a manager can amend a line/);
  await refuses(async () => await mr.amendLine(await h.eng(), id, { qty: 2 }, ""), /A reason is required to amend a line/);
  await refuses(async () => await mr.amendLine(await h.eng(), id, { qty: 2 }, "   "), /reason is required/);
  await refuses(async () => await mr.amendLine(await h.eng(), id, {}, "x"), /Nothing was changed/);
  await refuses(async () => await mr.amendLine(await h.eng(), id, { qty: "10", est_price: "18.0", description: " Cement OPC 50kg " }, "x"), /Nothing was changed/);
  await refuses(async () => await mr.amendLine(await h.eng(), id, { description: "" }, "x"), /^Item description is required\.$/);
  await refuses(async () => await mr.amendLine(await h.eng(), id, { unit: "bucket" }, "x"), /^Choose a unit\.$/);
  for (const qty of [0, -2, "abc"]) await refuses(async () => await mr.amendLine(await h.eng(), id, { qty }, "x"), /^Quantity must be above 0\.$/);
  for (const est_price of [-1, "x"]) await refuses(async () => await mr.amendLine(await h.eng(), id, { est_price }, "x"), /^Estimated unit price cannot be negative\.$/);
  await refuses(async () => await mr.amendLine(await h.ctx("engineer@demo.local", await h.company("AL MANKHOOL")), id, { qty: 2 }, "x"), /Line not found/);
  assert.equal((await line(rid, 1)).qty, 10);
});

test("amend: a manager may amend someone else's line", async () => {
  const rid = await submitted();
  await mr.amendLine(await h.coord(), (await line(rid, 1)).id, { qty: 4 }, "Coordinator fix");
  assert.equal((await line(rid, 1)).qty, 4);
});

test("amend: lines that are rejected, cancelled, on a PO, delivered, issued, out, returned or kept in store cannot be amended", async () => {
  const rid = await submitted();
  const id = (await line(rid, 1)).id;
  for (const st of ["rejected", "cancelled", "po_raised", "partially_delivered", "delivered", "issued", "tools_out", "returned", "kept_in_store"]) {
    await setStatus(id, st);
    await refuses(async () => await mr.amendLine(await h.eng(), id, { purpose: "x" }, "x"), /This line can no longer be amended/);
  }
});

// ---------------------------------------------------------------- cancel
test("cancel: every open line becomes Cancelled, rejected lines stay Rejected; reason kept", async () => {
  const rid = await submitted([L(), L({ description: "Sand", unit: "ton", qty: 2 }), L({ description: "Plywood 18mm", unit: "sheet" })]);
  await check(rid, 1); // cement in stock
  await check(rid, 2, "buy");
  await check(rid, 3, "buy");
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 2)).id, action: "reject" }]);
  assert.equal(await q.freeStock(await cement(), await JVC()), 110);
  const r = await mr.cancelRequest(await h.eng(), rid, " Plan changed ");
  assert.equal(r.notice, `${(await req(rid)).number} cancelled.`);
  assert.deepEqual((await lines(rid)).map((l) => l.status), ["cancelled", "rejected", "cancelled"]);
  assert.ok((await req(rid)).cancelled_at);
  assert.equal((await req(rid)).cancel_reason, "Plan changed");
  assert.equal(await status(rid), "cancelled");
  assert.equal(await q.freeStock(await cement(), await JVC()), 120, "the in-stock line's stock is free again");
  assert.equal((await q.history("request", rid)).at(-1).action, "Cancelled");
});

test("cancel: refusals — reason, draft, wrong person, twice, closed, another company", async () => {
  const d = await draft();
  await refuses(async () => await mr.cancelRequest(await h.eng(), d, "x"), /A draft is deleted, not cancelled/);
  const rid = await submitted();
  await refuses(async () => await mr.cancelRequest(await h.eng(), rid, ""), /A reason is required to cancel/);
  await refuses(async () => await mr.cancelRequest(await h.eng(), rid, "  "), /reason is required/);
  for (const who of [await h.store(), await h.acc(), await h.buyer()]) await refuses(async () => await mr.cancelRequest(who, rid, "x"), /Only the requester or a manager can cancel/);
  await refuses(async () => await mr.cancelRequest(await h.ctx("engineer@demo.local", await h.company("AL MANKHOOL")), rid, "x"), /Request not found/);
  assert.equal((await req(rid)).cancelled_at, null);
  await mr.cancelRequest(await h.coord(), rid, "Manager cancels");
  await refuses(async () => await mr.cancelRequest(await h.eng(), rid, "again"), /already closed or cancelled/);
  const c = await submitted();
  await run("UPDATE mr_requests SET closed_at='2026-01-01 00:00:00' WHERE id=?", c);
  await refuses(async () => await mr.cancelRequest(await h.eng(), c, "x"), /already closed or cancelled/);
});

test("cancel: refused once anything was bought, delivered, issued or kept in store — nothing changes", async () => {
  assert.ok(q.COMMITTED_LINE.includes("kept_in_store"));
  for (const st of q.COMMITTED_LINE) {
    const rid = await submitted([L(), L({ description: "Sand", unit: "ton", qty: 2 })]);
    await setStatus((await line(rid, 1)).id, st);
    await refuses(async () => await mr.cancelRequest(await h.eng(), rid, "x"), /Something on this request was already bought, delivered or issued, so it cannot be cancelled/);
    assert.equal((await line(rid, 2)).status, "approved_stock_check", st);
    assert.equal((await req(rid)).cancelled_at, null);
  }
});

test("cancel: a stock-check / In Stock / pending / to-buy mix can be cancelled", async () => {
  const rid = await submitted([L(), L({ description: "Plywood 18mm", unit: "sheet" }), L({ description: "Sand", unit: "ton" }), L({ description: "Gravel", unit: "ton" })]);
  await check(rid, 1); // cement in stock
  await check(rid, 2); // no plywood: waits for approval
  await check(rid, 3, "buy");
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 2)).id, action: "approve" }]);
  assert.deepEqual((await lines(rid)).map((l) => l.status), ["in_stock", "to_buy", "pending_approval", "approved_stock_check"]);
  await mr.cancelRequest(await h.eng(), rid, "x");
  assert.ok((await lines(rid)).every((l) => l.status === "cancelled"));
});

test("cancel: a request whose lines were all rejected cannot be cancelled (UI hides Cancel for it)",
  async () => {
    const rid = await pending();
    await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "reject" }]);
    await refuses(async () => await mr.cancelRequest(await h.eng(), rid, "x"), /./);
  });

// ---------------------------------------------------------------- delete
test("delete: the requester deletes their own draft without a reason; one history line is kept", async () => {
  const rid = await draft([L(), L({ description: "Sand", unit: "ton", qty: 2.5 })]);
  const r = await mr.deleteRequest(await h.eng(), rid, "");
  assert.equal(r.notice, `Draft #${rid} deleted.`);
  assert.equal(await req(rid), undefined);
  assert.equal((await all("SELECT * FROM mr_request_lines WHERE request_id=?", rid)).length, 0);
  assert.equal((await q.history("request", rid)).length, 0, "the request's own history goes with it");
  const kept = await all<any>("SELECT * FROM mr_history WHERE entity='request_deleted' AND ref=?", `Draft #${rid}`);
  assert.equal(kept.length, 1);
  assert.match(kept[0].note, /Cement OPC 50kg 10 bag; Sand 2\.5 ton/);
});

test("delete: a submitted request waiting for the stock check needs a reason", async () => {
  const rid = await submitted();
  assert.equal(await status(rid), "approved_stock_check");
  const number = (await req(rid)).number;
  await refuses(async () => await mr.deleteRequest(await h.eng(), rid, ""), /A reason is required to delete a submitted request/);
  assert.ok(await req(rid));
  assert.equal((await mr.deleteRequest(await h.eng(), rid, "Duplicate")).notice, `${number} deleted.`);
  const kept = await all<any>("SELECT * FROM mr_history WHERE entity='request_deleted' AND ref=?", number);
  assert.match(kept[0].note, /reason: Duplicate/);
});

test("delete: the requester can delete while lines wait for the stock check or approval, or are rejected", async () => {
  const rid = await submitted([L(), L({ description: "Sand", unit: "ton" }), L({ description: "Gravel", unit: "ton" })]);
  await check(rid, 1, "buy");
  await check(rid, 2, "buy");
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "reject" }]);
  assert.deepEqual((await lines(rid)).map((l) => l.status), ["rejected", "pending_approval", "approved_stock_check"]);
  await mr.deleteRequest(await h.eng(), rid, "x");
  assert.equal(await req(rid), undefined);
});

test("delete: the requester cannot delete once a line is approved to buy or found in stock, or after cancelling", async () => {
  const only = /^You can delete your request only while it is a draft or waiting for approval\. Cancel it instead\.$/;
  const a = await approved();
  await refuses(async () => await mr.deleteRequest(await h.eng(), a, "x"), only);
  const s = await inStock();
  await refuses(async () => await mr.deleteRequest(await h.eng(), s, "x"), only);
  const c = await submitted();
  await mr.cancelRequest(await h.eng(), c, "x");
  await refuses(async () => await mr.deleteRequest(await h.eng(), c, "x"), /only while it is a draft or waiting/);
  // a manager can, with a reason
  await mr.deleteRequest(await h.coord(), c, "Clean up");
  assert.equal(await req(c), undefined);
});

test("delete: someone else's draft — not a store keeper; a manager can (no reason needed for a draft)", async () => {
  const d = await draft();
  for (const who of [await h.store(), await h.acc(), await h.buyer()]) await refuses(async () => await mr.deleteRequest(who, d, "x"), /only while it is a draft or waiting/);
  await mr.deleteRequest(await h.coord(), d, "");
  assert.equal(await req(d), undefined);
});

test("delete: a manager can delete an approved / In Stock request with a reason", async () => {
  const rid = await inStock();
  await refuses(async () => await mr.deleteRequest(await h.coord(), rid, ""), /reason is required/);
  await mr.deleteRequest(await h.coord(), rid, "Wrong site");
  assert.equal(await req(rid), undefined);
  assert.equal(await q.freeStock(await cement(), await JVC()), 120);
  const b = await approved();
  await mr.deleteRequest(await h.coord(), b, "Not needed");
  assert.equal(await req(b), undefined);
});

test("delete: even a manager cannot delete a closed request, one on a PO, or one with something issued", async () => {
  const msg = /This request is closed, on a PO, or has something issued, so it cannot be deleted\. Cancel it instead\./;
  // closed
  const c = await submitted();
  await run("UPDATE mr_requests SET closed_at='2026-01-01 00:00:00' WHERE id=?", c);
  await refuses(async () => await mr.deleteRequest(await h.coord(), c, "x"), msg);
  // issued
  const i = await inStock();
  await mr.issueLine(await h.store(), (await line(i, 1)).id, { location: "GF" });
  await refuses(async () => await mr.deleteRequest(await h.coord(), i, "x"), msg);
  await refuses(async () => await mr.deleteRequest(await h.test(), i, "x"), msg);
  // on a PO (approved to buy, then the LPO raised)
  const p = await approved([L({ description: "Plywood 18mm", unit: "sheet" })]);
  await mr.createPo(await h.coord(), { site_id: await JVC(), supplier_id: await supplier() }, [{ request_line_id: (await line(p, 1)).id, qty: 10, unit_price: 50 }]);
  assert.equal((await line(p, 1)).status, "po_raised");
  await refuses(async () => await mr.deleteRequest(await h.coord(), p, "x"), msg);
  assert.ok(await req(p));
});

test("delete: another company's request is not found", async () => {
  const rid = await draft();
  await refuses(async () => await mr.deleteRequest(await h.ctx("engineer@demo.local", await h.company("AL MANKHOOL")), rid, ""), /Request not found/);
  await refuses(async () => await mr.deleteRequest(await h.ctx("coordinator@demo.local", await h.company("AL MANKHOOL")), rid, ""), /Request not found/);
});

// ---------------------------------------------------------------- close (issuing to site is optional)
test("close: lines still In Stock are kept in store; their stock is free again; the request is closed", async () => {
  const rid = await inStock();
  assert.equal(await q.freeStock(await cement(), await JVC()), 110);
  assert.ok(q.closable(await req(rid), await lines(rid)));
  const r = await mr.closeRequest(await h.store(), rid);
  assert.equal(r.notice, `${(await req(rid)).number} closed. 1 line(s) not issued stay in JVC Store.`);
  assert.equal((await line(rid, 1)).status, "kept_in_store");
  assert.ok((await req(rid)).closed_at);
  assert.equal((await req(rid)).closed_by, await h.uid("store@demo.local"));
  assert.equal(await status(rid), "closed");
  assert.equal(await q.freeStock(await cement(), await JVC()), 120, "nothing left the store, nothing is held for this request");
  const acts = (await q.history("request", rid)).map((x) => x.action);
  assert.ok(acts.includes("Line 1 kept in store"));
  assert.equal(acts.at(-1), "Closed");
});

test("close: issued, delivered-not-issued and rejected lines together; only the store lines change", async () => {
  const rid = await submitted([L(), L({ qty: 5 }), L({ description: "Sand", unit: "ton" }), L({ description: "Plywood 18mm", unit: "sheet" })]);
  await check(rid, 1);
  await check(rid, 2);
  await check(rid, 3, "buy");
  await check(rid, 4, "buy");
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF slab" });
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 3)).id, action: "approve" }, { line_id: (await line(rid, 4)).id, action: "reject" }]);
  await setStatus((await line(rid, 3)).id, "delivered"); // bought and received, not issued
  assert.deepEqual((await lines(rid)).map((l) => l.status), ["issued", "in_stock", "delivered", "rejected"]);
  assert.ok(q.closable(await req(rid), await lines(rid)));
  const r = await mr.closeRequest(await h.coord(), rid);
  assert.match(r.notice!, /2 line\(s\) not issued stay in JVC Store\./);
  assert.deepEqual((await lines(rid)).map((l) => l.status), ["issued", "kept_in_store", "kept_in_store", "rejected"]);
});

test("close: refused while a line waits for the stock check, approval, LPO or delivery, or a tool is out", async () => {
  for (const st of ["approved_stock_check", "pending_approval", "to_buy", "po_raised", "partially_delivered", "tools_out"]) {
    const rid = await inStock([L({ qty: 2 }), L({ qty: 3 })]);
    await setStatus((await line(rid, 2)).id, st);
    assert.equal(q.closable(await req(rid), await lines(rid)), false, st);
    await refuses(async () => await mr.closeRequest(await h.store(), rid), /^Line 2 is still on its way/);
    assert.equal((await req(rid)).closed_at, null, st);
    assert.equal((await line(rid, 1)).status, "in_stock", `${st}: nothing changed`);
  }
});

test("close: refusals — not the store keeper, draft, twice, issued without a location", async () => {
  const rid = await inStock();
  for (const who of [await h.eng(), await h.acc(), await h.buyer()]) await refuses(async () => await mr.closeRequest(who, rid), /Only the store keeper or a manager can close a request/);
  const d = await draft();
  await refuses(async () => await mr.closeRequest(await h.store(), d), /A draft cannot be closed/);
  await mr.closeRequest(await h.store(), rid);
  await refuses(async () => await mr.closeRequest(await h.store(), rid), /Already closed/);
  const i = await inStock();
  await setStatus((await line(i, 1)).id, "issued");
  await refuses(async () => await mr.closeRequest(await h.store(), i), /Every issued line must have its exact location/);
  // A store keeper of another site cannot close it.
  const other = await inStock();
  await run("UPDATE mr_roles SET site_id=? WHERE company_id=? AND role='store_keeper'", await h.site("AYL"), h.madar);
  await refuses(async () => await mr.closeRequest(await h.store(), other), /Only the store keeper or a manager/);
});

test("close: a cancelled or all-rejected request cannot be closed (closable() says no)",
  async () => {
    const c = await submitted();
    await mr.cancelRequest(await h.eng(), c, "x");
    assert.equal(q.closable(await req(c), await lines(c)), false);
    await refuses(async () => await mr.closeRequest(await h.store(), c), /./);
    const r = await pending();
    await mr.approve(await h.test(), r, [{ line_id: (await line(r, 1)).id, action: "reject" }]);
    assert.equal(q.closable(await req(r), await lines(r)), false);
    await refuses(async () => await mr.closeRequest(await h.store(), r), /./);
  });

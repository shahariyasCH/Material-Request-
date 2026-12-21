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
const lines = (rid: number) => q.getLines(rid);
const line = (rid: number, no: number) => lines(rid).find((l) => l.line_no === no)!;
const req = (rid: number) => q.getRequest(rid, h.madar);
const status = (rid: number) => q.requestStatus(req(rid), lines(rid));
const draft = (ls: mr.LineIn[] = [L()], who = h.eng()) => mr.saveDraft(who, null, h.header(), ls).id!;
const submitted = (ls: mr.LineIn[] = [L()], who = h.eng()) => {
  const id = draft(ls, who);
  mr.submitRequest(who, id);
  return id;
};
/** New flow: submit → stock check → (only what is not in stock) the one approval to buy. */
const check = (rid: number, no: number, result = "auto") => mr.stockCheck(h.store(), line(rid, no).id, { result });
/** Submitted and stock-checked as not in stock: every line waits for the approval to buy. */
const pending = (ls: mr.LineIn[] = [L()]) => {
  const id = submitted(ls);
  for (const l of lines(id)) mr.stockCheck(h.store(), l.id, { result: "buy" });
  return id;
};
/** Approved to buy: every line is To buy (waiting for the LPO). */
const approved = (ls: mr.LineIn[] = [L()]) => {
  const id = pending(ls);
  mr.approve(h.test(), id, lines(id).map((l) => ({ line_id: l.id, action: "approve" as const })));
  return id;
};
/** Found in stock at the stock check: In Stock, no approval. */
const inStock = (ls: mr.LineIn[] = [L()]) => {
  const id = submitted(ls);
  for (const l of lines(id)) mr.stockCheck(h.store(), l.id, { result: "auto" });
  return id;
};
const lastMail = () => Number(val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
const mailsSince = (id: number, subject: string) =>
  all<any>("SELECT intended_to FROM mr_mail_log WHERE id>? AND subject LIKE ? ORDER BY intended_to", id, subject).map((m) => m.intended_to as string);
const setStatus = (lineId: number, st: string) => run("UPDATE mr_request_lines SET status=? WHERE id=?", st, lineId);
const cement = () => h.item("Cement OPC 50kg");
const JVC = () => h.site("JVC");
const supplier = () => Number(val("SELECT id FROM co_suppliers WHERE company_id=? ORDER BY id LIMIT 1", h.madar));

// ---------------------------------------------------------------- amend
test("amend: purpose / location / price only → stock check and approval kept, each field logged with old and new", () => {
  const rid = approved();
  const before = line(rid, 1);
  const m = lastMail();
  const r = mr.amendLine(h.eng(), before.id, { purpose: "Stairs", location_of_use: "GF", est_price: "19.5" }, "Better price");
  assert.equal(r.notice, "Line amended; stock check and approval kept.");
  assert.equal(r.id, rid);
  const after = line(rid, 1);
  assert.equal(after.status, "to_buy");
  assert.equal(after.approved_qty, 10);
  assert.equal(after.approved_by, before.approved_by);
  assert.equal(after.stock_checked_at, before.stock_checked_at);
  assert.equal(after.est_price, 19.5);
  assert.equal(after.purpose, "Stairs");
  assert.deepEqual(mailsSince(m, "%check stock%"), [], "nobody is asked to check again");
  const am = q.history("request", rid).filter((x) => x.action === "Line 1 amended");
  assert.deepEqual(am.map((x) => x.field).sort(), ["est_price", "location_of_use", "purpose"]);
  const price = am.find((x) => x.field === "est_price");
  assert.equal(price.old_value, "18");
  assert.equal(price.new_value, "19.5");
  assert.equal(price.note, "Better price");
});

test("amend: quantity change sends the line back to the stock check and clears stock check and approval", () => {
  const rid = approved();
  const m = lastMail();
  const r = mr.amendLine(h.eng(), line(rid, 1).id, { qty: 12 }, "Recounted");
  assert.match(r.notice!, /^Line sent back to the store for a new stock check\./);
  const l = line(rid, 1);
  assert.equal(l.status, "approved_stock_check");
  assert.equal(l.qty, 12);
  assert.equal(l.approved_qty, 12, "the new quantity goes to the stock check");
  assert.equal(l.approved_by, null);
  assert.equal(l.approved_at, null);
  assert.equal(l.stock_checked_by, null);
  assert.equal(l.stock_checked_at, null);
  assert.equal(l.to_buy_at, null);
  assert.equal(status(rid), "approved_stock_check");
  assert.ok(q.history("request", rid).some((x) => x.action === "Line 1 sent back to the stock check"));
  assert.deepEqual(mailsSince(m, `Amended — check stock again: ${req(rid).number}%`), ["coordinator@demo.local", "store@demo.local"]);
  assert.deepEqual(mailsSince(m, "%approval%"), [], "no approval email until the stock check is done again");
  // Checked again (still not enough): back to the one approval.
  const m2 = lastMail();
  check(rid, 1, "buy");
  assert.equal(line(rid, 1).status, "pending_approval");
  assert.deepEqual(mailsSince(m2, "Low stock — approval to buy needed:%"), [h.TEST]);
});

test("amend: unit or item change also goes back to the stock check; the stock item is matched again", () => {
  const rid = approved();
  assert.equal(line(rid, 1).item_id, cement());
  mr.amendLine(h.eng(), line(rid, 1).id, { description: "Plywood 18mm", unit: "sheet" }, "Wrong item");
  assert.equal(line(rid, 1).item_id, h.item("Plywood 18mm"));
  assert.equal(line(rid, 1).status, "approved_stock_check");
  check(rid, 1); // no plywood in stock
  assert.equal(line(rid, 1).status, "pending_approval");
  mr.approve(h.test(), rid, [{ line_id: line(rid, 1).id, action: "approve" }]);
  mr.amendLine(h.eng(), line(rid, 1).id, { unit: "pcs" }, "Unit");
  assert.equal(line(rid, 1).item_id, null, "no Plywood in pcs");
  assert.equal(line(rid, 1).status, "approved_stock_check");
});

test("amend: an In Stock line changed in quantity gives its stock back and is checked again", () => {
  const rid = inStock();
  assert.equal(line(rid, 1).status, "in_stock");
  assert.equal(q.freeStock(cement(), JVC()), 110);
  mr.amendLine(h.eng(), line(rid, 1).id, { qty: 15 }, "More needed");
  const l = line(rid, 1);
  assert.equal(l.status, "approved_stock_check");
  assert.equal(l.stock_qty, null);
  assert.equal(l.stock_checked_by, null);
  assert.equal(q.freeStock(cement(), JVC()), 120);
  check(rid, 1);
  assert.deepEqual([line(rid, 1).status, line(rid, 1).stock_qty], ["in_stock", 15], "still in stock: no approval needed");
});

test("amend: an In Stock line changed only in price stays In Stock", () => {
  const rid = inStock();
  mr.amendLine(h.eng(), line(rid, 1).id, { est_price: 20 }, "Price");
  assert.equal(line(rid, 1).status, "in_stock");
  assert.equal(line(rid, 1).stock_qty, 10);
});

test("amend: lines waiting for the stock check, for approval, and to buy can be amended", () => {
  const rid = submitted();
  mr.amendLine(h.eng(), line(rid, 1).id, { qty: 3 }, "Less");
  assert.deepEqual([line(rid, 1).qty, line(rid, 1).approved_qty, line(rid, 1).status], [3, 3, "approved_stock_check"]);
  const p = pending();
  mr.amendLine(h.eng(), line(p, 1).id, { purpose: "Slab" }, "Purpose");
  assert.equal(line(p, 1).status, "pending_approval", "a purpose change keeps it waiting for approval");
  mr.amendLine(h.eng(), line(p, 1).id, { qty: 4 }, "Less");
  assert.equal(line(p, 1).status, "approved_stock_check", "a quantity change sends it back to the stock check, not to the approver");
  const b = approved([L({ description: "Plywood 18mm", unit: "sheet" })]);
  assert.equal(line(b, 1).status, "to_buy");
  mr.amendLine(h.eng(), line(b, 1).id, { purpose: "Formwork" }, "Purpose");
  assert.equal(line(b, 1).status, "to_buy");
});

test("amend: refusals — draft, wrong person, no reason, nothing changed, bad values", async () => {
  const d = draft();
  await refuses(() => mr.amendLine(h.eng(), line(d, 1).id, { qty: 2 }, "x"), /^Edit the draft instead\.$/);
  const rid = submitted();
  const id = line(rid, 1).id;
  for (const who of [h.store(), h.acc(), h.buyer()]) await refuses(() => mr.amendLine(who, id, { qty: 2 }, "x"), /Only the requester or a manager can amend a line/);
  await refuses(() => mr.amendLine(h.eng(), id, { qty: 2 }, ""), /A reason is required to amend a line/);
  await refuses(() => mr.amendLine(h.eng(), id, { qty: 2 }, "   "), /reason is required/);
  await refuses(() => mr.amendLine(h.eng(), id, {}, "x"), /Nothing was changed/);
  await refuses(() => mr.amendLine(h.eng(), id, { qty: "10", est_price: "18.0", description: " Cement OPC 50kg " }, "x"), /Nothing was changed/);
  await refuses(() => mr.amendLine(h.eng(), id, { description: "" }, "x"), /^Item description is required\.$/);
  await refuses(() => mr.amendLine(h.eng(), id, { unit: "bucket" }, "x"), /^Choose a unit\.$/);
  for (const qty of [0, -2, "abc"]) await refuses(() => mr.amendLine(h.eng(), id, { qty }, "x"), /^Quantity must be above 0\.$/);
  for (const est_price of [-1, "x"]) await refuses(() => mr.amendLine(h.eng(), id, { est_price }, "x"), /^Estimated unit price cannot be negative\.$/);
  await refuses(() => mr.amendLine(h.ctx("engineer@demo.local", h.company("AL MANKHOOL")), id, { qty: 2 }, "x"), /Line not found/);
  assert.equal(line(rid, 1).qty, 10);
});

test("amend: a manager may amend someone else's line", () => {
  const rid = submitted();
  mr.amendLine(h.coord(), line(rid, 1).id, { qty: 4 }, "Coordinator fix");
  assert.equal(line(rid, 1).qty, 4);
});

test("amend: lines that are rejected, cancelled, on a PO, delivered, issued, out, returned or kept in store cannot be amended", async () => {
  const rid = submitted();
  const id = line(rid, 1).id;
  for (const st of ["rejected", "cancelled", "po_raised", "partially_delivered", "delivered", "issued", "tools_out", "returned", "kept_in_store"]) {
    setStatus(id, st);
    await refuses(() => mr.amendLine(h.eng(), id, { purpose: "x" }, "x"), /This line can no longer be amended/);
  }
});

// ---------------------------------------------------------------- cancel
test("cancel: every open line becomes Cancelled, rejected lines stay Rejected; reason kept", () => {
  const rid = submitted([L(), L({ description: "Sand", unit: "ton", qty: 2 }), L({ description: "Plywood 18mm", unit: "sheet" })]);
  check(rid, 1); // cement in stock
  check(rid, 2, "buy");
  check(rid, 3, "buy");
  mr.approve(h.test(), rid, [{ line_id: line(rid, 2).id, action: "reject" }]);
  assert.equal(q.freeStock(cement(), JVC()), 110);
  const r = mr.cancelRequest(h.eng(), rid, " Plan changed ");
  assert.equal(r.notice, `${req(rid).number} cancelled.`);
  assert.deepEqual(lines(rid).map((l) => l.status), ["cancelled", "rejected", "cancelled"]);
  assert.ok(req(rid).cancelled_at);
  assert.equal(req(rid).cancel_reason, "Plan changed");
  assert.equal(status(rid), "cancelled");
  assert.equal(q.freeStock(cement(), JVC()), 120, "the in-stock line's stock is free again");
  assert.equal(q.history("request", rid).at(-1).action, "Cancelled");
});

test("cancel: refusals — reason, draft, wrong person, twice, closed, another company", async () => {
  const d = draft();
  await refuses(() => mr.cancelRequest(h.eng(), d, "x"), /A draft is deleted, not cancelled/);
  const rid = submitted();
  await refuses(() => mr.cancelRequest(h.eng(), rid, ""), /A reason is required to cancel/);
  await refuses(() => mr.cancelRequest(h.eng(), rid, "  "), /reason is required/);
  for (const who of [h.store(), h.acc(), h.buyer()]) await refuses(() => mr.cancelRequest(who, rid, "x"), /Only the requester or a manager can cancel/);
  await refuses(() => mr.cancelRequest(h.ctx("engineer@demo.local", h.company("AL MANKHOOL")), rid, "x"), /Request not found/);
  assert.equal(req(rid).cancelled_at, null);
  mr.cancelRequest(h.coord(), rid, "Manager cancels");
  await refuses(() => mr.cancelRequest(h.eng(), rid, "again"), /already closed or cancelled/);
  const c = submitted();
  run("UPDATE mr_requests SET closed_at='2026-01-01 00:00:00' WHERE id=?", c);
  await refuses(() => mr.cancelRequest(h.eng(), c, "x"), /already closed or cancelled/);
});

test("cancel: refused once anything was bought, delivered, issued or kept in store — nothing changes", async () => {
  assert.ok(q.COMMITTED_LINE.includes("kept_in_store"));
  for (const st of q.COMMITTED_LINE) {
    const rid = submitted([L(), L({ description: "Sand", unit: "ton", qty: 2 })]);
    setStatus(line(rid, 1).id, st);
    await refuses(() => mr.cancelRequest(h.eng(), rid, "x"), /Something on this request was already bought, delivered or issued, so it cannot be cancelled/);
    assert.equal(line(rid, 2).status, "approved_stock_check", st);
    assert.equal(req(rid).cancelled_at, null);
  }
});

test("cancel: a stock-check / In Stock / pending / to-buy mix can be cancelled", () => {
  const rid = submitted([L(), L({ description: "Plywood 18mm", unit: "sheet" }), L({ description: "Sand", unit: "ton" }), L({ description: "Gravel", unit: "ton" })]);
  check(rid, 1); // cement in stock
  check(rid, 2); // no plywood: waits for approval
  check(rid, 3, "buy");
  mr.approve(h.test(), rid, [{ line_id: line(rid, 2).id, action: "approve" }]);
  assert.deepEqual(lines(rid).map((l) => l.status), ["in_stock", "to_buy", "pending_approval", "approved_stock_check"]);
  mr.cancelRequest(h.eng(), rid, "x");
  assert.ok(lines(rid).every((l) => l.status === "cancelled"));
});

test("cancel: a request whose lines were all rejected cannot be cancelled (UI hides Cancel for it)",
  async () => {
    const rid = pending();
    mr.approve(h.test(), rid, [{ line_id: line(rid, 1).id, action: "reject" }]);
    await refuses(() => mr.cancelRequest(h.eng(), rid, "x"), /./);
  });

// ---------------------------------------------------------------- delete
test("delete: the requester deletes their own draft without a reason; one history line is kept", () => {
  const rid = draft([L(), L({ description: "Sand", unit: "ton", qty: 2.5 })]);
  const r = mr.deleteRequest(h.eng(), rid, "");
  assert.equal(r.notice, `Draft #${rid} deleted.`);
  assert.equal(req(rid), undefined);
  assert.equal(all("SELECT * FROM mr_request_lines WHERE request_id=?", rid).length, 0);
  assert.equal(q.history("request", rid).length, 0, "the request's own history goes with it");
  const kept = all<any>("SELECT * FROM mr_history WHERE entity='request_deleted' AND ref=?", `Draft #${rid}`);
  assert.equal(kept.length, 1);
  assert.match(kept[0].note, /Cement OPC 50kg 10 bag; Sand 2\.5 ton/);
});

test("delete: a submitted request waiting for the stock check needs a reason", async () => {
  const rid = submitted();
  assert.equal(status(rid), "approved_stock_check");
  const number = req(rid).number;
  await refuses(() => mr.deleteRequest(h.eng(), rid, ""), /A reason is required to delete a submitted request/);
  assert.ok(req(rid));
  assert.equal(mr.deleteRequest(h.eng(), rid, "Duplicate").notice, `${number} deleted.`);
  const kept = all<any>("SELECT * FROM mr_history WHERE entity='request_deleted' AND ref=?", number);
  assert.match(kept[0].note, /reason: Duplicate/);
});

test("delete: the requester can delete while lines wait for the stock check or approval, or are rejected", () => {
  const rid = submitted([L(), L({ description: "Sand", unit: "ton" }), L({ description: "Gravel", unit: "ton" })]);
  check(rid, 1, "buy");
  check(rid, 2, "buy");
  mr.approve(h.test(), rid, [{ line_id: line(rid, 1).id, action: "reject" }]);
  assert.deepEqual(lines(rid).map((l) => l.status), ["rejected", "pending_approval", "approved_stock_check"]);
  mr.deleteRequest(h.eng(), rid, "x");
  assert.equal(req(rid), undefined);
});

test("delete: the requester cannot delete once a line is approved to buy or found in stock, or after cancelling", async () => {
  const only = /^You can delete your request only while it is a draft or waiting for approval\. Cancel it instead\.$/;
  const a = approved();
  await refuses(() => mr.deleteRequest(h.eng(), a, "x"), only);
  const s = inStock();
  await refuses(() => mr.deleteRequest(h.eng(), s, "x"), only);
  const c = submitted();
  mr.cancelRequest(h.eng(), c, "x");
  await refuses(() => mr.deleteRequest(h.eng(), c, "x"), /only while it is a draft or waiting/);
  // a manager can, with a reason
  mr.deleteRequest(h.coord(), c, "Clean up");
  assert.equal(req(c), undefined);
});

test("delete: someone else's draft — not a store keeper; a manager can (no reason needed for a draft)", async () => {
  const d = draft();
  for (const who of [h.store(), h.acc(), h.buyer()]) await refuses(() => mr.deleteRequest(who, d, "x"), /only while it is a draft or waiting/);
  mr.deleteRequest(h.coord(), d, "");
  assert.equal(req(d), undefined);
});

test("delete: a manager can delete an approved / In Stock request with a reason", async () => {
  const rid = inStock();
  await refuses(() => mr.deleteRequest(h.coord(), rid, ""), /reason is required/);
  mr.deleteRequest(h.coord(), rid, "Wrong site");
  assert.equal(req(rid), undefined);
  assert.equal(q.freeStock(cement(), JVC()), 120);
  const b = approved();
  mr.deleteRequest(h.coord(), b, "Not needed");
  assert.equal(req(b), undefined);
});

test("delete: even a manager cannot delete a closed request, one on a PO, or one with something issued", async () => {
  const msg = /This request is closed, on a PO, or has something issued, so it cannot be deleted\. Cancel it instead\./;
  // closed
  const c = submitted();
  run("UPDATE mr_requests SET closed_at='2026-01-01 00:00:00' WHERE id=?", c);
  await refuses(() => mr.deleteRequest(h.coord(), c, "x"), msg);
  // issued
  const i = inStock();
  mr.issueLine(h.store(), line(i, 1).id, { location: "GF" });
  await refuses(() => mr.deleteRequest(h.coord(), i, "x"), msg);
  await refuses(() => mr.deleteRequest(h.test(), i, "x"), msg);
  // on a PO (approved to buy, then the LPO raised)
  const p = approved([L({ description: "Plywood 18mm", unit: "sheet" })]);
  mr.createPo(h.coord(), { site_id: JVC(), supplier_id: supplier() }, [{ request_line_id: line(p, 1).id, qty: 10, unit_price: 50 }]);
  assert.equal(line(p, 1).status, "po_raised");
  await refuses(() => mr.deleteRequest(h.coord(), p, "x"), msg);
  assert.ok(req(p));
});

test("delete: another company's request is not found", async () => {
  const rid = draft();
  await refuses(() => mr.deleteRequest(h.ctx("engineer@demo.local", h.company("AL MANKHOOL")), rid, ""), /Request not found/);
  await refuses(() => mr.deleteRequest(h.ctx("coordinator@demo.local", h.company("AL MANKHOOL")), rid, ""), /Request not found/);
});

// ---------------------------------------------------------------- close (issuing to site is optional)
test("close: lines still In Stock are kept in store; their stock is free again; the request is closed", () => {
  const rid = inStock();
  assert.equal(q.freeStock(cement(), JVC()), 110);
  assert.ok(q.closable(req(rid), lines(rid)));
  const r = mr.closeRequest(h.store(), rid);
  assert.equal(r.notice, `${req(rid).number} closed. 1 line(s) not issued stay in JVC Store.`);
  assert.equal(line(rid, 1).status, "kept_in_store");
  assert.ok(req(rid).closed_at);
  assert.equal(req(rid).closed_by, h.uid("store@demo.local"));
  assert.equal(status(rid), "closed");
  assert.equal(q.freeStock(cement(), JVC()), 120, "nothing left the store, nothing is held for this request");
  const acts = q.history("request", rid).map((x) => x.action);
  assert.ok(acts.includes("Line 1 kept in store"));
  assert.equal(acts.at(-1), "Closed");
});

test("close: issued, delivered-not-issued and rejected lines together; only the store lines change", () => {
  const rid = submitted([L(), L({ qty: 5 }), L({ description: "Sand", unit: "ton" }), L({ description: "Plywood 18mm", unit: "sheet" })]);
  check(rid, 1);
  check(rid, 2);
  check(rid, 3, "buy");
  check(rid, 4, "buy");
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF slab" });
  mr.approve(h.test(), rid, [{ line_id: line(rid, 3).id, action: "approve" }, { line_id: line(rid, 4).id, action: "reject" }]);
  setStatus(line(rid, 3).id, "delivered"); // bought and received, not issued
  assert.deepEqual(lines(rid).map((l) => l.status), ["issued", "in_stock", "delivered", "rejected"]);
  assert.ok(q.closable(req(rid), lines(rid)));
  const r = mr.closeRequest(h.coord(), rid);
  assert.match(r.notice!, /2 line\(s\) not issued stay in JVC Store\./);
  assert.deepEqual(lines(rid).map((l) => l.status), ["issued", "kept_in_store", "kept_in_store", "rejected"]);
});

test("close: refused while a line waits for the stock check, approval, LPO or delivery, or a tool is out", async () => {
  for (const st of ["approved_stock_check", "pending_approval", "to_buy", "po_raised", "partially_delivered", "tools_out"]) {
    const rid = inStock([L({ qty: 2 }), L({ qty: 3 })]);
    setStatus(line(rid, 2).id, st);
    assert.equal(q.closable(req(rid), lines(rid)), false, st);
    await refuses(() => mr.closeRequest(h.store(), rid), /^Line 2 is still on its way/);
    assert.equal(req(rid).closed_at, null, st);
    assert.equal(line(rid, 1).status, "in_stock", `${st}: nothing changed`);
  }
});

test("close: refusals — not the store keeper, draft, twice, issued without a location", async () => {
  const rid = inStock();
  for (const who of [h.eng(), h.acc(), h.buyer()]) await refuses(() => mr.closeRequest(who, rid), /Only the store keeper or a manager can close a request/);
  const d = draft();
  await refuses(() => mr.closeRequest(h.store(), d), /A draft cannot be closed/);
  mr.closeRequest(h.store(), rid);
  await refuses(() => mr.closeRequest(h.store(), rid), /Already closed/);
  const i = inStock();
  setStatus(line(i, 1).id, "issued");
  await refuses(() => mr.closeRequest(h.store(), i), /Every issued line must have its exact location/);
  // A store keeper of another site cannot close it.
  const other = inStock();
  run("UPDATE mr_roles SET site_id=? WHERE company_id=? AND role='store_keeper'", h.site("AYL"), h.madar);
  await refuses(() => mr.closeRequest(h.store(), other), /Only the store keeper or a manager/);
});

test("close: a cancelled or all-rejected request cannot be closed (closable() says no)",
  async () => {
    const c = submitted();
    mr.cancelRequest(h.eng(), c, "x");
    assert.equal(q.closable(req(c), lines(c)), false);
    await refuses(() => mr.closeRequest(h.store(), c), /./);
    const r = pending();
    mr.approve(h.test(), r, [{ line_id: line(r, 1).id, action: "reject" }]);
    assert.equal(q.closable(req(r), lines(r)), false);
    await refuses(() => mr.closeRequest(h.store(), r), /./);
  });

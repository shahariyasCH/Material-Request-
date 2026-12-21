// Unit tests for the store side of a request: stockCheck, issueLine (GIN), tool returns, closeRequest.
import { freshDb, helpers, refuses } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { all, one, run, val } from "../../lib/db";
import { year, daysFromToday, today } from "../../lib/time";

type H = Awaited<ReturnType<typeof helpers>>;
let h: H;
beforeEach(async () => {
  await freshDb();
  h = await helpers();
});

const L = (o: Partial<mr.LineIn> = {}): mr.LineIn => ({ description: "Cement OPC 50kg", unit: "bag", qty: 10, est_price: 18, ...o });
const REBAR = (qty: unknown = 8) => L({ description: "Steel rebar 12mm", unit: "ton", qty, est_price: 2600 });
const PLY = () => L({ description: "Plywood 18mm", unit: "sheet" });
const VIB = (qty: unknown = 1) => L({ description: "Concrete vibrator", unit: "pcs", qty, est_price: 900 });
const lines = (rid: number) => q.getLines(rid);
const line = (rid: number, no: number) => lines(rid).find((l) => l.line_no === no)!;
const req = (rid: number) => q.getRequest(rid, h.madar);
const status = (rid: number) => q.requestStatus(req(rid), lines(rid));
/** Submitted: every line goes straight to the stock check (no approval first). */
const submitted = (ls: mr.LineIn[] = [L()], o: Record<string, unknown> = {}) => {
  const id = mr.saveDraft(h.eng(), null, h.header(o), ls).id!;
  mr.submitRequest(h.eng(), id);
  return id;
};
/** Stock checked: in-stock lines are ready to issue; the rest waits for the one approval to buy. */
const checked = (ls: mr.LineIn[] = [L()], o: Record<string, unknown> = {}) => {
  const id = submitted(ls, o);
  for (const l of lines(id)) mr.stockCheck(h.store(), l.id, { result: "auto" });
  return id;
};
/** Stock checked, then every line waiting for approval is approved to buy (optionally less than asked). */
const toBuy = (ls: mr.LineIn[] = [PLY()], o: Record<string, unknown> = {}, qty?: unknown) => {
  const id = checked(ls, o);
  const waiting = lines(id).filter((l) => l.status === "pending_approval");
  if (waiting.length) mr.approve(h.test(), id, waiting.map((l) => ({ line_id: l.id, action: "approve" as const, qty })));
  return id;
};
const approvalMails = () => Number(val("SELECT COUNT(*) FROM mr_mail_log WHERE subject LIKE 'Low stock — approval to buy needed%'"));
const supplier = () => Number(val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Gulf Steel Trading'", h.madar));
/** An approved line on an LPO (no second approval), received in full: Delivered, waiting in the store. */
function delivered(rid: number, no: number) {
  const l = line(rid, no);
  const po = mr.createPo(h.coord(), { site_id: JVC(), supplier_id: supplier() }, [{ request_line_id: l.id, qty: l.approved_qty, unit_price: 20 }]).id!;
  mr.receive(h.store(), po, { location: "Yard" }, [{ po_line_id: q.getPoLines(po)[0].id, qty: l.approved_qty }]);
  return po;
}
const cement = () => h.item("Cement OPC 50kg");
const rebar = () => h.item("Steel rebar 12mm");
const JVC = () => h.site("JVC");
const AYL = () => h.site("AYL");
const mankhool = () => h.company("AL MANKHOOL");
/** A store keeper of one store only. */
function keeperOf(code: string) {
  const email = `keeper-${code.toLowerCase()}@demo.local`;
  if (!val("SELECT id FROM users WHERE email=?", email)) {
    const id = mr.createUser(h.test(), { name: `Keeper ${code}`, email, password: "secret12" }).id!;
    mr.addRole(h.test(), id, "store_keeper", h.site(code));
  }
  return h.ctx(email);
}

// ---------------------------------------------------------------- stock check
test("stockCheck: enough free stock → In Stock for the asked quantity, no approval; nothing leaves the store yet", () => {
  const rid = submitted();
  assert.equal(line(rid, 1).status, "approved_stock_check");
  const r = mr.stockCheck(h.store(), line(rid, 1).id, { result: "auto" });
  assert.match(r.notice!, /^In Stock . ready to issue \(10 bag\)\. Stock check done: everything is in stock and ready to issue \(no approval needed\)\.$/);
  const l = line(rid, 1);
  assert.equal(l.status, "in_stock");
  assert.equal(l.approved_by, null, "an in-stock line never needs approval");
  assert.equal(approvalMails(), 0);
  assert.equal(l.stock_qty, 10);
  assert.equal(l.stock_checked_by, h.uid("store@demo.local"));
  assert.ok(l.stock_checked_at);
  assert.equal(q.balance(cement(), JVC()), 120);
  assert.equal(q.freeStock(cement(), JVC()), 110);
  assert.equal(status(rid), "in_stock");
});

test("stockCheck: checks the asked quantity (approval comes after, only for what is bought)", () => {
  const rid = submitted([L({ qty: 50 })]);
  assert.equal(line(rid, 1).approved_qty, 50, "submit carries the asked quantity into the stock check");
  mr.stockCheck(h.store(), line(rid, 1).id, { result: "auto" });
  assert.equal(line(rid, 1).stock_qty, 50);
  assert.equal(q.freeStock(cement(), JVC()), 70);
});

test("approve: after the stock check the approver may approve less to buy than asked", () => {
  const rid = toBuy([L({ description: "Plywood 18mm", unit: "sheet", qty: 50 })], {}, 30);
  const l = line(rid, 1);
  assert.equal(l.status, "to_buy");
  assert.deepEqual([l.qty, l.approved_qty], [50, 30]);
  assert.equal(l.approved_by, h.uid(h.TEST));
  assert.ok(l.approved_at && l.to_buy_at);
});

test("stockCheck: exactly all the free stock is In Stock (free goes to 0)", () => {
  const rid = submitted([L({ qty: 120 })]);
  mr.stockCheck(h.store(), line(rid, 1).id, { result: "auto" });
  assert.equal(line(rid, 1).status, "in_stock");
  assert.equal(q.freeStock(cement(), JVC()), 0);
});

test("stockCheck: no stock, or no linked item → waiting for approval to buy; result “buy” forces it", () => {
  const rid = submitted([PLY(), L({ description: "Unknown glue", unit: "ltr" }), L()]);
  const r = mr.stockCheck(h.store(), line(rid, 1).id, { result: "auto" });
  assert.equal(r.notice, "Not in stock – waiting for approval to buy.");
  mr.stockCheck(h.store(), line(rid, 2).id, { result: "" });
  mr.stockCheck(h.store(), line(rid, 3).id, { result: "buy" });
  for (const no of [1, 2, 3]) {
    assert.equal(line(rid, no).status, "pending_approval", `line ${no}`);
    assert.equal(line(rid, no).stock_qty, null);
    assert.equal(line(rid, no).approved_by, null);
    assert.ok(line(rid, no).stock_checked_at);
  }
  assert.equal(line(rid, 2).item_id, null);
  assert.equal(q.freeStock(cement(), JVC()), 120, "a line waiting to be bought holds no stock");
  assert.equal(status(rid), "pending_approval");
});

test("stockCheck: “in stock” is refused when free stock is short or there is no item", async () => {
  const rid = submitted([REBAR(8), L({ description: "Unknown glue", unit: "ltr" })]);
  await refuses(() => mr.stockCheck(h.store(), line(rid, 1).id, { result: "in_stock" }), /^Not enough free stock: the store has 5 free, the line needs 8\.$/);
  await refuses(() => mr.stockCheck(h.store(), line(rid, 2).id, { result: "in_stock" }), /^Link the line to a stock item first\.$/);
  assert.equal(line(rid, 1).status, "approved_stock_check");
});

test("stockCheck: part in stock splits the line — stock part keeps the line, the rest is a new line waiting for approval", () => {
  const rid = submitted([L(), REBAR(8)]);
  const r = mr.stockCheck(h.store(), line(rid, 2).id, { result: "auto" });
  assert.equal(r.notice, "Split: 5 ton in stock, 3 ton to buy (new line 3, waiting for approval).");
  const a = line(rid, 2);
  const b = line(rid, 3);
  assert.equal(a.status, "in_stock");
  assert.deepEqual([a.qty, a.approved_qty, a.stock_qty], [5, 5, 5]);
  assert.equal(b.status, "pending_approval");
  assert.deepEqual([b.qty, b.approved_qty, b.stock_qty], [3, 3, null]);
  assert.equal(b.parent_line_id, a.id);
  assert.equal(b.item_id, rebar());
  assert.equal(a.approved_by, null, "the stock part needs no approval");
  assert.deepEqual([b.approved_by, b.approved_at], [null, null], "the rest still needs the one approval");
  assert.equal(b.stock_checked_by, h.uid("store@demo.local"));
  assert.equal(b.est_price, 2600);
  assert.equal(q.freeStock(rebar(), JVC()), 0);
});

test("stockCheck: split with decimals (2.5 free of 4 approved → 2.5 + 1.5)", () => {
  mr.stockMove(h.store(), { item_id: rebar(), site_id: JVC(), kind: "count", qty: 2.5, reason: "Count" });
  const rid = submitted([REBAR(4)]);
  mr.stockCheck(h.store(), line(rid, 1).id, { result: "auto" });
  assert.equal(line(rid, 1).stock_qty, 2.5);
  assert.equal(line(rid, 2).qty, 1.5);
});

test("stockCheck: split with awkward decimals keeps the total (floating point noise is not rounded)", () => {
  mr.stockMove(h.store(), { item_id: cement(), site_id: JVC(), kind: "count", qty: 0.1, reason: "Count" });
  const rid = submitted([L({ qty: 0.3 })]);
  mr.stockCheck(h.store(), line(rid, 1).id, { result: "auto" });
  const a = line(rid, 1), b = line(rid, 2);
  assert.ok(Math.abs(a.stock_qty - 0.1) < 1e-9);
  assert.ok(Math.abs(b.qty - 0.2) < 1e-9);
  assert.ok(Math.abs(a.qty + b.qty - 0.3) < 1e-9);
});

test("stockCheck: free stock counts what other open lines already hold", () => {
  const a = submitted([L({ qty: 100 })]);
  mr.stockCheck(h.store(), line(a, 1).id, { result: "auto" });
  const b = submitted([L({ qty: 100 })]);
  mr.stockCheck(h.store(), line(b, 1).id, { result: "auto" });
  assert.equal(line(b, 1).stock_qty, 20, "only 20 left free");
  assert.equal(line(b, 2).qty, 80);
  // cancelling the first frees its 100 again
  mr.cancelRequest(h.eng(), a, "Plan changed");
  assert.equal(q.freeStock(cement(), JVC()), 100);
});

test("stockCheck: stock of another store does not count", () => {
  const rid = submitted([L()], { site_id: AYL() });
  mr.stockCheck(h.store(), line(rid, 1).id, { result: "auto" });
  assert.equal(line(rid, 1).status, "pending_approval");
});

test("stockCheck: link to another stock item, or create a new one (unit of the line, reorder ≥ 0)", async () => {
  const rid = submitted([L({ description: "OPC cement", unit: "bag" }), L({ description: "Primer X", unit: "pail" }), L({ description: "Primer Y", unit: "pail" })]);
  assert.equal(line(rid, 1).item_id, null);
  mr.stockCheck(h.store(), line(rid, 1).id, { item_id: cement(), result: "auto" });
  assert.equal(line(rid, 1).item_id, cement());
  assert.equal(line(rid, 1).status, "in_stock");

  mr.stockCheck(h.store(), line(rid, 2).id, { new_item_name: "Bitumen primer", new_item_reorder: "-4", result: "auto" });
  const it = one<any>("SELECT * FROM mr_items WHERE company_id=? AND name='Bitumen primer'", h.madar)!;
  assert.equal(it.unit, "pail");
  assert.equal(it.reorder_level, 0);
  assert.equal(it.is_tool, 0);
  assert.equal(line(rid, 2).item_id, it.id);
  assert.equal(line(rid, 2).status, "pending_approval", "a new item has no stock");
  assert.ok(q.history("stock", it.id).some((x) => x.action === "Stock item created"));

  mr.stockCheck(h.store(), line(rid, 3).id, { new_item_name: "Primer Y", new_item_reorder: "7", result: "auto" });
  assert.equal(Number(val("SELECT reorder_level FROM mr_items WHERE name='Primer Y'")), 7);
});

test("stockCheck: a new item made from a tool request is a tool", () => {
  const rid = submitted([L({ description: "Laser level", unit: "pcs", qty: 1 })], { type: "tool" });
  mr.stockCheck(h.store(), line(rid, 1).id, { new_item_name: "Laser level", result: "auto" });
  assert.equal(Number(val("SELECT is_tool FROM mr_items WHERE name='Laser level'")), 1);
});

test("stockCheck: the item must belong to this company and not be hidden", async () => {
  const rid = submitted([L({ description: "OPC cement" })]);
  const other = Number(run("INSERT INTO mr_items (company_id, name, unit, created_at) VALUES (?,?,?,?)", mankhool(), "Their cement", "bag", "2026-01-01").id);
  await refuses(() => mr.stockCheck(h.store(), line(rid, 1).id, { item_id: other, result: "auto" }), /^Choose a stock item of this company\.$/);
  run("UPDATE mr_items SET hidden=1 WHERE id=?", cement());
  await refuses(() => mr.stockCheck(h.store(), line(rid, 1).id, { item_id: cement(), result: "auto" }), /Choose a stock item of this company/);
});

test("stockCheck: a refused check leaves nothing behind (new item not created)", async () => {
  const rid = submitted([L({ description: "Primer Z", unit: "pail" })]);
  const before = Number(val("SELECT COUNT(*) FROM mr_items"));
  await refuses(() => mr.stockCheck(h.store(), line(rid, 1).id, { new_item_name: "Primer Z", result: "in_stock" }), /Not enough free stock: the store has 0 free/);
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_items")), before);
  assert.equal(line(rid, 1).item_id, null);
});

test("stockCheck: only the store keeper of that site (or a manager); once; only once submitted", async () => {
  const rid = submitted();
  const id = line(rid, 1).id;
  for (const who of [h.eng(), h.acc(), h.buyer(), keeperOf("AYL")]) {
    await refuses(() => mr.stockCheck(who, id, { result: "auto" }), /^Only the store keeper of this site, or a manager, can check stock\.$/);
  }
  await refuses(() => mr.stockCheck(h.ctx("store@demo.local", mankhool()), id, { result: "auto" }), /Line not found/);
  mr.stockCheck(keeperOf("JVC"), id, { result: "auto" });
  await refuses(() => mr.stockCheck(h.store(), id, { result: "auto" }), /^Line 1 is not waiting for a stock check\.$/);
  const d = mr.saveDraft(h.eng(), null, h.header(), [L()]).id!;
  await refuses(() => mr.stockCheck(h.store(), line(d, 1).id, { result: "auto" }), /not waiting for a stock check/);
  const p = checked([PLY()]);
  assert.equal(line(p, 1).status, "pending_approval");
  await refuses(() => mr.stockCheck(h.store(), line(p, 1).id, { result: "auto" }), /not waiting for a stock check/);
  const c = submitted();
  mr.stockCheck(h.coord(), line(c, 1).id, { result: "auto" });
  const t = submitted();
  mr.stockCheck(h.test(), line(t, 1).id, { result: "auto" });
});

// ---------------------------------------------------------------- the one approval (after the stock check)
test("approve: only lines waiting for approval after the stock check; in-stock lines need none", async () => {
  const rid = submitted([L(), PLY()]);
  await refuses(() => mr.approve(h.test(), rid, [{ line_id: line(rid, 1).id, action: "approve" }]), /^Line 1 is not pending approval\.$/);
  for (const l of lines(rid)) mr.stockCheck(h.store(), l.id, { result: "auto" });
  assert.deepEqual(lines(rid).map((l) => l.status), ["in_stock", "pending_approval"]);
  await refuses(() => mr.approve(h.test(), rid, [{ line_id: line(rid, 1).id, action: "approve" }]), /^Line 1 is not pending approval\.$/);
  const r = mr.approve(h.test(), rid, [{ line_id: line(rid, 2).id, action: "approve" }]);
  assert.equal(r.next, `po:${JVC()}`, "approved lines lead straight to raising the LPO");
  assert.match(r.notice!, /^1 line\(s\) decided\. Next: raise the LPO\./);
  assert.equal(line(rid, 2).status, "to_buy");
  assert.equal(line(rid, 1).status, "in_stock");
  await refuses(() => mr.approve(h.test(), rid, [{ line_id: line(rid, 2).id, action: "approve" }]), /not pending approval/);
});

test("approve: a rejected line is Rejected; nothing approved → no LPO next", () => {
  const rid = checked([PLY()]);
  const r = mr.approve(h.test(), rid, [{ line_id: line(rid, 1).id, action: "reject", reason: "Use leftovers" }]);
  assert.equal(r.next, "");
  assert.equal(line(rid, 1).status, "rejected");
  assert.equal(line(rid, 1).reject_reason, "Use leftovers");
  assert.equal(status(rid), "rejected");
});

test("approval email: sent once, only after the LAST line is checked, and only when something is not in stock", () => {
  const rid = submitted([L(), PLY(), REBAR(8)]);
  assert.equal(approvalMails(), 0, "no approval email at submit");
  const r1 = mr.stockCheck(h.store(), line(rid, 1).id, { result: "auto" });
  const r2 = mr.stockCheck(h.store(), line(rid, 2).id, { result: "auto" });
  assert.equal(approvalMails(), 0, "line 3 is still waiting for its stock check");
  assert.doesNotMatch(r1.notice! + r2.notice!, /Stock check done/);
  const r3 = mr.stockCheck(h.store(), line(rid, 3).id, { result: "auto" });
  assert.match(r3.notice!, /Stock check done: the items not in stock went to the approver\./);
  const sent = approvalMails();
  assert.ok(sent > 0, "the approver is emailed once the whole request is checked");
  const subjects = all<any>("SELECT DISTINCT subject FROM mr_mail_log WHERE subject LIKE 'Low stock — approval to buy needed%'").map((m) => m.subject);
  assert.deepEqual(subjects, [`Low stock — approval to buy needed: ${req(rid).number} (JVC School Project)`]);
  assert.ok(req(rid).approval_sent_at, "the approval clock starts");
  mr.approve(h.test(), rid, [{ line_id: line(rid, 2).id, action: "approve" }, { line_id: line(rid, 4).id, action: "approve" }]);
  assert.equal(approvalMails(), sent, "approving sends no new approval request");
  // all in stock: no approval email at all
  const all1 = checked([L(), L({ qty: 5 })]);
  assert.ok(lines(all1).every((l) => l.status === "in_stock"));
  assert.equal(approvalMails(), sent);
});

test("approval email: a split line counts — the rest waiting for approval triggers the email when it is the last check", () => {
  const rid = submitted([REBAR(8)]);
  const r = mr.stockCheck(h.store(), line(rid, 1).id, { result: "auto" });
  assert.match(r.notice!, /^Split: .*Stock check done: the items not in stock went to the approver\./);
  assert.ok(approvalMails() > 0);
});

// ---------------------------------------------------------------- issue
test("issueLine: stock leaves the store, line Issued with its location, a GIN is made", () => {
  const rid = checked();
  const id = line(rid, 1).id;
  const r = mr.issueLine(h.store(), id, { location: "  GF slab, grid 3 " });
  const gin = `GIN-JVC-${year()}-0001`;
  assert.equal(r.notice, `Issued 10 bag to GF slab, grid 3. ${gin} created.`);
  const l = line(rid, 1);
  assert.equal(l.status, "issued");
  assert.equal(l.issued_qty, 10);
  assert.equal(l.issue_location, "GF slab, grid 3");
  assert.equal(l.issued_by, h.uid("store@demo.local"));
  assert.equal(l.expected_return, null);
  assert.equal(q.balance(cement(), JVC()), 110);
  assert.equal(q.freeStock(cement(), JVC()), 110);
  const led = all<any>("SELECT * FROM mr_stock_ledger WHERE request_line_id=?", id);
  assert.equal(led.length, 1);
  assert.equal(led[0].movement, "out");
  assert.equal(led[0].qty, -10);
  const g = one<any>("SELECT * FROM mr_gins WHERE number=?", gin)!;
  assert.equal(g.request_id, rid);
  assert.equal(g.issue_status, "full");
  const gl = one<any>("SELECT * FROM mr_gin_lines WHERE gin_id=?", g.id)!;
  assert.deepEqual([gl.qty_requested, gl.qty_issued, gl.balance], [10, 10, 0]);
  assert.equal(status(rid), "ready_to_close");
});

test("issueLine: issuing twice is refused and takes stock only once", async () => {
  const rid = checked();
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  await refuses(() => mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" }), /^Only lines that are In Stock or Delivered can be issued\.$/);
  assert.equal(q.balance(cement(), JVC()), 110);
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_gins")), 1);
});

test("issueLine: only In Stock / Delivered lines", async () => {
  const p = submitted([L(), PLY()]);
  await refuses(() => mr.issueLine(h.store(), line(p, 1).id, { location: "GF" }), /Only lines that are In Stock or Delivered/);
  mr.stockCheck(h.store(), line(p, 2).id, { result: "auto" });
  await refuses(() => mr.issueLine(h.store(), line(p, 2).id, { location: "GF" }), /Only lines that are In Stock or Delivered/);
  mr.approve(h.test(), p, [{ line_id: line(p, 2).id, action: "approve" }]);
  assert.equal(line(p, 2).status, "to_buy");
  await refuses(() => mr.issueLine(h.store(), line(p, 2).id, { location: "GF" }), /Only lines that are In Stock or Delivered/);
});

test("issueLine: location is required; only the site's store keeper or a manager; other company not found", async () => {
  const rid = checked();
  const id = line(rid, 1).id;
  for (const location of ["", "   ", null]) await refuses(() => mr.issueLine(h.store(), id, { location }), /^Say the exact unit, area or location it goes to\.$/);
  for (const who of [h.eng(), h.acc(), h.buyer(), keeperOf("AYL")]) await refuses(() => mr.issueLine(who, id, { location: "GF" }), /^Only the store keeper of this site, or a manager, can issue\.$/);
  await refuses(() => mr.issueLine(h.ctx("store@demo.local", mankhool()), id, { location: "GF" }), /Line not found/);
  assert.equal(line(rid, 1).status, "in_stock");
  mr.issueLine(keeperOf("JVC"), id, { location: "GF" });
  assert.equal(line(rid, 1).status, "issued");
});

test("issueLine: refused when the store no longer holds the stock (and no GIN number is used up)", async () => {
  const rid = checked();
  mr.stockMove(h.store(), { item_id: cement(), site_id: JVC(), kind: "count", qty: 5, reason: "Theft" });
  await refuses(() => mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" }), /^JVC Store holds only 5 bag of Cement OPC 50kg; line 1 needs 10\.$/);
  assert.equal(line(rid, 1).status, "in_stock");
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_gins")), 0);
  mr.stockMove(h.store(), { item_id: cement(), site_id: JVC(), kind: "adjust", qty: 5, reason: "Found" });
  const r = mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  assert.match(r.notice!, new RegExp(`GIN-JVC-${year()}-0001 created`));
});

test("issueLine: one line of several → GIN is partial; the last one → full", () => {
  const rid = checked([L(), REBAR(2)]);
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  assert.equal(status(rid), "in_stock");
  const g1 = one<any>("SELECT * FROM mr_gins ORDER BY id LIMIT 1")!;
  assert.equal(g1.issue_status, "partial");
  mr.issueLine(h.store(), line(rid, 2).id, { location: "1F" });
  const g2 = one<any>("SELECT * FROM mr_gins ORDER BY id DESC LIMIT 1")!;
  assert.equal(g2.issue_status, "full");
  assert.equal(g2.number, `GIN-JVC-${year()}-0002`);
  assert.equal(status(rid), "ready_to_close");
});

test("issueLine: a split line issues its stock part while the rest waits for approval to buy", () => {
  const rid = checked([REBAR(8)]);
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  assert.equal(q.balance(rebar(), JVC()), 0);
  assert.equal(one<any>("SELECT issue_status FROM mr_gins")!.issue_status, "partial");
  assert.equal(status(rid), "pending_approval");
  mr.approve(h.test(), rid, [{ line_id: line(rid, 2).id, action: "approve" }]);
  assert.equal(status(rid), "to_buy");
});

test("issueLine: part-approved line (bought less than asked) notes “approved X of Y” on the GIN", () => {
  const rid = toBuy([PLY()], {}, 6);
  delivered(rid, 1);
  assert.equal(line(rid, 1).status, "delivered");
  const before = q.balance(h.item("Plywood 18mm"), JVC());
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  const gl = one<any>("SELECT * FROM mr_gin_lines")!;
  assert.equal(gl.qty_issued, 6);
  assert.equal(gl.qty_requested, 10);
  assert.equal(gl.remarks, "approved 6 of 10");
  assert.equal(q.balance(h.item("Plywood 18mm"), JVC()), before - 6);
});

test("issueLine: decimals leave the exact remainder", () => {
  const rid = checked([L({ qty: 2.75 })]);
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  assert.equal(q.balance(cement(), JVC()), 117.25);
});

test("issueLine: a tool needs an expected return date, not in the past → Tools Out", async () => {
  const rid = checked([VIB(1)], { type: "tool" });
  const id = line(rid, 1).id;
  await refuses(() => mr.issueLine(h.store(), id, { location: "Roof" }), /^A tool needs an expected return date\.$/);
  await refuses(() => mr.issueLine(h.store(), id, { location: "Roof", expected_return: daysFromToday(-1) }), /^The expected return date cannot be in the past\.$/);
  mr.issueLine(h.store(), id, { location: "Roof", expected_return: today() });
  const l = line(rid, 1);
  assert.equal(l.status, "tools_out");
  assert.equal(l.expected_return, today());
  assert.equal(q.balance(h.item("Concrete vibrator"), JVC()), 1);
  assert.equal(status(rid), "tools_out");
  assert.equal(one<any>("SELECT issue_status FROM mr_gins")!.issue_status, "full", "a tool out is not an open line for the GIN");
});

// ---------------------------------------------------------------- tool returns
function toolOut(qty = 1) {
  const rid = checked([VIB(qty)], { type: "tool" });
  mr.issueLine(h.store(), line(rid, 1).id, { location: "Roof", expected_return: daysFromToday(2) });
  return rid;
}

test("returnTool: back into stock as “return”, on time, condition kept", () => {
  const rid = toolOut(2);
  const vib = h.item("Concrete vibrator");
  assert.equal(q.balance(vib, JVC()), 0);
  const r = mr.returnTool(h.store(), line(rid, 1).id, { condition: " Good " });
  assert.equal(r.notice, "Tool returned.");
  const l = line(rid, 1);
  assert.equal(l.status, "returned");
  assert.equal(l.return_condition, "Good");
  assert.equal(l.return_late, 0);
  assert.ok(l.returned_at);
  assert.equal(q.balance(vib, JVC()), 2);
  const led = all<any>("SELECT * FROM mr_stock_ledger WHERE request_line_id=? ORDER BY id", line(rid, 1).id);
  assert.deepEqual(led.map((x) => [x.movement, x.qty]), [["out", -2], ["return", 2]]);
  assert.equal(status(rid), "ready_to_close");
});

test("returnTool: not put back into stock when restock is off (broken tool)", () => {
  for (const restock of ["0", "false", "no"]) {
    const rid = toolOut();
    const before = q.balance(h.item("Concrete vibrator"), JVC());
    mr.returnTool(h.store(), line(rid, 1).id, { condition: "Broken", restock });
    assert.equal(line(rid, 1).status, "returned");
    assert.equal(q.balance(h.item("Concrete vibrator"), JVC()), before, restock);
    assert.match(q.history("request", rid).at(-1).note, /not put back into stock/);
    mr.stockMove(h.store(), { item_id: h.item("Concrete vibrator"), site_id: JVC(), kind: "adjust", qty: 1, reason: "Repaired" });
  }
});

test("returnTool: after the due date it is logged as late", () => {
  const rid = toolOut();
  run("UPDATE mr_request_lines SET expected_return=? WHERE id=?", daysFromToday(-3), line(rid, 1).id);
  const r = mr.returnTool(h.store(), line(rid, 1).id, { condition: "Dirty" });
  assert.equal(r.notice, "Tool returned (late).");
  assert.equal(line(rid, 1).return_late, 1);
  const hist = q.history("request", rid).at(-1);
  assert.equal(hist.action, "Line 1 tool returned LATE");
  assert.match(hist.note, new RegExp(`was due ${daysFromToday(-3)}`));
});

test("returnTool: returned on the due date is not late", () => {
  const rid = toolOut();
  run("UPDATE mr_request_lines SET expected_return=? WHERE id=?", today(), line(rid, 1).id);
  mr.returnTool(h.store(), line(rid, 1).id, { condition: "Good" });
  assert.equal(line(rid, 1).return_late, 0);
});

test("returnTool: refusals — condition, not out, twice, wrong person, other company", async () => {
  const rid = toolOut();
  const id = line(rid, 1).id;
  await refuses(() => mr.returnTool(h.store(), id, { condition: "" }), /^Log the condition the tool came back in\.$/);
  for (const who of [h.eng(), h.acc(), keeperOf("AYL")]) await refuses(() => mr.returnTool(who, id, { condition: "Good" }), /^Only the store keeper of this site, or a manager, can log a return\.$/);
  await refuses(() => mr.returnTool(h.ctx("store@demo.local", mankhool()), id, { condition: "Good" }), /Line not found/);
  mr.returnTool(h.coord(), id, { condition: "Good" });
  await refuses(() => mr.returnTool(h.store(), id, { condition: "Good" }), /^This tool is not out\.$/);
  assert.equal(q.balance(h.item("Concrete vibrator"), JVC()), 2, "returned into stock only once");
  const m = checked();
  await refuses(() => mr.returnTool(h.store(), line(m, 1).id, { condition: "Good" }), /This tool is not out/);
});

// ---------------------------------------------------------------- close
test("closeRequest: when every line is issued → Closed, stamped; twice is refused", async () => {
  const rid = checked([L(), REBAR(2)]);
  for (const no of [1, 2]) mr.issueLine(h.store(), line(rid, no).id, { location: `Grid ${no}` });
  const r = mr.closeRequest(h.store(), rid);
  assert.equal(r.notice, `${req(rid).number} closed.`);
  assert.ok(req(rid).closed_at);
  assert.equal(req(rid).closed_by, h.uid("store@demo.local"));
  assert.equal(status(rid), "closed");
  await refuses(() => mr.closeRequest(h.store(), rid), /^Already closed\.$/);
  await refuses(() => mr.cancelRequest(h.eng(), rid, "x"), /already closed or cancelled/);
});

test("closeRequest: issued + rejected lines can close; returned tools can close", () => {
  const rid = checked([L(), PLY()]);
  mr.approve(h.test(), rid, [{ line_id: line(rid, 2).id, action: "reject" }]);
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  mr.closeRequest(h.coord(), rid);
  assert.equal(status(rid), "closed");
  const t = toolOut();
  mr.returnTool(h.store(), line(t, 1).id, { condition: "Good" });
  mr.closeRequest(keeperOf("JVC"), t);
  assert.equal(status(t), "closed");
});

test("closeRequest: refused while a line still waits for stock check, approval, LPO or delivery (names them), or a tool is out", async () => {
  const s = submitted([L(), PLY()]);
  await refuses(() => mr.closeRequest(h.store(), s), /^Line 1, 2 is still on its way \(tools out, or waiting for stock check, approval, LPO or delivery\)\. Lines in the store can stay there; the rest must finish first\.$/);
  const rid = checked([L(), REBAR(2), PLY()]);
  await refuses(() => mr.closeRequest(h.store(), rid), /^Line 3 is still on its way/);
  mr.approve(h.test(), rid, [{ line_id: line(rid, 3).id, action: "approve" }]);
  await refuses(() => mr.closeRequest(h.store(), rid), /^Line 3 is still on its way/);
  const po = mr.createPo(h.coord(), { site_id: JVC(), supplier_id: supplier() }, [{ request_line_id: line(rid, 3).id, qty: 10, unit_price: 20 }]).id!;
  assert.equal(line(rid, 3).status, "po_raised");
  await refuses(() => mr.closeRequest(h.store(), rid), /^Line 3 is still on its way/);
  mr.receive(h.store(), po, { location: "Yard" }, [{ po_line_id: q.getPoLines(po)[0].id, qty: 4 }]);
  assert.equal(line(rid, 3).status, "partially_delivered");
  await refuses(() => mr.closeRequest(h.store(), rid), /^Line 3 is still on its way/);
  assert.equal(req(rid).closed_at, null);
  const t = toolOut();
  await refuses(() => mr.closeRequest(h.store(), t), /^Line 1 is still on its way/);
});

test("closeRequest: issuing is optional — in-stock lines close as Kept in store and their reserved stock is free again", () => {
  const rid = checked([L({ qty: 30 }), REBAR(2)]);
  assert.equal(q.freeStock(cement(), JVC()), 90);
  assert.equal(q.freeStock(rebar(), JVC()), 3);
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  assert.equal(status(rid), "in_stock");
  assert.equal(q.closable(req(rid), lines(rid)), true);
  const r = mr.closeRequest(h.store(), rid);
  assert.equal(r.notice, `${req(rid).number} closed. 1 line(s) not issued stay in JVC Store.`);
  assert.equal(line(rid, 1).status, "issued");
  assert.equal(line(rid, 2).status, "kept_in_store");
  assert.equal(q.balance(rebar(), JVC()), 5, "the kept goods never left the store");
  assert.equal(q.freeStock(rebar(), JVC()), 5, "and are no longer held for this request");
  assert.equal(status(rid), "closed");
  assert.ok(q.history("request", rid).some((x) => x.action === "Line 2 kept in store"));
  assert.match(q.history("request", rid).at(-1).note, /1 line\(s\) not issued, kept in store/);
});

test("closeRequest: nothing issued at all — every in-stock line is kept in store", () => {
  const rid = checked([L(), REBAR(2)]);
  mr.closeRequest(h.coord(), rid);
  assert.deepEqual(lines(rid).map((l) => l.status), ["kept_in_store", "kept_in_store"]);
  assert.equal(q.freeStock(cement(), JVC()), 120);
  assert.equal(q.freeStock(rebar(), JVC()), 5);
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_gins")), 0);
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_stock_ledger WHERE request_line_id IS NOT NULL")), 0);
});

test("closeRequest: delivered goods not issued are kept in store, and become free stock", () => {
  const rid = toBuy([PLY()]);
  delivered(rid, 1);
  const ply = h.item("Plywood 18mm");
  const bal = q.balance(ply, JVC());
  assert.equal(q.freeStock(ply, JVC()), bal - 10, "held for the line while the request is open");
  mr.closeRequest(h.store(), rid);
  assert.equal(line(rid, 1).status, "kept_in_store");
  assert.equal(q.balance(ply, JVC()), bal);
  assert.equal(q.freeStock(ply, JVC()), bal);
  assert.equal(status(rid), "closed");
});

test("kept-in-store lines are final and committed: the closed request cannot be cancelled; the freed stock serves a new request", async () => {
  const rid = checked([REBAR(5)]);
  assert.equal(q.freeStock(rebar(), JVC()), 0);
  mr.closeRequest(h.store(), rid);
  assert.ok(q.FINAL_LINE.includes("kept_in_store") && q.COMMITTED_LINE.includes("kept_in_store"));
  await refuses(() => mr.cancelRequest(h.eng(), rid, "x"), /already closed or cancelled/);
  const next = checked([REBAR(5)]);
  assert.equal(line(next, 1).status, "in_stock");
});

test("closeRequest: every issued line must carry its location", async () => {
  const rid = checked();
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  run("UPDATE mr_request_lines SET issue_location='  ' WHERE id=?", line(rid, 1).id);
  await refuses(() => mr.closeRequest(h.store(), rid), /^Every issued line must have its exact location\.$/);
});

test("closeRequest: refusals — draft, wrong person, other company", async () => {
  const d = mr.saveDraft(h.eng(), null, h.header(), [L()]).id!;
  await refuses(() => mr.closeRequest(h.store(), d), /^A draft cannot be closed\.$/);
  const rid = checked();
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  for (const who of [h.eng(), h.acc(), h.buyer(), keeperOf("AYL")]) await refuses(() => mr.closeRequest(who, rid), /^Only the store keeper or a manager can close a request\.$/);
  await refuses(() => mr.closeRequest(h.ctx("store@demo.local", mankhool()), rid), /Request not found/);
  assert.equal(req(rid).closed_at, null);
});

test("closeRequest: a cancelled request is not closed (UI offers Close only when ready to close)",
  async () => {
    const rid = submitted();
    mr.cancelRequest(h.eng(), rid, "Not needed");
    await refuses(() => mr.closeRequest(h.store(), rid), /./);
    assert.equal(status(rid), "cancelled");
  });

test("closeRequest: an all-rejected request is not closed (UI offers Close only when ready to close)",
  async () => {
    const rid = checked([PLY()]);
    mr.approve(h.test(), rid, [{ line_id: line(rid, 1).id, action: "reject" }]);
    await refuses(() => mr.closeRequest(h.store(), rid), /./);
    assert.equal(status(rid), "rejected");
  });

test("whole store flow status: submitted → stock check → split (in stock + waiting approval) → issue part → approve → to buy", () => {
  const rid = submitted([L(), REBAR(8)]);
  assert.equal(status(rid), "approved_stock_check");
  mr.stockCheck(h.store(), line(rid, 1).id, { result: "auto" });
  assert.equal(status(rid), "approved_stock_check");
  mr.stockCheck(h.store(), line(rid, 2).id, { result: "auto" });
  assert.equal(status(rid), "pending_approval");
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  mr.issueLine(h.store(), line(rid, 2).id, { location: "GF" });
  assert.equal(status(rid), "pending_approval");
  mr.approve(h.test(), rid, [{ line_id: line(rid, 3).id, action: "approve" }]);
  assert.equal(status(rid), "to_buy");
  // the to-buy line goes on through the PO side (tested elsewhere)
});

test("stockCheck: a line cannot be linked to an item of the other kind (material ↔ tool)", async () => {
  const rid = submitted([L({ description: "OPC cement" })]);
  await refuses(() => mr.stockCheck(h.store(), line(rid, 1).id, { item_id: h.item("Concrete vibrator"), result: "auto" }),
    /^Concrete vibrator is a tool, but line 1 asks for a material\. Amend the line to the right item first\.$/);
  assert.equal(line(rid, 1).item_id, null);
});

test("issue on a Material + Tools request: only the tool line needs a return date", async () => {
  const rid = submitted([L(), VIB(1)], { type: "mixed" });
  for (const l of lines(rid)) mr.stockCheck(h.store(), l.id, { result: "auto" });
  mr.issueLine(h.store(), line(rid, 1).id, { location: "GF" });
  assert.equal(line(rid, 1).status, "issued");
  await refuses(() => mr.issueLine(h.store(), line(rid, 2).id, { location: "GF" }), /A tool needs an expected return date/);
  mr.issueLine(h.store(), line(rid, 2).id, { location: "GF", expected_return: daysFromToday(1) });
  assert.equal(line(rid, 2).status, "tools_out");
  assert.equal(status(rid), "tools_out");
});

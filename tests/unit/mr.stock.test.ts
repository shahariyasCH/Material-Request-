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
const lines = async (rid: number) => await q.getLines(rid);
const line = async (rid: number, no: number) => (await lines(rid)).find((l) => l.line_no === no)!;
const req = async (rid: number) => await q.getRequest(rid, h.madar);
const status = async (rid: number) => q.requestStatus(await req(rid), await lines(rid));
/** Submitted: every line goes straight to the stock check (no approval first). */
const submitted = async (ls: mr.LineIn[] = [L()], o: Record<string, unknown> = {}) => {
  const id = (await mr.saveDraft(await h.eng(), null, h.header(o), ls)).id!;
  await mr.submitRequest(await h.eng(), id);
  return id;
};
/** Stock checked: in-stock lines are ready to issue; the rest waits for the one approval to buy. */
const checked = async (ls: mr.LineIn[] = [L()], o: Record<string, unknown> = {}) => {
  const id = await submitted(ls, o);
  for (const l of await lines(id)) await mr.stockCheck(await h.store(), l.id, { result: "auto" });
  return id;
};
/** Stock checked, then every line waiting for approval is approved to buy (optionally less than asked). */
const toBuy = async (ls: mr.LineIn[] = [PLY()], o: Record<string, unknown> = {}, qty?: unknown) => {
  const id = await checked(ls, o);
  const waiting = (await lines(id)).filter((l) => l.status === "pending_approval");
  if (waiting.length) await mr.approve(await h.test(), id, waiting.map((l) => ({ line_id: l.id, action: "approve" as const, qty })));
  return id;
};
const approvalMails = async () => Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE subject LIKE 'Low stock — approval to buy needed%'"));
const supplier = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Gulf Steel Trading'", h.madar));
/** An approved line on an LPO (no second approval), received in full: Delivered, waiting in the store. */
async function delivered(rid: number, no: number) {
  const l = await line(rid, no);
  const po = (await mr.createPo(await h.coord(), { site_id: await JVC(), supplier_id: await supplier() }, [{ request_line_id: l.id, qty: l.approved_qty, unit_price: 20 }])).id!;
  await mr.receive(await h.store(), po, { location: "Yard" }, [{ po_line_id: (await q.getPoLines(po))[0].id, qty: l.approved_qty }]);
  return po;
}
const cement = async () => await h.item("Cement OPC 50kg");
const rebar = async () => await h.item("Steel rebar 12mm");
const JVC = async () => await h.site("JVC");
const AYL = async () => await h.site("AYL");
const mankhool = async () => await h.company("AL MANKHOOL");
/** A store keeper of one store only. */
async function keeperOf(code: string) {
  const email = `keeper-${code.toLowerCase()}@demo.local`;
  if (!await val("SELECT id FROM users WHERE email=?", email)) {
    const id = (await mr.createUser(await h.test(), { name: `Keeper ${code}`, email, password: "secret12", phone: "0501234567" })).id!;
    await mr.addRole(await h.test(), id, "store_keeper", await h.site(code));
  }
  return await h.ctx(email);
}

// ---------------------------------------------------------------- stock check
test("stockCheck: enough free stock → In Stock for the asked quantity, no approval; nothing leaves the store yet", async () => {
  const rid = await submitted();
  assert.equal((await line(rid, 1)).status, "approved_stock_check");
  const r = await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  assert.match(r.notice!, /^In Stock . ready to issue \(10 bag\)\. Stock check done: everything is in stock and ready to issue \(no approval needed\)\.$/);
  const l = await line(rid, 1);
  assert.equal(l.status, "in_stock");
  assert.equal(l.approved_by, null, "an in-stock line never needs approval");
  assert.equal(await approvalMails(), 0);
  assert.equal(l.stock_qty, 10);
  assert.equal(l.stock_checked_by, await h.uid("store@demo.local"));
  assert.ok(l.stock_checked_at);
  assert.equal(await q.balance(await cement(), await JVC()), 120);
  assert.equal(await q.freeStock(await cement(), await JVC()), 110);
  assert.equal(await status(rid), "in_stock");
});

test("stockCheck: checks the asked quantity (approval comes after, only for what is bought)", async () => {
  const rid = await submitted([L({ qty: 50 })]);
  assert.equal((await line(rid, 1)).approved_qty, 50, "submit carries the asked quantity into the stock check");
  await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  assert.equal((await line(rid, 1)).stock_qty, 50);
  assert.equal(await q.freeStock(await cement(), await JVC()), 70);
});

test("approve: after the stock check the approver may approve less to buy than asked", async () => {
  const rid = await toBuy([L({ description: "Plywood 18mm", unit: "sheet", qty: 50 })], {}, 30);
  const l = await line(rid, 1);
  assert.equal(l.status, "to_buy");
  assert.deepEqual([l.qty, l.approved_qty], [50, 30]);
  assert.equal(l.approved_by, await h.uid(h.TEST));
  assert.ok(l.approved_at && l.to_buy_at);
});

test("stockCheck: exactly all the free stock is In Stock (free goes to 0)", async () => {
  const rid = await submitted([L({ qty: 120 })]);
  await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  assert.equal((await line(rid, 1)).status, "in_stock");
  assert.equal(await q.freeStock(await cement(), await JVC()), 0);
});

test("stockCheck: no stock, or no linked item → waiting for approval to buy; result “buy” forces it", async () => {
  const rid = await submitted([PLY(), L({ description: "Unknown glue", unit: "ltr" }), L()]);
  const r = await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  assert.equal(r.notice, "Not in stock – waiting for approval to buy.");
  await mr.stockCheck(await h.store(), (await line(rid, 2)).id, { result: "" });
  await mr.stockCheck(await h.store(), (await line(rid, 3)).id, { result: "buy" });
  for (const no of [1, 2, 3]) {
    assert.equal((await line(rid, no)).status, "pending_approval", `line ${no}`);
    assert.equal((await line(rid, no)).stock_qty, null);
    assert.equal((await line(rid, no)).approved_by, null);
    assert.ok((await line(rid, no)).stock_checked_at);
  }
  assert.equal((await line(rid, 2)).item_id, null);
  assert.equal(await q.freeStock(await cement(), await JVC()), 120, "a line waiting to be bought holds no stock");
  assert.equal(await status(rid), "pending_approval");
});

test("stockCheck: “in stock” is refused when free stock is short or there is no item", async () => {
  const rid = await submitted([REBAR(8), L({ description: "Unknown glue", unit: "ltr" })]);
  await refuses(async () => await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "in_stock" }), /^Not enough free stock: the store has 5 free, the line needs 8\.$/);
  await refuses(async () => await mr.stockCheck(await h.store(), (await line(rid, 2)).id, { result: "in_stock" }), /^Link the line to a stock item first\.$/);
  assert.equal((await line(rid, 1)).status, "approved_stock_check");
});

test("stockCheck: part in stock splits the line — stock part keeps the line, the rest is a new line waiting for approval", async () => {
  const rid = await submitted([L(), REBAR(8)]);
  const r = await mr.stockCheck(await h.store(), (await line(rid, 2)).id, { result: "auto" });
  assert.equal(r.notice, "Split: 5 ton in stock, 3 ton to buy (new line 3, waiting for approval).");
  const a = await line(rid, 2);
  const b = await line(rid, 3);
  assert.equal(a.status, "in_stock");
  assert.deepEqual([a.qty, a.approved_qty, a.stock_qty], [5, 5, 5]);
  assert.equal(b.status, "pending_approval");
  assert.deepEqual([b.qty, b.approved_qty, b.stock_qty], [3, 3, null]);
  assert.equal(b.parent_line_id, a.id);
  assert.equal(b.item_id, await rebar());
  assert.equal(a.approved_by, null, "the stock part needs no approval");
  assert.deepEqual([b.approved_by, b.approved_at], [null, null], "the rest still needs the one approval");
  assert.equal(b.stock_checked_by, await h.uid("store@demo.local"));
  assert.equal(b.est_price, 2600);
  assert.equal(await q.freeStock(await rebar(), await JVC()), 0);
});

test("stockCheck: split with decimals (2.5 free of 4 approved → 2.5 + 1.5)", async () => {
  await mr.stockMove(await h.store(), { item_id: await rebar(), site_id: await JVC(), kind: "count", qty: 2.5, reason: "Count" });
  const rid = await submitted([REBAR(4)]);
  await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  assert.equal((await line(rid, 1)).stock_qty, 2.5);
  assert.equal((await line(rid, 2)).qty, 1.5);
});

test("stockCheck: split with awkward decimals keeps the total (floating point noise is not rounded)", async () => {
  await mr.stockMove(await h.store(), { item_id: await cement(), site_id: await JVC(), kind: "count", qty: 0.1, reason: "Count" });
  const rid = await submitted([L({ qty: 0.3 })]);
  await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  const a = await line(rid, 1), b = await line(rid, 2);
  assert.ok(Math.abs(a.stock_qty - 0.1) < 1e-9);
  assert.ok(Math.abs(b.qty - 0.2) < 1e-9);
  assert.ok(Math.abs(a.qty + b.qty - 0.3) < 1e-9);
});

test("stockCheck: free stock counts what other open lines already hold", async () => {
  const a = await submitted([L({ qty: 100 })]);
  await mr.stockCheck(await h.store(), (await line(a, 1)).id, { result: "auto" });
  const b = await submitted([L({ qty: 100 })]);
  await mr.stockCheck(await h.store(), (await line(b, 1)).id, { result: "auto" });
  assert.equal((await line(b, 1)).stock_qty, 20, "only 20 left free");
  assert.equal((await line(b, 2)).qty, 80);
  // cancelling the first frees its 100 again
  await mr.cancelRequest(await h.eng(), a, "Plan changed");
  assert.equal(await q.freeStock(await cement(), await JVC()), 100);
});

test("stockCheck: stock of another store does not count", async () => {
  const rid = await submitted([L()], { site_id: await AYL() });
  await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  assert.equal((await line(rid, 1)).status, "pending_approval");
});

test("stockCheck: link to another stock item, or create a new one (unit of the line, reorder ≥ 0)", async () => {
  const rid = await submitted([L({ description: "OPC cement", unit: "bag" }), L({ description: "Primer X", unit: "pail" }), L({ description: "Primer Y", unit: "pail" })]);
  assert.equal((await line(rid, 1)).item_id, null);
  await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { item_id: await cement(), result: "auto" });
  assert.equal((await line(rid, 1)).item_id, await cement());
  assert.equal((await line(rid, 1)).status, "in_stock");

  await mr.stockCheck(await h.store(), (await line(rid, 2)).id, { new_item_name: "Bitumen primer", new_item_reorder: "-4", result: "auto" });
  const it = (await one<any>("SELECT * FROM mr_items WHERE company_id=? AND name='Bitumen primer'", h.madar))!;
  assert.equal(it.unit, "pail");
  assert.equal(it.reorder_level, 0);
  assert.equal(it.is_tool, 0);
  assert.equal((await line(rid, 2)).item_id, it.id);
  assert.equal((await line(rid, 2)).status, "pending_approval", "a new item has no stock");
  assert.ok((await q.history("stock", it.id)).some((x) => x.action === "Stock item created"));

  await mr.stockCheck(await h.store(), (await line(rid, 3)).id, { new_item_name: "Primer Y", new_item_reorder: "7", result: "auto" });
  assert.equal(Number(await val("SELECT reorder_level FROM mr_items WHERE name='Primer Y'")), 7);
});

test("stockCheck: a new item made from a tool request is a tool", async () => {
  const rid = await submitted([L({ description: "Laser level", unit: "pcs", qty: 1 })], { type: "tool" });
  await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { new_item_name: "Laser level", result: "auto" });
  assert.equal(Number(await val("SELECT is_tool FROM mr_items WHERE name='Laser level'")), 1);
});

test("stockCheck: the item must belong to this company and not be hidden", async () => {
  const rid = await submitted([L({ description: "OPC cement" })]);
  const other = Number((await run("INSERT INTO mr_items (company_id, name, unit, created_at) VALUES (?,?,?,?)", await mankhool(), "Their cement", "bag", "2026-01-01")).id);
  await refuses(async () => await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { item_id: other, result: "auto" }), /^Choose a stock item of this company\.$/);
  await run("UPDATE mr_items SET hidden=1 WHERE id=?", await cement());
  await refuses(async () => await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { item_id: await cement(), result: "auto" }), /Choose a stock item of this company/);
});

test("stockCheck: a refused check leaves nothing behind (new item not created)", async () => {
  const rid = await submitted([L({ description: "Primer Z", unit: "pail" })]);
  const before = Number(await val("SELECT COUNT(*) FROM mr_items"));
  await refuses(async () => await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { new_item_name: "Primer Z", result: "in_stock" }), /Not enough free stock: the store has 0 free/);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_items")), before);
  assert.equal((await line(rid, 1)).item_id, null);
});

test("stockCheck: only the store keeper of that site (or a manager); once; only once submitted", async () => {
  const rid = await submitted();
  const id = (await line(rid, 1)).id;
  for (const who of [await h.eng(), await h.acc(), await h.buyer(), await keeperOf("AYL")]) {
    await refuses(async () => await mr.stockCheck(who, id, { result: "auto" }), /^Only the store keeper of this site, or a manager, can check stock\.$/);
  }
  await refuses(async () => await mr.stockCheck(await h.ctx("store@demo.local", await mankhool()), id, { result: "auto" }), /Line not found/);
  await mr.stockCheck(await keeperOf("JVC"), id, { result: "auto" });
  await refuses(async () => await mr.stockCheck(await h.store(), id, { result: "auto" }), /^Line 1 is not waiting for a stock check\.$/);
  const d = (await mr.saveDraft(await h.eng(), null, h.header(), [L()])).id!;
  await refuses(async () => await mr.stockCheck(await h.store(), (await line(d, 1)).id, { result: "auto" }), /not waiting for a stock check/);
  const p = await checked([PLY()]);
  assert.equal((await line(p, 1)).status, "pending_approval");
  await refuses(async () => await mr.stockCheck(await h.store(), (await line(p, 1)).id, { result: "auto" }), /not waiting for a stock check/);
  const c = await submitted();
  await mr.stockCheck(await h.coord(), (await line(c, 1)).id, { result: "auto" });
  const t = await submitted();
  await mr.stockCheck(await h.test(), (await line(t, 1)).id, { result: "auto" });
});

// ---------------------------------------------------------------- the one approval (after the stock check)
test("approve: only lines waiting for approval after the stock check; in-stock lines need none", async () => {
  const rid = await submitted([L(), PLY()]);
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]), /^Line 1 is not pending approval\.$/);
  for (const l of await lines(rid)) await mr.stockCheck(await h.store(), l.id, { result: "auto" });
  assert.deepEqual((await lines(rid)).map((l) => l.status), ["in_stock", "pending_approval"]);
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]), /^Line 1 is not pending approval\.$/);
  const r = await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 2)).id, action: "approve" }]);
  assert.equal(r.next, `po:${await JVC()}`, "approved lines lead straight to raising the LPO");
  assert.match(r.notice!, /^1 line\(s\) decided\. Next: raise the LPO\./);
  assert.equal((await line(rid, 2)).status, "to_buy");
  assert.equal((await line(rid, 1)).status, "in_stock");
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 2)).id, action: "approve" }]), /not pending approval/);
});

test("approve: a rejected line is Rejected; nothing approved → no LPO next", async () => {
  const rid = await checked([PLY()]);
  const r = await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "reject", reason: "Use leftovers" }]);
  assert.equal(r.next, "");
  assert.equal((await line(rid, 1)).status, "rejected");
  assert.equal((await line(rid, 1)).reject_reason, "Use leftovers");
  assert.equal(await status(rid), "rejected");
});

test("approval email: sent once, only after the LAST line is checked, and only when something is not in stock", async () => {
  const rid = await submitted([L(), PLY(), REBAR(8)]);
  assert.equal(await approvalMails(), 0, "no approval email at submit");
  const r1 = await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  const r2 = await mr.stockCheck(await h.store(), (await line(rid, 2)).id, { result: "auto" });
  assert.equal(await approvalMails(), 0, "line 3 is still waiting for its stock check");
  assert.doesNotMatch(r1.notice! + r2.notice!, /Stock check done/);
  const r3 = await mr.stockCheck(await h.store(), (await line(rid, 3)).id, { result: "auto" });
  assert.match(r3.notice!, /Stock check done: the items not in stock went to the approver\./);
  const sent = await approvalMails();
  assert.ok(sent > 0, "the approver is emailed once the whole request is checked");
  const subjects = (await all<any>("SELECT DISTINCT subject FROM mr_mail_log WHERE subject LIKE 'Low stock — approval to buy needed%'")).map((m) => m.subject);
  assert.deepEqual(subjects, [`Low stock — approval to buy needed: ${(await req(rid)).number} (JVC School Project)`]);
  assert.ok((await req(rid)).approval_sent_at, "the approval clock starts");
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 2)).id, action: "approve" }, { line_id: (await line(rid, 4)).id, action: "approve" }]);
  assert.equal(await approvalMails(), sent, "approving sends no new approval request");
  // all in stock: no approval email at all
  const all1 = await checked([L(), L({ qty: 5 })]);
  assert.ok((await lines(all1)).every((l) => l.status === "in_stock"));
  assert.equal(await approvalMails(), sent);
});

test("approval email: a split line counts — the rest waiting for approval triggers the email when it is the last check", async () => {
  const rid = await submitted([REBAR(8)]);
  const r = await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  assert.match(r.notice!, /^Split: .*Stock check done: the items not in stock went to the approver\./);
  assert.ok(await approvalMails() > 0);
});

// ---------------------------------------------------------------- issue
test("issueLine: stock leaves the store, line Issued with its location, a GIN is made", async () => {
  const rid = await checked();
  const id = (await line(rid, 1)).id;
  const r = await mr.issueLine(await h.store(), id, { location: "  GF slab, grid 3 " });
  const gin = `GIN-JVC-${year()}-0001`;
  assert.equal(r.notice, `Issued 10 bag to GF slab, grid 3. ${gin} created.`);
  const l = await line(rid, 1);
  assert.equal(l.status, "issued");
  assert.equal(l.issued_qty, 10);
  assert.equal(l.issue_location, "GF slab, grid 3");
  assert.equal(l.issued_by, await h.uid("store@demo.local"));
  assert.equal(l.expected_return, null);
  assert.equal(await q.balance(await cement(), await JVC()), 110);
  assert.equal(await q.freeStock(await cement(), await JVC()), 110);
  const led = await all<any>("SELECT * FROM mr_stock_ledger WHERE request_line_id=?", id);
  assert.equal(led.length, 1);
  assert.equal(led[0].movement, "out");
  assert.equal(led[0].qty, -10);
  const g = (await one<any>("SELECT * FROM mr_gins WHERE number=?", gin))!;
  assert.equal(g.request_id, rid);
  assert.equal(g.issue_status, "full");
  const gl = (await one<any>("SELECT * FROM mr_gin_lines WHERE gin_id=?", g.id))!;
  assert.deepEqual([gl.qty_requested, gl.qty_issued, gl.balance], [10, 10, 0]);
  assert.equal(await status(rid), "ready_to_close");
});

test("issueLine: issuing twice is refused and takes stock only once", async () => {
  const rid = await checked();
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  await refuses(async () => await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" }), /^Only lines that are In Stock or Delivered can be issued\.$/);
  assert.equal(await q.balance(await cement(), await JVC()), 110);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_gins")), 1);
});

test("issueLine: only In Stock / Delivered lines", async () => {
  const p = await submitted([L(), PLY()]);
  await refuses(async () => await mr.issueLine(await h.store(), (await line(p, 1)).id, { location: "GF" }), /Only lines that are In Stock or Delivered/);
  await mr.stockCheck(await h.store(), (await line(p, 2)).id, { result: "auto" });
  await refuses(async () => await mr.issueLine(await h.store(), (await line(p, 2)).id, { location: "GF" }), /Only lines that are In Stock or Delivered/);
  await mr.approve(await h.test(), p, [{ line_id: (await line(p, 2)).id, action: "approve" }]);
  assert.equal((await line(p, 2)).status, "to_buy");
  await refuses(async () => await mr.issueLine(await h.store(), (await line(p, 2)).id, { location: "GF" }), /Only lines that are In Stock or Delivered/);
});

test("issueLine: location is required; only the site's store keeper or a manager; other company not found", async () => {
  const rid = await checked();
  const id = (await line(rid, 1)).id;
  for (const location of ["", "   ", null]) await refuses(async () => await mr.issueLine(await h.store(), id, { location }), /^Say the exact unit, area or location it goes to\.$/);
  for (const who of [await h.eng(), await h.acc(), await h.buyer(), await keeperOf("AYL")]) await refuses(async () => await mr.issueLine(who, id, { location: "GF" }), /^Only the store keeper of this site, or a manager, can issue\.$/);
  await refuses(async () => await mr.issueLine(await h.ctx("store@demo.local", await mankhool()), id, { location: "GF" }), /Line not found/);
  assert.equal((await line(rid, 1)).status, "in_stock");
  await mr.issueLine(await keeperOf("JVC"), id, { location: "GF" });
  assert.equal((await line(rid, 1)).status, "issued");
});

test("issueLine: refused when the store no longer holds the stock (and no GIN number is used up)", async () => {
  const rid = await checked();
  await mr.stockMove(await h.store(), { item_id: await cement(), site_id: await JVC(), kind: "count", qty: 5, reason: "Theft" });
  await refuses(async () => await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" }), /^JVC Store holds only 5 bag of Cement OPC 50kg; line 1 needs 10\.$/);
  assert.equal((await line(rid, 1)).status, "in_stock");
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_gins")), 0);
  await mr.stockMove(await h.store(), { item_id: await cement(), site_id: await JVC(), kind: "adjust", qty: 5, reason: "Found" });
  const r = await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  assert.match(r.notice!, new RegExp(`GIN-JVC-${year()}-0001 created`));
});

test("issueLine: one line of several → GIN is partial; the last one → full", async () => {
  const rid = await checked([L(), REBAR(2)]);
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  assert.equal(await status(rid), "in_stock");
  const g1 = (await one<any>("SELECT * FROM mr_gins ORDER BY id LIMIT 1"))!;
  assert.equal(g1.issue_status, "partial");
  await mr.issueLine(await h.store(), (await line(rid, 2)).id, { location: "1F" });
  const g2 = (await one<any>("SELECT * FROM mr_gins ORDER BY id DESC LIMIT 1"))!;
  assert.equal(g2.issue_status, "full");
  assert.equal(g2.number, `GIN-JVC-${year()}-0002`);
  assert.equal(await status(rid), "ready_to_close");
});

test("issueLine: a split line issues its stock part while the rest waits for approval to buy", async () => {
  const rid = await checked([REBAR(8)]);
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  assert.equal(await q.balance(await rebar(), await JVC()), 0);
  assert.equal((await one<any>("SELECT issue_status FROM mr_gins"))!.issue_status, "partial");
  assert.equal(await status(rid), "pending_approval");
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 2)).id, action: "approve" }]);
  assert.equal(await status(rid), "to_buy");
});

test("issueLine: part-approved line (bought less than asked) notes “approved X of Y” on the GIN", async () => {
  const rid = await toBuy([PLY()], {}, 6);
  await delivered(rid, 1);
  assert.equal((await line(rid, 1)).status, "delivered");
  const before = await q.balance(await h.item("Plywood 18mm"), await JVC());
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  const gl = (await one<any>("SELECT * FROM mr_gin_lines"))!;
  assert.equal(gl.qty_issued, 6);
  assert.equal(gl.qty_requested, 10);
  assert.equal(gl.remarks, "approved 6 of 10");
  assert.equal(await q.balance(await h.item("Plywood 18mm"), await JVC()), before - 6);
});

test("issueLine: decimals leave the exact remainder", async () => {
  const rid = await checked([L({ qty: 2.75 })]);
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  assert.equal(await q.balance(await cement(), await JVC()), 117.25);
});

test("issueLine: a tool needs an expected return date, not in the past → Tools Out", async () => {
  const rid = await checked([VIB(1)], { type: "tool" });
  const id = (await line(rid, 1)).id;
  await refuses(async () => await mr.issueLine(await h.store(), id, { location: "Roof" }), /^A tool needs an expected return date\.$/);
  await refuses(async () => await mr.issueLine(await h.store(), id, { location: "Roof", expected_return: daysFromToday(-1) }), /^The expected return date cannot be in the past\.$/);
  await mr.issueLine(await h.store(), id, { location: "Roof", expected_return: today() });
  const l = await line(rid, 1);
  assert.equal(l.status, "tools_out");
  assert.equal(l.expected_return, today());
  assert.equal(await q.balance(await h.item("Concrete vibrator"), await JVC()), 1);
  assert.equal(await status(rid), "tools_out");
  assert.equal((await one<any>("SELECT issue_status FROM mr_gins"))!.issue_status, "full", "a tool out is not an open line for the GIN");
});

// ---------------------------------------------------------------- tool returns
async function toolOut(qty = 1) {
  const rid = await checked([VIB(qty)], { type: "tool" });
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "Roof", expected_return: daysFromToday(2) });
  return rid;
}

test("returnTool: back into stock as “return”, on time, condition kept", async () => {
  const rid = await toolOut(2);
  const vib = await h.item("Concrete vibrator");
  assert.equal(await q.balance(vib, await JVC()), 0);
  const r = await mr.returnTool(await h.store(), (await line(rid, 1)).id, { condition: "good", photo: "ret-c1-t.jpg" });
  assert.equal(r.notice, "Concrete vibrator: 2 pcs back in stock.");
  const l = await line(rid, 1);
  assert.equal(l.status, "returned");
  assert.equal(l.return_condition, "good");
  assert.equal(l.return_late, 0);
  assert.ok(l.returned_at);
  assert.equal(await q.balance(vib, await JVC()), 2);
  const led = await all<any>("SELECT * FROM mr_stock_ledger WHERE request_line_id=? ORDER BY id", (await line(rid, 1)).id);
  assert.deepEqual(led.map((x) => [x.movement, x.qty]), [["out", -2], ["return", 2]]);
  assert.equal(await status(rid), "ready_to_close");
});

test("returnTool: in parts; damaged opens a complaint and stays out of stock, lost is written off", async () => {
  const rid = await toolOut(2);
  const id = (await line(rid, 1)).id, vib = await h.item("Concrete vibrator");
  const before = await q.balance(vib, await JVC());
  await refuses(async () => await mr.returnTool(await h.store(), id, { qty: 1, condition: "damaged", photo: "ret-c1-t.jpg" }), /what is damaged/);
  await refuses(async () => await mr.returnTool(await h.store(), id, { qty: 1, condition: "good" }), /photo of the tool/);
  await refuses(async () => await mr.returnTool(await h.store(), id, { qty: 3, condition: "good", photo: "ret-c1-t.jpg" }), /Only 2 pcs/);
  const a = await mr.returnTool(await h.store(), id, { qty: 1, condition: "damaged", note: "Motor burnt", photo: "ret-c1-t.jpg" });
  assert.match(a.notice!, /Complaint TC-JVC-\d{4}-0001 is open/);
  assert.equal((await line(rid, 1)).status, "tools_out", "one is still out");
  assert.equal(await status(rid), "tools_out");
  await mr.returnTool(await h.store(), id, { condition: "lost", note: "Left on site" });
  const l = await line(rid, 1);
  assert.equal(l.status, "returned");
  assert.equal(l.return_condition, "1 damaged (Motor burnt), 1 lost (Left on site)");
  assert.equal(await q.balance(vib, await JVC()), before, "nothing went back into stock");
  assert.equal(await status(rid), "ready_to_close");
  const c = (await all<any>("SELECT * FROM mr_tool_complaints"))[0];
  assert.deepEqual([c.source, c.ref_id, Number(c.qty), c.problem, c.status], ["request", rid, 1, "Motor burnt", "reported"]);
  await mr.finishComplaint(await h.store(), c.id, { result: "fixed" });
  assert.equal(await q.balance(vib, await JVC()), before + 1, "fixed: back in stock");
});

test("returnTool: after the due date it is logged as late", async () => {
  const rid = await toolOut();
  await run("UPDATE mr_request_lines SET expected_return=? WHERE id=?", daysFromToday(-3), (await line(rid, 1)).id);
  const r = await mr.returnTool(await h.store(), (await line(rid, 1)).id, { condition: "good", photo: "ret-c1-t.jpg" });
  assert.equal(r.notice, "Concrete vibrator: 1 pcs back in stock (late).");
  assert.equal((await line(rid, 1)).return_late, 1);
  const hist = (await q.history("request", rid)).at(-1);
  assert.equal(hist.action, "Line 1 tool returned LATE");
  assert.match(hist.note, new RegExp(`was due ${daysFromToday(-3)}`));
});

test("returnTool: returned on the due date is not late", async () => {
  const rid = await toolOut();
  await run("UPDATE mr_request_lines SET expected_return=? WHERE id=?", today(), (await line(rid, 1)).id);
  await mr.returnTool(await h.store(), (await line(rid, 1)).id, { condition: "good", photo: "ret-c1-t.jpg" });
  assert.equal((await line(rid, 1)).return_late, 0);
});

test("returnTool: refusals — condition, not out, twice, wrong person, other company", async () => {
  const rid = await toolOut();
  const id = (await line(rid, 1)).id;
  await refuses(async () => await mr.returnTool(await h.store(), id, { condition: "" }), /^Choose the condition: good, damaged or lost\.$/);
  for (const who of [await h.eng(), await h.acc(), await keeperOf("AYL")]) await refuses(async () => await mr.returnTool(who, id, { condition: "good", photo: "ret-c1-t.jpg" }), /^Only the store keeper of this site, or a manager, can log a return\.$/);
  await refuses(async () => await mr.returnTool(await h.ctx("store@demo.local", await mankhool()), id, { condition: "good", photo: "ret-c1-t.jpg" }), /Line not found/);
  await mr.returnTool(await h.coord(), id, { condition: "good", photo: "ret-c1-t.jpg" });
  await refuses(async () => await mr.returnTool(await h.store(), id, { condition: "good", photo: "ret-c1-t.jpg" }), /^This tool is not out\.$/);
  assert.equal(await q.balance(await h.item("Concrete vibrator"), await JVC()), 2, "returned into stock only once");
  const m = await checked();
  await refuses(async () => await mr.returnTool(await h.store(), (await line(m, 1)).id, { condition: "good", photo: "ret-c1-t.jpg" }), /This tool is not out/);
});

// ---------------------------------------------------------------- close
test("closeRequest: when every line is issued → Closed, stamped; twice is refused", async () => {
  const rid = await checked([L(), REBAR(2)]);
  for (const no of [1, 2]) await mr.issueLine(await h.store(), (await line(rid, no)).id, { location: `Grid ${no}` });
  const r = await mr.closeRequest(await h.store(), rid);
  assert.equal(r.notice, `${(await req(rid)).number} closed.`);
  assert.ok((await req(rid)).closed_at);
  assert.equal((await req(rid)).closed_by, await h.uid("store@demo.local"));
  assert.equal(await status(rid), "closed");
  await refuses(async () => await mr.closeRequest(await h.store(), rid), /^Already closed\.$/);
  await refuses(async () => await mr.cancelRequest(await h.eng(), rid, "x"), /already closed or cancelled/);
});

test("closeRequest: issued + rejected lines can close; returned tools can close", async () => {
  const rid = await checked([L(), PLY()]);
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 2)).id, action: "reject" }]);
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  await mr.closeRequest(await h.coord(), rid);
  assert.equal(await status(rid), "closed");
  const t = await toolOut();
  await mr.returnTool(await h.store(), (await line(t, 1)).id, { condition: "good", photo: "ret-c1-t.jpg" });
  await mr.closeRequest(await keeperOf("JVC"), t);
  assert.equal(await status(t), "closed");
});

test("closeRequest: refused while a line still waits for stock check, approval, LPO or delivery (names them), or a tool is out", async () => {
  const s = await submitted([L(), PLY()]);
  await refuses(async () => await mr.closeRequest(await h.store(), s), /^Line 1, 2 is still on its way \(tools out, or waiting for stock check, approval, LPO or delivery\)\. Lines in the store can stay there; the rest must finish first\.$/);
  const rid = await checked([L(), REBAR(2), PLY()]);
  await refuses(async () => await mr.closeRequest(await h.store(), rid), /^Line 3 is still on its way/);
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 3)).id, action: "approve" }]);
  await refuses(async () => await mr.closeRequest(await h.store(), rid), /^Line 3 is still on its way/);
  const po = (await mr.createPo(await h.coord(), { site_id: await JVC(), supplier_id: await supplier() }, [{ request_line_id: (await line(rid, 3)).id, qty: 10, unit_price: 20 }])).id!;
  assert.equal((await line(rid, 3)).status, "po_raised");
  await refuses(async () => await mr.closeRequest(await h.store(), rid), /^Line 3 is still on its way/);
  await mr.receive(await h.store(), po, { location: "Yard" }, [{ po_line_id: (await q.getPoLines(po))[0].id, qty: 4 }]);
  assert.equal((await line(rid, 3)).status, "partially_delivered");
  await refuses(async () => await mr.closeRequest(await h.store(), rid), /^Line 3 is still on its way/);
  assert.equal((await req(rid)).closed_at, null);
  const t = await toolOut();
  await refuses(async () => await mr.closeRequest(await h.store(), t), /^Line 1 is still on its way/);
});

test("closeRequest: issuing is optional — in-stock lines close as Kept in store and their reserved stock is free again", async () => {
  const rid = await checked([L({ qty: 30 }), REBAR(2)]);
  assert.equal(await q.freeStock(await cement(), await JVC()), 90);
  assert.equal(await q.freeStock(await rebar(), await JVC()), 3);
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  assert.equal(await status(rid), "in_stock");
  assert.equal(q.closable(await req(rid), await lines(rid)), true);
  const r = await mr.closeRequest(await h.store(), rid);
  assert.equal(r.notice, `${(await req(rid)).number} closed. 1 line(s) not issued stay in JVC Store.`);
  assert.equal((await line(rid, 1)).status, "issued");
  assert.equal((await line(rid, 2)).status, "kept_in_store");
  assert.equal(await q.balance(await rebar(), await JVC()), 5, "the kept goods never left the store");
  assert.equal(await q.freeStock(await rebar(), await JVC()), 5, "and are no longer held for this request");
  assert.equal(await status(rid), "closed");
  assert.ok((await q.history("request", rid)).some((x) => x.action === "Line 2 kept in store"));
  assert.match((await q.history("request", rid)).at(-1).note, /1 line\(s\) not issued, kept in store/);
});

test("closeRequest: nothing issued at all — every in-stock line is kept in store", async () => {
  const rid = await checked([L(), REBAR(2)]);
  await mr.closeRequest(await h.coord(), rid);
  assert.deepEqual((await lines(rid)).map((l) => l.status), ["kept_in_store", "kept_in_store"]);
  assert.equal(await q.freeStock(await cement(), await JVC()), 120);
  assert.equal(await q.freeStock(await rebar(), await JVC()), 5);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_gins")), 0);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_stock_ledger WHERE request_line_id IS NOT NULL")), 0);
});

test("closeRequest: delivered goods not issued are kept in store, and become free stock", async () => {
  const rid = await toBuy([PLY()]);
  await delivered(rid, 1);
  const ply = await h.item("Plywood 18mm");
  const bal = await q.balance(ply, await JVC());
  assert.equal(await q.freeStock(ply, await JVC()), bal - 10, "held for the line while the request is open");
  await mr.closeRequest(await h.store(), rid);
  assert.equal((await line(rid, 1)).status, "kept_in_store");
  assert.equal(await q.balance(ply, await JVC()), bal);
  assert.equal(await q.freeStock(ply, await JVC()), bal);
  assert.equal(await status(rid), "closed");
});

test("kept-in-store lines are final and committed: the closed request cannot be cancelled; the freed stock serves a new request", async () => {
  const rid = await checked([REBAR(5)]);
  assert.equal(await q.freeStock(await rebar(), await JVC()), 0);
  await mr.closeRequest(await h.store(), rid);
  assert.ok(q.FINAL_LINE.includes("kept_in_store") && q.COMMITTED_LINE.includes("kept_in_store"));
  await refuses(async () => await mr.cancelRequest(await h.eng(), rid, "x"), /already closed or cancelled/);
  const next = await checked([REBAR(5)]);
  assert.equal((await line(next, 1)).status, "in_stock");
});

test("closeRequest: every issued line must carry its location", async () => {
  const rid = await checked();
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  await run("UPDATE mr_request_lines SET issue_location='  ' WHERE id=?", (await line(rid, 1)).id);
  await refuses(async () => await mr.closeRequest(await h.store(), rid), /^Every issued line must have its exact location\.$/);
});

test("closeRequest: refusals — draft, wrong person, other company", async () => {
  const d = (await mr.saveDraft(await h.eng(), null, h.header(), [L()])).id!;
  await refuses(async () => await mr.closeRequest(await h.store(), d), /^A draft cannot be closed\.$/);
  const rid = await checked();
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  for (const who of [await h.eng(), await h.acc(), await h.buyer(), await keeperOf("AYL")]) await refuses(async () => await mr.closeRequest(who, rid), /^Only the store keeper or a manager can close a request\.$/);
  await refuses(async () => await mr.closeRequest(await h.ctx("store@demo.local", await mankhool()), rid), /Request not found/);
  assert.equal((await req(rid)).closed_at, null);
});

test("closeRequest: a cancelled request is not closed (UI offers Close only when ready to close)",
  async () => {
    const rid = await submitted();
    await mr.cancelRequest(await h.eng(), rid, "Not needed");
    await refuses(async () => await mr.closeRequest(await h.store(), rid), /./);
    assert.equal(await status(rid), "cancelled");
  });

test("closeRequest: an all-rejected request is not closed (UI offers Close only when ready to close)",
  async () => {
    const rid = await checked([PLY()]);
    await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "reject" }]);
    await refuses(async () => await mr.closeRequest(await h.store(), rid), /./);
    assert.equal(await status(rid), "rejected");
  });

test("whole store flow status: submitted → stock check → split (in stock + waiting approval) → issue part → approve → to buy", async () => {
  const rid = await submitted([L(), REBAR(8)]);
  assert.equal(await status(rid), "approved_stock_check");
  await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  assert.equal(await status(rid), "approved_stock_check");
  await mr.stockCheck(await h.store(), (await line(rid, 2)).id, { result: "auto" });
  assert.equal(await status(rid), "pending_approval");
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  await mr.issueLine(await h.store(), (await line(rid, 2)).id, { location: "GF" });
  assert.equal(await status(rid), "pending_approval");
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 3)).id, action: "approve" }]);
  assert.equal(await status(rid), "to_buy");
  // the to-buy line goes on through the PO side (tested elsewhere)
});

test("stockCheck: a line cannot be linked to an item of the other kind (material ↔ tool)", async () => {
  const rid = await submitted([L({ description: "OPC cement" })]);
  await refuses(async () => await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { item_id: await h.item("Concrete vibrator"), result: "auto" }),
    /^Concrete vibrator is a tool, but line 1 asks for a material\. Amend the line to the right item first\.$/);
  assert.equal((await line(rid, 1)).item_id, null);
});

test("issue on a Material + Tools request: only the tool line needs a return date", async () => {
  const rid = await submitted([L(), VIB(1)], { type: "mixed" });
  for (const l of await lines(rid)) await mr.stockCheck(await h.store(), l.id, { result: "auto" });
  await mr.issueLine(await h.store(), (await line(rid, 1)).id, { location: "GF" });
  assert.equal((await line(rid, 1)).status, "issued");
  await refuses(async () => await mr.issueLine(await h.store(), (await line(rid, 2)).id, { location: "GF" }), /A tool needs an expected return date/);
  await mr.issueLine(await h.store(), (await line(rid, 2)).id, { location: "GF", expected_return: daysFromToday(1) });
  assert.equal((await line(rid, 2)).status, "tools_out");
  assert.equal(await status(rid), "tools_out");
});

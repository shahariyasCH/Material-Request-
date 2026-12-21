import "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, run, val, setupCompany } from "../../lib/db";
import { batchesInStock, expiringBatches, issueOrder } from "../../lib/expiry";
import { daysFromToday } from "../../lib/time";

// A company of its own, with GRNs written straight to the tables.
const cid = run("INSERT INTO companies (name) VALUES ('Expiry Co')").id;
setupCompany(db(), cid);
const other = run("INSERT INTO companies (name) VALUES ('Expiry Other')").id;
setupCompany(db(), other);
const user = Number(val("SELECT id FROM users WHERE email='store@demo.local'"));
const site = (code: string, c = cid) => Number(val("SELECT id FROM mr_sites WHERE company_id=? AND code=?", c, code));
const JVC = site("JVC"), AYL = site("AYL");
const sup = run("INSERT INTO co_suppliers (company_id, name, created_at) VALUES (?, 'Sup', 'x')", cid).id;
const item = (name: string, isTool = 0, c = cid) =>
  run("INSERT INTO mr_items (company_id, name, unit, created_at, is_tool) VALUES (?,?,?,?,?)", c, name, "bag", "x", isTool).id;
const ledger = (itemId: number, siteId: number, qty: number, c = cid) =>
  run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, created_at) VALUES (?,?,?,?,?,?)", c, itemId, siteId, "in", qty, "x");
let n = 0;
/** One GRN with one line for itemId at siteId. */
function grn(itemId: number, siteId: number, qty: number, at: string, o: { expiry?: string | null; batch?: string | null; c?: number } = {}) {
  const c = o.c ?? cid;
  const s = c === cid ? sup : run("INSERT INTO co_suppliers (company_id, name, created_at) VALUES (?, 'S2', 'x')", c).id;
  n++;
  const po = run("INSERT INTO mr_pos (company_id, number, site_id, supplier_id, status, created_by, created_at) VALUES (?,?,?,?,?,?,?)",
    c, `LPO-EXP-${n}`, siteId, s, "sent", user, at).id;
  const pl = run("INSERT INTO mr_po_lines (po_id, item_id, description, unit, qty, unit_price) VALUES (?,?,?,?,?,?)", po, itemId, "x", "bag", qty, 1).id;
  const g = run("INSERT INTO mr_grns (company_id, number, po_id, site_id, location, received_by, created_at) VALUES (?,?,?,?,?,?,?)",
    c, `GRN-EXP-${n}`, po, siteId, "Gate", user, at).id;
  return run("INSERT INTO mr_grn_lines (grn_id, po_line_id, qty_received, batch_date, expiry_date) VALUES (?,?,?,?,?)",
    g, pl, qty, o.batch ?? null, o.expiry === undefined ? null : o.expiry).id;
}

test("batchesInStock: the balance is shared out over receipts from the newest back", () => {
  const glue = item("Glue");
  const old = grn(glue, JVC, 10, "2026-01-01 08:00:00", { expiry: "2027-01-01", batch: "2025-12-01" });
  const mid = grn(glue, JVC, 10, "2026-02-01 08:00:00", { expiry: "2027-02-01" });
  const nw = grn(glue, JVC, 10, "2026-03-01 08:00:00", { expiry: "2027-03-01" });
  ledger(glue, JVC, 30);
  ledger(glue, JVC, -15); // 15 left: newest 10, then 5 of the middle one
  const b = batchesInStock(cid, { itemId: glue });
  assert.deepEqual(b.map((x) => [x.grn_line_id, x.qty_left]), [[nw, 10], [mid, 5]]);
  assert.ok(!b.some((x) => x.grn_line_id === old));
  const first = b[0];
  assert.equal(first.item_name, "Glue");
  assert.equal(first.unit, "bag");
  assert.equal(first.store_name, "JVC Store");
  assert.equal(first.site_id, JVC);
  assert.equal(first.received_at, "2026-03-01 08:00:00");
  assert.equal(first.expiry_date, "2027-03-01");
  assert.match(first.grn_number, /^GRN-EXP-/);
  assert.match(first.po_number, /^LPO-EXP-/);
  ledger(glue, JVC, 10); // 25: all of new + mid, 5 of old
  assert.deepEqual(batchesInStock(cid, { itemId: glue }).map((x) => [x.grn_line_id, x.qty_left]), [[nw, 10], [mid, 10], [old, 5]]);
  assert.equal(batchesInStock(cid, { itemId: glue }).at(-1)!.batch_date, "2025-12-01");
});

test("batchesInStock: stock beyond what was received (e.g. opening stock) does not inflate a batch", () => {
  const paint = item("Paint");
  const g = grn(paint, JVC, 4, "2026-01-01 08:00:00");
  ledger(paint, JVC, 100);
  assert.deepEqual(batchesInStock(cid, { itemId: paint }).map((x) => [x.grn_line_id, x.qty_left]), [[g, 4]]);
});

test("batchesInStock: no stock, or a negative balance, means no batches", () => {
  const tape = item("Tape");
  grn(tape, JVC, 5, "2026-01-01 08:00:00");
  assert.deepEqual(batchesInStock(cid, { itemId: tape }), []);
  ledger(tape, JVC, -3);
  assert.deepEqual(batchesInStock(cid, { itemId: tape }), []);
});

test("batchesInStock: each store has its own balance; filter by store", () => {
  const sand = item("Sand");
  const j = grn(sand, JVC, 5, "2026-01-01 08:00:00");
  const a = grn(sand, AYL, 5, "2026-01-02 08:00:00");
  ledger(sand, JVC, 2);
  ledger(sand, AYL, 5);
  const all = batchesInStock(cid, { itemId: sand });
  assert.deepEqual(all.map((x) => [x.grn_line_id, x.qty_left]), [[a, 5], [j, 2]]);
  assert.deepEqual(batchesInStock(cid, { itemId: sand, siteId: JVC }).map((x) => x.grn_line_id), [j]);
  assert.deepEqual(batchesInStock(cid, { siteId: AYL }).filter((x) => x.item_id === sand).map((x) => x.grn_line_id), [a]);
});

test("batchesInStock: lines received as 0 are skipped; same-time receipts go by line id", () => {
  const nails = item("Nails");
  grn(nails, JVC, 0, "2026-01-01 08:00:00");
  const x = grn(nails, JVC, 3, "2026-01-01 08:00:00");
  const y = grn(nails, JVC, 3, "2026-01-01 08:00:00");
  ledger(nails, JVC, 4);
  assert.deepEqual(batchesInStock(cid, { itemId: nails }).map((b) => [b.grn_line_id, b.qty_left]), [[y, 3], [x, 1]]);
});

test("batchesInStock: another company's receipts and stock are never mixed in", () => {
  const mine = item("Shared name");
  const theirs = item("Shared name", 0, other);
  grn(theirs, site("JVC", other), 5, "2026-01-01 08:00:00", { c: other });
  ledger(theirs, site("JVC", other), 5, other);
  ledger(mine, JVC, 5);
  assert.deepEqual(batchesInStock(cid, { itemId: mine }), []);
  assert.deepEqual(batchesInStock(cid).filter((b) => b.item_id === theirs), []);
  assert.equal(batchesInStock(other).filter((b) => b.item_id === theirs).length, 1);
});

test("batchesInStock: the whole company when no filter; carries the tool flag", () => {
  const drill = item("Drill", 1);
  grn(drill, AYL, 1, "2026-01-01 08:00:00");
  ledger(drill, AYL, 1);
  const b = batchesInStock(cid).find((x) => x.item_id === drill)!;
  assert.equal(b.is_tool, 1);
  assert.equal(b.qty_left, 1);
});

test("expiringBatches: in-stock batches expiring within N days or already expired, soonest first, flagged expired", () => {
  const milk = item("Admixture");
  const expired = grn(milk, JVC, 1, "2026-01-01 08:00:00", { expiry: daysFromToday(-2) });
  const soon = grn(milk, JVC, 1, "2026-01-02 08:00:00", { expiry: daysFromToday(5) });
  const edge = grn(milk, JVC, 1, "2026-01-03 08:00:00", { expiry: daysFromToday(30) });
  grn(milk, JVC, 1, "2026-01-04 08:00:00", { expiry: daysFromToday(31) });
  grn(milk, JVC, 1, "2026-01-05 08:00:00", { expiry: null });
  const todayB = grn(milk, JVC, 1, "2026-01-06 08:00:00", { expiry: daysFromToday(0) });
  ledger(milk, JVC, 6);
  const e = expiringBatches(cid, 30, { itemId: milk });
  assert.deepEqual(e.map((x) => [x.grn_line_id, x.expired]), [[expired, true], [todayB, false], [soon, false], [edge, false]]);
});

test("expiringBatches: used-up batches are not reported", () => {
  const resin = item("Resin");
  grn(resin, JVC, 2, "2026-01-01 08:00:00", { expiry: daysFromToday(1) }); // older, used up
  const nw = grn(resin, JVC, 2, "2026-02-01 08:00:00", { expiry: daysFromToday(200) });
  ledger(resin, JVC, 2);
  assert.deepEqual(expiringBatches(cid, 30, { itemId: resin }), []);
  assert.deepEqual(expiringBatches(cid, 365, { itemId: resin }).map((x) => x.grn_line_id), [nw]);
});

test("issueOrder: batches of one item at one store with an expiry date, soonest expiry first", () => {
  const cem = item("Cement X");
  const late = grn(cem, JVC, 2, "2026-01-01 08:00:00", { expiry: "2027-06-01" });
  const early = grn(cem, JVC, 2, "2026-02-01 08:00:00", { expiry: "2027-01-01" });
  grn(cem, JVC, 2, "2026-03-01 08:00:00", { expiry: null });
  grn(cem, AYL, 2, "2026-03-01 08:00:00", { expiry: "2026-12-31" });
  ledger(cem, JVC, 6);
  ledger(cem, AYL, 2);
  assert.deepEqual(issueOrder(cid, cem, JVC).map((x) => x.grn_line_id), [early, late]);
  assert.deepEqual(issueOrder(cid, cem, -1), []);
});

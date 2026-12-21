// Unit tests for the Stock page: stockMove (opening / adjust / count), createItem, updateItem, setItemTool, deleteItem, low-stock alert.
import { freshDb, helpers, refuses } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { all, one, run, val } from "../../lib/db";

type H = Awaited<ReturnType<typeof helpers>>;
let h: H;
beforeEach(async () => {
  await freshDb();
  h = await helpers();
});

const cement = () => h.item("Cement OPC 50kg");
const ply = () => h.item("Plywood 18mm");
const JVC = () => h.site("JVC");
const AYL = () => h.site("AYL");
const mankhool = () => h.company("AL MANKHOOL");
const move = (o: Partial<{ item_id: unknown; site_id: unknown; kind: unknown; qty: unknown; reason: unknown }>, who = h.store()) =>
  mr.stockMove(who, { item_id: cement(), site_id: JVC(), kind: "adjust", qty: 1, reason: "Test", ...o });
const ledgerOf = (itemId: number) => all<any>("SELECT * FROM mr_stock_ledger WHERE item_id=? ORDER BY id", itemId);
const itemRow = (id: number) => one<any>("SELECT * FROM mr_items WHERE id=?", id);
function keeperOf(code: string) {
  const email = `keeper-${code.toLowerCase()}@demo.local`;
  if (!val("SELECT id FROM users WHERE email=?", email)) {
    const id = mr.createUser(h.test(), { name: `Keeper ${code}`, email, password: "secret12" }).id!;
    mr.addRole(h.test(), id, "store_keeper", h.site(code));
  }
  return h.ctx(email);
}
const L = (o: Partial<mr.LineIn> = {}): mr.LineIn => ({ description: "Cement OPC 50kg", unit: "bag", qty: 10, est_price: 18, ...o });

// ---------------------------------------------------------------- opening / adjust
test("stockMove opening: adds stock, ledger “opening”, logged", () => {
  const r = move({ item_id: ply(), kind: "opening", qty: 25, reason: "First count" });
  assert.equal(r.id, ply());
  assert.equal(r.notice, "JVC Store: Plywood 18mm +25 sheet.");
  assert.equal(q.balance(ply(), JVC()), 25);
  const l = ledgerOf(ply()).at(-1);
  assert.deepEqual([l.movement, l.qty, l.reason, l.ref_type, l.user_id], ["opening", 25, "First count", "stock", h.uid("store@demo.local")]);
  assert.equal(q.history("stock", ply()).at(-1).action, "Opening stock");
});

test("stockMove opening: must be above 0", async () => {
  await refuses(() => move({ kind: "opening", qty: -5 }), /^Opening stock must be above 0\.$/);
  await refuses(() => move({ kind: "opening", qty: 0 }), /^Enter a quantity \(not 0\)\.$/);
});

test("stockMove adjust: up and down, decimals, exactly to 0", () => {
  assert.equal(move({ qty: -2, reason: "Damaged" }).notice, "JVC Store: Cement OPC 50kg -2 bag.");
  assert.equal(q.balance(cement(), JVC()), 118);
  move({ qty: "0.5", reason: "Found" });
  assert.equal(q.balance(cement(), JVC()), 118.5);
  move({ qty: -118.5, reason: "Used" });
  assert.equal(q.balance(cement(), JVC()), 0);
  assert.equal(ledgerOf(cement()).at(-1).movement, "adjust");
  assert.ok(q.history("stock", cement()).some((x) => x.action === "Stock adjusted"));
});

test("stockMove adjust: quantity must be a number other than 0", async () => {
  for (const qty of [0, "0", "", "abc", null, undefined]) await refuses(() => move({ qty }), /^Enter a quantity \(not 0\)\.$/);
});

test("stockMove: a reason is always required", async () => {
  for (const kind of ["adjust", "opening", "count"]) {
    await refuses(() => move({ kind, qty: 5, reason: "" }), /^A reason is required \(count, damage, found…\)\.$/);
    await refuses(() => move({ kind, qty: 5, reason: "   " }), /A reason is required/);
  }
});

test("stockMove: never below 0 at that store", async () => {
  await refuses(() => move({ qty: -120.001 }), /^This would take JVC Store below 0 \(it holds 120 bag\)\.$/);
  await refuses(() => move({ site_id: AYL(), qty: -1 }), /This would take Ayla Store below 0 \(it holds 0 bag\)/);
  assert.equal(q.balance(cement(), JVC()), 120);
  assert.equal(ledgerOf(cement()).length, 1, "nothing written on a refusal");
});

test("stockMove: an unknown kind is recorded as an adjustment", () => {
  move({ kind: "whatever", qty: 3 });
  assert.equal(ledgerOf(cement()).at(-1).movement, "adjust");
  assert.equal(q.balance(cement(), JVC()), 123);
});

test("stockMove: each store has its own balance", () => {
  move({ site_id: AYL(), kind: "opening", qty: 7 });
  assert.equal(q.balance(cement(), AYL()), 7);
  assert.equal(q.balance(cement(), JVC()), 120);
});

// ---------------------------------------------------------------- count
test("stockMove count: sets the balance to what was counted by recording the difference", () => {
  const r = move({ kind: "count", qty: 100, reason: "Monthly count" });
  assert.equal(r.notice, "JVC Store: Cement OPC 50kg -20 bag.");
  assert.equal(q.balance(cement(), JVC()), 100);
  const l = ledgerOf(cement()).at(-1);
  assert.equal(l.movement, "adjust");
  assert.equal(l.qty, -20);
  assert.equal(l.reason, "Counted 100 (was 120) — Monthly count");
  assert.equal(q.history("stock", cement()).at(-1).action, "Stock count set");
  move({ kind: "count", qty: 150, reason: "Delivery found" });
  assert.equal(q.balance(cement(), JVC()), 150);
  assert.equal(ledgerOf(cement()).at(-1).qty, 50);
});

test("stockMove count: 0 is allowed; counting at an empty store adds the full count", () => {
  move({ kind: "count", qty: 0, reason: "All used" });
  assert.equal(q.balance(cement(), JVC()), 0);
  move({ kind: "count", qty: "12", reason: "Count", site_id: AYL() });
  assert.equal(q.balance(cement(), AYL()), 12);
  assert.equal(ledgerOf(cement()).at(-1).qty, 12);
});

test("stockMove count: decimals give an exact difference", () => {
  move({ kind: "count", qty: 119.75, reason: "Count" });
  assert.equal(ledgerOf(cement()).at(-1).qty, -0.25);
  assert.equal(q.balance(cement(), JVC()), 119.75);
});

test("stockMove count: refusals — same as now, below 0, blank or not a number", async () => {
  await refuses(() => move({ kind: "count", qty: 120, reason: "Count" }), /^JVC Store already holds 120 bag of Cement OPC 50kg\. Nothing to change\.$/);
  await refuses(() => move({ kind: "count", qty: "120.0000001", reason: "Count" }), /Nothing to change/);
  await refuses(() => move({ kind: "count", qty: -1, reason: "Count" }), /^A counted quantity cannot be below 0\.$/);
  for (const qty of ["", "  ", null, undefined, "abc"]) await refuses(() => move({ kind: "count", qty, reason: "Count" }), /^Enter the quantity you counted \(0 or more\)\.$/);
  assert.equal(ledgerOf(cement()).length, 1);
});

test("stockMove count: may go below what open lines hold (free stock goes negative, issuing is then refused)", async () => {
  const rid = mr.saveDraft(h.eng(), null, h.header(), [L({ qty: 100 })]).id!;
  mr.submitRequest(h.eng(), rid);
  const lid = q.getLines(rid)[0].id;
  mr.stockCheck(h.store(), lid, { result: "auto" });
  move({ kind: "count", qty: 50, reason: "Count" });
  assert.equal(q.freeStock(cement(), JVC()), -50);
  await refuses(() => mr.issueLine(h.store(), lid, { location: "GF" }), /holds only 50 bag/);
});

// ---------------------------------------------------------------- stockMove permissions / company
test("stockMove: only that store's keeper or a manager", async () => {
  for (const who of [h.eng(), h.acc(), h.buyer()]) await refuses(() => move({}, who), /^Only that store's keeper or a manager can change its stock\.$/);
  await refuses(() => move({}, keeperOf("AYL")), /store's keeper/);
  move({ site_id: AYL(), kind: "opening", qty: 3 }, keeperOf("AYL"));
  move({}, keeperOf("JVC"));
  move({}, h.coord());
  move({}, h.test());
  assert.equal(q.balance(cement(), JVC()), 123);
});

test("stockMove: item and store must be of this company", async () => {
  const mk = h.ctx("store@demo.local", mankhool());
  await refuses(() => mr.stockMove(mk, { item_id: cement(), site_id: h.site("JVC", mankhool()), kind: "opening", qty: 1, reason: "x" }), /^Item not found\.$/);
  await refuses(() => move({ site_id: h.site("JVC", mankhool()) }), /Choose a project, building or yard of this company/);
  await refuses(() => move({ item_id: 999999 }), /Item not found/);
});

// ---------------------------------------------------------------- low stock
test("low stock: reaching the reorder level alerts once; going back above clears it", () => {
  // cement: reorder level 20, 120 in stock
  const r1 = move({ qty: -99, reason: "Used" });
  assert.doesNotMatch(r1.notice!, /running low/);
  assert.equal(itemRow(cement())!.low_alert_at, null);
  const r2 = move({ qty: -1, reason: "Used" }); // exactly 20
  assert.match(r2.notice!, /Cement OPC 50kg is running low \(20 bag left\)/);
  assert.ok(itemRow(cement())!.low_alert_at);
  assert.ok(q.history("stock", cement()).some((x) => x.action === "Running low"));
  const r3 = move({ qty: -5, reason: "Used" });
  assert.doesNotMatch(r3.notice!, /running low/, "alerted only once");
  move({ qty: 50, reason: "Delivery" });
  assert.equal(itemRow(cement())!.low_alert_at, null, "cleared when back above");
  assert.match(move({ kind: "count", qty: 10, reason: "Count" }).notice!, /running low/, "alerts again after a restock");
});

test("low stock: the level is checked against all stores together; reorder 0 never alerts", () => {
  move({ site_id: AYL(), kind: "opening", qty: 50 });
  assert.doesNotMatch(move({ qty: -110, reason: "Used" }).notice!, /running low/, "60 in all");
  assert.doesNotMatch(move({ item_id: h.item("Concrete vibrator"), qty: -2, reason: "Repair" }).notice!, /running low/);
});

test("low stock: issuing from a request can raise the alert", () => {
  const rid = mr.saveDraft(h.eng(), null, h.header(), [L({ qty: 100 })]).id!;
  mr.submitRequest(h.eng(), rid);
  const lid = q.getLines(rid)[0].id;
  mr.stockCheck(h.store(), lid, { result: "auto" });
  const r = mr.issueLine(h.store(), lid, { location: "GF" });
  assert.match(r.notice!, /running low \(20 bag left\)/);
});

// ---------------------------------------------------------------- createItem
test("createItem: store keeper or manager adds an item (trimmed, category, reorder)", () => {
  const r = mr.createItem(h.store(), { name: "  Sand (washed) ", unit: "ton", category: "Aggregates", reorder_level: "7.5" });
  assert.equal(r.notice, "Item “Sand (washed)” added.");
  const it = itemRow(r.id!)!;
  assert.deepEqual([it.name, it.unit, it.category, it.reorder_level, it.is_tool, it.company_id], ["Sand (washed)", "ton", "Aggregates", 7.5, 0, h.madar]);
  assert.equal(q.history("stock", r.id!).at(-1).action, "Stock item created");
  mr.createItem(h.coord(), { name: "Gravel", unit: "ton" });
  mr.createItem(h.test(), { name: "Gravel 2", unit: "ton" });
  mr.createItem(keeperOf("AYL"), { name: "Gravel 3", unit: "ton" });
});

test("createItem: only a store keeper or a manager", async () => {
  for (const who of [h.eng(), h.acc(), h.buyer()]) await refuses(() => mr.createItem(who, { name: "X", unit: "pcs" }), /^Only a store keeper or a manager can add stock items\.$/);
});

test("createItem: name and a known unit are required", async () => {
  await refuses(() => mr.createItem(h.store(), { name: "", unit: "pcs" }), /^Item name is required\.$/);
  await refuses(() => mr.createItem(h.store(), { name: "   ", unit: "pcs" }), /Item name is required/);
  await refuses(() => mr.createItem(h.store(), { name: "X", unit: "bucket" }), /^Choose a unit\.$/);
  await refuses(() => mr.createItem(h.store(), { name: "X", unit: "" }), /Choose a unit/);
});

test("createItem: no duplicate name + unit (any case); another unit or another company is fine", async () => {
  await refuses(() => mr.createItem(h.store(), { name: "cement opc 50KG", unit: "bag" }), /^An item with that name and unit already exists\.$/);
  mr.createItem(h.store(), { name: "Cement OPC 50kg", unit: "kg" });
  mr.createItem(h.ctx("store@demo.local", mankhool()), { name: "Cement OPC 50kg", unit: "bag" });
});

test("createItem: a hidden item's name can be used again", () => {
  run("UPDATE mr_items SET hidden=1 WHERE id=?", ply());
  const r = mr.createItem(h.store(), { name: "Plywood 18mm", unit: "sheet" });
  assert.notEqual(r.id, ply());
});

test("createItem: reorder level below 0 or not a number becomes 0", () => {
  assert.equal(itemRow(mr.createItem(h.store(), { name: "A", unit: "pcs", reorder_level: "-3" }).id!)!.reorder_level, 0);
  assert.equal(itemRow(mr.createItem(h.store(), { name: "B", unit: "pcs", reorder_level: "abc" }).id!)!.reorder_level, 0);
  assert.equal(itemRow(mr.createItem(h.store(), { name: "C", unit: "pcs" }).id!)!.reorder_level, 0);
});

test("createItem: tools (is_tool 1/true/tool)", () => {
  for (const [v, tool] of [["1", 1], ["true", 1], ["tool", 1], ["0", 0], ["", 0], ["yes", 0]] as const) {
    const r = mr.createItem(h.store(), { name: `Thing ${v}`, unit: "pcs", is_tool: v });
    assert.equal(itemRow(r.id!)!.is_tool, tool, v);
    assert.match(r.notice!, tool ? /^Tool “/ : /^Item “/);
  }
});

// ---------------------------------------------------------------- updateItem / setItemTool
test("updateItem: name, category and reorder level; blank keeps the old value", () => {
  const id = ply();
  const ply_ = () => id;
  mr.updateItem(h.store(), ply_(), { name: "Plywood 18 mm", category: "Wood", reorder_level: "4" });
  let it = itemRow(ply_())!;
  assert.deepEqual([it.name, it.category, it.reorder_level], ["Plywood 18 mm", "Wood", 4]);
  const r = mr.updateItem(h.store(), ply_(), { name: "  ", reorder_level: "" });
  assert.equal(r.notice, "Item saved.");
  it = itemRow(ply_())!;
  assert.deepEqual([it.name, it.category, it.reorder_level], ["Plywood 18 mm", "Wood", 4], "category omitted is kept too");
  const changes = q.history("stock", ply_()).filter((x) => x.action === "Reorder level changed");
  assert.equal(changes.length, 1, "logged only when the level changes");
  assert.deepEqual([changes[0].old_value, changes[0].new_value], ["10", "4"]);
});

test("updateItem: reorder level cannot be negative or not a number", async () => {
  await refuses(() => mr.updateItem(h.store(), ply(), { reorder_level: -1 }), /^Reorder level cannot be negative\.$/);
  await refuses(() => mr.updateItem(h.store(), ply(), { reorder_level: "abc" }), /Reorder level cannot be negative/);
  assert.equal(itemRow(ply())!.reorder_level, 10);
});

test("updateItem: only store keeper or manager; another company's item is not found", async () => {
  for (const who of [h.eng(), h.acc(), h.buyer()]) await refuses(() => mr.updateItem(who, ply(), { reorder_level: 1 }), /^Only a store keeper or a manager can edit stock items\.$/);
  await refuses(() => mr.updateItem(h.ctx("store@demo.local", mankhool()), ply(), { reorder_level: 1 }), /^Item not found\.$/);
});

test("updateItem: raising the reorder level to the stock alerts; lowering it clears the alert", () => {
  const r = mr.updateItem(h.store(), cement(), { reorder_level: 120 });
  assert.match(r.notice!, /Cement OPC 50kg is running low \(120 bag left\)/);
  assert.ok(itemRow(cement())!.low_alert_at);
  mr.updateItem(h.store(), cement(), { reorder_level: 20 });
  assert.equal(itemRow(cement())!.low_alert_at, null);
});

test("updateItem: renaming to another item's name + unit is accepted (no duplicate check, unlike createItem)", () => {
  // QUESTION: createItem refuses a duplicate name+unit, updateItem does not. Asserting the current behaviour.
  const id = mr.createItem(h.store(), { name: "Cement other", unit: "bag" }).id!;
  mr.updateItem(h.store(), id, { name: "Cement OPC 50kg" });
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_items WHERE company_id=? AND name='Cement OPC 50kg' AND unit='bag'", h.madar)), 2);
});

test("setItemTool: moves an item between Materials and Tools; no change is reported", async () => {
  const r = mr.setItemTool(h.store(), ply(), true);
  assert.equal(r.notice, "“Plywood 18mm” moved to Tools & equipment.");
  assert.equal(itemRow(ply())!.is_tool, 1);
  assert.equal(mr.setItemTool(h.store(), ply(), true).notice, "No change.");
  mr.setItemTool(h.coord(), ply(), false);
  assert.equal(itemRow(ply())!.is_tool, 0);
  await refuses(() => mr.setItemTool(h.eng(), ply(), true), /Only a store keeper or a manager can change stock items/);
  await refuses(() => mr.setItemTool(h.ctx("store@demo.local", mankhool()), ply(), true), /Item not found/);
});

// ---------------------------------------------------------------- deleteItem
test("deleteItem: an unused item is deleted", () => {
  const id = mr.createItem(h.store(), { name: "Spare", unit: "pcs" }).id!;
  assert.equal(mr.deleteItem(h.coord(), id).notice, "“Spare” deleted.");
  assert.equal(itemRow(id), undefined);
});

test("deleteItem: needs a manager; another company's item is not found", async () => {
  await refuses(() => mr.deleteItem(h.store(), ply()), /^Deleting an item needs a manager\.$/);
  await refuses(() => mr.deleteItem(h.eng(), ply()), /needs a manager/);
  await refuses(() => mr.deleteItem(h.ctx("coordinator@demo.local", mankhool()), ply()), /^Item not found\.$/);
});

test("deleteItem: refused while in stock at any store", async () => {
  await refuses(() => mr.deleteItem(h.coord(), cement()), /^This item is still in stock somewhere\. Adjust it to 0 first\.$/);
  move({ item_id: ply(), site_id: AYL(), kind: "opening", qty: 1 });
  await refuses(() => mr.deleteItem(h.coord(), ply()), /still in stock somewhere/);
});

test("deleteItem: refused while on an open request (draft included); allowed once that request is cancelled", async () => {
  const rid = mr.saveDraft(h.eng(), null, h.header(), [L({ description: "Plywood 18mm", unit: "sheet" })]).id!;
  await refuses(() => mr.deleteItem(h.coord(), ply()), /^This item is on an open request or an open PO\.$/);
  mr.submitRequest(h.eng(), rid);
  await refuses(() => mr.deleteItem(h.coord(), ply()), /open request/);
  mr.cancelRequest(h.eng(), rid, "x");
  assert.match(mr.deleteItem(h.coord(), ply()).notice!, /has history, so it was hidden instead of deleted/);
});

test("deleteItem: an item with stock history is hidden, not deleted, and no longer matched", () => {
  move({ kind: "count", qty: 0, reason: "All used" });
  const r = mr.deleteItem(h.coord(), cement());
  assert.equal(r.notice, "“Cement OPC 50kg” has history, so it was hidden instead of deleted.");
  assert.equal(itemRow(cement())!.hidden, 1);
  assert.equal(q.history("stock", cement()).at(-1).action, "Stock item hidden");
  const rid = mr.saveDraft(h.eng(), null, h.header(), [L()]).id!;
  assert.equal(q.getLines(rid)[0].item_id, null, "hidden items are not matched to new lines");
  mr.createItem(h.store(), { name: "Cement OPC 50kg", unit: "bag" });
});

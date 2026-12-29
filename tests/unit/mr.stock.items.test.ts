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

const cement = async () => await h.item("Cement OPC 50kg");
const ply = async () => await h.item("Plywood 18mm");
const JVC = async () => await h.site("JVC");
const AYL = async () => await h.site("AYL");
const mankhool = async () => await h.company("AL MANKHOOL");
const move = async (o: Partial<{ item_id: unknown; site_id: unknown; kind: unknown; qty: unknown; reason: unknown }>, who?: Awaited<ReturnType<typeof h.store>>) =>
  { who ??= await h.store(); return await mr.stockMove(who, { item_id: await cement(), site_id: await JVC(), kind: "adjust", qty: 1, reason: "Test", ...o }); };
const ledgerOf = async (itemId: number) => await all<any>("SELECT * FROM mr_stock_ledger WHERE item_id=? ORDER BY id", itemId);
const itemRow = async (id: number) => await one<any>("SELECT * FROM mr_items WHERE id=?", id);
async function keeperOf(code: string) {
  const email = `keeper-${code.toLowerCase()}@demo.local`;
  if (!await val("SELECT id FROM users WHERE email=?", email)) {
    const id = (await mr.createUser(await h.test(), { name: `Keeper ${code}`, email, password: "secret12", phone: "0501234567" })).id!;
    await mr.addRole(await h.test(), id, "store_keeper", await h.site(code));
  }
  return await h.ctx(email);
}
const L = (o: Partial<mr.LineIn> = {}): mr.LineIn => ({ description: "Cement OPC 50kg", unit: "bag", qty: 10, est_price: 18, ...o });

// ---------------------------------------------------------------- opening / adjust
test("stockMove opening: adds stock, ledger “opening”, logged", async () => {
  const r = await move({ item_id: await ply(), kind: "opening", qty: 25, reason: "First count" });
  assert.equal(r.id, await ply());
  assert.equal(r.notice, "JVC Store: Plywood 18mm +25 sheet.");
  assert.equal(await q.balance(await ply(), await JVC()), 25);
  const l = (await ledgerOf(await ply())).at(-1);
  assert.deepEqual([l.movement, l.qty, l.reason, l.ref_type, l.user_id], ["opening", 25, "First count", "stock", await h.uid("store@demo.local")]);
  assert.equal((await q.history("stock", await ply())).at(-1).action, "Opening stock");
});

test("stockMove opening: must be above 0", async () => {
  await refuses(async () => await move({ kind: "opening", qty: -5 }), /^Opening stock must be above 0\.$/);
  await refuses(async () => await move({ kind: "opening", qty: 0 }), /^Enter a quantity \(not 0\)\.$/);
});

test("stockMove adjust: up and down, decimals, exactly to 0", async () => {
  assert.equal((await move({ qty: -2, reason: "Damaged" })).notice, "JVC Store: Cement OPC 50kg -2 bag.");
  assert.equal(await q.balance(await cement(), await JVC()), 118);
  await move({ qty: "0.5", reason: "Found" });
  assert.equal(await q.balance(await cement(), await JVC()), 118.5);
  await move({ qty: -118.5, reason: "Used" });
  assert.equal(await q.balance(await cement(), await JVC()), 0);
  assert.equal((await ledgerOf(await cement())).at(-1).movement, "adjust");
  assert.ok((await q.history("stock", await cement())).some((x) => x.action === "Stock adjusted"));
});

test("stockMove adjust: quantity must be a number other than 0", async () => {
  for (const qty of [0, "0", "", "abc", null, undefined]) await refuses(async () => await move({ qty }), /^Enter a quantity \(not 0\)\.$/);
});

test("stockMove: a reason is always required", async () => {
  for (const kind of ["adjust", "opening", "count"]) {
    await refuses(async () => await move({ kind, qty: 5, reason: "" }), /^A reason is required \(count, damage, found…\)\.$/);
    await refuses(async () => await move({ kind, qty: 5, reason: "   " }), /A reason is required/);
  }
});

test("stockMove: never below 0 at that store", async () => {
  await refuses(async () => await move({ qty: -120.001 }), /^This would take JVC Store below 0 \(it holds 120 bag\)\.$/);
  await refuses(async () => await move({ site_id: await AYL(), qty: -1 }), /This would take Ayla Store below 0 \(it holds 0 bag\)/);
  assert.equal(await q.balance(await cement(), await JVC()), 120);
  assert.equal((await ledgerOf(await cement())).length, 1, "nothing written on a refusal");
});

test("stockMove: an unknown kind is recorded as an adjustment", async () => {
  await move({ kind: "whatever", qty: 3 });
  assert.equal((await ledgerOf(await cement())).at(-1).movement, "adjust");
  assert.equal(await q.balance(await cement(), await JVC()), 123);
});

test("stockMove: each store has its own balance", async () => {
  await move({ site_id: await AYL(), kind: "opening", qty: 7 });
  assert.equal(await q.balance(await cement(), await AYL()), 7);
  assert.equal(await q.balance(await cement(), await JVC()), 120);
});

// ---------------------------------------------------------------- count
test("stockMove count: sets the balance to what was counted by recording the difference", async () => {
  const r = await move({ kind: "count", qty: 100, reason: "Monthly count" });
  assert.equal(r.notice, "JVC Store: Cement OPC 50kg -20 bag.");
  assert.equal(await q.balance(await cement(), await JVC()), 100);
  const l = (await ledgerOf(await cement())).at(-1);
  assert.equal(l.movement, "adjust");
  assert.equal(l.qty, -20);
  assert.equal(l.reason, "Counted 100 (was 120) — Monthly count");
  assert.equal((await q.history("stock", await cement())).at(-1).action, "Stock count set");
  await move({ kind: "count", qty: 150, reason: "Delivery found" });
  assert.equal(await q.balance(await cement(), await JVC()), 150);
  assert.equal((await ledgerOf(await cement())).at(-1).qty, 50);
});

test("stockMove count: 0 is allowed; counting at an empty store adds the full count", async () => {
  await move({ kind: "count", qty: 0, reason: "All used" });
  assert.equal(await q.balance(await cement(), await JVC()), 0);
  await move({ kind: "count", qty: "12", reason: "Count", site_id: await AYL() });
  assert.equal(await q.balance(await cement(), await AYL()), 12);
  assert.equal((await ledgerOf(await cement())).at(-1).qty, 12);
});

test("stockMove count: decimals give an exact difference", async () => {
  await move({ kind: "count", qty: 119.75, reason: "Count" });
  assert.equal((await ledgerOf(await cement())).at(-1).qty, -0.25);
  assert.equal(await q.balance(await cement(), await JVC()), 119.75);
});

test("stockMove count: refusals — same as now, below 0, blank or not a number", async () => {
  await refuses(async () => await move({ kind: "count", qty: 120, reason: "Count" }), /^JVC Store already holds 120 bag of Cement OPC 50kg\. Nothing to change\.$/);
  await refuses(async () => await move({ kind: "count", qty: "120.0000001", reason: "Count" }), /Nothing to change/);
  await refuses(async () => await move({ kind: "count", qty: -1, reason: "Count" }), /^A counted quantity cannot be below 0\.$/);
  for (const qty of ["", "  ", null, undefined, "abc"]) await refuses(async () => await move({ kind: "count", qty, reason: "Count" }), /^Enter the quantity you counted \(0 or more\)\.$/);
  assert.equal((await ledgerOf(await cement())).length, 1);
});

test("stockMove count: may go below what open lines hold (free stock goes negative, issuing is then refused)", async () => {
  const rid = (await mr.saveDraft(await h.eng(), null, h.header(), [L({ qty: 100 })])).id!;
  await mr.submitRequest(await h.eng(), rid);
  const lid = (await q.getLines(rid))[0].id;
  await mr.stockCheck(await h.store(), lid, { result: "auto" });
  await move({ kind: "count", qty: 50, reason: "Count" });
  assert.equal(await q.freeStock(await cement(), await JVC()), -50);
  await refuses(async () => await mr.issueLine(await h.store(), lid, { location: "GF" }), /holds only 50 bag/);
});

// ---------------------------------------------------------------- stockMove permissions / company
test("stockMove: only that store's keeper or a manager", async () => {
  for (const who of [await h.eng(), await h.acc(), await h.buyer()]) await refuses(async () => await move({}, who), /^Only that store's keeper or a manager can change its stock\.$/);
  await refuses(async () => await move({}, await keeperOf("AYL")), /store's keeper/);
  await move({ site_id: await AYL(), kind: "opening", qty: 3 }, await keeperOf("AYL"));
  await move({}, await keeperOf("JVC"));
  await move({}, await h.coord());
  await move({}, await h.test());
  assert.equal(await q.balance(await cement(), await JVC()), 123);
});

test("stockMove: item and store must be of this company", async () => {
  const mk = await h.ctx("store@demo.local", await mankhool());
  await refuses(async () => await mr.stockMove(mk, { item_id: await cement(), site_id: await h.site("JVC", await mankhool()), kind: "opening", qty: 1, reason: "x" }), /^Item not found\.$/);
  await refuses(async () => await move({ site_id: await h.site("JVC", await mankhool()) }), /Choose a project, building or yard of this company/);
  await refuses(async () => await move({ item_id: 999999 }), /Item not found/);
});

// ---------------------------------------------------------------- low stock
test("low stock: reaching the reorder level alerts once; going back above clears it", async () => {
  // cement: reorder level 20, 120 in stock
  const r1 = await move({ qty: -99, reason: "Used" });
  assert.doesNotMatch(r1.notice!, /running low/);
  assert.equal((await itemRow(await cement()))!.low_alert_at, null);
  const r2 = await move({ qty: -1, reason: "Used" }); // exactly 20
  assert.match(r2.notice!, /Cement OPC 50kg is running low \(20 bag left\)/);
  assert.ok((await itemRow(await cement()))!.low_alert_at);
  assert.ok((await q.history("stock", await cement())).some((x) => x.action === "Running low"));
  const r3 = await move({ qty: -5, reason: "Used" });
  assert.doesNotMatch(r3.notice!, /running low/, "alerted only once");
  await move({ qty: 50, reason: "Delivery" });
  assert.equal((await itemRow(await cement()))!.low_alert_at, null, "cleared when back above");
  assert.match((await move({ kind: "count", qty: 10, reason: "Count" })).notice!, /running low/, "alerts again after a restock");
});

test("low stock: the level is checked against all stores together; reorder 0 never alerts", async () => {
  await move({ site_id: await AYL(), kind: "opening", qty: 50 });
  assert.doesNotMatch((await move({ qty: -110, reason: "Used" })).notice!, /running low/, "60 in all");
  assert.doesNotMatch((await move({ item_id: await h.item("Concrete vibrator"), qty: -2, reason: "Repair" })).notice!, /running low/);
});

test("low stock: issuing from a request can raise the alert", async () => {
  const rid = (await mr.saveDraft(await h.eng(), null, h.header(), [L({ qty: 100 })])).id!;
  await mr.submitRequest(await h.eng(), rid);
  const lid = (await q.getLines(rid))[0].id;
  await mr.stockCheck(await h.store(), lid, { result: "auto" });
  const r = await mr.issueLine(await h.store(), lid, { location: "GF" });
  assert.match(r.notice!, /running low \(20 bag left\)/);
});

// ---------------------------------------------------------------- createItem
test("createItem: store keeper or manager adds an item (trimmed, category, reorder)", async () => {
  const r = await mr.createItem(await h.store(), { name: "  Sand (washed) ", unit: "ton", category: "Aggregates", reorder_level: "7.5" });
  assert.equal(r.notice, "Item “Sand (washed)” added.");
  const it = (await itemRow(r.id!))!;
  assert.deepEqual([it.name, it.unit, it.category, it.reorder_level, it.is_tool, it.company_id], ["Sand (washed)", "ton", "Aggregates", 7.5, 0, h.madar]);
  assert.equal((await q.history("stock", r.id!)).at(-1).action, "Stock item created");
  await mr.createItem(await h.coord(), { name: "Gravel", unit: "ton" });
  await mr.createItem(await h.test(), { name: "Gravel 2", unit: "ton" });
  await mr.createItem(await keeperOf("AYL"), { name: "Gravel 3", unit: "ton" });
});

test("createItem: with a quantity, it is the opening stock of that store", async () => {
  const r = await mr.createItem(await h.store(), { name: "Tie wire", unit: "roll", qty: "12.5", site_id: await JVC() });
  assert.match(r.notice!, /^Item “Tie wire” added\. .+ has 12\.5 roll\.$/);
  const rows = await ledgerOf(r.id!);
  assert.deepEqual(rows.map((x) => [x.site_id, x.movement, Number(x.qty)]), [[await JVC(), "opening", 12.5]]);
  assert.equal((await q.history("stock", r.id!)).at(-1).action, "Opening stock");
  // Empty or 0: only on the list, and no store is needed.
  for (const [name, qty] of [["Tie wire A", ""], ["Tie wire B", "0"]]) assert.deepEqual(await ledgerOf((await mr.createItem(await h.store(), { name, unit: "roll", qty })).id!), []);
  const tool = await mr.createItem(await h.coord(), { name: "Core cutter", unit: "pcs", is_tool: "1", qty: 2, site_id: await AYL() });
  assert.equal(Number((await ledgerOf(tool.id!))[0].qty), 2);
});

test("createItem: a refused quantity leaves no item behind", async () => {
  const sk = await keeperOf("AYL"), at = await JVC();
  await refuses(async () => await mr.createItem(sk, { name: "Nope", unit: "pcs", qty: 5, site_id: at }), /Only that store's keeper/);
  await refuses(async () => await mr.createItem(sk, { name: "Nope", unit: "pcs", qty: 5 }), /^Choose the store/);
  for (const qty of [-1, "abc"]) await refuses(async () => await mr.createItem(await h.store(), { name: "Nope", unit: "pcs", qty, site_id: at }), /^The quantity must be a number/);
  await refuses(async () => await mr.createItem(await h.store(), { name: "Cement OPC 50kg", unit: "bag", qty: 5, site_id: at }), /already exists/);
  await refuses(async () => await mr.createItem(await h.store(), { name: "Nope", unit: "pcs", qty: 5, site_id: 999999 }), /Choose a project/);
  assert.equal(await one("SELECT id FROM mr_items WHERE name='Nope'"), undefined);
});

test("stock cannot be put into a closed store", async () => {
  const at = await JVC(); await run("UPDATE mr_sites SET active=0 WHERE id=?", at);
  await refuses(async () => await mr.createItem(await h.store(), { name: "Late one", unit: "pcs", qty: 5, site_id: at }), /is closed/);
  assert.equal(await one("SELECT id FROM mr_items WHERE name='Late one'"), undefined);
  await refuses(() => move({}), /is closed/);
  await refuses(async () => await mr.stockJob(await h.store(), "in", { site_id: at, lines: [{ item_id: await cement(), qty: 1 }] }), /is closed/);
});

test("createItem: only a store keeper or a manager", async () => {
  for (const who of [await h.eng(), await h.acc(), await h.buyer()]) await refuses(async () => await mr.createItem(who, { name: "X", unit: "pcs" }), /^Only a store keeper or a manager can add stock items\.$/);
});

test("createItem: name and a known unit are required", async () => {
  await refuses(async () => await mr.createItem(await h.store(), { name: "", unit: "pcs" }), /^Item name is required\.$/);
  await refuses(async () => await mr.createItem(await h.store(), { name: "   ", unit: "pcs" }), /Item name is required/);
  await refuses(async () => await mr.createItem(await h.store(), { name: "X", unit: "crate" }), /^Choose a unit\.$/);
  await refuses(async () => await mr.createItem(await h.store(), { name: "X", unit: "" }), /Choose a unit/);
});

test("createItem: no duplicate name + unit (any case); another unit or another company is fine", async () => {
  await refuses(async () => await mr.createItem(await h.store(), { name: "cement opc 50KG", unit: "bag" }), /^An item with that name and unit already exists\.$/);
  await mr.createItem(await h.store(), { name: "Cement OPC 50kg", unit: "kg" });
  await mr.createItem(await h.ctx("store@demo.local", await mankhool()), { name: "Cement OPC 50kg", unit: "bag" });
});

test("createItem: a hidden item's name can be used again", async () => {
  await run("UPDATE mr_items SET hidden=1 WHERE id=?", await ply());
  const r = await mr.createItem(await h.store(), { name: "Plywood 18mm", unit: "sheet" });
  assert.notEqual(r.id, await ply());
});

test("createItem: reorder level below 0 or not a number becomes 0", async () => {
  assert.equal((await itemRow((await mr.createItem(await h.store(), { name: "A", unit: "pcs", reorder_level: "-3" })).id!))!.reorder_level, 0);
  assert.equal((await itemRow((await mr.createItem(await h.store(), { name: "B", unit: "pcs", reorder_level: "abc" })).id!))!.reorder_level, 0);
  assert.equal((await itemRow((await mr.createItem(await h.store(), { name: "C", unit: "pcs" })).id!))!.reorder_level, 0);
});

test("createItem: tools (is_tool 1/true/tool)", async () => {
  for (const [v, tool] of [["1", 1], ["true", 1], ["tool", 1], ["0", 0], ["", 0], ["yes", 0]] as const) {
    const r = await mr.createItem(await h.store(), { name: `Thing ${v}`, unit: "pcs", is_tool: v });
    assert.equal((await itemRow(r.id!))!.is_tool, tool, v);
    assert.match(r.notice!, tool ? /^Tool “/ : /^Item “/);
  }
});

// ---------------------------------------------------------------- updateItem / setItemTool
test("updateItem: name, category and reorder level; blank keeps the old value", async () => {
  const id = await ply();
  const ply_ = () => id;
  await mr.updateItem(await h.store(), ply_(), { name: "Plywood 18 mm", category: "Wood", reorder_level: "4" });
  let it = (await itemRow(ply_()))!;
  assert.deepEqual([it.name, it.category, it.reorder_level], ["Plywood 18 mm", "Wood", 4]);
  const r = await mr.updateItem(await h.store(), ply_(), { name: "  ", reorder_level: "" });
  assert.equal(r.notice, "Item saved.");
  it = (await itemRow(ply_()))!;
  assert.deepEqual([it.name, it.category, it.reorder_level], ["Plywood 18 mm", "Wood", 4], "category omitted is kept too");
  const changes = (await q.history("stock", ply_())).filter((x) => x.action === "Reorder level changed");
  assert.equal(changes.length, 1, "logged only when the level changes");
  assert.deepEqual([changes[0].old_value, changes[0].new_value], ["10", "4"]);
});

test("updateItem: reorder level cannot be negative or not a number", async () => {
  await refuses(async () => await mr.updateItem(await h.store(), await ply(), { reorder_level: -1 }), /^Reorder level cannot be negative\.$/);
  await refuses(async () => await mr.updateItem(await h.store(), await ply(), { reorder_level: "abc" }), /Reorder level cannot be negative/);
  assert.equal((await itemRow(await ply()))!.reorder_level, 10);
});

test("updateItem: only store keeper or manager; another company's item is not found", async () => {
  for (const who of [await h.eng(), await h.acc(), await h.buyer()]) await refuses(async () => await mr.updateItem(who, await ply(), { reorder_level: 1 }), /^Only a store keeper or a manager can edit stock items\.$/);
  await refuses(async () => await mr.updateItem(await h.ctx("store@demo.local", await mankhool()), await ply(), { reorder_level: 1 }), /^Item not found\.$/);
});

test("updateItem: raising the reorder level to the stock alerts; lowering it clears the alert", async () => {
  const r = await mr.updateItem(await h.store(), await cement(), { reorder_level: 120 });
  assert.match(r.notice!, /Cement OPC 50kg is running low \(120 bag left\)/);
  assert.ok((await itemRow(await cement()))!.low_alert_at);
  await mr.updateItem(await h.store(), await cement(), { reorder_level: 20 });
  assert.equal((await itemRow(await cement()))!.low_alert_at, null);
});

test("updateItem: renaming to another item's name + unit is accepted (no duplicate check, unlike createItem)", async () => {
  // QUESTION: createItem refuses a duplicate name+unit, updateItem does not. Asserting the current behaviour.
  const id = (await mr.createItem(await h.store(), { name: "Cement other", unit: "bag" })).id!;
  await mr.updateItem(await h.store(), id, { name: "Cement OPC 50kg" });
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_items WHERE company_id=? AND name='Cement OPC 50kg' AND unit='bag'", h.madar)), 2);
});

test("setItemTool: moves an item between Materials and Tools; no change is reported", async () => {
  const r = await mr.setItemTool(await h.store(), await ply(), true);
  assert.equal(r.notice, "“Plywood 18mm” moved to Tools & equipment.");
  assert.equal((await itemRow(await ply()))!.is_tool, 1);
  assert.equal((await mr.setItemTool(await h.store(), await ply(), true)).notice, "No change.");
  await mr.setItemTool(await h.coord(), await ply(), false);
  assert.equal((await itemRow(await ply()))!.is_tool, 0);
  await refuses(async () => await mr.setItemTool(await h.eng(), await ply(), true), /Only a store keeper or a manager can change stock items/);
  await refuses(async () => await mr.setItemTool(await h.ctx("store@demo.local", await mankhool()), await ply(), true), /Item not found/);
});

// ---------------------------------------------------------------- deleteItem
test("deleteItem: an unused item is deleted", async () => {
  const id = (await mr.createItem(await h.store(), { name: "Spare", unit: "pcs" })).id!;
  assert.equal((await mr.deleteItem(await h.coord(), id)).notice, "“Spare” deleted.");
  assert.equal(await itemRow(id), undefined);
});

test("deleteItem: needs a manager; another company's item is not found", async () => {
  await refuses(async () => await mr.deleteItem(await h.store(), await ply()), /^Deleting an item needs a manager\.$/);
  await refuses(async () => await mr.deleteItem(await h.eng(), await ply()), /needs a manager/);
  await refuses(async () => await mr.deleteItem(await h.ctx("coordinator@demo.local", await mankhool()), await ply()), /^Item not found\.$/);
});

test("deleteItem: refused while in stock at any store", async () => {
  await refuses(async () => await mr.deleteItem(await h.coord(), await cement()), /^This item is still in stock somewhere\. Adjust it to 0 first\.$/);
  await move({ item_id: await ply(), site_id: await AYL(), kind: "opening", qty: 1 });
  await refuses(async () => await mr.deleteItem(await h.coord(), await ply()), /still in stock somewhere/);
});

test("deleteItem: refused while on an open request (draft included); allowed once that request is cancelled", async () => {
  const rid = (await mr.saveDraft(await h.eng(), null, h.header(), [L({ description: "Plywood 18mm", unit: "sheet" })])).id!;
  await refuses(async () => await mr.deleteItem(await h.coord(), await ply()), /^This item is on an open request or an open PO\.$/);
  await mr.submitRequest(await h.eng(), rid);
  await refuses(async () => await mr.deleteItem(await h.coord(), await ply()), /open request/);
  await mr.cancelRequest(await h.eng(), rid, "x");
  assert.match((await mr.deleteItem(await h.coord(), await ply())).notice!, /has history, so it was hidden instead of deleted/);
});

test("deleteItem: an item with stock history is hidden, not deleted, and no longer matched", async () => {
  await move({ kind: "count", qty: 0, reason: "All used" });
  const r = await mr.deleteItem(await h.coord(), await cement());
  assert.equal(r.notice, "“Cement OPC 50kg” has history, so it was hidden instead of deleted.");
  assert.equal((await itemRow(await cement()))!.hidden, 1);
  assert.equal((await q.history("stock", await cement())).at(-1).action, "Stock item hidden");
  const rid = (await mr.saveDraft(await h.eng(), null, h.header(), [L()])).id!;
  assert.equal((await q.getLines(rid))[0].item_id, null, "hidden items are not matched to new lines");
  await mr.createItem(await h.store(), { name: "Cement OPC 50kg", unit: "bag" });
});

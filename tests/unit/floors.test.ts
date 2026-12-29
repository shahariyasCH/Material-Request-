// Stock → Floors (what each floor used, the tools there) and items counted in m³ and in wheelbarrows.
import { freshDb, helpers, refuses } from "./_setup";
import { test, beforeEach } from "node:test";
import mysql from "mysql2/promise";
import assert from "node:assert/strict";
import { all, one, run, seedFloorsOnce, val } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { floorIn, placeText } from "../../lib/floor-names";
import { building, floorMoves, floorsOf, usedOf, type Floor } from "../../lib/floors";
import { requestFormData } from "../../lib/forms";
import { cleanRequestDraft, requestData, stockData, type StockDraft } from "../../lib/assistant";
import { requestTurn, stockTurn } from "../../lib/chat-engine";
import { daysFromToday } from "../../lib/time";
import { altText, qtyBoth, ruleText } from "../../lib/units";

let H: Awaited<ReturnType<typeof helpers>>;
let cement = 0, drill = 0, sand = 0, F: Floor[] = [];
const f = (name: string) => F.find((x) => x.name === name)!;
const newItem = async (name: string, unit: string, tool: number, qty: number) => {
  const id = (await run("INSERT INTO mr_items (company_id, name, unit, category, reorder_level, created_at, is_tool) VALUES (?,?,?,'',0,'2026-01-01 00:00:00',?)", H.madar, name, unit, tool)).id;
  if (qty) await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,'opening',?,'test','2026-01-01 00:00:00')", H.madar, id, H.jvc, qty);
  return id;
};
beforeEach(async () => {
  await freshDb(); H = await helpers();
  cement = await H.item("Cement OPC 50kg");
  drill = await newItem("Drill machine", "pcs", 1, 10);
  sand = await newItem("Black sand", "m³", 0, 3);
  F = await floorsOf(H.jvc);
});
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
const bal = (item: number) => q.balance(item, H.jvc);
const give = async (o: Partial<mr.DirectIssueIn> & { lines: mr.DirectIssueIn["lines"] }) =>
  await mr.directIssue(await H.store(), { site_id: H.jvc, to_kind: "site", floor: "", location: "", expected_return: daysFromToday(7), ...o });
const rule = async () => mr.setSiteUnit(await H.store(), sand, { big: "m³", small: "wheelbarrow", per: 15 });

test("the JVC school has its six floors; other sites have none", async () => {
  assert.deepEqual(F.map((x) => x.name), ["Basement", "Ground floor", "1st floor", "2nd floor", "3rd floor", "Roof top"]);
  const other = Number(await val("SELECT id FROM mr_sites WHERE company_id=? AND id<>? ORDER BY id LIMIT 1", H.madar, H.jvc));
  assert.deepEqual(await floorsOf(other), []);
});

test("a written place names its floor, only when it is clear", () => {
  const is = (t: string) => floorIn(t, F)?.name ?? null;
  for (const [t, want] of [["Block A, 2nd floor", "2nd floor"], ["Level 3 room 5", "3rd floor"], ["GF store room", "Ground floor"], ["ground", "Ground floor"], ["roof", "Roof top"], ["first floor", "1st floor"],
    ["BASEMENT parking", "Basement"], ["Block B", null], ["playground", null], ["Gate 2", null], ["1st and 2nd floor", null], ["9th floor", null], ["water proofing", null], ["room 3", null], ["", null]] as const) assert.equal(is(t), want, t);
  assert.equal(floorIn("Mezzanine, east", [...F, { ...F[0], id: 99, name: "Mezzanine" }])?.id, 99);
  assert.equal(placeText(f("2nd floor"), "Room 5", F), "2nd floor · Room 5");
  assert.equal(placeText(f("2nd floor"), "2nd floor room 5", F), "2nd floor room 5");
  assert.equal(placeText(f("2nd floor"), "", F), "2nd floor");
});

test("goods out: the floor must be chosen, belongs to the site, and is kept", async () => {
  await refuses(() => give({ lines: [{ item_id: cement, qty: 1 }] }), /Choose the floor/);
  await refuses(() => give({ floor: 999999, lines: [{ item_id: cement, qty: 1 }] }), /Choose the floor again/);
  await refuses(() => give({ floor: "other", lines: [{ item_id: cement, qty: 1 }] }), /where on site/i);
  const a = await give({ floor: f("2nd floor").id, location: "Room 5", lines: [{ item_id: cement, qty: 4 }] });
  assert.deepEqual({ ...(await one("SELECT floor_id, location FROM mr_issues WHERE id=?", a.id)) }, { floor_id: f("2nd floor").id, location: "2nd floor · Room 5" });
  const b = await give({ floor: "other", location: "Gate 2", lines: [{ item_id: cement, qty: 1 }] });
  assert.equal(await val("SELECT floor_id FROM mr_issues WHERE id=?", b.id), null);
  const c = await give({ floor: undefined, location: "roof", lines: [{ item_id: cement, qty: 1 }] });
  assert.equal(await val("SELECT floor_id FROM mr_issues WHERE id=?", c.id), f("Roof top").id, "not asked (chat): read from the place");
  const d = await give({ to_kind: "employee", name: "Raju", floor: f("Basement").id, lines: [{ item_id: cement, qty: 1 }] });
  assert.match(String(await val("SELECT reason FROM mr_stock_ledger WHERE ref_type='issue' AND ref_id=?", d.id)), /Raju.*Basement/);
});

test("the building: materials add up per floor, a tool leaves its floor when it comes back", async () => {
  const two = f("2nd floor").id;
  await give({ floor: two, lines: [{ item_id: cement, qty: 4 }, { item_id: drill, qty: 2 }] });
  const r = await give({ floor: two, location: "Room 1", lines: [{ item_id: cement, qty: 6 }] });
  await give({ floor: "other", location: "Gate", lines: [{ item_id: cement, qty: 1 }] });
  let b = await building(H.madar, H.jvc);
  assert.equal(b.floors[0].name, "Roof top", "the top one first");
  const at = () => b.floors.find((x) => x.id === two)!;
  assert.deepEqual([at().materials, at().tools, at().late], [1, 1, 0]);
  assert.equal(b.none?.materials, 1);
  const used = usedOf((await floorMoves(H.madar, H.jvc)).filter((m) => m.floor_id === two));
  assert.deepEqual(used.map((u) => [u.item, u.qty]), [["Cement OPC 50kg", 10]]);
  const line = Number(await val("SELECT id FROM mr_issue_lines WHERE item_id=?", drill));
  await mr.returnDirect(await H.store(), line, { qty: 2, condition: "good", photo: "t.jpg" });
  b = await building(H.madar, H.jvc);
  assert.equal(at().tools, 0);
  assert.equal((await floorMoves(H.madar, H.jvc, { from: "2020-01-01", to: "2020-12-31" })).length, 0);
  // Wrong floor: moved, the room stays, the stock is the same.
  const had = await bal(cement);
  await refuses(async () => mr.setFloor(await H.eng(), "issue", r.id!, f("1st floor").id), /Only the store keeper/);
  await mr.setFloor(await H.store(), "issue", r.id!, f("1st floor").id);
  assert.equal(await val("SELECT location FROM mr_issues WHERE id=?", r.id), "1st floor · Room 1");
  assert.equal(await bal(cement), had);
});

test("a request's GIN goes to a floor too, and can be moved", async () => {
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,'agent_stock','1') ON DUPLICATE KEY UPDATE value='1'", H.madar);
  const id = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Cement OPC 50kg", unit: "bag", qty: 8, est_price: 0 } as any])).id!;
  await mr.submitRequest(await H.eng(), id);
  const line = (await q.getLines(id))[0];
  await refuses(async () => mr.issueGin(await H.store(), { request_id: id, lines: [{ line_id: line.id }], location: "", floor: "" }), /Choose the floor/);
  await refuses(async () => mr.issueGin(await H.store(), { request_id: id, lines: [{ line_id: line.id }], location: "", floor: "other" }), /area or location/);
  await mr.issueGin(await H.store(), { request_id: id, lines: [{ line_id: line.id }], location: "Room 9", floor: f("3rd floor").id });
  const g = (await one<any>("SELECT * FROM mr_gins WHERE request_id=?", id))!;
  assert.deepEqual([g.floor_id, g.location], [f("3rd floor").id, "3rd floor · Room 9"]);
  assert.equal((await building(H.madar, H.jvc)).floors.find((x) => x.name === "3rd floor")!.materials, 1);
  await mr.setFloor(await H.store(), "gin", g.id, f("Basement").id);
  assert.equal((await q.getLines(id))[0].issue_location, "Basement · Room 9");
});

test("Settings: add, order and remove floors; a used one stays in the history", async () => {
  const ad = await H.test();
  await refuses(async () => mr.addFloor(await H.store(), H.jvc, "4th floor"), /./);
  await refuses(() => mr.addFloor(ad, H.jvc, "basement"), /already has/);
  await mr.addFloor(ad, H.jvc, "4th floor");
  await mr.moveFloor(ad, (await floorsOf(H.jvc)).at(-1)!.id, false);
  assert.deepEqual((await floorsOf(H.jvc)).slice(-2).map((x) => x.name), ["4th floor", "Roof top"]);
  await give({ floor: f("Basement").id, lines: [{ item_id: cement, qty: 1 }] });
  await mr.removeFloor(ad, f("Basement").id); await mr.removeFloor(ad, f("1st floor").id);
  assert.equal((await floorsOf(H.jvc)).length, 5);
  assert.equal(await val("SELECT active FROM mr_floors WHERE id=?", f("Basement").id), 0);
  assert.equal(await val("SELECT COUNT(*) FROM mr_floors WHERE id=?", f("1st floor").id), 0);
  assert.ok((await building(H.madar, H.jvc)).floors.some((x) => x.name === "Basement" && !x.active));
  await refuses(() => give({ floor: f("Basement").id, lines: [{ item_id: cement, qty: 1 }] }), /Choose the floor again/);
  await mr.addFloor(ad, H.jvc, "Basement");
  assert.equal((await floorsOf(H.jvc))[0].id, f("Basement").id, "back as it was");
});

test("set up once: old issues get their floor; run again, nothing changes", async () => {
  const a = await give({ floor: undefined, location: "Block A, 2nd floor", lines: [{ item_id: cement, qty: 1 }] });
  await run("UPDATE mr_issues SET floor_id=NULL"); await run("DELETE FROM mr_floors"); await run("DELETE FROM mr_jobs WHERE name='seed:floors'");
  const pool = mysql.createPool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
  try { await seedFloorsOnce(pool); await seedFloorsOnce(pool); } finally { await pool.end(); }
  const list = await floorsOf(H.jvc);
  assert.equal(list.length, 6);
  assert.equal(await val("SELECT floor_id FROM mr_issues WHERE id=?", a.id), list.find((x) => x.name === "2nd floor")!.id);
  assert.ok((await requestFormData(H.madar)).zones[H.jvc].includes("Roof top"), "offered as a place on requests");
});

// ---------- m³ and wheelbarrows ----------
test("1 m³ = 15 wheelbarrows: received in m³, given out in wheelbarrows", async () => {
  await rule();
  const item = (await one<any>("SELECT * FROM mr_items WHERE id=?", sand))!;
  assert.equal(ruleText(item), "1 m³ = 15 wheelbarrows"); assert.equal(altText(item, 1 / 15), "1 wheelbarrow"); assert.equal(qtyBoth(item, 3), "3 m³ (45 wheelbarrows)");
  const r = await give({ floor: f("1st floor").id, lines: [{ item_id: sand, qty: 10, unit: "wheelbarrow" }, { item_id: sand, qty: 1, unit: "m³" }] });
  near(await bal(sand), 3 - 10 / 15 - 1);
  assert.match(String(await val("SELECT reason FROM mr_stock_ledger WHERE ref_id=? AND ref_type='issue'", r.id)), /25 wheelbarrows/);
  await refuses(() => give({ floor: "other", location: "x", lines: [{ item_id: sand, qty: 21, unit: "wheelbarrow" }] }), /only 1\.333 m³ \(20 wheelbarrows\) free/);
  await refuses(() => give({ floor: "other", location: "x", lines: [{ item_id: sand, qty: 1, unit: "bag" }] }), /counted in m³ or wheelbarrow/);
  await give({ floor: f("1st floor").id, lines: [{ item_id: sand, qty: 20, unit: "wheelbarrow" }] });
  near(await bal(sand), 0);
  await mr.stockJob(await H.store(), "in", { site_id: H.jvc, lines: [{ item_id: sand, qty: 2, unit: "m³" }] });
  await mr.stockJob(await H.store(), "count", { site_id: H.jvc, lines: [{ item_id: sand, qty: 28, unit: "wheelbarrow" }] });
  near(await bal(sand), 28 / 15);
  const same = await mr.stockJob(await H.store(), "count", { site_id: H.jvc, lines: [{ item_id: sand, qty: 28, unit: "wheelbarrow" }] });
  assert.match(same.notice!, /Nothing to change/);
  near(usedOf((await floorMoves(H.madar, H.jvc)).filter((m) => m.floor_id === f("1st floor").id))[0].qty, 3);
});

test("an item kept in wheelbarrows changes over to m³ with the same amount", async () => {
  const old = await newItem("Red sand", "wheelbarrow", 0, 30), sk = await H.store();
  await give({ floor: f("Basement").id, lines: [{ item_id: old, qty: 15 }] });
  await refuses(() => mr.setSiteUnit(sk, old, { big: "ton", small: "bag", per: 5 }), /one of the two units must be wheelbarrow/);
  await refuses(() => mr.setSiteUnit(sk, old, { big: "m³", small: "wheelbarrow", per: 0 }), /how many wheelbarrows/);
  await refuses(() => mr.setSiteUnit(sk, drill, { big: "set", small: "pcs", per: 2 }), /Tools/);
  await refuses(async () => mr.setSiteUnit(await H.eng(), old, { big: "m³", small: "wheelbarrow", per: 15 }), /Only a store keeper/);
  await mr.setSiteUnit(sk, old, { big: "m³", small: "wheelbarrow", per: 15 });
  near(await bal(old), 1);
  assert.equal(await val("SELECT unit FROM mr_items WHERE id=?", old), "m³");
  near(usedOf((await floorMoves(H.madar, H.jvc)).filter((m) => m.floor_id === f("Basement").id))[0].qty, 1);
  await mr.setSiteUnit(sk, old, {});
  assert.equal(await val("SELECT alt_unit FROM mr_items WHERE id=?", old), null);
  const twin = await newItem("Black sand", "wheelbarrow", 0, 5);
  await refuses(() => mr.setSiteUnit(sk, twin, { big: "m³", small: "wheelbarrow", per: 15 }), /already an item/);
});

test("a request in wheelbarrows becomes m³; an open one blocks the change-over", async () => {
  await rule();
  const id = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Black sand", unit: "wheelbarrow", qty: 30, est_price: 0 } as any])).id!;
  const l = (await q.getLines(id))[0];
  assert.deepEqual([l.unit, Number(l.qty), l.item_id], ["m³", 2, sand]);
  assert.match(l.purpose, /30 wheelbarrows/);
  const agg = await newItem("Aggregate", "wheelbarrow", 0, 30);
  const r2 = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Aggregate", unit: "wheelbarrow", qty: 5, est_price: 0 } as any])).id!;
  await mr.submitRequest(await H.eng(), r2);
  await refuses(async () => mr.setSiteUnit(await H.store(), agg, { big: "m³", small: "wheelbarrow", per: 15 }), /open request/);
});

test("stock by voice understands wheelbarrows", async () => {
  await rule();
  const data = await stockData(H.madar, (await H.store()).who);
  const none: StockDraft = { kind: null, item_id: null, site_id: null, qty: null, reason: null };
  assert.match(stockTurn(data, none, "how much black sand do we have").reply, /3 m³ \(45 wheelbarrows\)/);
  for (const said of ["used 10 wheelbarrows black sand at jvc", "used 10 wheel barrows of black sand at jvc"]) {
    const t = stockTurn(data, none, said);
    const done = t.draft.ask === "ready" ? t : stockTurn(data, t.draft, "yes"); // it may ask "do you mean Black sand?" first
    near(done.draft.qty!, -0.666667); assert.match(done.reply, /10 wheelbarrows/);
  }
  near(stockTurn(data, none, "used 2 cbm black sand at jvc").draft.qty!, -2);
  // Asked "how many?", the answer is in wheelbarrows; and the wheelbarrow itself is still a tool.
  const asked = stockTurn(data, none, "used some black sand at jvc"), yes = asked.draft.item_id ? asked : stockTurn(data, asked.draft, "yes");
  near(stockTurn(data, yes.draft, "10 wheelbarrows").draft.qty!, -0.666667);
  const barrow = { id: 900, name: "Wheel barrow", unit: "pcs", tool: true, reorder: 0, bal: { [H.jvc]: 3 }, alt_unit: null, alt_per: null };
  assert.equal(stockTurn({ ...data, items: [...data.items, barrow] }, none, "i counted 4 wheel barrows at jvc").draft.item_id, 900);
  // A chat request in wheelbarrows is saved in m³ (never the same number in m³).
  const rd = await requestData(H.madar);
  const line = requestTurn(rd, cleanRequestDraft(rd, {}), "30 wheelbarrows black sand").draft.lines[0];
  assert.deepEqual([line.description, line.qty, line.unit], ["Black sand", 30, "wheelbarrow"]);
  assert.equal(cleanRequestDraft(rd, { lines: [line] }).lines[0].qty, 30);
  assert.ok((await all("SELECT id FROM mr_items")).length);
});

// ---------- the small print ----------
const put = async (o: object) => mr.stockJob(await H.store(), "in", { site_id: H.jvc, lines: [o as any] });
const alnoor = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? ORDER BY id LIMIT 1", H.madar));

test("all of it means all of it: 0.667 m³ out of 0.666667, and 10 of 10 wheelbarrows", async () => {
  await rule();
  await mr.stockJob(await H.store(), "count", { site_id: H.jvc, lines: [{ item_id: sand, qty: 10, unit: "wheelbarrow" }] });
  await give({ floor: "other", location: "Gate", lines: [{ item_id: sand, qty: 0.667, unit: "m³" }] });
  assert.equal(await bal(sand), 0);
  assert.equal(altText({ unit: "m³", alt_unit: "wheelbarrow", alt_per: 15 }, 0.666667), "10 wheelbarrows");
});

test("sand typed as a new item in wheelbarrows goes to the m³ item, not to a second one", async () => {
  await rule();
  await put({ new_name: "Black sand", new_unit: "wheelbarrow", qty: 15 });
  near(await bal(sand), 4);
  assert.equal(await val("SELECT COUNT(*) FROM mr_items WHERE company_id=? AND lower(name)='black sand'", H.madar), 1);
  await refuses(async () => mr.createItem(await H.store(), { name: "Black sand", unit: "wheelbarrow" }), /./);
});

test("an empty second item in wheelbarrows does not catch the request", async () => {
  const twin = await newItem("Black sand", "wheelbarrow", 0, 0);
  await rule();
  const id = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Black sand", unit: "wheelbarrow", qty: 30, est_price: 0 } as any])).id!;
  const l = (await q.getLines(id))[0];
  assert.deepEqual([l.item_id, l.unit, Number(l.qty)], [sand, "m³", 2]); assert.notEqual(l.item_id, twin);
});

test("a corrected number leaves the stock and the old issues alone, and asks for a count", async () => {
  const old = await newItem("Red sand", "wheelbarrow", 0, 30), sk = await H.store();
  await mr.setSiteUnit(sk, old, { big: "m³", small: "wheelbarrow", per: 15 });
  near(await bal(old), 2);
  await mr.setSiteUnit(sk, old, { big: "m³", small: "wheelbarrow", per: 10 });
  near(await bal(old), 2);
  await mr.setSiteUnit(sk, old, {}); await mr.setSiteUnit(sk, old, { big: "m³", small: "wheelbarrow", per: 10 });
  near(await bal(old), 2);
  await give({ floor: f("Basement").id, lines: [{ item_id: old, qty: 10, unit: "wheelbarrow" }] });
  const r = await mr.setSiteUnit(sk, old, { big: "m³", small: "wheelbarrow", per: 20 });
  near(await bal(old), 1);
  assert.match(r.notice!, /count Red sand again/);
  // What went out before is still 10 wheelbarrows.
  const u = usedOf((await floorMoves(H.madar, H.jvc)).filter((m) => m.floor_id === f("Basement").id))[0];
  near(u.qty, 1);
  assert.deepEqual({ ...(await one("SELECT alt_unit, alt_per FROM mr_issue_lines WHERE item_id=?", old)) }, { alt_unit: "wheelbarrow", alt_per: 10 });
});

test("the wrong floor is changed: block and room stay, and it can be no floor at all", async () => {
  const sk = await H.store(), loc = (id: number) => val("SELECT location FROM mr_issues WHERE id=?", id);
  const a = await give({ floor: f("2nd floor").id, location: "Room 5", lines: [{ item_id: cement, qty: 1 }] });
  await run("UPDATE mr_issues SET location='Block A, 2nd floor, Room 5' WHERE id=?", a.id);
  await mr.setFloor(sk, "issue", a.id!, f("3rd floor").id);
  assert.match(String(await loc(a.id!)), /3rd floor.*Block A.*Room 5/); assert.doesNotMatch(String(await loc(a.id!)), /2nd/);
  await mr.setFloor(sk, "issue", a.id!, "other");
  assert.equal(await val("SELECT floor_id FROM mr_issues WHERE id=?", a.id), null);
  assert.doesNotMatch(String(await loc(a.id!)), /floor/); assert.match(String(await loc(a.id!)), /Block A/);
  assert.equal((await building(H.madar, H.jvc)).none?.materials, 1);
});

test("a rounded delivery closes the LPO line; an old price per wheelbarrow is not a price per m³", async () => {
  await rule();
  const po = (await mr.createPo(await H.coord(), { site_id: H.jvc, supplier_id: await alnoor(), payment_terms: "Cash" }, [{ description: "Black sand", unit: "m³", qty: 2, unit_price: 60 } as any])).id!;
  await run("UPDATE mr_pos SET status='approved' WHERE id=?", po); await run("UPDATE mr_po_lines SET qty=0.666667 WHERE po_id=?", po);
  const pl = (await q.getPoLines(po))[0];
  await mr.receive(await H.store(), po, { location: "Yard" }, [{ po_line_id: pl.id, qty: 0.667 }]);
  near(Number((await q.getPoLines(po))[0].received_qty), 0.666667); near(await bal(sand), 3.666667);
  await run("UPDATE mr_po_lines SET unit='wheelbarrow', unit_price=4 WHERE po_id=?", po);
  const id = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Black sand", unit: "m³", qty: 1, est_price: 0 } as any])).id!;
  assert.notEqual(Number((await q.getLines(id))[0].est_price), 4);
});

test("chat: a corrected number after wheelbarrows is still wheelbarrows", async () => {
  await rule();
  const data = await stockData(H.madar, (await H.store()).who);
  const none: StockDraft = { kind: null, item_id: null, site_id: null, qty: null, reason: null };
  let t = stockTurn(data, none, "used 10 wheelbarrows black sand at jvc");
  if (t.draft.ask !== "ready") t = stockTurn(data, t.draft, "yes");
  near(stockTurn(data, t.draft, "no, 12").draft.qty!, -0.8);
});

test("1.333 m³ is shown as 20 wheelbarrows, and all 20 can go out", async () => {
  await rule();
  await mr.stockJob(await H.store(), "count", { site_id: H.jvc, lines: [{ item_id: sand, qty: 1.333, unit: "m³" }] });
  await give({ floor: "other", location: "Gate", lines: [{ item_id: sand, qty: 20, unit: "wheelbarrow" }] });
  assert.equal(await bal(sand), 0);
});

test("asking for the amount on the screen does not send 0 m³ for approval; the wheelbarrows on the line follow its quantity", async () => {
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,'agent_stock','1') ON DUPLICATE KEY UPDATE value='1'", H.madar);
  await rule();
  await mr.stockJob(await H.store(), "count", { site_id: H.jvc, lines: [{ item_id: sand, qty: 10, unit: "wheelbarrow" }] });
  const ask = async (id: number | null, unit: string, qty: number, purpose = "") => (await mr.saveDraft(await H.eng(), id, H.header(), [{ description: "Black sand", unit, qty, est_price: 0, purpose } as any])).id!;
  const id = await ask(null, "m³", 0.667);
  await mr.submitRequest(await H.eng(), id);
  assert.deepEqual((await q.getLines(id)).map((l) => l.status), ["in_stock"]);
  const d = await ask(null, "wheelbarrow", 30, "Plaster");
  const p = async () => (await q.getLines(d))[0].purpose;
  assert.equal(await p(), "Plaster · 30 wheelbarrows");
  await ask(d, "m³", 4, await p());
  assert.equal(await p(), "Plaster · 60 wheelbarrows");
  await ask(d, "wheelbarrow", 45, await p());
  assert.equal(await p(), "Plaster · 45 wheelbarrows");
});

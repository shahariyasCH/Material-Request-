// The one-off clean-up: the stock history goes, every amount stays.
import { TEST_DIR, freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { all, run, val } from "../../lib/db";
import { movements } from "../../lib/activity";
import { clearStockHistory } from "../../lib/stock-history";
import * as mr from "../../lib/mr";
import { daysFromToday } from "../../lib/time";

let H: Awaited<ReturnType<typeof helpers>>;
beforeEach(async () => { await freshDb(); H = await helpers(); });
const bal = async () => (await all<any>("SELECT item_id, site_id, ROUND(SUM(qty),6) q FROM mr_stock_ledger GROUP BY item_id, site_id HAVING q<>0 ORDER BY item_id, site_id")).map((r) => `${r.item_id}@${r.site_id}=${r.q}`);
const mark = () => fs.writeFileSync(path.join(TEST_DIR, "clear-stock-history.json"), "{}");

test("history goes, stock stays, tools that are out can come back; it runs once", async () => {
  assert.equal(await clearStockHistory(), null, "no file on the server: nothing happens");
  const sk = await H.store(), cem = await H.item("Cement OPC 50kg");
  const drill = (await run("INSERT INTO mr_items (company_id, name, unit, category, reorder_level, created_at, is_tool) VALUES (?,'Drill X','pcs','',0,'2026-01-01 00:00:00',1)", H.madar)).id;
  await mr.stockJob(sk, "in", { site_id: H.jvc, lines: [{ item_id: cem, qty: 12.5 }, { item_id: drill, qty: 3 }] });
  const floor = Number(await val("SELECT id FROM mr_floors WHERE site_id=? ORDER BY pos LIMIT 1", H.jvc));
  await mr.directIssue(sk, { site_id: H.jvc, to_kind: "site", floor, location: "", expected_return: daysFromToday(3), lines: [{ item_id: cem, qty: 4 }, { item_id: drill, qty: 2 }] } as any);
  const was = await bal(), issues = await val("SELECT COUNT(*) FROM mr_issue_lines");
  assert.ok((await movements(H.madar, false, { from: "", to: "" })).total > 0);
  mark();
  assert.match((await clearStockHistory())!, /stock history removed/);
  assert.deepEqual(await bal(), was);
  for (const tools of [true, false]) assert.equal((await movements(H.madar, tools, { from: "", to: "" })).total, 0);
  assert.equal(await val("SELECT COUNT(*) FROM mr_history WHERE entity='stock'"), 0);
  assert.equal(await val("SELECT COUNT(*) FROM mr_issue_lines"), issues);
  const dir = path.join(TEST_DIR, "before-stock-history");
  assert.ok(fs.readdirSync(dir).some((f) => f.endsWith(".sql.gz")), "a backup first");
  // Work goes on: the tool comes back, and that is the first new movement.
  await mr.returnDirect(sk, Number(await val("SELECT id FROM mr_issue_lines WHERE item_id=?", drill)), { qty: 2, condition: "good", photo: "t.jpg" });
  assert.equal(Number(await val("SELECT SUM(qty) FROM mr_stock_ledger WHERE item_id=?", drill)), 3);
  assert.equal((await movements(H.madar, true, { from: "", to: "" })).total, 1);
  mark();
  assert.match((await clearStockHistory())!, /already done/);
  assert.equal((await movements(H.madar, true, { from: "", to: "" })).total, 1);
});

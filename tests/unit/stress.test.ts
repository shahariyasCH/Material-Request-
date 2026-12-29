// Crash test: many people saving at the same moment (stock changes, new requests that email the approvers,
// tools out and back) must all finish, quickly, with the right stock in the end, and nothing left waiting.
import { freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { all, run } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { getDirectIssue } from "../../lib/direct";
import { today } from "../../lib/time";
import { pushIdle } from "../../lib/push";
import { waIdle } from "../../lib/whatsapp";

let H: Awaited<ReturnType<typeof helpers>>;
let drill = 0, cement = 0;
beforeEach(async () => {
  await freshDb(); H = await helpers();
  cement = await H.item("Cement OPC 50kg");
  drill = (await run("INSERT INTO mr_items (company_id, name, unit, category, reorder_level, created_at, is_tool) VALUES (?, 'Drill machine', 'pcs', 'Tools', 0, '2026-01-01 00:00:00', 1)", H.madar)).id;
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,'opening',100,'test','2026-01-01 00:00:00')", H.madar, drill, H.jvc);
});

test("60 saves at once (more than the database connections) all finish quickly, with the right stock", async () => {
  const sk = await H.store(), eng = await H.eng();
  const before = await q.balance(cement, H.jvc);
  const t0 = Date.now();
  const jobs: Promise<unknown>[] = [];
  for (let i = 0; i < 20; i++) {
    jobs.push(mr.stockMove(sk, { item_id: cement, site_id: H.jvc, kind: "adjust", qty: 1, reason: `found ${i}` }));
    jobs.push((async () => {
      const id = (await mr.saveDraft(eng, null, H.header(), [{ description: `Stress item ${i}`, unit: "pcs", qty: 1, est_price: 0 }])).id!;
      return await mr.submitRequest(eng, id); // emails, WhatsApp and phone notifications to the approvers
    })());
    jobs.push((async () => {
      const r = await mr.directIssue(sk, { site_id: H.jvc, to_kind: "employee", name: `Worker ${i}`, expected_return: today(), lines: [{ item_id: drill, qty: 1 }] });
      const line = (await getDirectIssue(r.id!, H.madar))!.lines[0];
      return await mr.returnDirect(sk, line.id, { qty: 1, condition: "good", photo: "ret-c1-t.jpg" });
    })());
  }
  const results = await Promise.allSettled(jobs);
  const ms = Date.now() - t0;
  const failed = results.filter((r) => r.status === "rejected").map((r: any) => String(r.reason?.message || r.reason));
  assert.deepEqual(failed, [], "no save failed");
  assert.ok(ms < 30000, `took ${ms} ms`);
  assert.equal(await q.balance(cement, H.jvc), before + 20);
  assert.equal(await q.balance(drill, H.jvc), 100, "every tool back");
  assert.equal((await all("SELECT id FROM mr_requests WHERE is_draft=0")).length >= 20, true);
  // Everything sent in the background finishes too.
  await Promise.all([pushIdle(), waIdle()]);
});

// The big buttons of the Stock page (goods in, move, count) and clearing the Outbox.
import { freshDb, helpers, refuses } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { CLEAR_OUTBOX, all, one, run, val, clearOutboxOnce } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";

let H: Awaited<ReturnType<typeof helpers>>;
let cement = 0, other = 0;
beforeEach(async () => {
  await freshDb(); H = await helpers();
  cement = await H.item("Cement OPC 50kg");
  other = Number(await val("SELECT id FROM mr_sites WHERE company_id=? AND id<>? AND active=1 ORDER BY id LIMIT 1", H.madar, H.jvc));
});
const at = (site: number, item = cement) => q.balance(item, site);

test("goods in: several items at once, also a new one; the same name and unit is never made twice", async () => {
  const sk = await H.store();
  const r = await mr.stockJob(sk, "in", { site_id: H.jvc, note: "Gul", lines: [{ item_id: cement, qty: "5" }, { item_id: "", qty: "3", new_name: "Ladder 3m", new_unit: "pcs", new_tool: "1" }, { item_id: "", qty: "" }] });
  assert.match(r.notice!, /Cement OPC 50kg 5 bag, Ladder 3m 3 pcs/);
  assert.equal(await at(H.jvc), 125);
  const ladder = (await one<any>("SELECT * FROM mr_items WHERE name='Ladder 3m'"))!;
  assert.equal(ladder.is_tool, 1);
  await mr.stockJob(sk, "in", { site_id: H.jvc, lines: [{ item_id: "", qty: 2, new_name: " ladder 3M", new_unit: "pcs" }] });
  assert.equal(await at(H.jvc, ladder.id), 5);
  assert.equal(await val("SELECT COUNT(*) FROM mr_items WHERE lower(name) LIKE 'ladder%'"), 1);
  assert.equal(await val("SELECT reason FROM mr_stock_ledger WHERE item_id=? ORDER BY id LIMIT 1", ladder.id), "Goods in: Gul");
});

test("all or nothing; empty, zero and wrong numbers are refused", async () => {
  const sk = await H.store();
  await refuses(() => mr.stockJob(sk, "in", { site_id: H.jvc, lines: [] }), /at least one item/);
  await refuses(() => mr.stockJob(sk, "in", { site_id: H.jvc, lines: [{ item_id: cement, qty: 5 }, { item_id: cement, qty: 0 }] }), /how many/);
  await refuses(() => mr.stockJob(sk, "in", { site_id: H.jvc, lines: [{ item_id: cement, qty: 5 }, { item_id: 999999, qty: 1 }] }), /no longer on the stock list/);
  await refuses(() => mr.stockJob(sk, "count", { site_id: H.jvc, lines: [{ item_id: cement, qty: "" }] }), /number you counted/);
  await refuses(() => mr.stockJob(sk, "count", { site_id: H.jvc, lines: [{ item_id: "", qty: 1, new_name: "X", new_unit: "pcs" }] }), /from the list/);
  await refuses(async () => mr.stockJob(await H.eng(), "in", { site_id: H.jvc, lines: [{ item_id: cement, qty: 5 }] }), /Only that store's keeper/);
  assert.equal(await at(H.jvc), 120, "nothing was saved");
});

test("move: out of one store, into the other; never more than is free", async () => {
  const sk = await H.store(), had = await at(other);
  await refuses(() => mr.stockJob(sk, "move", { site_id: H.jvc, lines: [{ item_id: cement, qty: 1 }] }), /Choose the store/);
  await refuses(() => mr.stockJob(sk, "move", { site_id: H.jvc, to_site_id: H.jvc, lines: [{ item_id: cement, qty: 1 }] }), /different store/);
  await refuses(() => mr.stockJob(sk, "move", { site_id: H.jvc, to_site_id: other, lines: [{ item_id: cement, qty: 121 }] }), /only 120 bag free/);
  await mr.stockJob(sk, "move", { site_id: H.jvc, to_site_id: other, lines: [{ item_id: cement, qty: 20 }] });
  assert.deepEqual([await at(H.jvc), await at(other)], [100, had + 20]);
  assert.ok((await q.history("stock", cement)).some((h: any) => h.action === "Moved to another store"));
});

test("count: the stock becomes the number counted, 0 too; what was right is left alone", async () => {
  const sk = await H.store();
  assert.match((await mr.stockJob(sk, "count", { site_id: H.jvc, lines: [{ item_id: cement, qty: 120 }] })).notice!, /Nothing to change: 1 item was already right/);
  await mr.stockJob(sk, "count", { site_id: H.jvc, note: "wet bags", lines: [{ item_id: cement, qty: 117.5 }] });
  assert.equal(await at(H.jvc), 117.5);
  assert.equal(await val("SELECT reason FROM mr_stock_ledger WHERE item_id=? ORDER BY id DESC LIMIT 1", cement), "Counted 117.5 (was 120) — wet bags");
  await mr.stockJob(sk, "count", { site_id: H.jvc, lines: [{ item_id: cement, qty: "0" }] });
  assert.equal(await at(H.jvc), 0);
});

test("clear the Outbox: everything goes but emails on their way and an LPO email that must be sent again", async () => {
  await run("DELETE FROM mr_mail_log");
  const mail = async (status: string, po: number | null = null) => (await run("INSERT INTO mr_mail_log (company_id, to_addr, subject, html, status, created_at, po_id) VALUES (?,'a@b.c','S','x',?,'2026-12-01 00:00:00',?)", H.madar, status, po)).id;
  await mail("sent"); await mail("failed");
  const queued = await mail("queued");
  await mail("failed", 7); await mail("sent", 7); // got there in the end
  const s8 = await mail("sent", 8), f8 = await mail("failed", 8); // the newest one did not
  const s9 = await mail("sent", 9), q9 = await mail("queued", 9); // sent before, and again now: the first shows the supplier has it
  assert.equal((await run(CLEAR_OUTBOX)).changes, 4);
  assert.deepEqual((await all<any>("SELECT id FROM mr_mail_log ORDER BY id")).map((m) => m.id), [queued, s8, f8, s9, q9]);
});

test("deleting a request never touches the stock of a goods out whose line happens to have the same number", async () => {
  const sk = await H.store(), eng = await H.eng();
  const out = (await mr.directIssue(sk, { site_id: H.jvc, to_kind: "site", location: "Block A", lines: [{ item_id: cement, qty: 50 }] })).id!;
  assert.equal(await val("SELECT request_line_id FROM mr_stock_ledger WHERE ref_type='issue' AND ref_id=?", out), null);
  const id = (await mr.saveDraft(eng, null, H.header(), [{ description: "Sand", unit: "ton", qty: 1, est_price: 0 } as any])).id!;
  const line = (await q.getLines(id))[0].id;
  await run("UPDATE mr_stock_ledger SET request_line_id=? WHERE ref_type='issue' AND ref_id=?", line, out); // as rows saved before carry it
  await mr.deleteRequest(eng, id, "");
  assert.equal(await at(H.jvc), 70, "the 50 bags stay given out");
});

test("what open requests wait for: the same for all items at once as one by one", async () => {
  const eng = await H.eng();
  const id = (await mr.saveDraft(eng, null, H.header(), [{ description: "Cement OPC 50kg", unit: "bag", qty: 30, est_price: 0 } as any, { description: "Cement OPC 50kg", unit: "bag", qty: 9, est_price: 0 } as any])).id!;
  await mr.submitRequest(eng, id);
  const [a, b] = await q.getLines(id);
  await run("UPDATE mr_request_lines SET item_id=?, status='in_stock', stock_qty=30 WHERE id=?", cement, a.id);
  await run("UPDATE mr_request_lines SET item_id=?, status='partially_delivered', stock_qty=NULL, received_qty=7, issued_qty=2 WHERE id=?", cement, b.id);
  const all_ = await q.promisedAll(H.madar, [H.jvc, other]);
  assert.equal(await q.promised(cement, H.jvc), 35);
  assert.deepEqual(all_.get(cement), { [H.jvc]: 35 });
});

const lpo = async (number: string, status = "sent") => (await run("INSERT INTO mr_pos (company_id, number, site_id, supplier_id, status, created_by, created_at, sent_at) VALUES (?,?,?,(SELECT MIN(id) FROM co_suppliers),?,?,'2026-01-01 00:00:00','2026-01-01 00:00:00')", H.madar, number, H.jvc, status, (await H.coord()).who.id)).id;

test("the Outbox cleared once at go-live: old LPO emails find their LPO, a failed one stays, and a sent one is remembered on the LPO", async () => {
  if (!await val("SELECT 1 FROM co_suppliers LIMIT 1")) await run("INSERT INTO co_suppliers (company_id, name) VALUES (?, 'S')", H.madar);
  await run("DELETE FROM mr_mail_log"); await run("DELETE FROM mr_jobs WHERE name LIKE 'clear:outbox%'");
  const mail = async (subject: string, status: string, po: number | null = null) => (await run("INSERT INTO mr_mail_log (company_id, to_addr, subject, html, status, created_at, po_id) VALUES (?,'a@b.c',?,'x',?,'2026-12-01 00:00:00',?)", H.madar, subject, status, po)).id;
  const a = await lpo("LPO-X-1"), b = await lpo("LPO-X-10"), c = await lpo("LPO-X-2");
  await mail("Local Purchase Order LPO-X-1", "sent");
  const f = await mail("Copy — Local Purchase Order LPO-X-10 (deliver by 2026-12-30)", "failed");
  await mail("Approval needed: MRF-1", "sent");
  const pool: any = { query: async (sql: string, args: any[] = []) => [/^\s*SELECT/i.test(sql) ? await all(sql, ...args) : await run(sql, ...args)] };
  await clearOutboxOnce(pool);
  assert.deepEqual((await all<any>("SELECT id, po_id FROM mr_mail_log")).map((m) => [m.id, m.po_id]), [[f, b]]);
  assert.deepEqual((await q.unsentPos(H.madar)).map((p) => p.id), [b], "the supplier of the failed one still waits");
  assert.equal(await val("SELECT supplier_emailed_at FROM mr_pos WHERE id=?", a), "2026-12-01 00:00:00");
  // A copy that fails later does not make it look as if the supplier never got the LPO.
  await mail("Copy — Local Purchase Order LPO-X-1", "failed", a);
  assert.deepEqual(await q.supplierMail((await q.getPo(a, H.madar))!), { failed: true, reached: true });
  assert.deepEqual((await q.unsentPos(H.madar)).map((p) => p.id), [b]);
  // An older email still on its way and a newer one sent: both stay, so it does not go twice.
  const old = await mail("x", "queued", c), newer = await mail("x", "sent", c);
  await run(CLEAR_OUTBOX);
  assert.deepEqual((await all<any>("SELECT id FROM mr_mail_log WHERE po_id=? ORDER BY id", c)).map((m) => m.id), [old, newer]);
  const n = await val("SELECT COUNT(*) FROM mr_mail_log");
  await mail("later", "sent"); await clearOutboxOnce(pool);
  assert.equal(await val("SELECT COUNT(*) FROM mr_mail_log"), Number(n) + 1, "only once");
});

test("a mistyped employee ID never renames the person on file", async () => {
  const sk = await H.store();
  const give = (o: any) => mr.directIssue(sk, { site_id: H.jvc, to_kind: "employee", lines: [{ item_id: cement, qty: 1 }], ...o });
  await give({ name: "Ali Khan", emp_no: "E-104" });
  await refuses(() => give({ name: "Raj Kumar", emp_no: "E-104" }), /already on file for Ali Khan/);
  await give({ name: "ali", emp_no: "E-104" }); await give({ emp_no: "E-104" });
  assert.equal(await val("SELECT COUNT(*) FROM mr_borrowers WHERE emp_no='E-104'"), 1);
  await give({ emp_no: "E-7" }); await give({ name: "Sam", emp_no: "E-7" });
  assert.equal(await val("SELECT name FROM mr_borrowers WHERE emp_no='E-7'"), "Sam", "no name on file yet: the name is filled in");
});

test("issuing from another store leaves what that store keeps for its own requests", async () => {
  const eng = await H.eng(), sk = await H.store(), boss = await H.coord();
  const line = async (site: number, qty: number) => {
    const id = (await mr.saveDraft(eng, null, H.header({ site_id: site }), [{ description: "Cement OPC 50kg", unit: "bag", qty, est_price: 0 } as any])).id!;
    await mr.submitRequest(eng, id);
    const l = (await q.getLines(id))[0];
    await run("UPDATE mr_request_lines SET item_id=?, status='in_stock', stock_qty=? WHERE id=?", cement, qty, l.id);
    return { id, line: l.id };
  };
  await mr.stockJob(boss, "count", { site_id: other, lines: [{ item_id: cement, qty: 10 }] });
  await line(other, 8);
  const mine = await line(H.jvc, 5);
  const out = () => mr.issueGin(boss, { request_id: mine.id, location: "GF", source_site_id: other, transfer_note: "T", lines: [{ line_id: mine.line }] });
  await refuses(out, /has only 2 bag .*free/);
  await mr.stockJob(boss, "in", { site_id: other, lines: [{ item_id: cement, qty: 3 }] });
  await out();
  assert.equal(await at(other), 8);
  void sk;
});

test("a request that was on an LPO is not deleted by its requester; a rounding rest does not keep an empty item", async () => {
  if (!await val("SELECT 1 FROM co_suppliers LIMIT 1")) await run("INSERT INTO co_suppliers (company_id, name) VALUES (?, 'S')", H.madar);
  const eng = await H.eng();
  const id = (await mr.saveDraft(eng, null, H.header(), [{ description: "Sand", unit: "ton", qty: 1, est_price: 0 } as any])).id!;
  await mr.submitRequest(eng, id);
  await run("INSERT INTO mr_po_lines (po_id, request_line_id, description, unit, qty, unit_price) VALUES (?,?,'Sand','ton',1,1)", await lpo("LPO-X-9", "cancelled"), (await q.getLines(id))[0].id);
  await refuses(() => mr.deleteRequest(eng, id, "x"), /was on an LPO/);
  const boss = await H.coord();
  await mr.stockJob(boss, "in", { site_id: H.jvc, lines: [{ item_id: "", qty: 1, new_name: "Gravel", new_unit: "ton" }] });
  const gravel = await H.item("Gravel");
  await run("DELETE FROM mr_stock_ledger WHERE item_id=?", gravel);
  for (const v of [0.1, 0.2, -0.3]) await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, qty, movement, reason, created_at) VALUES (?,?,?,?,'adjust','x','2026-01-01 00:00:00')", H.madar, gravel, H.jvc, v);
  await mr.deleteItem(boss, gravel);
});

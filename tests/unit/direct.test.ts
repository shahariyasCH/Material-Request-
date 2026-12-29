import { freshDb, helpers, refuses } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { all, one, run } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { borrowers, directIssues, getDirectIssue, storeStock } from "../../lib/direct";
import { complaints, getRequestTool, toolCounts, toolsOut } from "../../lib/tools";
import { stockPdf } from "../../lib/listpdf";
import { daysFromToday } from "../../lib/time";

let H: Awaited<ReturnType<typeof helpers>>;
let cement = 0, vibrator = 0, drill = 0;
beforeEach(async () => {
  await freshDb(); H = await helpers();
  cement = await H.item("Cement OPC 50kg"); vibrator = await H.item("Concrete vibrator");
  // A second tool, 10 in the JVC store.
  drill = (await run("INSERT INTO mr_items (company_id, name, unit, category, reorder_level, created_at, is_tool) VALUES (?, 'Drill machine', 'pcs', 'Tools', 0, '2026-01-01 00:00:00', 1)", H.madar)).id;
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,'opening',10,'test','2026-01-01 00:00:00')", H.madar, drill, H.jvc);
});
const bal = (item: number) => q.balance(item, H.jvc);
const issue = async (o: Partial<mr.DirectIssueIn> & { lines: mr.DirectIssueIn["lines"] }) =>
  await mr.directIssue(await H.store(), { site_id: H.jvc, to_kind: "site", location: "Block A, 2nd floor", expected_return: daysFromToday(7), ...o });

test("to a site: tools leave the store at once and are tracked; the place is needed", async () => {
  await refuses(() => issue({ location: "", lines: [{ item_id: drill, qty: 1 }] }), /where on site/i);
  await refuses(() => issue({ lines: [] }), /at least one item/);
  await refuses(() => issue({ lines: [{ item_id: drill, qty: 0 }] }), /above 0/);
  assert.equal(await bal(cement), 120, "nothing moved");
  const r = await issue({ lines: [{ item_id: drill, qty: 3 }, { item_id: drill, qty: 2 }] });
  assert.equal(await bal(drill), 5);
  const d = (await getDirectIssue(r.id!, H.madar))!;
  assert.match(d.number, /^ISS-JVC-\d{4}-0001$/);
  assert.equal(d.closed_at, null, "tools are out until they come back");
  assert.equal(d.lines.length, 1, "the same item twice is one line");
  assert.equal(d.lines[0].qty, 5);
  const led = await one<any>("SELECT * FROM mr_stock_ledger WHERE ref_type='issue' AND ref_id=?", r.id);
  assert.equal(led.movement, "issue");
  assert.equal(Number(led.qty), -5);
  assert.ok((await q.history("issue", r.id!)).some((h: any) => h.action === "Tool issued"));
});

test("only what is free can go: stock kept for open requests stays", async () => {
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,'agent_stock','1') ON DUPLICATE KEY UPDATE value='1'", H.madar);
  const id = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Drill machine", unit: "pcs", qty: 8, est_price: 0, item_id: drill } as any])).id!;
  await mr.submitRequest(await H.eng(), id);
  assert.equal((await q.getLines(id))[0].status, "in_stock");
  await refuses(() => issue({ lines: [{ item_id: drill, qty: 3 }] }), /only 2 pcs free/);
  await issue({ lines: [{ item_id: drill, qty: 2 }] });
  assert.equal(await bal(drill), 8);
});

test("to an employee: name or employee ID; the person is kept and found again by ID", async () => {
  await refuses(() => issue({ to_kind: "employee", lines: [{ item_id: vibrator, qty: 1 }] }), /name or employee ID/);
  const due = daysFromToday(3);
  const a = await issue({ to_kind: "employee", name: "Raju Kumar", emp_no: "E-104", location: "", expected_return: due, lines: [{ item_id: vibrator, qty: 1 }] });
  const b = await issue({ to_kind: "employee", emp_no: "E-104", lines: [{ item_id: vibrator, qty: 1 }] });
  const people = await borrowers(H.madar);
  assert.equal(people.length, 1, "same employee ID: same person");
  assert.equal(people[0].name, "Raju Kumar");
  const d = (await getDirectIssue(a.id!, H.madar))!;
  assert.equal(d.closed_at, null, "a tool is out");
  assert.equal(d.expected_return, due);
  assert.equal(d.person, "Raju Kumar");
  assert.equal((await getDirectIssue(b.id!, H.madar))!.person, "Raju Kumar");
  assert.equal(await bal(vibrator), 0);
  assert.deepEqual(await toolCounts(H.madar, [H.jvc]), { out: 2, late: 0, complaints: 0 });
  await refuses(() => issue({ to_kind: "employee", emp_no: "E-104", lines: [{ item_id: vibrator, qty: 1 }] }), /only 0 pcs free/);
  await refuses(() => issue({ to_kind: "employee", emp_no: "E-1", expected_return: daysFromToday(-1), lines: [{ item_id: drill, qty: 1 }] }), /already passed/);
});

test("to an outside person: the Emirates ID photo is a must; next time it is on file", async () => {
  await refuses(() => issue({ to_kind: "outside", lines: [{ item_id: vibrator, qty: 1 }] }), /full name/);
  await refuses(() => issue({ to_kind: "outside", name: "Ahmed Saleh", lines: [{ item_id: vibrator, qty: 1 }] }), /Emirates ID/);
  await refuses(() => issue({ to_kind: "outside", name: "Ahmed Saleh", eid_no: "abc", eid_file: "eid-c1-x.jpg", lines: [{ item_id: vibrator, qty: 1 }] }), /only digits/);
  const a = await issue({ to_kind: "outside", name: "Ahmed Saleh", eid_no: "784-1990-1234567-1", company_name: "Al Noor Scaffolding", eid_file: "eid-c1-a.jpg", lines: [{ item_id: vibrator, qty: 1 }] });
  const p = (await borrowers(H.madar))[0];
  assert.equal(p.kind, "outside");
  assert.equal(Number(p.has_eid), 1);
  // Picked from the list: no new photo needed.
  await mr.returnDirect(await H.store(), (await getDirectIssue(a.id!, H.madar))!.lines[0].id, { qty: 1, condition: "good", photo: "ret-c1-t.jpg" });
  const b = await issue({ to_kind: "outside", borrower_id: p.id, lines: [{ item_id: vibrator, qty: 1 }] });
  const d = (await getDirectIssue(b.id!, H.madar))!;
  assert.equal(d.eid_file, "eid-c1-a.jpg");
  assert.equal(d.company_name, "Al Noor Scaffolding");
  // Found again by Emirates ID number.
  await mr.returnDirect(await H.store(), d.lines[0].id, { qty: 1, condition: "good", photo: "ret-c1-t.jpg" });
  await issue({ to_kind: "outside", name: "Ahmed S.", eid_no: "784-1990-1234567-1", lines: [{ item_id: vibrator, qty: 1 }] });
  assert.equal((await borrowers(H.madar)).length, 1);
});

test("returns: part back good (into stock), damaged with a note, lost written off; complete when all is accounted for", async () => {
  const r = await issue({ to_kind: "employee", name: "Raju", lines: [{ item_id: vibrator, qty: 2 }, { item_id: drill, qty: 1 }] });
  const d = (await getDirectIssue(r.id!, H.madar))!;
  const tool = d.lines.find((l: any) => l.item_id === vibrator)!, other = d.lines.find((l: any) => l.item_id === drill)!;
  const sk = await H.store();
  // A tool that came back needs a photo of it; a lost one cannot have one.
  await refuses(() => mr.returnDirect(sk, other.id, { qty: 1, condition: "good" }), /photo of the tool/);
  await refuses(() => mr.returnDirect(sk, other.id, { qty: 1, condition: "damaged", note: "Bent" }), /photo of the tool/);
  // "Mark returned": all of it back, good, into stock at once.
  await mr.returnDirect(sk, other.id, { qty: 1, condition: "good", photo: "ret-c1-t.jpg" });
  assert.equal(await bal(drill), 10);
  await refuses(() => mr.returnDirect(sk, tool.id, { qty: 3, condition: "good", photo: "ret-c1-t.jpg" }), /Only 2 pcs/);
  await refuses(() => mr.returnDirect(sk, tool.id, { qty: 1, condition: "broken" }), /condition/);
  await refuses(() => mr.returnDirect(sk, tool.id, { qty: 1, condition: "lost" }), /what happened/);
  const eng = await H.eng();
  await refuses(() => mr.returnDirect(eng, tool.id, { qty: 1, condition: "good", photo: "ret-c1-t.jpg" }), /store keeper/);
  assert.equal(await bal(vibrator), 0);
  await mr.returnDirect(sk, tool.id, { qty: 1, condition: "damaged", note: "Cable cut", photo: "ret-c1-t.jpg" });
  assert.equal(await bal(vibrator), 0, "damaged, not put back");
  assert.equal((await getDirectIssue(r.id!, H.madar))!.closed_at, null);
  const last = await mr.returnDirect(sk, tool.id, { qty: 1, condition: "lost", note: "Left on site, not found" });
  assert.match(last.notice || "", /complete/);
  const after = (await getDirectIssue(r.id!, H.madar))!;
  assert.ok(after.closed_at);
  assert.equal(after.lines.find((l: any) => l.id === tool.id).lost_qty, 1);
  assert.deepEqual(after.returns.map((x: any) => x.cond), ["good", "damaged", "lost"]);
  assert.deepEqual(after.returns.map((x: any) => x.photo), ["ret-c1-t.jpg", "ret-c1-t.jpg", null]);
  await refuses(() => mr.returnDirect(sk, tool.id, { qty: 1, condition: "good", photo: "ret-c1-t.jpg" }), /already back/);
  // Good comes back into stock.
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,'opening',1,'test','2026-01-01 00:00:00')", H.madar, vibrator, H.jvc);
  const r2 = await issue({ to_kind: "employee", name: "Raju", lines: [{ item_id: vibrator, qty: 0.5 }] });
  await mr.returnDirect(sk, (await getDirectIssue(r2.id!, H.madar))!.lines[0].id, { qty: 0.5, condition: "good", photo: "ret-c1-t.jpg" });
  assert.equal(await bal(vibrator), 1, "2 out: 1 damaged off, 1 lost; 1 new in, 0.5 out and back");
  assert.ok((await q.history("issue", r.id!)).some((h: any) => h.action === "Tool lost"));
});

test("lists: tools out first by due date; the store form sees what each store holds", async () => {
  await issue({ to_kind: "employee", name: "A", expected_return: daysFromToday(5), lines: [{ item_id: vibrator, qty: 1 }] });
  await issue({ to_kind: "employee", name: "B", expected_return: daysFromToday(1), lines: [{ item_id: vibrator, qty: 1 }] });
  await issue({ expected_return: daysFromToday(9), lines: [{ item_id: drill, qty: 1 }] });
  const out = await toolsOut(H.madar, [H.jvc]);
  assert.deepEqual(out.map((x) => x.holder), ["B", "A", "Block A, 2nd floor"]);
  assert.deepEqual(await toolsOut(H.madar, []), [], "no store, nothing");
  assert.equal((await directIssues(H.madar, [H.jvc])).length, 3);
  const stock = await storeStock(H.madar, [H.jvc]);
  assert.ok(stock.some((s: any) => s.name === "Drill machine" && s.qty === 9));
  assert.ok(!stock.some((s: any) => s.name === "Cement OPC 50kg"), "materials are not offered");
  assert.ok(!stock.some((s: any) => s.name === "Concrete vibrator"), "none left in store");
  assert.equal((await all<any>("SELECT * FROM mr_issues")).length, 3);
});

test("every tool given out needs a return date; it can be moved, and the reminders start again", async () => {
  await refuses(() => issue({ expected_return: "", lines: [{ item_id: drill, qty: 1 }] }), /choose the return date/);
  await refuses(() => issue({ expected_return: "2026-99-99", lines: [{ item_id: drill, qty: 1 }] }), /not a valid date/);
  assert.equal(await bal(drill), 10);
  const id = (await issue({ lines: [{ item_id: drill, qty: 1 }] })).id!;
  await run("UPDATE mr_issues SET expected_return=?, overdue_stage=2 WHERE id=?", daysFromToday(-4), id);
  assert.deepEqual(await toolCounts(H.madar, [H.jvc]), { out: 1, late: 1, complaints: 0 });
  assert.ok((await toolsOut(H.madar))[0].late);
  const eng = await H.eng(), sk = await H.store();
  await refuses(() => mr.extendTool(eng, "issue", id, daysFromToday(2)), /store keeper/);
  await refuses(() => mr.extendTool(sk, "issue", id, daysFromToday(-1)), /already passed/);
  await refuses(() => mr.extendTool(sk, "issue", id, ""), /new return date/);
  await mr.extendTool(sk, "issue", id, daysFromToday(2));
  const d = (await getDirectIssue(id, H.madar))!;
  assert.deepEqual([d.expected_return, d.overdue_stage], [daysFromToday(2), 0]);
  await mr.returnDirect(sk, d.lines[0].id, { condition: "good", photo: "ret-c1-t.jpg" });
  await refuses(() => mr.extendTool(sk, "issue", id, daysFromToday(5)), /Nothing is out/);
});

test("complaints: from the store, repair, part fixed, part written off; stock follows", async () => {
  const sk = await H.store(), eng = await H.eng();
  const report = (o: object = {}) => mr.reportComplaint(sk, { site_id: H.jvc, item_id: drill, qty: 3, problem: "No power", ...o });
  await refuses(() => mr.reportComplaint(eng, { site_id: H.jvc, item_id: drill, qty: 1, problem: "No power" }), /store keeper/);
  await refuses(() => report({ item_id: cement }), /is a material/);
  await refuses(() => report({ item_id: "" }), /Choose the tool/);
  await refuses(() => report({ qty: 11 }), /has only 10 pcs/);
  await refuses(() => report({ problem: "" }), /what is wrong/);
  assert.equal(await bal(drill), 10, "nothing moved");
  const id = (await report()).id!;
  assert.equal(await bal(drill), 7);
  assert.equal((await toolCounts(H.madar, [H.jvc])).complaints, 1);
  await refuses(() => mr.sendToRepair(eng, id, ""), /store keeper/);
  await mr.sendToRepair(sk, id, "Al Quoz workshop");
  await refuses(() => mr.sendToRepair(sk, id, ""), /already in repair/);
  await refuses(() => mr.finishComplaint(sk, id, { result: "" }), /Choose/);
  await refuses(() => mr.finishComplaint(sk, id, { result: "scrap", qty: 1 }), /why it cannot be fixed/);
  await refuses(() => mr.finishComplaint(sk, id, { result: "fixed", qty: 4 }), /Only 3 pcs/);
  assert.equal((await mr.finishComplaint(sk, id, { result: "fixed", qty: 2 })).done, false);
  assert.equal(await bal(drill), 9);
  const open = (await complaints(H.madar, [H.jvc], "open"))[0];
  assert.deepEqual([open.left, open.status, open.repair_place], [1, "repair", "Al Quoz workshop"]);
  assert.equal((await mr.finishComplaint(sk, id, { result: "scrap", note: "Motor burnt" })).done, true);
  assert.equal(await bal(drill), 9, "written off");
  await refuses(() => mr.finishComplaint(sk, id, { result: "fixed" }), /already finished/);
  assert.deepEqual([(await complaints(H.madar, [H.jvc], "open")).length, (await complaints(H.madar, [H.jvc], "closed")).length], [0, 1]);
  assert.deepEqual((await q.history("complaint", id)).map((h: any) => h.action), ["Tool complaint", "Sent for repair", "Tool fixed", "Tool written off"]);
});

test("a tool returned damaged opens a complaint with who had it and the photo", async () => {
  const sk = await H.store();
  const id = (await issue({ to_kind: "employee", name: "Raju", lines: [{ item_id: drill, qty: 1 }] })).id!;
  await mr.returnDirect(sk, (await getDirectIssue(id, H.madar))!.lines[0].id, { qty: 1, condition: "damaged", note: "Cable cut", photo: "ret-c1-x.jpg" });
  const c = (await complaints(H.madar, [H.jvc], "open"))[0];
  assert.deepEqual([c.person, c.problem, c.photo, c.source, c.ref_id], ["Raju", "Cable cut", "ret-c1-x.jpg", "issue", id]);
  assert.equal(await bal(drill), 9);
  await mr.finishComplaint(sk, c.id, { result: "fixed" });
  assert.equal(await bal(drill), 10);
});

test("tools issued on a request are in the same list and PDF; an item made a tool later goes out as a tool", async () => {
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,'agent_stock','1') ON DUPLICATE KEY UPDATE value='1'", H.madar);
  const eng = await H.eng(), sk = await H.store();
  await mr.setItemTool(sk, drill, false);
  const id = (await mr.saveDraft(eng, null, H.header(), [{ description: "Drill machine", unit: "pcs", qty: 2, est_price: 0 } as any])).id!;
  await mr.submitRequest(eng, id);
  const l = (await q.getLines(id))[0];
  assert.deepEqual([l.status, l.is_tool], ["in_stock", 0]);
  await mr.setItemTool(sk, drill, true);
  assert.equal((await q.getLines(id))[0].is_tool, 1, "the waiting line follows the item");
  assert.equal((await q.getRequest(id, H.madar))!.type, "tool");
  await refuses(() => mr.issueLine(sk, l.id, { location: "Roof" }), /expected return date/);
  await mr.issueLine(sk, l.id, { location: "Roof", expected_return: daysFromToday(2) });
  const o = (await toolsOut(H.madar, [H.jvc]))[0];
  assert.deepEqual([o.key, o.back, o.qty, o.place], [`r${l.id}`, `/tools/r${l.id}`, 2, "Roof"]);
  await mr.returnTool(sk, l.id, { qty: 0.5, condition: "good", photo: "ret-c1-t.jpg" });
  assert.equal((await toolsOut(H.madar))[0].qty, 1.5);
  assert.equal((await getRequestTool(l.id, H.madar))!.out_qty, 1.5);
  assert.match((await stockPdf(H.madar, "tools-out", {}))!.html, /Drill machine[\s\S]*1\.5 pcs/);
  await mr.extendTool(sk, "request", l.id, daysFromToday(9));
  assert.equal((await q.getLines(id))[0].expected_return, daysFromToday(9));
  assert.equal(await getRequestTool(l.id, 999), null);
});

test("nothing gets lost: an item made a tool after it went out reopens; a tool out or in repair cannot be deleted", async () => {
  const sk = await H.store(), boss = await H.coord();
  const id = (await issue({ lines: [{ item_id: vibrator, qty: 2 }] })).id!;
  // As the old app saved it: a material, finished at once, no date.
  await run("UPDATE mr_issue_lines SET is_tool=0 WHERE issue_id=?", id);
  await run("UPDATE mr_issues SET closed_at='2026-01-01 00:00:00', expected_return=NULL WHERE id=?", id);
  await run("UPDATE mr_items SET is_tool=0 WHERE id=?", vibrator);
  assert.equal((await toolsOut(H.madar)).length, 0);
  await mr.setItemTool(sk, vibrator, true);
  const o = (await toolsOut(H.madar))[0];
  assert.deepEqual([o.description, o.qty, o.expected_return], ["Concrete vibrator", 2, daysFromToday(7)]);
  assert.equal((await getDirectIssue(id, H.madar))!.closed_at, null);
  await refuses(() => mr.deleteItem(boss, vibrator), /still out/);
  await mr.returnDirect(sk, (await getDirectIssue(id, H.madar))!.lines[0].id, { condition: "damaged", note: "Broken", photo: "ret-c1-t.jpg" });
  await refuses(() => mr.deleteItem(boss, vibrator), /open complaint/);
});

test("a line that meets its stock item at the delivery takes its kind; what went out before as a material stays used up", async () => {
  const eng = await H.eng(), sk = await H.store();
  const id = (await mr.saveDraft(eng, null, H.header(), [{ description: "Tile cutter", unit: "pcs", qty: 5, est_price: 10 } as any])).id!;
  await mr.submitRequest(eng, id);
  const l = (await q.getLines(id))[0];
  const it = (await mr.createItem(sk, { name: "Tile cutter", unit: "pcs", is_tool: "0" })).id!;
  // Part of it arrived and went out while it was a material.
  await run("UPDATE mr_request_lines SET item_id=?, is_tool=0, status='partially_delivered', approved_qty=5, received_qty=2, issued_qty=2 WHERE id=?", it, l.id);
  await mr.setItemTool(sk, it, true);
  let now_ = (await q.getLines(id))[0];
  assert.deepEqual([now_.is_tool, now_.back_qty], [1, 2]);
  await run("UPDATE mr_request_lines SET status='delivered', received_qty=5 WHERE id=?", l.id);
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,'opening',3,'test','2026-01-01 00:00:00')", H.madar, it, H.jvc);
  await refuses(() => mr.issueLine(sk, l.id, { location: "Roof" }), /expected return date/);
  await mr.issueLine(sk, l.id, { location: "Roof", expected_return: daysFromToday(1) });
  assert.equal((await toolsOut(H.madar))[0].qty, 3, "only the three that went out as tools");
  await mr.returnTool(sk, l.id, { condition: "good", photo: "ret-c1-t.jpg" });
  assert.equal(await bal(it), 3);
  now_ = (await q.getLines(id))[0];
  assert.equal(now_.status, "returned");
});

test("a damaged tool that a request was waiting for is named", async () => {
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,'agent_stock','1') ON DUPLICATE KEY UPDATE value='1'", H.madar);
  const eng = await H.eng(), sk = await H.store();
  const id = (await mr.saveDraft(eng, null, H.header(), [{ description: "Drill machine", unit: "pcs", qty: 9, est_price: 0 } as any])).id!;
  await mr.submitRequest(eng, id);
  const num = (await q.getRequest(id, H.madar))!.number;
  assert.doesNotMatch((await mr.reportComplaint(sk, { site_id: H.jvc, item_id: drill, qty: 1, problem: "No power" })).notice!, /waiting/);
  assert.match((await mr.reportComplaint(sk, { site_id: H.jvc, item_id: drill, qty: 1, problem: "No power" })).notice!, new RegExp(`${num} is waiting for this tool`));
  assert.ok((await q.history("request", id)).some((h: any) => h.action === "Tool damaged in the store"));
});

test("a line takes the kind of its stock item on an amended quantity and at the stock check", async () => {
  const eng = await H.eng(), sk = await H.store();
  const make = async (name: string) => { const id = (await mr.saveDraft(eng, null, H.header(), [{ description: name, unit: "pcs", qty: 2, est_price: 10 } as any])).id!; await mr.submitRequest(eng, id); return id; };
  const id = await make("Ladder");
  const l = (await q.getLines(id))[0];
  assert.equal(l.is_tool, 0);
  await run("UPDATE mr_request_lines SET status='pending_approval' WHERE id=?", l.id);
  await mr.createItem(sk, { name: "Ladder", unit: "pcs", is_tool: "1" }); // added as a tool after the request
  await mr.amendLine(eng, l.id, { qty: 3 }, "one more");
  assert.equal((await q.getLines(id))[0].is_tool, 1);
  assert.equal((await q.getRequest(id, H.madar))!.type, "tool");
  // Already linked to the item, with the wrong kind: the stock check puts it right.
  await run("UPDATE mr_request_lines SET is_tool=0, status='approved_stock_check' WHERE id=?", l.id);
  await mr.stockCheck(sk, l.id, { result: "buy" });
  assert.equal((await q.getLines(id))[0].is_tool, 1);
});

test("a wrong tap on Move to Tools is undone by moving the item back; real tool loans stay out", async () => {
  const sk = await H.store();
  const old = (await issue({ lines: [{ item_id: vibrator, qty: 1 }] })).id!;
  await run("UPDATE mr_issue_lines SET is_tool=0, item_id=? WHERE issue_id=?", cement, old);
  await run("UPDATE mr_issues SET closed_at='2026-01-01 00:00:00' WHERE id=?", old);
  await mr.setItemTool(sk, cement, true);
  assert.equal((await toolsOut(H.madar)).length, 1);
  await mr.setItemTool(sk, cement, false);
  assert.equal((await toolsOut(H.madar)).length, 0);
  assert.ok((await getDirectIssue(old, H.madar))!.closed_at, "finished again");
  await issue({ lines: [{ item_id: drill, qty: 1 }] });
  await mr.setItemTool(sk, drill, false);
  assert.equal((await toolsOut(H.madar)).length, 1, "a drill given out as a tool must still come back");
});

test("moving an item to Tools leaves the date and reminders of another tool on the same issue", async () => {
  const sk = await H.store();
  const id = (await issue({ lines: [{ item_id: drill, qty: 1 }, { item_id: vibrator, qty: 1 }] })).id!;
  const late = daysFromToday(-10);
  await run("UPDATE mr_items SET is_tool=0 WHERE id=?", vibrator);
  await run("UPDATE mr_issue_lines SET is_tool=0 WHERE issue_id=? AND item_id=?", id, vibrator);
  await run("UPDATE mr_issues SET expected_return=?, overdue_stage=3 WHERE id=?", late, id);
  await mr.setItemTool(sk, vibrator, true);
  const i = await one<any>("SELECT expected_return, overdue_stage FROM mr_issues WHERE id=?", id);
  assert.deepEqual([i.expected_return, i.overdue_stage], [late, 3]);
  assert.equal((await toolsOut(H.madar)).length, 2);
});

test("a complaint names a request whose delivered tool it takes; an item on an open LPO cannot be deleted", async () => {
  const eng = await H.eng(), sk = await H.store(), boss = await H.coord();
  const id = (await mr.saveDraft(eng, null, H.header(), [{ description: "Drill machine", unit: "pcs", qty: 10, est_price: 0 } as any])).id!;
  await mr.submitRequest(eng, id);
  await run("UPDATE mr_request_lines SET item_id=?, status='delivered', approved_qty=10, received_qty=10, stock_qty=NULL WHERE request_id=?", drill, id);
  const num = (await q.getRequest(id, H.madar))!.number;
  assert.match((await mr.reportComplaint(sk, { site_id: H.jvc, item_id: drill, qty: 1, problem: "No power" })).notice!, new RegExp(`${num} is waiting for this tool`));

  const it = (await mr.createItem(sk, { name: "Plywood 18mm X", unit: "pcs" })).id!;
  const sup = (await one<any>("SELECT id FROM co_suppliers WHERE company_id=? LIMIT 1", H.madar)).id;
  const po = (await run("INSERT INTO mr_pos (company_id, number, site_id, supplier_id, status, created_by, created_at) VALUES (?,'LPO-T-1',?,?,'sent',?,'2026-01-01 00:00:00')", H.madar, H.jvc, sup, boss.who.id)).id;
  await run("INSERT INTO mr_po_lines (po_id, item_id, description, unit, qty, unit_price) VALUES (?,?,'Plywood 18mm X','pcs',5,10)", po, it);
  await refuses(() => mr.deleteItem(boss, it), /open PO/);
  await run("UPDATE mr_pos SET status='cancelled' WHERE id=?", po);
  assert.match((await mr.deleteItem(boss, it)).notice!, /hidden instead of deleted/);
});

test("Owner/Admin deletes finished tool history: stock, tools still out and materials stay", async () => {
  const adm = await H.test(); assert.ok(adm.who.isAdmin);
  const due = daysFromToday(5), back = async (id: number, condition = "good", note = "") => await mr.returnDirect(await H.store(), (await one<any>("SELECT id FROM mr_issue_lines WHERE issue_id=? AND is_tool=1", id)).id, { condition, note, photo: `ret-c1-${id}.jpg` });
  const a = (await issue({ lines: [{ item_id: drill, qty: 2 }] })).id!, out = (await issue({ lines: [{ item_id: drill, qty: 1 }] })).id!;
  const mixed = (await mr.directIssue(await H.store(), { site_id: H.jvc, to_kind: "site", location: "Roof", expected_return: due, lines: [{ item_id: drill, qty: 1 }, { item_id: cement, qty: 4 }] })).id!;
  await refuses(async () => mr.deleteToolHistory(await H.store(), "issue", { id: a }), /Only Owner\/Admin/);
  await refuses(async () => mr.deleteToolHistory(await H.coord(), "issue", { siteIds: [H.jvc] }), /Only Owner\/Admin/);
  await refuses(() => mr.deleteToolHistory(adm, "issue", { id: a }), /still out/);
  await refuses(() => mr.deleteToolHistory(adm, "issue", { siteIds: [H.jvc] }), /nothing finished/);
  await back(a, "damaged", "Broken switch"); await back(mixed);
  const had = [await bal(drill), await bal(cement)], rows = Number((await one<any>("SELECT COUNT(*) c FROM mr_stock_ledger")).c);
  const r = await mr.deleteToolHistory(adm, "issue", { siteIds: [H.jvc] });
  assert.match(r.notice!, /^2 finished records deleted/);
  assert.deepEqual(r.photos.sort(), [`ret-c1-${a}.jpg`, `ret-c1-${mixed}.jpg`].sort());
  assert.deepEqual((await directIssues(H.madar, [H.jvc], "tools")).map((x: any) => x.id), [out], "the tool still out stays");
  assert.deepEqual([await bal(drill), await bal(cement)], had);
  assert.equal(Number((await one<any>("SELECT COUNT(*) c FROM mr_stock_ledger")).c), rows);
  assert.equal(await getDirectIssue(a, H.madar), null);
  assert.deepEqual((await getDirectIssue(mixed, H.madar))!.lines.map((l: any) => l.item_id), [cement], "the material of the same record stays");
  // Its complaint is a record of its own: open, so it stays until it is finished.
  const c = (await complaints(H.madar, [H.jvc], "open"))[0];
  await refuses(() => mr.deleteToolHistory(adm, "complaint", { id: c.id }), /still open/);
  await mr.finishComplaint(await H.store(), c.id, { result: "fixed" }); const fixed = await bal(drill);
  assert.deepEqual((await mr.deleteToolHistory(adm, "complaint", { id: c.id })).photos, [`ret-c1-${a}.jpg`]);
  assert.equal((await complaints(H.madar, [H.jvc], "closed")).length, 0);
  assert.equal(await bal(drill), fixed);
  await refuses(() => mr.deleteToolHistory(adm, "issue", { id: a }), /not there any more/);
  assert.equal(Number((await one<any>("SELECT COUNT(*) c FROM mr_history WHERE action IN ('Tool history deleted','Tool complaints deleted') AND user_id=?", adm.who.id)).c), 2);
});

test("an item with only tool records and no stock rows is hidden, not an error", async () => {
  const x = (await issue({ lines: [{ item_id: drill, qty: 1 }] })).id!;
  await mr.returnDirect(await H.store(), (await one<any>("SELECT id FROM mr_issue_lines WHERE issue_id=?", x)).id, { condition: "lost", note: "Lost on site" });
  await run("DELETE FROM mr_stock_ledger WHERE item_id=?", drill);
  assert.match((await mr.deleteItem(await H.test(), drill)).notice!, /hidden/);
});

test("goods out: materials are used up at once and need no return date; with a tool, only the tool must come back", async () => {
  const sk = await H.store();
  const a = await issue({ expected_return: "", lines: [{ item_id: cement, qty: 10 }] });
  assert.equal(await bal(cement), 110);
  const d = (await getDirectIssue(a.id!, H.madar))!;
  assert.ok(d.closed_at, "nothing to bring back");
  assert.deepEqual([d.expected_return, d.lines[0].is_tool], [null, 0]);
  assert.doesNotMatch(a.notice!, /come back/);
  assert.equal((await toolsOut(H.madar)).length, 0);
  await refuses(() => issue({ lines: [{ item_id: cement, qty: 111 }] }), /only 110 bag free/);

  await refuses(() => issue({ expected_return: "", lines: [{ item_id: cement, qty: 1 }, { item_id: drill, qty: 1 }] }), /choose the return date/);
  const b = await issue({ lines: [{ item_id: cement, qty: 1 }, { item_id: drill, qty: 1 }] });
  assert.match(b.notice!, /The tools must come back by/);
  const out = await toolsOut(H.madar);
  assert.deepEqual(out.map((o) => o.description), ["Drill machine"]);
  await refuses(async () => mr.returnDirect(sk, (await getDirectIssue(b.id!, H.madar))!.lines[0].id, { condition: "good", photo: "ret-c1-t.jpg" }), /used up/);
  await mr.returnDirect(sk, (await getDirectIssue(b.id!, H.madar))!.lines[1].id, { condition: "good", photo: "ret-c1-t.jpg" });
  assert.ok((await getDirectIssue(b.id!, H.madar))!.closed_at);
  assert.deepEqual((await directIssues(H.madar, [H.jvc], "tools")).map((i) => i.id), [b.id], "the Tools page lists no material-only issue");
  assert.equal((await directIssues(H.madar, [H.jvc])).length, 2);
});

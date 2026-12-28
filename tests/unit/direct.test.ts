import { freshDb, helpers, refuses } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { all, one, run } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { borrowers, directIssues, getDirectIssue, storeStock, toolsOutCount } from "../../lib/direct";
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
  await mr.directIssue(await H.store(), { site_id: H.jvc, to_kind: "site", location: "Block A, 2nd floor", ...o });

test("to a site: tools and equipment only; they leave the store at once and are tracked; the place is needed", async () => {
  await refuses(() => issue({ location: "", lines: [{ item_id: drill, qty: 1 }] }), /where on site/i);
  await refuses(() => issue({ lines: [] }), /at least one item/);
  await refuses(() => issue({ lines: [{ item_id: drill, qty: 0 }] }), /above 0/);
  await refuses(() => issue({ lines: [{ item_id: cement, qty: 10 }] }), /Cement OPC 50kg is a material.*tools and equipment only/);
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
  assert.ok((await q.history("issue", r.id!)).some((h: any) => h.action === "Direct issue"));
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
  assert.equal(await toolsOutCount(H.madar, [H.jvc]), 2);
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
  await issue({ lines: [{ item_id: drill, qty: 1 }] });
  const out = await directIssues(H.madar, [H.jvc], "out");
  assert.deepEqual(out.map((x: any) => x.person), ["B", "A", null]);
  assert.equal((await directIssues(H.madar, [H.jvc])).length, 3);
  const stock = await storeStock(H.madar, [H.jvc]);
  assert.ok(stock.some((s: any) => s.name === "Drill machine" && s.qty === 9));
  assert.ok(!stock.some((s: any) => s.name === "Cement OPC 50kg"), "materials are not offered");
  assert.ok(!stock.some((s: any) => s.name === "Concrete vibrator"), "none left in store");
  assert.equal((await all<any>("SELECT * FROM mr_issues")).length, 3);
});

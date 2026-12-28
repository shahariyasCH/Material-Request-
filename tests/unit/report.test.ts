import { freshDb, helpers } from "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, run, val } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import * as rep from "../../lib/report";
import { daysAgo, daysFromToday, today } from "../../lib/time";

// No email leaves the machine: SMTP_HOST is empty, emails are only written to mr_mail_log.
const lastId = async () => Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
const since = async (id: number) => await all<any>("SELECT * FROM mr_mail_log WHERE id>? ORDER BY id", id);
const round2 = (n: number) => Math.round(n * 100) / 100;

async function setup() {
  await freshDb();
  const h = await helpers();
  const LINES = [{ description: "Binding wire", unit: "kg", qty: 10, est_price: 4 }, { description: "Nails", unit: "kg", qty: 5, est_price: 6 }]; // AED 70
  const raise = async (o: Record<string, unknown> = {}, lines = LINES, by?: Awaited<ReturnType<typeof h.eng>>) => { by ??= await h.eng(); return (await mr.saveDraft(by, null, h.header(o), lines)).id!; };
  // Submitted: every line waits for the stock check (no approval yet).
  const submitted = async (o: Record<string, unknown> = {}, lines = LINES, by?: Awaited<ReturnType<typeof h.eng>>) => { by ??= await h.eng(); const id = await raise(o, lines, by); await mr.submitRequest(by, id); return id; };
  const line = async (rid: number, no: number) => (await q.getLines(rid)).find((l) => l.line_no === no)!;
  /** Submitted and stock-checked with nothing in stock: every line waits for the one approval, to buy. */
  const checked = async (o: Record<string, unknown> = {}, lines = LINES, by?: Awaited<ReturnType<typeof h.eng>>) => { by ??= await h.eng();
    const id = await submitted(o, lines, by);
    for (const l of await q.getLines(id)) await mr.stockCheck(await h.store(), l.id, { result: "buy" });
    return id;
  };
  const alnoor = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", h.madar));
  const gulf = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Gulf Steel Trading'", h.madar));
  const po = async (supplier: number, siteCode: string, qty: number, price: number, vat = 5) =>
    (await mr.createPo(await h.coord(), { site_id: await h.site(siteCode), supplier_id: supplier, payment_terms: "Cash", vat_rate: vat }, [{ description: "Sand", unit: "bag", qty, unit_price: price }])).id!;
  return { ...h, LINES, raise, submitted, checked, line, alnoor, gulf, po };
}

test("empty company: every tile is zero", async () => {
  const h = await setup();
  const taj = await h.company("TAJ ALSULTAN");
  const t = await rep.tiles(taj);
  assert.equal(t.awaiting, 0);
  assert.equal(t.awaitingValue, 0);
  assert.equal(t.stale, 7);
  assert.deepEqual(t.staleList, []);
  assert.deepEqual(t.overdue, []);
  assert.deepEqual(t.low, []);
  assert.deepEqual(t.byAge.map((b) => [b.label, b.list.length]), [["0–2 days", 0], ["3–7 days", 0], ["8–14 days", 0], ["Over 14 days", 0]]);
  const html = await rep.reportHtml(taj);
  assert.match(html, /Procurement report — TAJ ALSULTAN/);
  assert.match(html, /Awaiting approval: <b>0<\/b> requests worth <b>AED 0\.00<\/b>/);
  assert.match(html, /Spend in the last 30 days: <b>AED 0\.00<\/b> · New requests this week: <b>0<\/b>/);
  assert.match(html, /<h3>Requests sitting too long<\/h3><p>None\.<\/p>/);
  assert.match(html, /<h3>Overdue tools<\/h3><p>None\.<\/p>/);
  assert.match(html, /<h3>Spend by supplier \(last 90 days\)<\/h3><p>No spend\.<\/p>/);
  assert.match(html, /<h3>Stock running low<\/h3><p>None\.<\/p>/);
});

test("low stock: items at or below a reorder level above 0; hidden items and reorder 0 left out", async () => {
  const h = await setup();
  assert.deepEqual((await rep.lowStock(h.madar)).map((i) => [i.name, i.balance, i.reorder_level]), [["Plywood 18mm", 0, 10]]);
  await mr.stockMove(await h.store(), { item_id: await h.item("Cement OPC 50kg"), site_id: await h.site("JVC"), kind: "adjust", qty: -100, reason: "count" });
  assert.deepEqual((await rep.lowStock(h.madar)).map((i) => i.name), ["Cement OPC 50kg", "Plywood 18mm"], "exactly at the reorder level counts");
  await run("UPDATE mr_items SET hidden=1 WHERE id=?", await h.item("Plywood 18mm"));
  assert.deepEqual((await rep.lowStock(h.madar)).map((i) => i.name), ["Cement OPC 50kg"]);
  assert.equal((await rep.tiles(h.madar)).low.length, 1);
  assert.deepEqual(await rep.lowStock(await h.company("AL MANKHOOL")), [], "per company");
});

test("awaiting approval (to buy, after the stock check): count and estimated value; drafts, unchecked, in stock, cancelled and decided lines left out", async () => {
  const h = await setup();
  await h.checked();
  const b = await h.checked();
  await h.raise(); // draft
  const c = await h.checked();
  await mr.cancelRequest(await h.eng(), c, "Not needed");
  await h.submitted(); // still waiting for the stock check: nothing to approve yet
  // in stock: ready to issue, never needs approval
  const s = await h.submitted({}, [{ description: "Cement OPC 50kg", unit: "bag", qty: 5, est_price: 20 }]);
  await mr.stockCheck(await h.store(), (await h.line(s, 1)).id, { result: "in_stock" });
  assert.equal((await h.line(s, 1)).status, "in_stock");
  // b: line 1 approved to buy, line 2 (AED 30) still waiting
  await mr.approve(await h.test(), b, [{ line_id: (await h.line(b, 1)).id, action: "approve" }]);
  const t = await rep.tiles(h.madar);
  assert.equal(t.awaiting, 2, "a and b still have a line waiting");
  assert.equal(t.awaitingValue, 70 + 30);
  const html = await rep.reportHtml(h.madar);
  assert.match(html, /Awaiting approval: <b>2<\/b> requests worth <b>AED 100\.00<\/b> \(estimated\)/);
  assert.match(html, /New requests this week: <b>5<\/b>/, "submitted ones, including the cancelled and unchecked ones; not the draft");
});

test("awaiting approval: a request part-way through the stock check with a line already waiting is counted like its value", async () => {
  const h = await setup();
  const r = await h.submitted();
  await mr.stockCheck(await h.store(), (await h.line(r, 1)).id, { result: "buy" }); // line 1 (AED 40) waits for approval, line 2 still to check
  assert.equal((await h.line(r, 1)).status, "pending_approval");
  assert.ok((await q.approvableRequests(h.madar, (await h.test()).who)).some((x: any) => x.id === r), "the approver can already decide line 1");
  assert.deepEqual((await rep.waitingFor(h.madar, await h.uid(h.TEST))).requests, { n: 1, value: 40 });
  const t = await rep.tiles(h.madar);
  assert.equal(t.awaitingValue, 40);
  assert.equal(t.awaiting, 1, "the count should agree with the value");
});

test("open requests by age and 'sitting too long' follow the stale-days setting", async () => {
  const h = await setup();
  const ids: number[] = [];
  for (let i = 0; i < 4; i++) ids.push(await h.submitted());
  const ages = [0, 5, 10, 20];
  for (const [i, id] of ids.entries()) await run("UPDATE mr_requests SET submitted_at=? WHERE id=?", daysAgo(ages[i]), id);
  const closedOld = await h.submitted();
  await run("UPDATE mr_requests SET submitted_at=?, closed_at=? WHERE id=?", daysAgo(30), daysAgo(1), closedOld);
  let t = await rep.tiles(h.madar);
  assert.deepEqual(t.byAge.map((b) => b.list.map((r: any) => r.id)), [[ids[0]], [ids[1]], [ids[2]], [ids[3]]]);
  assert.deepEqual(t.staleList.map((r) => r.id).sort(), [ids[2], ids[3]].sort(), "older than 7 days; closed ones left out");
  assert.equal(t.open.length, 4);
  let html = await rep.reportHtml(h.madar);
  assert.match(html, /Open &gt; 7 days/);
  assert.match(html, /<b style="color:#b91c1c">8–14 days<\/b>/, "buckets past the stale days are red");
  assert.doesNotMatch(html, /<b style="color:#b91c1c">3–7 days<\/b>/);
  await mr.saveSettings(await h.test(), { stale_days: "3" });
  t = await rep.tiles(h.madar);
  assert.equal(t.stale, 3);
  assert.equal(t.staleList.length, 3);
  html = await rep.reportHtml(h.madar);
  assert.match(html, /<b style="color:#b91c1c">3–7 days<\/b>/);
  assert.match(html, /Red: older than 3 days/);
});

test("filteredRequests: dates, site and status filters, value and line count", async () => {
  const h = await setup();
  const a = await h.checked();
  const b = await h.submitted({ site_id: await h.site("AYL") });
  await h.raise();
  await run("UPDATE mr_requests SET submitted_at=? WHERE id=?", "2025-01-15 10:00:00", b);
  const all1 = await rep.filteredRequests(h.madar, { from: "2000-01-01", to: "2999-12-31" });
  assert.deepEqual(all1.map((r) => r.id), [a, b], "newest first, no drafts");
  assert.equal(all1[0].value, 70);
  assert.equal(all1[0].lines, 2);
  assert.equal(all1[0].status, "pending_approval", "stock checked, nothing in stock: waiting for approval to buy");
  assert.equal(all1[1].status, "approved_stock_check", "just submitted: waiting for the stock check");
  assert.deepEqual((await rep.filteredRequests(h.madar, { from: "2000-01-01", to: "2999-12-31", status: "approved_stock_check" })).map((r) => r.id), [b]);
  assert.equal(all1[0].site_code, "JVC");
  assert.equal(all1[0].requester_name, "Site Engineer (demo)");
  assert.deepEqual((await rep.filteredRequests(h.madar, { from: "2025-01-15", to: "2025-01-15" })).map((r) => r.id), [b], "both ends included");
  assert.deepEqual((await rep.filteredRequests(h.madar, { from: "2000-01-01", to: "2999-12-31", site: await h.site("JVC") })).map((r) => r.id), [a]);
  await mr.approve(await h.test(), a, (await q.getLines(a)).map((l) => ({ line_id: l.id, action: "reject" as const, reason: "x" })));
  assert.deepEqual((await rep.filteredRequests(h.madar, { from: "2000-01-01", to: "2999-12-31", status: "rejected" })).map((r) => r.id), [a]);
  assert.deepEqual(await rep.filteredRequests(await h.company("AL MANKHOOL"), { from: "2000-01-01", to: "2999-12-31" }), []);
  // The default filter is the last 90 days, so b (2025) is outside it.
  assert.deepEqual((await rep.filteredRequests(h.madar, rep.defaultFilter())).map((r) => r.id), [a]);
  const d = rep.defaultFilter();
  assert.equal(d.to, today());
  assert.equal(d.from, daysAgo(90).slice(0, 10));
});

test("spend: approved POs incl. VAT by supplier, project and month; waiting, rejected, cancelled and draft POs left out", async () => {
  const h = await setup();
  const p1 = await h.po(await h.alnoor(), "JVC", 10, 100);      // 1050
  const p2 = await h.po(await h.alnoor(), "AYL", 2, 50, 0);     // 100, no VAT
  const p3 = await h.po(await h.gulf(), "JVC", 4, 25);          // 105
  const waiting = await h.po(await h.gulf(), "JVC", 1, 1000);
  const rejected = await h.po(await h.gulf(), "JVC", 1, 1000);
  const cancelled = await h.po(await h.gulf(), "JVC", 1, 1000);
  await mr.createPo(await h.coord(), { site_id: await h.site("JVC"), supplier_id: await h.gulf(), payment_terms: "Cash" }, [{ description: "Sand", unit: "bag", qty: 1, unit_price: 1000 }], true);
  for (const p of [p1, p2, p3, cancelled]) await mr.decidePo(await h.buyer(), p, true, "");
  await mr.decidePo(await h.buyer(), rejected, false, "No");
  await mr.poTransition(await h.coord(), cancelled, "cancelled", "x");
  void waiting;
  const f = rep.defaultFilter();
  const sp = await rep.spend(h.madar, f);
  assert.deepEqual(sp.bySupplier.map((r) => [r.k, round2(r.amount), r.pos]), [["Al Noor Building Materials LLC", 1150, 2], ["Gulf Steel Trading", 105, 1]]);
  assert.deepEqual(sp.byProject.map((r) => [r.k, round2(r.amount), r.pos]), [["JVC School Project", 1155, 2], ["Ayla Residence", 100, 1]]);
  assert.deepEqual(sp.byMonth.map((r) => [r.k, round2(r.amount), r.pos]), [[today().slice(0, 7), 1255, 3]]);
  assert.deepEqual((await rep.spendPoIds(h.madar, f)).sort(), [p1, p2, p3].sort());
  assert.deepEqual((await rep.spendPoIds(h.madar, f, await h.alnoor())).sort(), [p1, p2].sort());
  assert.deepEqual(await rep.spendPoIds(h.madar, { ...f, site: await h.site("AYL") }), [p2]);
  const jvc = await rep.spend(h.madar, { ...f, site: await h.site("JVC") });
  assert.deepEqual(jvc.bySupplier.map((r) => round2(r.amount)), [1050, 105]);
  // An older PO falls outside the dates.
  await run("UPDATE mr_pos SET created_at='2024-03-10 09:00:00' WHERE id=?", p3);
  assert.equal((await rep.spend(h.madar, f)).bySupplier.length, 1);
  assert.deepEqual((await rep.spend(h.madar, { from: "2024-03-01", to: "2024-03-31" })).byMonth.map((r) => [r.k, round2(r.amount)]), [["2024-03", 105]]);
  // Supplier history keeps every status.
  const hist = await rep.supplierHistory(h.madar, { from: "2000-01-01", to: "2999-12-31" });
  assert.equal(hist.length, 7);
  assert.equal(round2(hist.find((x) => x.id === p1)!.amount), 1050);
  assert.deepEqual([...new Set(hist.map((x) => x.supplier))], ["Al Noor Building Materials LLC", "Gulf Steel Trading"], "grouped by supplier name");
  // The emailed report shows the spend.
  await run("UPDATE mr_pos SET created_at=? WHERE id=?", daysAgo(1), p3);
  const html = await rep.reportHtml(h.madar);
  assert.match(html, /Spend in the last 30 days: <b>AED 1,255\.00<\/b>/);
  assert.match(html, /Al Noor Building Materials LLC<\/td><td[^>]*>(<span[^>]*>[^<]*<\/span>)?2<\/td><td[^>]*>(<span[^>]*>[^<]*<\/span>)?1,150\.00/);
});

test("reportFilterFrom and countBy", () => {
  const d = rep.defaultFilter();
  assert.deepEqual(rep.reportFilterFrom({}), { from: d.from, to: d.to, site: undefined, supplier: undefined });
  assert.deepEqual(rep.reportFilterFrom({ from: "2026-01-01", to: "2026-02-01", site: "3", supplier: "x" }), { from: "2026-01-01", to: "2026-02-01", site: 3, supplier: undefined });
  assert.deepEqual(rep.countBy(["a", "b", "a", "c", "a", "b"], (x) => x), [["a", 3], ["b", 2], ["c", 1]]);
  assert.deepEqual(rep.countBy([], (x: string) => x), []);
});

test("overdue tools: tools out and past their return date (not today); per company", async () => {
  const h = await setup();
  const rid = await h.submitted({ type: "tool" }, [{ description: "Core drill", unit: "pcs", qty: 1, est_price: 900 }, { description: "Grinder", unit: "pcs", qty: 1, est_price: 300 }, { description: "Saw", unit: "pcs", qty: 1, est_price: 300 }]);
  await run("UPDATE mr_request_lines SET status='tools_out', issued_qty=1, expected_return=? WHERE id=?", daysFromToday(-1), (await h.line(rid, 1)).id);
  await run("UPDATE mr_request_lines SET status='tools_out', issued_qty=1, expected_return=? WHERE id=?", today(), (await h.line(rid, 2)).id);
  await run("UPDATE mr_request_lines SET status='returned', issued_qty=1, expected_return=? WHERE id=?", daysFromToday(-5), (await h.line(rid, 3)).id);
  const o = await rep.overdueTools(h.madar);
  assert.deepEqual(o.map((l) => l.description), ["Core drill"]);
  assert.equal(o[0].site_name, "JVC School Project");
  assert.equal(o[0].requester_name, "Site Engineer (demo)");
  assert.match(o[0].req_number, /^MRF-JVC-/);
  assert.equal((await rep.tiles(h.madar)).overdue.length, 1);
  assert.match(await rep.reportHtml(h.madar), /<h3>Overdue tools<\/h3><table[\s\S]*Core drill/);
  assert.deepEqual(await rep.overdueTools(await h.company("AL MANKHOOL")), []);
});

test("waitingFor: requests for request approvers (not their own unless allowed), POs incl. VAT for purchase approvers", async () => {
  const h = await setup();
  await h.checked();                                // 70, by engineer
  await h.checked({}, [{ description: "Tape", unit: "pcs", qty: 2, est_price: 5 }], await h.test()); // 10, by Test
  await h.submitted();                              // not stock-checked yet: not waiting for the approver
  const p = await h.po(await h.alnoor(), "JVC", 10, 10);   // 105 incl. VAT, waiting (a direct purchase: needs the one purchase approval)
  const p2 = await h.po(await h.alnoor(), "JVC", 1, 10);
  await mr.decidePo(await h.buyer(), p2, true, "");
  void p;
  assert.deepEqual(await rep.waitingFor(h.madar, await h.uid(h.TEST)), { requests: { n: 1, value: 70 }, pos: null }, "own request left out");
  await mr.saveSettings(await h.test(), { allow_self_approve: "1" });
  assert.deepEqual((await rep.waitingFor(h.madar, await h.uid(h.TEST))).requests, { n: 2, value: 80 });
  assert.deepEqual(await rep.waitingFor(h.madar, await h.uid("purchase@demo.local")), { requests: null, pos: { n: 1, value: 105 } });
  assert.deepEqual(await rep.waitingFor(h.madar, await h.uid("store@demo.local")), { requests: null, pos: null });
  assert.deepEqual(await rep.waitingFor(await h.company("AL MANKHOOL"), await h.uid(h.TEST)), { requests: { n: 0, value: 0 }, pos: null });
  const mine = await rep.reportHtml(h.madar, await h.uid(h.TEST));
  assert.match(mine, /Waiting for your approval: <b>2<\/b> requests \(AED 80\.00\)\. <a href="http:\/\/localhost:3999\/approvals">/);
  assert.match(await rep.reportHtml(h.madar, await h.uid("purchase@demo.local")), /Waiting for your approval: <b>1<\/b> purchase order \(AED 105\.00 incl\. VAT\)/);
  assert.doesNotMatch(await rep.reportHtml(h.madar, await h.uid("store@demo.local")), /Waiting for your approval/);
  assert.doesNotMatch(await rep.reportHtml(h.madar), /Waiting for your approval/);
});

test("requests by status and by project sections count the last 90 days", async () => {
  const h = await setup();
  await h.submitted();
  await h.submitted();
  await h.checked({ site_id: await h.site("AYL") });
  const html = await rep.reportHtml(h.madar);
  const section = html.split("<h3>Requests by status (last 90 days)</h3>")[1].split("<h3>")[0];
  assert.match(section, /Waiting for stock check<\/td><td[^>]*>(<span[^>]*>[^<]*<\/span>)?2<\/td>/);
  assert.match(section, /Low stock – waiting approval to buy<\/td><td[^>]*>(<span[^>]*>[^<]*<\/span>)?1<\/td>/);
  const proj = html.split("<h3>Requests by project</h3>")[1].split("<h3>")[0];
  assert.match(proj, /JVC School Project<\/td><td[^>]*>(<span[^>]*>[^<]*<\/span>)?2<\/td>/);
  assert.match(proj, /Ayla Residence<\/td><td[^>]*>(<span[^>]*>[^<]*<\/span>)?1<\/td>/);
});

test("report recipients: the 'Weekly report goes to' box, else approvers and coordinators", async () => {
  const h = await setup();
  assert.deepEqual((await rep.reportRecipients(h.madar)).map((r) => r.email).sort(), ["coordinator@demo.local", h.TEST].sort());
  await mr.saveSettings(await h.test(), { report_to: " boss@ainalreempro.com , pm@ainalreempro.com ," });
  assert.deepEqual(await rep.reportRecipients(h.madar), [{ email: "boss@ainalreempro.com", name: "boss@ainalreempro.com" }, { email: "pm@ainalreempro.com", name: "pm@ainalreempro.com" }]);
});

test("emailReport: each approver/coordinator gets a personal report, the PDF is the general one", async () => {
  const h = await setup();
  await h.checked();
  const m = await lastId();
  const msg = await rep.emailReport(h.madar, { name: "Test", email: h.TEST });
  const rows = await since(m);
  assert.deepEqual(rows.map((r) => r.intended_to).sort(), ["coordinator@demo.local", h.TEST].sort());
  for (const r of rows) {
    assert.equal(r.subject, "Procurement weekly report — Madar Alwadi");
    const files = JSON.parse(r.attachments);
    assert.equal(files[0].filename, `Material-Requests-report-${today()}.pdf`);
    assert.doesNotMatch(files[0].html, /Waiting for your approval/, "the PDF is not personal");
    assert.equal(r.from_name, "Test via Procurement");
  }
  assert.match(rows.find((r) => r.intended_to === h.TEST)!.html, /Waiting for your approval: <b>1<\/b> request \(AED 70\.00\)/);
  assert.doesNotMatch(rows.find((r) => r.intended_to === "coordinator@demo.local")!.html, /Waiting for your approval/);
  assert.equal(rows.find((r) => r.intended_to === "coordinator@demo.local")!.status, "skipped", "demo address");
  assert.match(msg, /report email to Test was not sent, only saved in the Outbox\. Not sent to Coordinator \(demo\): not a real email address/);
  // Typed addresses get the general report.
  await mr.saveSettings(await h.test(), { report_to: "boss@ainalreempro.com" });
  const m2 = await lastId();
  await rep.emailReport(h.madar);
  const r2 = await since(m2);
  assert.deepEqual(r2.map((r) => r.intended_to), ["boss@ainalreempro.com"]);
  assert.doesNotMatch(r2[0].html, /Waiting for your approval/);
  assert.equal(r2[0].from_name, "Procurement");
  // Nobody at all.
  await mr.saveSettings(await h.test(), { report_to: "" });
  await run("DELETE FROM mr_roles WHERE role IN ('request_approver','coordinator')");
  assert.equal(await rep.emailReport(h.madar), "No report email sent: nobody is in “Weekly report goes to”, and no approver or coordinator has an email.");
});

test("cronWeeklyReport: one line per company", async () => {
  const h = await setup();
  void h;
  const m = await lastId();
  const out = await rep.cronWeeklyReport();
  assert.equal(out.length, 3);
  assert.deepEqual(out.map((l) => l.split(":")[0]), ["Madar Alwadi", "AL MANKHOOL", "TAJ ALSULTAN"]);
  assert.deepEqual([...new Set((await since(m)).map((r) => r.subject))].sort(),
    ["Procurement weekly report — AL MANKHOOL", "Procurement weekly report — Madar Alwadi", "Procurement weekly report — TAJ ALSULTAN"]);
});

test("cronToolOverdue: one alert per overdue tool, logged in the request history, never twice", async () => {
  const h = await setup();
  const rid = await h.submitted({ type: "tool" }, [{ description: "Core drill", unit: "pcs", qty: 1, est_price: 900 }]);
  await run("UPDATE mr_request_lines SET status='tools_out', issued_qty=1, issue_location='Roof', expected_return=? WHERE id=?", daysFromToday(-2), (await h.line(rid, 1)).id);
  let m = await lastId();
  const out = await rep.cronToolOverdue();
  assert.equal(out.length, 1);
  assert.match(out[0], /^Madar Alwadi: MRF-JVC-\d{4}-\d{4} Core drill — /);
  const rows = await since(m);
  assert.deepEqual(rows.map((r) => r.intended_to).sort(), ["coordinator@demo.local", "purchase@demo.local", h.TEST].sort());
  assert.match(rows[0].subject, /^Tool overdue: Core drill \(MRF-JVC-/);
  assert.ok((await h.line(rid, 1)).overdue_alert_sent);
  assert.ok((await q.history("request", rid)).some((x: any) => x.action === "Tool overdue alert sent" && x.note === `Core drill, due ${daysFromToday(-2)}`));
  m = await lastId();
  assert.deepEqual(await rep.cronToolOverdue(), []);
  assert.equal(await lastId(), m);
});

test("waitingFor follows the tool/equipment limit: an over-limit tool request waits for the purchase approver, not the request approver", async () => {
  const h = await setup();
  await mr.saveSettings(await h.test(), { tool_approval_threshold: "1000" });
  const big = await h.checked({ type: "tool" }, [{ description: "Generator", unit: "pcs", qty: 1, est_price: 2500 }]);
  assert.ok(!(await q.approvableRequests(h.madar, (await h.test()).who)).some((r: any) => r.id === big), "the app agrees: not Test's to approve");
  assert.ok((await q.approvableRequests(h.madar, (await h.buyer()).who)).some((r: any) => r.id === big));
  assert.deepEqual((await rep.waitingFor(h.madar, await h.uid(h.TEST))).requests, { n: 0, value: 0 });
  const p = await rep.waitingFor(h.madar, await h.uid("purchase@demo.local"));
  assert.equal(p.requests?.n, 1, "the purchase approver should see the tool request waiting for them");
});

test("waitingFor: with no purchase approver in the company, request approvers decide POs, so their waiting POs are shown", async () => {
  const h = await setup();
  await run("DELETE FROM mr_roles WHERE role='purchase_approver'");
  await h.po(await h.alnoor(), "JVC", 10, 10);
  assert.ok(await q.canDecidePo(h.madar, (await h.test()).who));
  assert.deepEqual((await rep.waitingFor(h.madar, await h.uid(h.TEST))).pos, { n: 1, value: 105 });
});

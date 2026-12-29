import { freshDb, helpers } from "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, run, val } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import * as auto from "../../lib/automation";
import * as rep from "../../lib/report";
import { daysFromToday, now, today } from "../../lib/time";

// No email leaves the machine: SMTP_HOST is empty, emails are only written to mr_mail_log.
const lastId = async () => Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
const mailsLike = async (pattern: string, sinceId: number) =>
  (await all<any>("SELECT intended_to FROM mr_mail_log WHERE id>? AND subject LIKE ? ORDER BY intended_to", sinceId, pattern)).map((m) => m.intended_to);
const ago = (h: number) => now(new Date(Date.now() - h * 3600_000));
const runAuto = async () => await auto.runAutomation({ anyHour: true });
const ADMIN = "admin@demo.local";

async function setup() {
  await freshDb();
  const h = await helpers();
  await run("INSERT INTO users (name,email,password_hash,is_admin,created_at) VALUES ('Admin only',?,'x',1,'2026-01-01')", ADMIN);
  const line = async (rid: number, no: number) => (await q.getLines(rid)).find((l) => l.line_no === no)!;
  const submitted = async (lines = [{ description: "Membrane", unit: "roll", qty: 4, est_price: 150 }], o: Record<string, unknown> = {}, by?: Awaited<ReturnType<typeof h.eng>>) => { by ??= await h.eng();
    const id = (await mr.saveDraft(by, null, h.header(o), lines)).id!;
    await mr.submitRequest(by, id);
    return id;
  };
  // New flow: submit → stock check → the one approval (to buy) only for what is not in stock.
  // awaiting(): every line checked "not in stock", so the request waits for approval and the approval email (clock) went out.
  const awaiting = async (lines?: Parameters<typeof submitted>[0], o: Record<string, unknown> = {}, by?: Awaited<ReturnType<typeof h.eng>>) => { by ??= await h.eng();
    const id = await submitted(lines, o, by);
    for (const l of await q.getLines(id)) await mr.stockCheck(await h.store(), l.id, { result: "buy" });
    return id;
  };
  const ref = async (rid: number) => q.requestRef(await q.getRequest(rid, h.madar));
  const alnoor = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", h.madar));
  const hist = async (rid: number) => (await q.history("request", rid)).map((x: any) => x.action);
  return { ...h, line, submitted, awaiting, ref, alnoor, hist };
}

test("thresholds: defaults, saved values, bad stored values fall back, 0 is allowed; company switch", async () => {
  const h = await setup();
  assert.deepEqual(auto.AUTO_SETTINGS.map((s) => [s.key, s.def]), [
    ["auto_approval_remind_hours", 24], ["auto_approval_escalate_hours", 48], ["auto_to_buy_days", 2], ["auto_ready_close_hours", 24],
    ["auto_expiry_days", 30], ["auto_tool_supervisor_days", 3], ["auto_tool_admin_days", 7], ["auto_delivery_list_hour", 7], ["auto_unpaid_days", 3], ["auto_unsent_po_hours", 4],
  ]);
  for (const s of auto.AUTO_SETTINGS) assert.equal(await auto.autoSetting(h.madar, s.key), s.def);
  await mr.saveSettings(await h.test(), { auto_to_buy_days: "5", auto_expiry_days: "0" });
  assert.equal(await auto.autoSetting(h.madar, "auto_to_buy_days"), 5);
  assert.equal(await auto.autoSetting(h.madar, "auto_expiry_days"), 0);
  assert.equal(await auto.autoSetting(await h.company("AL MANKHOOL"), "auto_to_buy_days"), 2, "per company");
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)", h.madar, "auto_ready_close_hours", "abc");
  assert.equal(await auto.autoSetting(h.madar, "auto_ready_close_hours"), 24);
  await run("UPDATE mr_settings SET value='-3' WHERE company_id=? AND name='auto_ready_close_hours'", h.madar);
  assert.equal(await auto.autoSetting(h.madar, "auto_ready_close_hours"), 24);
  assert.equal(await auto.automationOn(h.madar), true, "on by default");
  await mr.saveSettings(await h.test(), { auto_enabled: "0" });
  assert.equal(await auto.automationOn(h.madar), false);
  assert.equal(await auto.automationOn(await h.company("AL MANKHOOL")), true);
});

test("a. approval waiting: reminder after 24 h to the approver (never the raiser), escalation after 48 h, each once", async () => {
  const h = await setup();
  const rid = await h.awaiting();
  assert.ok((await q.getRequest(rid, h.madar)).approval_sent_at, "the approval clock starts with the low-stock approval email");
  const ref = await h.ref(rid);
  let m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Reminder — approval to buy still needed: ${ref}%`, m), [], "not yet");
  await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(23.9), rid);
  await runAuto();
  assert.deepEqual(await mailsLike(`Reminder — approval to buy still needed: ${ref}%`, m), [], "23.9 hours is not 24");
  await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(24.1), rid);
  m = await lastId();
  const out = await runAuto();
  assert.deepEqual(await mailsLike(`Reminder — approval to buy still needed: ${ref}%`, m), [h.TEST]);
  assert.deepEqual(await mailsLike(`Escalated%`, m), [], "no escalation before 48 h");
  assert.ok(out.some((l) => l.startsWith(`Madar Alwadi: ${ref}: approval reminder — `)));
  assert.ok((await h.hist(rid)).includes("Approval reminder sent"));
  assert.ok((await q.getRequest(rid, h.madar)).approval_reminded_at);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`%${ref}%`, m), [], "only once");
  await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(48.1), rid);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Escalated — approval overdue: ${ref} (JVC School Project)`, m), [ADMIN, "purchase@demo.local", h.TEST], "purchase approvers and admins, deduplicated");
  assert.deepEqual(await mailsLike(`Reminder%${ref}%`, m), [], "no second reminder");
  assert.ok((await h.hist(rid)).includes("Approval escalated"));
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`%${ref}%`, m), [], "escalated once");
});

test("a. a request already 48 h old gets the reminder and the escalation in the same pass", async () => {
  const h = await setup();
  const rid = await h.awaiting();
  await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(50), rid);
  const m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Reminder — approval to buy still needed: ${await h.ref(rid)}%`, m), [h.TEST]);
  assert.deepEqual(await mailsLike(`Escalated — approval overdue: ${await h.ref(rid)}%`, m), [ADMIN, "purchase@demo.local", h.TEST]);
  const html = String(await val("SELECT html FROM mr_mail_log WHERE subject LIKE 'Escalated%' LIMIT 1"));
  assert.doesNotMatch(html, /Est\. AED|estimated/i); // no estimated prices in emails
  assert.match(html, /more than 48 hours/);
  assert.match(html, /Membrane/);
});

test("a. reminder to the other approver when the raiser is an approver; never back to the raiser", async () => {
  const h = await setup();
  await mr.addRole(await h.test(), await h.uid("coordinator@demo.local"), "request_approver");
  const rid = await h.awaiting(undefined, {}, await h.test());
  await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(25), rid);
  const m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Reminder — approval to buy still needed: ${await h.ref(rid)}%`, m), ["coordinator@demo.local"]);
});

test("a. no reminder once decided, cancelled, or with the reminder set to 0; the escalation can still be on", async () => {
  const h = await setup();
  const decided = await h.awaiting();
  await mr.approve(await h.test(), decided, [{ line_id: (await h.line(decided, 1)).id, action: "approve" }]);
  const cancelled = await h.awaiting();
  await mr.cancelRequest(await h.eng(), cancelled, "Not needed");
  await run("UPDATE mr_requests SET approval_sent_at=?", ago(100));
  let m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("%approval%", m), []);
  await mr.saveSettings(await h.test(), { auto_approval_remind_hours: "0" });
  const rid = await h.awaiting();
  await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(49), rid);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Reminder%${await h.ref(rid)}%`, m), []);
  assert.equal((await mailsLike(`Escalated%${await h.ref(rid)}%`, m)).length, 3);
  await mr.saveSettings(await h.test(), { auto_approval_escalate_hours: "0" });
  const r2 = await h.awaiting();
  await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(500), r2);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`%${await h.ref(r2)}%`, m), [], "both off");
});

test("a. no fallback to submitted_at: a request whose approval email never went out gets no reminder or escalation", async () => {
  const h = await setup();
  // Waiting for approval, but the approval clock was never set (e.g. older data): skipped, not timed from submitted_at.
  const rid = await h.awaiting();
  await run("UPDATE mr_requests SET approval_sent_at=NULL, submitted_at=? WHERE id=?", ago(100), rid);
  // Still at the stock check (nothing is waiting for approval yet): not chased by the approval reminder either.
  const checking = await h.submitted();
  await run("UPDATE mr_requests SET submitted_at=? WHERE id=?", ago(100), checking);
  assert.equal((await q.getRequest(checking, h.madar)).approval_sent_at, null, "no approval email before the stock check is done");
  const m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`%${await h.ref(rid)}%`, m), []);
  assert.deepEqual(await mailsLike(`%${await h.ref(checking)}%`, m), []);
  assert.equal((await q.getRequest(rid, h.madar)).approval_reminded_at, null);
  assert.equal((await q.getRequest(rid, h.madar)).approval_escalated_at, null);
});

test("a. a new approval email (amended) restarts the clock, so the reminder can come again", async () => {
  const h = await setup();
  const rid = await h.awaiting();
  await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(25), rid);
  await runAuto();
  assert.ok((await q.getRequest(rid, h.madar)).approval_reminded_at);
  const { notifyRequestForApproval } = await import("../../lib/notify");
  await notifyRequestForApproval(h.madar, rid, true);
  assert.equal((await q.getRequest(rid, h.madar)).approval_reminded_at, null);
  let m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Reminder%${await h.ref(rid)}%`, m), [], "clock restarted: not 24 h yet");
  await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(25), rid);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Reminder%${await h.ref(rid)}%`, m), [h.TEST]);
});

async function toBuySetup() {
  const h = await setup();
  // New order: stock check first (not in stock), then the one approval → "to buy".
  const rid = await h.awaiting([{ description: "Waterproof tape", unit: "roll", qty: 3, est_price: 20 }, { description: "Primer", unit: "pail", qty: 2, est_price: 30 }]);
  await mr.approve(await h.test(), rid, (await q.getLines(rid)).map((l) => ({ line_id: l.id, action: "approve" as const })));
  return { ...h, rid };
}

test("b. to buy with no PO: clock starts at the approval to buy; one email per request after 2 days, once", async () => {
  const h = await toBuySetup();
  const ref = await h.ref(h.rid);
  let m = await lastId();
  for (const l of await q.getLines(h.rid)) assert.ok(l.to_buy_at && l.to_buy_at === l.approved_at, "approve() starts the clock: to_buy_at = approval time");
  await runAuto();
  for (const l of await q.getLines(h.rid)) assert.equal(l.to_buy_at, l.approved_at, "the run does not move the clock");
  assert.deepEqual(await mailsLike(`Reminder — still no PO: ${ref}%`, m), []);
  await run("UPDATE mr_request_lines SET to_buy_at=? WHERE request_id=?", ago(47.9), h.rid);
  await runAuto();
  assert.deepEqual(await mailsLike(`Reminder — still no PO: ${ref}%`, m), []);
  await run("UPDATE mr_request_lines SET to_buy_at=? WHERE request_id=?", ago(48.1), h.rid);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Reminder — still no PO: ${ref} (JVC School Project)`, m), ["coordinator@demo.local"], "one email listing both lines");
  const html = String(await val("SELECT html FROM mr_mail_log WHERE subject LIKE 'Reminder — still no PO%' ORDER BY id DESC LIMIT 1"));
  assert.match(html, /Waterproof tape[\s\S]*Primer/);
  assert.match(html, /more than 2 days ago/);
  assert.ok((await q.getLines(h.rid)).every((l) => l.to_buy_reminded_at));
  assert.ok((await h.hist(h.rid)).includes("To-buy reminder sent"));
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Reminder — still no PO%", m), [], "once");
});

test("b. to buy: approvers when there is no coordinator; a PO stops the clock; 0 switches it off", async () => {
  const h = await toBuySetup();
  await run("DELETE FROM mr_roles WHERE role='coordinator'");
  await run("UPDATE mr_request_lines SET to_buy_at=? WHERE request_id=?", ago(72), h.rid);
  let m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Reminder — still no PO%", m), [h.TEST]);
  // PO raised for line 1: its clock is cleared.
  const l1 = await h.line(h.rid, 1);
  await mr.createPo(await h.test(), { site_id: await h.site("JVC"), supplier_id: await h.alnoor(), payment_terms: "Cash" }, [{ request_line_id: l1.id, qty: 3, unit_price: 20 }]);
  await runAuto();
  assert.equal((await h.line(h.rid, 1)).to_buy_at, null);
  assert.equal((await h.line(h.rid, 1)).to_buy_reminded_at, null);
  assert.ok((await h.line(h.rid, 2)).to_buy_reminded_at, "line 2 still to buy");
  // switch off
  const h2 = await toBuySetup();
  await mr.saveSettings(await h2.test(), { auto_to_buy_days: "0" });
  await run("UPDATE mr_request_lines SET to_buy_at=? WHERE request_id=?", ago(500), h2.rid);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Reminder — still no PO%", m), []);
});

test("b. to buy: a closed request is not chased", async () => {
  const h = await toBuySetup();
  await run("UPDATE mr_requests SET closed_at=? WHERE id=?", now(), h.rid);
  await run("UPDATE mr_request_lines SET to_buy_at=? WHERE request_id=?", ago(72), h.rid);
  const m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Reminder — still no PO%", m), []);
});

test("c. ready to close: clock starts when every line is finished; store keepers and coordinators after 24 h, once; closing stops it", async () => {
  const h = await setup();
  const rid = await h.submitted([{ description: "Cement OPC 50kg", unit: "bag", qty: 1, est_price: 18 }]);
  // In stock: no approval at all, straight to issue.
  await mr.stockCheck(await h.store(), (await h.line(rid, 1)).id, { result: "auto" });
  await mr.issueLine(await h.store(), (await h.line(rid, 1)).id, { location: "GF slab" });
  assert.equal(q.requestStatus(await q.getRequest(rid, h.madar), await q.getLines(rid)), "ready_to_close");
  const ref = await h.ref(rid);
  let m = await lastId();
  await runAuto();
  const since1 = (await q.getRequest(rid, h.madar)).ready_since;
  assert.ok(since1, "clock started");
  assert.deepEqual(await mailsLike(`Ready to close: ${ref}%`, m), []);
  await runAuto();
  assert.equal((await q.getRequest(rid, h.madar)).ready_since, since1, "clock not moved by later runs");
  await run("UPDATE mr_requests SET ready_since=? WHERE id=?", ago(24.1), rid);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Ready to close: ${ref} (JVC School Project)`, m), ["coordinator@demo.local", "store@demo.local"]);
  assert.ok((await h.hist(rid)).includes("Close reminder sent"));
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Ready to close: ${ref}%`, m), [], "once");
  await mr.closeRequest(await h.store(), rid);
  await run("UPDATE mr_requests SET ready_reminded_at=NULL WHERE id=?", rid);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Ready to close: ${ref}%`, m), [], "closed requests are not chased");
});

test("c. ready to close: a request that is no longer finished loses its clock; store keepers of other sites are left out", async () => {
  const h = await setup();
  await run("UPDATE mr_roles SET site_id=? WHERE role='store_keeper' AND company_id=?", await h.site("AYL"), h.madar);
  const rid = await h.submitted([{ description: "A", unit: "pcs", qty: 1, est_price: 1 }, { description: "B", unit: "pcs", qty: 1, est_price: 1 }]);
  await run("UPDATE mr_request_lines SET status='issued', issue_location='Roof' WHERE request_id=?", rid);
  await runAuto();
  assert.ok((await q.getRequest(rid, h.madar)).ready_since);
  await run("UPDATE mr_requests SET ready_reminded_at=? WHERE id=?", now(), rid);
  await run("UPDATE mr_request_lines SET status='to_buy' WHERE id=?", (await h.line(rid, 2)).id);
  await runAuto();
  assert.equal((await q.getRequest(rid, h.madar)).ready_since, null);
  assert.equal((await q.getRequest(rid, h.madar)).ready_reminded_at, null);
  await run("UPDATE mr_request_lines SET status='issued' WHERE id=?", (await h.line(rid, 2)).id);
  await runAuto();
  await run("UPDATE mr_requests SET ready_since=? WHERE id=?", ago(30), rid);
  const m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Ready to close: ${await h.ref(rid)}%`, m), ["coordinator@demo.local"], "the Ayla store keeper is not told about a JVC request");
  // 0 = off
  const r2 = await h.submitted([{ description: "C", unit: "pcs", qty: 1, est_price: 1 }]);
  await run("UPDATE mr_request_lines SET status='issued', issue_location='Roof' WHERE request_id=?", r2);
  await mr.saveSettings(await h.test(), { auto_ready_close_hours: "0" });
  await runAuto();
  await run("UPDATE mr_requests SET ready_since=? WHERE id=?", ago(500), r2);
  const m2 = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Ready to close%", m2), []);
});

async function expirySetup() {
  const h = await setup();
  const po = (await mr.createPo(await h.coord(), { site_id: await h.site("JVC"), supplier_id: await h.alnoor(), payment_terms: "Cash", vat_rate: 5 },
    [{ description: "Tile adhesive", unit: "bag", qty: 30, unit_price: 12, has_expiry: "1" }])).id!;
  await mr.decidePo(await h.buyer(), po, true, "");
  const pl = (await q.getPoLines(po))[0];
  return { ...h, po, pl };
}

test("d. expiry: batches expiring within 30 days (or expired), one email per store, each batch once", async () => {
  const h = await expirySetup();
  const recv = async (qty: number, exp: string) => await mr.receive(await h.store(), h.po, { location: "Store room A" }, [{ po_line_id: h.pl.id, qty, batch_date: daysFromToday(-60), expiry_date: exp }]);
  await recv(5, daysFromToday(1));
  await run("UPDATE mr_grn_lines SET expiry_date=? WHERE expiry_date=?", daysFromToday(-1), daysFromToday(1)); // expired goods cannot be received, so age it here
  await recv(5, daysFromToday(30));
  await recv(5, daysFromToday(31));
  let m = await lastId();
  const out = await runAuto();
  assert.deepEqual(await mailsLike("Materials expiring soon: 2 batches at JVC Store", m), ["coordinator@demo.local", "store@demo.local"]);
  const html = String(await val("SELECT html FROM mr_mail_log WHERE subject LIKE 'Materials expiring soon%' LIMIT 1"));
  assert.match(html, /<b style="color:#b91c1c">Expired<\/b>/);
  assert.match(html, /expire within 30 days/);
  assert.ok(out.some((l) => l.startsWith("Madar Alwadi: JVC Store: expiry alert — ")));
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_grn_lines WHERE expiry_alert_sent IS NOT NULL")), 2);
  assert.ok(Number(await val("SELECT COUNT(*) FROM mr_history WHERE entity='stock' AND action='Expiry alert sent'")) === 1);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Materials expiring soon%", m), [], "each batch once");
  // The 31-day batch is reported once it comes inside the window.
  await mr.saveSettings(await h.test(), { auto_expiry_days: "31" });
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Materials expiring soon: 1 batch at JVC Store", m), ["coordinator@demo.local", "store@demo.local"]);
});

test("d. expiry: 0 switches it off; batches no longer in stock are not reported", async () => {
  const h = await expirySetup();
  await mr.receive(await h.store(), h.po, { location: "Store room A" }, [{ po_line_id: h.pl.id, qty: 5, batch_date: daysFromToday(-60), expiry_date: daysFromToday(5) }]);
  await mr.saveSettings(await h.test(), { auto_expiry_days: "0" });
  let m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Materials expiring soon%", m), []);
  await mr.saveSettings(await h.test(), { auto_expiry_days: "30" });
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,?,?,?,?)", h.madar, Number(await val("SELECT id FROM mr_items WHERE company_id=? AND name='Tile adhesive'", h.madar)), await h.site("JVC"), "out", -5, "issued", now());
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Materials expiring soon%", m), [], "all issued: nothing left to expire");
});

async function toolSetup() {
  const h = await setup();
  const drill = (await mr.createItem(await h.coord(), { name: "Core drill", unit: "pcs", is_tool: "1" })).id!;
  await mr.stockMove(await h.store(), { item_id: drill, site_id: await h.site("JVC"), kind: "adjust", qty: 1, reason: "Opening stock" });
  const rid = await h.submitted([{ description: "Core drill", unit: "pcs", qty: 1, est_price: 900 }], { type: "tool" });
  // In stock: no approval needed, the store issues it.
  await mr.stockCheck(await h.store(), (await h.line(rid, 1)).id, { result: "auto" });
  await mr.issueLine(await h.store(), (await h.line(rid, 1)).id, { location: "Roof", expected_return: daysFromToday(2) });
  const lid = (await h.line(rid, 1)).id;
  const due = async (d: number) => await run("UPDATE mr_request_lines SET expected_return=? WHERE id=?", daysFromToday(d), lid);
  return { ...h, rid, lid, due };
}

test("e. tools: holder on the due date, coordinator after 3 days, admins and approvers after 7; once per stage", async () => {
  const h = await toolSetup();
  let m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("%Core drill%", m), [], "not before the due date");
  await run("UPDATE mr_request_lines SET issued_at=? WHERE id=?", `${daysFromToday(-2)} 09:00:00`, h.lid); // two days have passed
  await h.due(0);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Tool due back today: Core drill (${await h.ref(h.rid)})`, m), ["engineer@demo.local"]);
  assert.equal((await h.line(h.rid, 1)).overdue_stage, 1);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("%Core drill%", m), [], "once per stage");
  await h.due(-1);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("%Core drill%", m), [], "still stage 1 at 1 day late");
  await h.due(-3);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Escalated — tool 3 days overdue: Core drill%`, m), ["coordinator@demo.local", "engineer@demo.local"]);
  assert.equal((await h.line(h.rid, 1)).overdue_stage, 2);
  await h.due(-7);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike(`Escalated to admin — tool 7 days overdue: Core drill%`, m), [ADMIN, "coordinator@demo.local", "engineer@demo.local", h.TEST]);
  assert.equal((await h.line(h.rid, 1)).overdue_stage, 3);
  m = await lastId();
  await h.due(-30);
  await runAuto();
  assert.deepEqual(await mailsLike("%Core drill%", m), [], "nothing after the last stage");
  const acts = await h.hist(h.rid);
  for (const a of ["Tool return reminder sent", "Overdue tool escalated to coordinator", "Overdue tool escalated to admin"]) assert.ok(acts.includes(a), a);
});

test("e. tools: first seen late goes straight to the right stage; '1 day late' wording; returned tools stop", async () => {
  const h = await toolSetup();
  await h.due(-1);
  let m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Tool due back (1 day late): Core drill%", m), ["engineer@demo.local"]);
  const h2 = await toolSetup();
  await h2.due(-8);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Escalated to admin — tool 8 days overdue: Core drill%", m), [ADMIN, "coordinator@demo.local", "engineer@demo.local", h2.TEST]);
  assert.deepEqual(await mailsLike("Tool due back%", m), [], "earlier stages are not sent too");
  const h3 = await toolSetup();
  await h3.due(-2);
  await mr.returnTool(await h3.store(), h3.lid, { condition: "good", photo: "ret-c1-t.jpg" });
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("%Core drill%", m), []);
});

test("tools given out without a request: the giver is reminded, then the coordinator and admins; each step once", async () => {
  const s0 = await toolSetup();
  const sk = await s0.store();
  const site = Number(await val("SELECT id FROM mr_sites WHERE code='JVC'"));
  const it = (await run("INSERT INTO mr_items (company_id, name, unit, category, reorder_level, created_at, is_tool) VALUES (?,'Angle grinder','pcs','',0,'2026-01-01 00:00:00',1)", sk.cid)).id;
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,'opening',2,'test','2026-01-01 00:00:00')", sk.cid, it, site);
  const id = (await mr.directIssue(sk, { site_id: site, to_kind: "employee", name: "Raju", expected_return: daysFromToday(1), lines: [{ item_id: it, qty: 1 }] })).id!;
  let m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("%Angle grinder%", m), [], "not due yet");
  await run("UPDATE mr_issues SET expected_return=? WHERE id=?", daysFromToday(-1), id);
  await runAuto();
  assert.deepEqual(await mailsLike("Tool due back (1 day late): Angle grinder%", m), ["store@demo.local"]);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("%Angle grinder%", m), [], "once");
  await run("UPDATE mr_issues SET expected_return=? WHERE id=?", daysFromToday(-8), id);
  await runAuto();
  assert.ok((await mailsLike("Escalated to admin — tool 8 days overdue: Angle grinder%", m)).includes(ADMIN));
});

test("a tool given out and due back the same day: asked for from 17:00, not minutes after it went out", async (t) => {
  const s0 = await toolSetup();
  const sk = await s0.store();
  const site = Number(await val("SELECT id FROM mr_sites WHERE code='JVC'"));
  const it = (await run("INSERT INTO mr_items (company_id, name, unit, category, reorder_level, created_at, is_tool) VALUES (?,'Tile cutter','pcs','',0,'2026-01-01 00:00:00',1)", sk.cid)).id;
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,'opening',3,'test','2026-01-01 00:00:00')", sk.cid, it, site);
  t.mock.timers.enable({ apis: ["Date"], now: at("2027-03-02T05:00:00Z") }); // 09:00 Dubai
  const give = async (name: string, due: string) => (await mr.directIssue(sk, { site_id: site, to_kind: "employee", name, expected_return: due, lines: [{ item_id: it, qty: 1 }] })).id!;
  await give("Same day", "2027-03-02");
  await run("UPDATE mr_issues SET issued_at='2027-02-25 09:00:00' WHERE id=?", await give("Last week", "2027-03-02"));
  const back = await give("Came back", "2027-03-02");
  await run("UPDATE mr_issues SET closed_at='2027-03-02 12:00:00' WHERE id=?", back);
  const m = await lastId(), sent = async () => (await mailsLike("Tool due back today: Tile cutter%", m)).length;
  await runAuto();
  assert.equal(await sent(), 1, "09:00: only the one given out last week");
  t.mock.timers.setTime(at("2027-03-02T12:59:00Z")); // 16:59 Dubai
  await runAuto();
  assert.equal(await sent(), 1, "16:59: the same-day tool is still in use");
  t.mock.timers.setTime(at("2027-03-02T13:00:00Z")); // 17:00 Dubai
  await runAuto();
  assert.equal(await sent(), 2, "17:00: asked for; the returned one is not");
  await runAuto();
  assert.equal(await sent(), 2, "once");
  assert.deepEqual([auto.sameDayWait("2027-03-02", "2027-03-02 18:00:00", "2027-03-02", 18), auto.sameDayWait("2027-03-02", "2027-03-02 09:00:00", "2027-03-03", 7)], [false, false], "evening, and next morning");
});

test("e. tools: stage thresholds 0 skip that stage", async () => {
  const h = await toolSetup();
  await mr.saveSettings(await h.test(), { auto_tool_supervisor_days: "0", auto_tool_admin_days: "0" });
  await h.due(-20);
  const m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Tool due back (20 days late)%", m), ["engineer@demo.local"], "only the holder");
  assert.equal((await h.line(h.rid, 1)).overdue_stage, 1);
});

test("e. tools: the automatic reminder marks the overdue alert, so the daily cron does not send it again", async () => {
  const h = await toolSetup();
  await h.due(-2);
  await runAuto();
  assert.ok((await h.line(h.rid, 1)).overdue_alert_sent);
  const m = await lastId();
  assert.deepEqual(await rep.cronToolOverdue(), []);
  assert.equal(await lastId(), m);
});

test("company switch off: nothing is sent for that company; the run is still recorded", async () => {
  const h = await setup();
  const rid = await h.awaiting();
  await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(100), rid);
  await mr.saveSettings(await h.test(), { auto_enabled: "0" });
  const m = await lastId();
  const out = await runAuto();
  assert.deepEqual(out.filter((x) => x.startsWith("Madar")), []);
  assert.deepEqual(await mailsLike(`%${await h.ref(rid)}%`, m), []);
  assert.equal((await q.getRequest(rid, h.madar)).approval_reminded_at, null);
  assert.ok(await auto.lastAutomationRun());
  assert.ok((await auto.lastAutomationRun())! >= ago(0.01));
});

// ---------- Dubai clock: quiet hours and the Friday report (Date is mocked; nothing else is) ----------
const at = (iso: string) => Date.parse(iso);

test("quiet hours are Dubai time: nothing sent 21:00–07:00 Dubai, but the to-buy clock still starts", async (t) => {
  const h = await toBuySetup();
  await run("UPDATE mr_requests SET approval_sent_at=?", "2026-01-01 00:00:00");
  const rid = await h.awaiting();
  await run("UPDATE mr_requests SET approval_sent_at='2026-01-01 00:00:00' WHERE id=?", rid);
  // A to-buy line with no clock yet (e.g. back from a cancelled PO): the run starts it from the approval, even in quiet hours.
  await run("UPDATE mr_request_lines SET to_buy_at=NULL, approved_at='2026-01-01 00:00:00' WHERE request_id=?", h.rid);
  t.mock.timers.enable({ apis: ["Date"], now: at("2027-01-05T23:30:00Z") }); // Wed 03:30 Dubai (Tue 23:30 UTC)
  let m = await lastId();
  assert.deepEqual(await auto.runAutomation(), []);
  assert.equal(await lastId(), m, "no email in quiet hours");
  assert.ok((await q.getLines(h.rid)).every((l) => l.to_buy_at === "2026-01-01 00:00:00"), "clock started from the approval");
  assert.equal(await auto.lastAutomationRun(), "2027-01-06 03:30:00", "run time recorded in Dubai time");
  t.mock.timers.setTime(at("2027-01-05T17:00:00Z")); // 21:00 Dubai: quiet
  assert.deepEqual(await auto.runAutomation(), []);
  t.mock.timers.setTime(at("2027-01-05T02:59:00Z")); // 06:59 Dubai: quiet, although 02:59 UTC
  assert.deepEqual(await auto.runAutomation(), []);
  assert.equal(await lastId(), m);
  t.mock.timers.setTime(at("2027-01-05T03:00:00Z")); // 07:00 Dubai: open
  m = await lastId();
  const out = await auto.runAutomation();
  assert.ok(out.some((l) => /approval reminder/.test(l)), "reminders go out from 07:00 Dubai");
  assert.ok(out.some((l) => /to-buy reminder/.test(l)));
  assert.ok(await lastId() > m);
});

test("quiet hours: 20:59 Dubai still sends; anyHour sends at night", async (t) => {
  const h = await setup();
  const a = await h.awaiting();
  const b = await h.awaiting();
  await run("UPDATE mr_requests SET approval_sent_at='2026-01-01 00:00:00'");
  t.mock.timers.enable({ apis: ["Date"], now: at("2027-01-05T16:59:00Z") }); // 20:59 Dubai
  let m = await lastId();
  await auto.runAutomation();
  assert.deepEqual(await mailsLike(`Reminder%${await h.ref(a)}%`, m), [h.TEST]);
  await run("UPDATE mr_requests SET approval_reminded_at=NULL, approval_escalated_at=NULL WHERE id=?", b);
  await run("UPDATE mr_requests SET approval_reminded_at='x', approval_escalated_at='x' WHERE id=?", a);
  t.mock.timers.setTime(at("2027-01-05T20:00:00Z")); // 00:00 Dubai
  m = await lastId();
  await auto.runAutomation({ anyHour: true });
  assert.deepEqual(await mailsLike(`Reminder%${await h.ref(b)}%`, m), [h.TEST]);
});

const reports = async (since: number) => await mailsLike("Procurement weekly report — Madar Alwadi", since);

test("f. weekly report: Fridays from 08:00 Dubai time, once per day, again the next Friday", async (t) => {
  const h = await setup();
  void h;
  t.mock.timers.enable({ apis: ["Date"], now: at("2027-01-07T04:00:00Z") }); // Thu 08:00 Dubai
  let m = await lastId();
  await runAuto();
  assert.deepEqual(await reports(m), [], "not on Thursday");
  t.mock.timers.setTime(at("2027-01-08T03:59:00Z")); // Fri 07:59 Dubai
  await runAuto();
  assert.deepEqual(await reports(m), [], "not before 08:00");
  t.mock.timers.setTime(at("2027-01-08T04:00:00Z")); // Fri 08:00 Dubai
  const out = await runAuto();
  assert.deepEqual(await reports(m), ["coordinator@demo.local", h.TEST]);
  assert.ok(out.includes(`Madar Alwadi: weekly report — ${out.find((l) => l.startsWith("Madar Alwadi: weekly report — "))!.slice("Madar Alwadi: weekly report — ".length)}`));
  assert.equal(out.filter((l) => /weekly report/.test(l)).length, 3, "every company");
  assert.equal(String(await val("SELECT ran_at FROM mr_jobs WHERE name=?", `weekly_report:${h.madar}`)), "2027-01-08 08:00:00");
  assert.ok(Number(await val("SELECT COUNT(*) FROM mr_history WHERE entity='report' AND action='Weekly report sent' AND company_id=?", h.madar)) === 1);
  m = await lastId();
  t.mock.timers.setTime(at("2027-01-08T15:00:00Z")); // Fri 19:00 Dubai
  await runAuto();
  assert.deepEqual(await reports(m), [], "once per Friday");
  t.mock.timers.setTime(at("2027-01-15T04:30:00Z")); // next Fri 08:30 Dubai
  await runAuto();
  assert.deepEqual(await reports(m), ["coordinator@demo.local", h.TEST]);
});

test("f. weekly report: Friday in UTC but Saturday in Dubai does not send; Friday early Dubai (Thursday UTC) waits for 08:00", async (t) => {
  const h = await setup();
  void h;
  t.mock.timers.enable({ apis: ["Date"], now: at("2027-01-08T20:30:00Z") }); // Fri 20:30 UTC = Sat 00:30 Dubai
  let m = await lastId();
  await runAuto();
  assert.deepEqual(await reports(m), []);
  t.mock.timers.setTime(at("2027-01-07T21:00:00Z")); // Thu 21:00 UTC = Fri 01:00 Dubai
  m = await lastId();
  await runAuto();
  assert.deepEqual(await reports(m), [], "Friday in Dubai but before 08:00");
});

test("f. weekly report: switched off with the company switch", async (t) => {
  const h = await setup();
  await mr.saveSettings(await h.test(), { auto_enabled: "0" });
  t.mock.timers.enable({ apis: ["Date"], now: at("2027-01-08T05:00:00Z") });
  const m = await lastId();
  await runAuto();
  assert.deepEqual(await reports(m), []);
  assert.equal((await mailsLike("Procurement weekly report — AL MANKHOOL", m)).length, 2, "other companies still get theirs");
  assert.equal(today(), "2027-01-08");
});

test("b. to buy: a cancelled PO puts the line back to 'to buy' and its clock restarts from the original approval (actual behaviour)", async () => {
  const h = await toBuySetup();
  await run("UPDATE mr_request_lines SET approved_at=?, stock_checked_at=? WHERE request_id=?", ago(24 * 10), ago(24 * 10), h.rid);
  const l1 = await h.line(h.rid, 1);
  const l2 = await h.line(h.rid, 2);
  const po = (await mr.createPo(await h.test(), { site_id: await h.site("JVC"), supplier_id: await h.alnoor(), payment_terms: "Cash" },
    [{ request_line_id: l1.id, qty: 3, unit_price: 20 }, { request_line_id: l2.id, qty: 2, unit_price: 30 }])).id!;
  await runAuto(); // PO raised: clocks cleared
  assert.ok((await q.getLines(h.rid)).every((l) => l.to_buy_at === null));
  await mr.poTransition(await h.test(), po, "cancelled", "Wrong supplier");
  assert.equal((await h.line(h.rid, 1)).status, "to_buy");
  const m = await lastId();
  await runAuto();
  assert.equal((await h.line(h.rid, 1)).to_buy_at, (await h.line(h.rid, 1)).approved_at, "clock = COALESCE(approved_at, …)");
  // QUESTION: the reminder goes out at once (10 days since the approval), not 2 days after the PO was cancelled.
  assert.deepEqual(await mailsLike(`Reminder — still no PO: ${await h.ref(h.rid)}%`, m), ["coordinator@demo.local"]);
});

test("i. LPOs not sent yet: after 4 hours the raiser and the coordinators, once a day, until it is sent", async () => {
  const h = await setup();
  const raise = async (by: any, draft: boolean) => (await mr.createPo(by, { site_id: await h.site("JVC"), supplier_id: await h.alnoor() }, [{ request_line_id: (await toBuyLine()).id, qty: 4, unit_price: 10 }], draft)).id!;
  const toBuyLine = async () => { const rid = await h.awaiting(); const l = await h.line(rid, 1); await mr.approve(await h.test(), rid, [{ line_id: l.id, action: "approve" }]); return l; };
  const a = await raise(await h.coord(), true); // draft
  const b = await raise(await h.buyer(), false); // ready, but the demo supplier's address is not a real one: not emailed
  assert.deepEqual([(await q.getPo(a, h.madar)).status, (await q.getPo(b, h.madar)).status], ["draft", "approved"]);
  assert.deepEqual((await q.unsentPos(h.madar)).map((p) => p.id), [a, b]);
  const older = async (id: number, hours: number) => { await run("UPDATE mr_history SET created_at=? WHERE entity='po' AND entity_id=?", ago(hours), id); await run("UPDATE mr_pos SET created_at=? WHERE id=?", ago(hours), id); };
  let m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Reminder — %not sent yet%", m), [], "just saved");
  await older(a, 5); await older(b, 5);
  const out = await runAuto();
  assert.deepEqual(await mailsLike("Reminder — 2 LPOs not sent yet%", m), ["coordinator@demo.local"], "the coordinators get every one");
  assert.deepEqual(await mailsLike("Reminder — 1 LPO not sent yet%", m), ["purchase@demo.local"], "whoever raised one gets their own");
  assert.ok(out.some((l) => l.startsWith("Madar Alwadi: 2 LPOs not sent yet")));
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Reminder — %not sent yet%", m), [], "once a day");
  // the next day, only for what is still not sent
  await run("UPDATE mr_jobs SET ran_at=? WHERE name=?", ago(24), `unsent_pos:${h.madar}`);
  await mr.poTransition(await h.coord(), b, "sent");
  await older(a, 29);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Reminder — %not sent yet%", m), ["coordinator@demo.local"]);
  // 0 switches it off
  await mr.saveSettings(await h.test(), { auto_unsent_po_hours: "0" });
  await run("DELETE FROM mr_jobs WHERE name=?", `unsent_pos:${h.madar}`);
  m = await lastId();
  await runAuto();
  assert.deepEqual(await mailsLike("Reminder — %not sent yet%", m), []);
});

test("i. an LPO marked sent whose email failed is on the list too, unless an earlier one arrived or a truck came", async () => {
  const h = await setup();
  const rid = await h.awaiting(); const l = await h.line(rid, 1);
  await mr.approve(await h.test(), rid, [{ line_id: l.id, action: "approve" }]);
  const po = (await mr.createPo(await h.coord(), { site_id: await h.site("JVC"), supplier_id: await h.alnoor() }, [{ request_line_id: l.id, qty: 4, unit_price: 10 }], false)).id!;
  await run("UPDATE mr_pos SET status='sent', sent_at=? WHERE id=?", ago(6), po);
  const mail = (status: string) => run("INSERT INTO mr_mail_log (company_id, to_addr, intended_to, subject, html, status, created_at, po_id) VALUES (?,?,?,?,?,?,?,?)", h.madar, "s@s.com", "s@s.com", "LPO", "", status, ago(6), po);
  const listed = async () => (await q.unsentPos(h.madar)).filter((p) => p.id === po).map((p) => Number(p.mail_failed));
  assert.deepEqual(await listed(), [], "marked sent by hand");
  await mail("failed");
  assert.deepEqual(await listed(), [1]);
  await run("UPDATE mr_history SET created_at=? WHERE entity='po' AND entity_id=?", ago(5), po);
  const m = await lastId();
  await runAuto();
  assert.match((await all<any>("SELECT html FROM mr_mail_log WHERE id>? AND subject LIKE 'Reminder — 1 LPO not sent yet%'", m))[0].html, /email to the supplier failed/);
  await mail("sent"); await mail("failed");
  assert.deepEqual(await listed(), [], "only a second copy failed");
});

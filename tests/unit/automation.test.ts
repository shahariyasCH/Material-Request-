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
const lastId = () => Number(val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
const mailsLike = (pattern: string, sinceId: number) =>
  all<any>("SELECT intended_to FROM mr_mail_log WHERE id>? AND subject LIKE ? ORDER BY intended_to", sinceId, pattern).map((m) => m.intended_to);
const ago = (h: number) => now(new Date(Date.now() - h * 3600_000));
const runAuto = () => auto.runAutomation({ anyHour: true });
const ADMIN = "admin@demo.local";

async function setup() {
  await freshDb();
  const h = await helpers();
  run("INSERT INTO users (name,email,password_hash,is_admin,created_at) VALUES ('Admin only',?,'x',1,'2026-01-01')", ADMIN);
  const line = (rid: number, no: number) => q.getLines(rid).find((l) => l.line_no === no)!;
  const submitted = (lines = [{ description: "Membrane", unit: "roll", qty: 4, est_price: 150 }], o: Record<string, unknown> = {}, by = h.eng()) => {
    const id = mr.saveDraft(by, null, h.header(o), lines).id!;
    mr.submitRequest(by, id);
    return id;
  };
  // New flow: submit → stock check → the one approval (to buy) only for what is not in stock.
  // awaiting(): every line checked "not in stock", so the request waits for approval and the approval email (clock) went out.
  const awaiting = (lines?: Parameters<typeof submitted>[0], o: Record<string, unknown> = {}, by = h.eng()) => {
    const id = submitted(lines, o, by);
    for (const l of q.getLines(id)) mr.stockCheck(h.store(), l.id, { result: "buy" });
    return id;
  };
  const ref = (rid: number) => q.requestRef(q.getRequest(rid, h.madar));
  const alnoor = () => Number(val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", h.madar));
  const hist = (rid: number) => q.history("request", rid).map((x: any) => x.action);
  return { ...h, line, submitted, awaiting, ref, alnoor, hist };
}

test("thresholds: defaults, saved values, bad stored values fall back, 0 is allowed; company switch", async () => {
  const h = await setup();
  assert.deepEqual(auto.AUTO_SETTINGS.map((s) => [s.key, s.def]), [
    ["auto_approval_remind_hours", 24], ["auto_approval_escalate_hours", 48], ["auto_to_buy_days", 2], ["auto_ready_close_hours", 24],
    ["auto_expiry_days", 30], ["auto_tool_supervisor_days", 3], ["auto_tool_admin_days", 7], ["auto_delivery_list_hour", 7],
  ]);
  for (const s of auto.AUTO_SETTINGS) assert.equal(auto.autoSetting(h.madar, s.key), s.def);
  mr.saveSettings(h.test(), { auto_to_buy_days: "5", auto_expiry_days: "0" });
  assert.equal(auto.autoSetting(h.madar, "auto_to_buy_days"), 5);
  assert.equal(auto.autoSetting(h.madar, "auto_expiry_days"), 0);
  assert.equal(auto.autoSetting(h.company("AL MANKHOOL"), "auto_to_buy_days"), 2, "per company");
  run("INSERT INTO mr_settings (company_id, key, value) VALUES (?,?,?) ON CONFLICT(company_id, key) DO UPDATE SET value=excluded.value", h.madar, "auto_ready_close_hours", "abc");
  assert.equal(auto.autoSetting(h.madar, "auto_ready_close_hours"), 24);
  run("UPDATE mr_settings SET value='-3' WHERE company_id=? AND key='auto_ready_close_hours'", h.madar);
  assert.equal(auto.autoSetting(h.madar, "auto_ready_close_hours"), 24);
  assert.equal(auto.automationOn(h.madar), true, "on by default");
  mr.saveSettings(h.test(), { auto_enabled: "0" });
  assert.equal(auto.automationOn(h.madar), false);
  assert.equal(auto.automationOn(h.company("AL MANKHOOL")), true);
});

test("a. approval waiting: reminder after 24 h to the approver (never the raiser), escalation after 48 h, each once", async () => {
  const h = await setup();
  const rid = h.awaiting();
  assert.ok(q.getRequest(rid, h.madar).approval_sent_at, "the approval clock starts with the low-stock approval email");
  const ref = h.ref(rid);
  let m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Reminder — approval to buy still needed: ${ref}%`, m), [], "not yet");
  run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(23.9), rid);
  runAuto();
  assert.deepEqual(mailsLike(`Reminder — approval to buy still needed: ${ref}%`, m), [], "23.9 hours is not 24");
  run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(24.1), rid);
  m = lastId();
  const out = runAuto();
  assert.deepEqual(mailsLike(`Reminder — approval to buy still needed: ${ref}%`, m), [h.TEST]);
  assert.deepEqual(mailsLike(`Escalated%`, m), [], "no escalation before 48 h");
  assert.ok(out.some((l) => l.startsWith(`Madar Alwadi: ${ref}: approval reminder — `)));
  assert.ok(h.hist(rid).includes("Approval reminder sent"));
  assert.ok(q.getRequest(rid, h.madar).approval_reminded_at);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`%${ref}%`, m), [], "only once");
  run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(48.1), rid);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Escalated — approval overdue: ${ref} (JVC School Project)`, m), [ADMIN, "purchase@demo.local", h.TEST], "purchase approvers and admins, deduplicated");
  assert.deepEqual(mailsLike(`Reminder%${ref}%`, m), [], "no second reminder");
  assert.ok(h.hist(rid).includes("Approval escalated"));
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`%${ref}%`, m), [], "escalated once");
});

test("a. a request already 48 h old gets the reminder and the escalation in the same pass", async () => {
  const h = await setup();
  const rid = h.awaiting();
  run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(50), rid);
  const m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Reminder — approval to buy still needed: ${h.ref(rid)}%`, m), [h.TEST]);
  assert.deepEqual(mailsLike(`Escalated — approval overdue: ${h.ref(rid)}%`, m), [ADMIN, "purchase@demo.local", h.TEST]);
  const html = String(val("SELECT html FROM mr_mail_log WHERE subject LIKE 'Escalated%' LIMIT 1"));
  assert.match(html, /more than 48 hours/);
  assert.match(html, /Membrane/);
});

test("a. reminder to the other approver when the raiser is an approver; never back to the raiser", async () => {
  const h = await setup();
  mr.addRole(h.test(), h.uid("coordinator@demo.local"), "request_approver");
  const rid = h.awaiting(undefined, {}, h.test());
  run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(25), rid);
  const m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Reminder — approval to buy still needed: ${h.ref(rid)}%`, m), ["coordinator@demo.local"]);
});

test("a. no reminder once decided, cancelled, or with the reminder set to 0; the escalation can still be on", async () => {
  const h = await setup();
  const decided = h.awaiting();
  mr.approve(h.test(), decided, [{ line_id: h.line(decided, 1).id, action: "approve" }]);
  const cancelled = h.awaiting();
  mr.cancelRequest(h.eng(), cancelled, "Not needed");
  run("UPDATE mr_requests SET approval_sent_at=?", ago(100));
  let m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("%approval%", m), []);
  mr.saveSettings(h.test(), { auto_approval_remind_hours: "0" });
  const rid = h.awaiting();
  run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(49), rid);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Reminder%${h.ref(rid)}%`, m), []);
  assert.equal(mailsLike(`Escalated%${h.ref(rid)}%`, m).length, 3);
  mr.saveSettings(h.test(), { auto_approval_escalate_hours: "0" });
  const r2 = h.awaiting();
  run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(500), r2);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`%${h.ref(r2)}%`, m), [], "both off");
});

test("a. no fallback to submitted_at: a request whose approval email never went out gets no reminder or escalation", async () => {
  const h = await setup();
  // Waiting for approval, but the approval clock was never set (e.g. older data): skipped, not timed from submitted_at.
  const rid = h.awaiting();
  run("UPDATE mr_requests SET approval_sent_at=NULL, submitted_at=? WHERE id=?", ago(100), rid);
  // Still at the stock check (nothing is waiting for approval yet): not chased by the approval reminder either.
  const checking = h.submitted();
  run("UPDATE mr_requests SET submitted_at=? WHERE id=?", ago(100), checking);
  assert.equal(q.getRequest(checking, h.madar).approval_sent_at, null, "no approval email before the stock check is done");
  const m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`%${h.ref(rid)}%`, m), []);
  assert.deepEqual(mailsLike(`%${h.ref(checking)}%`, m), []);
  assert.equal(q.getRequest(rid, h.madar).approval_reminded_at, null);
  assert.equal(q.getRequest(rid, h.madar).approval_escalated_at, null);
});

test("a. a new approval email (amended) restarts the clock, so the reminder can come again", async () => {
  const h = await setup();
  const rid = h.awaiting();
  run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(25), rid);
  runAuto();
  assert.ok(q.getRequest(rid, h.madar).approval_reminded_at);
  const { notifyRequestForApproval } = await import("../../lib/notify");
  notifyRequestForApproval(h.madar, rid, true);
  assert.equal(q.getRequest(rid, h.madar).approval_reminded_at, null);
  let m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Reminder%${h.ref(rid)}%`, m), [], "clock restarted: not 24 h yet");
  run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(25), rid);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Reminder%${h.ref(rid)}%`, m), [h.TEST]);
});

async function toBuySetup() {
  const h = await setup();
  // New order: stock check first (not in stock), then the one approval → "to buy".
  const rid = h.awaiting([{ description: "Waterproof tape", unit: "roll", qty: 3, est_price: 20 }, { description: "Primer", unit: "pail", qty: 2, est_price: 30 }]);
  mr.approve(h.test(), rid, q.getLines(rid).map((l) => ({ line_id: l.id, action: "approve" as const })));
  return { ...h, rid };
}

test("b. to buy with no PO: clock starts at the approval to buy; one email per request after 2 days, once", async () => {
  const h = await toBuySetup();
  const ref = h.ref(h.rid);
  let m = lastId();
  for (const l of q.getLines(h.rid)) assert.ok(l.to_buy_at && l.to_buy_at === l.approved_at, "approve() starts the clock: to_buy_at = approval time");
  runAuto();
  for (const l of q.getLines(h.rid)) assert.equal(l.to_buy_at, l.approved_at, "the run does not move the clock");
  assert.deepEqual(mailsLike(`Reminder — still no PO: ${ref}%`, m), []);
  run("UPDATE mr_request_lines SET to_buy_at=? WHERE request_id=?", ago(47.9), h.rid);
  runAuto();
  assert.deepEqual(mailsLike(`Reminder — still no PO: ${ref}%`, m), []);
  run("UPDATE mr_request_lines SET to_buy_at=? WHERE request_id=?", ago(48.1), h.rid);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Reminder — still no PO: ${ref} (JVC School Project)`, m), ["coordinator@demo.local"], "one email listing both lines");
  const html = String(val("SELECT html FROM mr_mail_log WHERE subject LIKE 'Reminder — still no PO%' ORDER BY id DESC LIMIT 1"));
  assert.match(html, /Waterproof tape[\s\S]*Primer/);
  assert.match(html, /more than 2 days ago/);
  assert.ok(q.getLines(h.rid).every((l) => l.to_buy_reminded_at));
  assert.ok(h.hist(h.rid).includes("To-buy reminder sent"));
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Reminder — still no PO%", m), [], "once");
});

test("b. to buy: approvers when there is no coordinator; a PO stops the clock; 0 switches it off", async () => {
  const h = await toBuySetup();
  run("DELETE FROM mr_roles WHERE role='coordinator'");
  run("UPDATE mr_request_lines SET to_buy_at=? WHERE request_id=?", ago(72), h.rid);
  let m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Reminder — still no PO%", m), [h.TEST]);
  // PO raised for line 1: its clock is cleared.
  const l1 = h.line(h.rid, 1);
  mr.createPo(h.test(), { site_id: h.site("JVC"), supplier_id: h.alnoor(), payment_terms: "Cash" }, [{ request_line_id: l1.id, qty: 3, unit_price: 20 }]);
  runAuto();
  assert.equal(h.line(h.rid, 1).to_buy_at, null);
  assert.equal(h.line(h.rid, 1).to_buy_reminded_at, null);
  assert.ok(h.line(h.rid, 2).to_buy_reminded_at, "line 2 still to buy");
  // switch off
  const h2 = await toBuySetup();
  mr.saveSettings(h2.test(), { auto_to_buy_days: "0" });
  run("UPDATE mr_request_lines SET to_buy_at=? WHERE request_id=?", ago(500), h2.rid);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Reminder — still no PO%", m), []);
});

test("b. to buy: a closed request is not chased", async () => {
  const h = await toBuySetup();
  run("UPDATE mr_requests SET closed_at=? WHERE id=?", now(), h.rid);
  run("UPDATE mr_request_lines SET to_buy_at=? WHERE request_id=?", ago(72), h.rid);
  const m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Reminder — still no PO%", m), []);
});

test("c. ready to close: clock starts when every line is finished; store keepers and coordinators after 24 h, once; closing stops it", async () => {
  const h = await setup();
  const rid = h.submitted([{ description: "Cement OPC 50kg", unit: "bag", qty: 1, est_price: 18 }]);
  // In stock: no approval at all, straight to issue.
  mr.stockCheck(h.store(), h.line(rid, 1).id, { result: "auto" });
  mr.issueLine(h.store(), h.line(rid, 1).id, { location: "GF slab" });
  assert.equal(q.requestStatus(q.getRequest(rid, h.madar), q.getLines(rid)), "ready_to_close");
  const ref = h.ref(rid);
  let m = lastId();
  runAuto();
  const since1 = q.getRequest(rid, h.madar).ready_since;
  assert.ok(since1, "clock started");
  assert.deepEqual(mailsLike(`Ready to close: ${ref}%`, m), []);
  runAuto();
  assert.equal(q.getRequest(rid, h.madar).ready_since, since1, "clock not moved by later runs");
  run("UPDATE mr_requests SET ready_since=? WHERE id=?", ago(24.1), rid);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Ready to close: ${ref} (JVC School Project)`, m), ["coordinator@demo.local", "store@demo.local"]);
  assert.ok(h.hist(rid).includes("Close reminder sent"));
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Ready to close: ${ref}%`, m), [], "once");
  mr.closeRequest(h.store(), rid);
  run("UPDATE mr_requests SET ready_reminded_at=NULL WHERE id=?", rid);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Ready to close: ${ref}%`, m), [], "closed requests are not chased");
});

test("c. ready to close: a request that is no longer finished loses its clock; store keepers of other sites are left out", async () => {
  const h = await setup();
  run("UPDATE mr_roles SET site_id=? WHERE role='store_keeper' AND company_id=?", h.site("AYL"), h.madar);
  const rid = h.submitted([{ description: "A", unit: "pcs", qty: 1, est_price: 1 }, { description: "B", unit: "pcs", qty: 1, est_price: 1 }]);
  run("UPDATE mr_request_lines SET status='issued', issue_location='Roof' WHERE request_id=?", rid);
  runAuto();
  assert.ok(q.getRequest(rid, h.madar).ready_since);
  run("UPDATE mr_requests SET ready_reminded_at=? WHERE id=?", now(), rid);
  run("UPDATE mr_request_lines SET status='to_buy' WHERE id=?", h.line(rid, 2).id);
  runAuto();
  assert.equal(q.getRequest(rid, h.madar).ready_since, null);
  assert.equal(q.getRequest(rid, h.madar).ready_reminded_at, null);
  run("UPDATE mr_request_lines SET status='issued' WHERE id=?", h.line(rid, 2).id);
  runAuto();
  run("UPDATE mr_requests SET ready_since=? WHERE id=?", ago(30), rid);
  const m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Ready to close: ${h.ref(rid)}%`, m), ["coordinator@demo.local"], "the Ayla store keeper is not told about a JVC request");
  // 0 = off
  const r2 = h.submitted([{ description: "C", unit: "pcs", qty: 1, est_price: 1 }]);
  run("UPDATE mr_request_lines SET status='issued', issue_location='Roof' WHERE request_id=?", r2);
  mr.saveSettings(h.test(), { auto_ready_close_hours: "0" });
  runAuto();
  run("UPDATE mr_requests SET ready_since=? WHERE id=?", ago(500), r2);
  const m2 = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Ready to close%", m2), []);
});

async function expirySetup() {
  const h = await setup();
  const po = mr.createPo(h.coord(), { site_id: h.site("JVC"), supplier_id: h.alnoor(), payment_terms: "Cash", vat_rate: 5 },
    [{ description: "Tile adhesive", unit: "bag", qty: 30, unit_price: 12, has_expiry: "1" }]).id!;
  mr.decidePo(h.buyer(), po, true, "");
  const pl = q.getPoLines(po)[0];
  return { ...h, po, pl };
}

test("d. expiry: batches expiring within 30 days (or expired), one email per store, each batch once", async () => {
  const h = await expirySetup();
  const recv = (qty: number, exp: string) => mr.receive(h.store(), h.po, { location: "Store room A" }, [{ po_line_id: h.pl.id, qty, batch_date: daysFromToday(-60), expiry_date: exp }]);
  recv(5, daysFromToday(1));
  run("UPDATE mr_grn_lines SET expiry_date=? WHERE expiry_date=?", daysFromToday(-1), daysFromToday(1)); // expired goods cannot be received, so age it here
  recv(5, daysFromToday(30));
  recv(5, daysFromToday(31));
  let m = lastId();
  const out = runAuto();
  assert.deepEqual(mailsLike("Materials expiring soon: 2 batches at JVC Store", m), ["coordinator@demo.local", "store@demo.local"]);
  const html = String(val("SELECT html FROM mr_mail_log WHERE subject LIKE 'Materials expiring soon%' LIMIT 1"));
  assert.match(html, /<b style="color:#b91c1c">Expired<\/b>/);
  assert.match(html, /expire within 30 days/);
  assert.ok(out.some((l) => l.startsWith("Madar Alwadi: JVC Store: expiry alert — ")));
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_grn_lines WHERE expiry_alert_sent IS NOT NULL")), 2);
  assert.ok(Number(val("SELECT COUNT(*) FROM mr_history WHERE entity='stock' AND action='Expiry alert sent'")) === 1);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Materials expiring soon%", m), [], "each batch once");
  // The 31-day batch is reported once it comes inside the window.
  mr.saveSettings(h.test(), { auto_expiry_days: "31" });
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Materials expiring soon: 1 batch at JVC Store", m), ["coordinator@demo.local", "store@demo.local"]);
});

test("d. expiry: 0 switches it off; batches no longer in stock are not reported", async () => {
  const h = await expirySetup();
  mr.receive(h.store(), h.po, { location: "Store room A" }, [{ po_line_id: h.pl.id, qty: 5, batch_date: daysFromToday(-60), expiry_date: daysFromToday(5) }]);
  mr.saveSettings(h.test(), { auto_expiry_days: "0" });
  let m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Materials expiring soon%", m), []);
  mr.saveSettings(h.test(), { auto_expiry_days: "30" });
  run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,?,?,?,?)", h.madar, Number(val("SELECT id FROM mr_items WHERE company_id=? AND name='Tile adhesive'", h.madar)), h.site("JVC"), "out", -5, "issued", now());
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Materials expiring soon%", m), [], "all issued: nothing left to expire");
});

async function toolSetup() {
  const h = await setup();
  const drill = mr.createItem(h.coord(), { name: "Core drill", unit: "pcs", is_tool: "1" }).id!;
  mr.stockMove(h.store(), { item_id: drill, site_id: h.site("JVC"), kind: "adjust", qty: 1, reason: "Opening stock" });
  const rid = h.submitted([{ description: "Core drill", unit: "pcs", qty: 1, est_price: 900 }], { type: "tool" });
  // In stock: no approval needed, the store issues it.
  mr.stockCheck(h.store(), h.line(rid, 1).id, { result: "auto" });
  mr.issueLine(h.store(), h.line(rid, 1).id, { location: "Roof", expected_return: daysFromToday(2) });
  const lid = h.line(rid, 1).id;
  const due = (d: number) => run("UPDATE mr_request_lines SET expected_return=? WHERE id=?", daysFromToday(d), lid);
  return { ...h, rid, lid, due };
}

test("e. tools: holder on the due date, coordinator after 3 days, admins and approvers after 7; once per stage", async () => {
  const h = await toolSetup();
  let m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("%Core drill%", m), [], "not before the due date");
  h.due(0);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Tool due back today: Core drill (${h.ref(h.rid)})`, m), ["engineer@demo.local"]);
  assert.equal(h.line(h.rid, 1).overdue_stage, 1);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("%Core drill%", m), [], "once per stage");
  h.due(-1);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("%Core drill%", m), [], "still stage 1 at 1 day late");
  h.due(-3);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Escalated — tool 3 days overdue: Core drill%`, m), ["coordinator@demo.local", "engineer@demo.local"]);
  assert.equal(h.line(h.rid, 1).overdue_stage, 2);
  h.due(-7);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike(`Escalated to admin — tool 7 days overdue: Core drill%`, m), [ADMIN, "coordinator@demo.local", "engineer@demo.local", h.TEST]);
  assert.equal(h.line(h.rid, 1).overdue_stage, 3);
  m = lastId();
  h.due(-30);
  runAuto();
  assert.deepEqual(mailsLike("%Core drill%", m), [], "nothing after the last stage");
  const acts = h.hist(h.rid);
  for (const a of ["Tool return reminder sent", "Overdue tool escalated to coordinator", "Overdue tool escalated to admin"]) assert.ok(acts.includes(a), a);
});

test("e. tools: first seen late goes straight to the right stage; '1 day late' wording; returned tools stop", async () => {
  const h = await toolSetup();
  h.due(-1);
  let m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Tool due back (1 day late): Core drill%", m), ["engineer@demo.local"]);
  const h2 = await toolSetup();
  h2.due(-8);
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Escalated to admin — tool 8 days overdue: Core drill%", m), [ADMIN, "coordinator@demo.local", "engineer@demo.local", h2.TEST]);
  assert.deepEqual(mailsLike("Tool due back%", m), [], "earlier stages are not sent too");
  const h3 = await toolSetup();
  h3.due(-2);
  mr.returnTool(h3.store(), h3.lid, { condition: "Good", restock: "1" });
  m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("%Core drill%", m), []);
});

test("e. tools: stage thresholds 0 skip that stage", async () => {
  const h = await toolSetup();
  mr.saveSettings(h.test(), { auto_tool_supervisor_days: "0", auto_tool_admin_days: "0" });
  h.due(-20);
  const m = lastId();
  runAuto();
  assert.deepEqual(mailsLike("Tool due back (20 days late)%", m), ["engineer@demo.local"], "only the holder");
  assert.equal(h.line(h.rid, 1).overdue_stage, 1);
});

test("e. tools: the automatic reminder marks the overdue alert, so the daily cron does not send it again", async () => {
  const h = await toolSetup();
  h.due(-2);
  runAuto();
  assert.ok(h.line(h.rid, 1).overdue_alert_sent);
  const m = lastId();
  assert.deepEqual(rep.cronToolOverdue(), []);
  assert.equal(lastId(), m);
});

test("company switch off: nothing is sent for that company; the run is still recorded", async () => {
  const h = await setup();
  const rid = h.awaiting();
  run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(100), rid);
  mr.saveSettings(h.test(), { auto_enabled: "0" });
  const m = lastId();
  const out = runAuto();
  assert.deepEqual(out.filter((x) => x.startsWith("Madar")), []);
  assert.deepEqual(mailsLike(`%${h.ref(rid)}%`, m), []);
  assert.equal(q.getRequest(rid, h.madar).approval_reminded_at, null);
  assert.ok(auto.lastAutomationRun());
  assert.ok(auto.lastAutomationRun()! >= ago(0.01));
});

// ---------- Dubai clock: quiet hours and the Friday report (Date is mocked; nothing else is) ----------
const at = (iso: string) => Date.parse(iso);

test("quiet hours are Dubai time: nothing sent 21:00–07:00 Dubai, but the to-buy clock still starts", async (t) => {
  const h = await toBuySetup();
  run("UPDATE mr_requests SET approval_sent_at=?", "2026-01-01 00:00:00");
  const rid = h.awaiting();
  run("UPDATE mr_requests SET approval_sent_at='2026-01-01 00:00:00' WHERE id=?", rid);
  // A to-buy line with no clock yet (e.g. back from a cancelled PO): the run starts it from the approval, even in quiet hours.
  run("UPDATE mr_request_lines SET to_buy_at=NULL, approved_at='2026-01-01 00:00:00' WHERE request_id=?", h.rid);
  t.mock.timers.enable({ apis: ["Date"], now: at("2027-01-05T23:30:00Z") }); // Wed 03:30 Dubai (Tue 23:30 UTC)
  let m = lastId();
  assert.deepEqual(auto.runAutomation(), []);
  assert.equal(lastId(), m, "no email in quiet hours");
  assert.ok(q.getLines(h.rid).every((l) => l.to_buy_at === "2026-01-01 00:00:00"), "clock started from the approval");
  assert.equal(auto.lastAutomationRun(), "2027-01-06 03:30:00", "run time recorded in Dubai time");
  t.mock.timers.setTime(at("2027-01-05T17:00:00Z")); // 21:00 Dubai: quiet
  assert.deepEqual(auto.runAutomation(), []);
  t.mock.timers.setTime(at("2027-01-05T02:59:00Z")); // 06:59 Dubai: quiet, although 02:59 UTC
  assert.deepEqual(auto.runAutomation(), []);
  assert.equal(lastId(), m);
  t.mock.timers.setTime(at("2027-01-05T03:00:00Z")); // 07:00 Dubai: open
  m = lastId();
  const out = auto.runAutomation();
  assert.ok(out.some((l) => /approval reminder/.test(l)), "reminders go out from 07:00 Dubai");
  assert.ok(out.some((l) => /to-buy reminder/.test(l)));
  assert.ok(lastId() > m);
});

test("quiet hours: 20:59 Dubai still sends; anyHour sends at night", async (t) => {
  const h = await setup();
  const a = h.awaiting();
  const b = h.awaiting();
  run("UPDATE mr_requests SET approval_sent_at='2026-01-01 00:00:00'");
  t.mock.timers.enable({ apis: ["Date"], now: at("2027-01-05T16:59:00Z") }); // 20:59 Dubai
  let m = lastId();
  auto.runAutomation();
  assert.deepEqual(mailsLike(`Reminder%${h.ref(a)}%`, m), [h.TEST]);
  run("UPDATE mr_requests SET approval_reminded_at=NULL, approval_escalated_at=NULL WHERE id=?", b);
  run("UPDATE mr_requests SET approval_reminded_at='x', approval_escalated_at='x' WHERE id=?", a);
  t.mock.timers.setTime(at("2027-01-05T20:00:00Z")); // 00:00 Dubai
  m = lastId();
  auto.runAutomation({ anyHour: true });
  assert.deepEqual(mailsLike(`Reminder%${h.ref(b)}%`, m), [h.TEST]);
});

const reports = (since: number) => mailsLike("Material Requests weekly report — Madar Alwadi", since);

test("f. weekly report: Fridays from 08:00 Dubai time, once per day, again the next Friday", async (t) => {
  const h = await setup();
  void h;
  t.mock.timers.enable({ apis: ["Date"], now: at("2027-01-07T04:00:00Z") }); // Thu 08:00 Dubai
  let m = lastId();
  runAuto();
  assert.deepEqual(reports(m), [], "not on Thursday");
  t.mock.timers.setTime(at("2027-01-08T03:59:00Z")); // Fri 07:59 Dubai
  runAuto();
  assert.deepEqual(reports(m), [], "not before 08:00");
  t.mock.timers.setTime(at("2027-01-08T04:00:00Z")); // Fri 08:00 Dubai
  const out = runAuto();
  assert.deepEqual(reports(m), ["coordinator@demo.local", h.TEST]);
  assert.ok(out.includes(`Madar Alwadi: weekly report — ${out.find((l) => l.startsWith("Madar Alwadi: weekly report — "))!.slice("Madar Alwadi: weekly report — ".length)}`));
  assert.equal(out.filter((l) => /weekly report/.test(l)).length, 3, "every company");
  assert.equal(String(val("SELECT ran_at FROM mr_jobs WHERE key=?", `weekly_report:${h.madar}`)), "2027-01-08 08:00:00");
  assert.ok(Number(val("SELECT COUNT(*) FROM mr_history WHERE entity='report' AND action='Weekly report sent' AND company_id=?", h.madar)) === 1);
  m = lastId();
  t.mock.timers.setTime(at("2027-01-08T15:00:00Z")); // Fri 19:00 Dubai
  runAuto();
  assert.deepEqual(reports(m), [], "once per Friday");
  t.mock.timers.setTime(at("2027-01-15T04:30:00Z")); // next Fri 08:30 Dubai
  runAuto();
  assert.deepEqual(reports(m), ["coordinator@demo.local", h.TEST]);
});

test("f. weekly report: Friday in UTC but Saturday in Dubai does not send; Friday early Dubai (Thursday UTC) waits for 08:00", async (t) => {
  const h = await setup();
  void h;
  t.mock.timers.enable({ apis: ["Date"], now: at("2027-01-08T20:30:00Z") }); // Fri 20:30 UTC = Sat 00:30 Dubai
  let m = lastId();
  runAuto();
  assert.deepEqual(reports(m), []);
  t.mock.timers.setTime(at("2027-01-07T21:00:00Z")); // Thu 21:00 UTC = Fri 01:00 Dubai
  m = lastId();
  runAuto();
  assert.deepEqual(reports(m), [], "Friday in Dubai but before 08:00");
});

test("f. weekly report: switched off with the company switch", async (t) => {
  const h = await setup();
  mr.saveSettings(h.test(), { auto_enabled: "0" });
  t.mock.timers.enable({ apis: ["Date"], now: at("2027-01-08T05:00:00Z") });
  const m = lastId();
  runAuto();
  assert.deepEqual(reports(m), []);
  assert.equal(mailsLike("Material Requests weekly report — AL MANKHOOL", m).length, 2, "other companies still get theirs");
  assert.equal(today(), "2027-01-08");
});

test("b. to buy: a cancelled PO puts the line back to 'to buy' and its clock restarts from the original approval (actual behaviour)", async () => {
  const h = await toBuySetup();
  run("UPDATE mr_request_lines SET approved_at=?, stock_checked_at=? WHERE request_id=?", ago(24 * 10), ago(24 * 10), h.rid);
  const l1 = h.line(h.rid, 1);
  const l2 = h.line(h.rid, 2);
  const po = mr.createPo(h.test(), { site_id: h.site("JVC"), supplier_id: h.alnoor(), payment_terms: "Cash" },
    [{ request_line_id: l1.id, qty: 3, unit_price: 20 }, { request_line_id: l2.id, qty: 2, unit_price: 30 }]).id!;
  runAuto(); // PO raised: clocks cleared
  assert.ok(q.getLines(h.rid).every((l) => l.to_buy_at === null));
  mr.poTransition(h.test(), po, "cancelled", "Wrong supplier");
  assert.equal(h.line(h.rid, 1).status, "to_buy");
  const m = lastId();
  runAuto();
  assert.equal(h.line(h.rid, 1).to_buy_at, h.line(h.rid, 1).approved_at, "clock = COALESCE(approved_at, …)");
  // QUESTION: the reminder goes out at once (10 days since the approval), not 2 days after the PO was cancelled.
  assert.deepEqual(mailsLike(`Reminder — still no PO: ${h.ref(h.rid)}%`, m), ["coordinator@demo.local"]);
});

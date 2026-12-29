import { TEST_DIR, freshDb, helpers, refuses } from "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { all, one, run, val } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { filePdf } from "../../lib/pdf";
import * as notify from "../../lib/notify";
import { daysFromToday, year } from "../../lib/time";

// No email leaves the machine: SMTP_HOST is empty (tests/unit/_setup.ts), so every email is only written to mr_mail_log.
// The flow: submit → stock check (email 4 to the store, + 2 info copy) → only what is not in stock goes to the ONE approval
// (email 1) → decided (3 to the raiser, 5 "raise LPO" to coordinators) → LPO to the supplier (13) + copy to Accounts (14)
// → proforma invoice to Accounts (15) → paid, supplier can deliver (16).
const Y = year();
const lastId = async () => Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
const since = async (id: number) => await all<any>("SELECT * FROM mr_mail_log WHERE id>? ORDER BY id", id);
const to = (rows: any[]) => rows.map((r) => r.intended_to).sort();
const subj = (rows: any[], re: RegExp) => rows.filter((r) => re.test(r.subject));
const links = async (kind: string, id: number) => await all<any>("SELECT * FROM mr_email_actions WHERE kind=? AND entity_id=? ORDER BY id", kind, id);

async function setup() {
  await freshDb();
  const h = await helpers();
  const raise = async (by?: Awaited<ReturnType<typeof h.eng>>, o: Record<string, unknown> = {}, lines = [{ description: "Binding wire", unit: "kg", qty: 10, est_price: 4 }, { description: "Nails", unit: "kg", qty: 5, est_price: 6 }]) =>
    { by ??= await h.eng(); return (await mr.saveDraft(by, null, h.header(o), lines)).id!; };
  const line = async (rid: number, no: number) => (await q.getLines(rid)).find((l) => l.line_no === no)!;
  const alnoor = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", h.madar));
  const directPo = async () => (await mr.createPo(await h.coord(), { site_id: await h.site("JVC"), supplier_id: await alnoor(), payment_terms: "Cash", vat_rate: 5 },
    [{ description: "Tile adhesive", unit: "bag", qty: 10, unit_price: 12 }])).id!;
  /** The store checks every line still waiting for a stock check; returns the last stock check's result. */
  const checkAll = async (rid: number, result = "buy") => {
    let r: mr.Result = { notice: "" };
    for (const l of (await q.getLines(rid)).filter((x) => x.status === "approved_stock_check")) r = await mr.stockCheck(await h.store(), l.id, { result });
    return r;
  };
  /** Raised, submitted and stock-checked "not in stock": waiting for the one approval (the approval email went out). */
  const awaiting = async (by?: Awaited<ReturnType<typeof h.eng>>, o: Record<string, unknown> = {}, lines?: Parameters<typeof raise>[2]) => { by ??= await h.eng();
    const rid = await raise(by, o, lines);
    await mr.submitRequest(by, rid);
    await checkAll(rid);
    return rid;
  };
  /** A request-only LPO (Binding wire 10 kg @ 4, Nails 5 kg @ 6, VAT 5% = AED 73.50): no second approval, status "approved".
   *  `mails`: what raising the LPO sent. */
  const requestPo = async (by?: Awaited<ReturnType<typeof h.coord>>, o: Record<string, unknown> = {}) => { by ??= await h.coord();
    const rid = await awaiting();
    await mr.approve(await h.test(), rid, (await q.getLines(rid)).map((l) => ({ line_id: l.id, action: "approve" as const })));
    const before = await lastId();
    const r = await mr.createPo(by, { site_id: await h.site("JVC"), supplier_id: await alnoor(), payment_terms: "Cash", vat_rate: 5, ...o },
      [{ request_line_id: (await line(rid, 1)).id, qty: 10, unit_price: 4 }, { request_line_id: (await line(rid, 2)).id, qty: 5, unit_price: 6 }]);
    return { rid, po: r.id!, notice: r.notice!, mails: await since(before) };
  };
  return { ...h, raise, line, alnoor, directPo, checkAll, awaiting, requestPo };
}

test("4. submitted → check-stock email to this site's store keepers and the coordinators, with the MRF PDF; no approval yet", async () => {
  const h = await setup();
  // Store keeper only for Ayla, plus the Accounts user as JVC store keeper.
  await run("UPDATE mr_roles SET site_id=? WHERE role='store_keeper' AND company_id=?", await h.site("AYL"), h.madar);
  assert.deepEqual(await q.usersWithRole(h.madar, "store_keeper", await h.site("JVC")), []);
  await mr.addRole(await h.test(), await h.uid("accounts@demo.local"), "store_keeper", await h.site("JVC"));
  const rid = await h.raise();
  const m = await lastId();
  const r = await mr.submitRequest(await h.eng(), rid);
  const rows = await since(m);
  const ref = `MRF-JVC-${Y}-0001`;
  assert.deepEqual(to(rows), ["accounts@demo.local", "coordinator@demo.local"], "the Ayla-only store keeper and the approver are left out");
  for (const c of rows) {
    assert.equal(c.subject, `New request — check stock: ${ref} (JVC School Project)`);
    assert.match(c.html, /Site Engineer \(demo\) raised a material request\. Please check stock at <b>JVC Store<\/b>/);
    assert.match(c.html, new RegExp(`/requests/${rid}#stock-check`));
    assert.match(c.html, /Binding wire[\s\S]*Nails/);
    assert.doesNotMatch(c.html, /\/email\/request\?t=/, "no approve/reject buttons at the stock check");
    const files = JSON.parse(c.attachments);
    assert.equal(files.length, 1, "the check-stock email carries the MRF PDF");
    assert.equal(files[0].filename, `${ref}.pdf`);
    assert.equal(files[0].landscape, true);
    assert.equal(c.from_name, "Site Engineer (demo) via Procurement");
    assert.equal(c.reply_to, "engineer@demo.local");
  }
  assert.ok((await q.getLines(rid)).every((l) => l.status === "approved_stock_check" && l.approved_qty === l.qty), "every line goes to the stock check");
  assert.deepEqual(await links("request", rid), [], "no approval links yet");
  assert.equal((await q.getRequest(rid, h.madar)).approval_sent_at, null, "the approval clock has not started");
  assert.match(r.notice!, /^Submitted as MRF-JVC-\d{4}-0001\. No check-stock email sent\. Not sent to .*not a real email address/);
  // Amended back to the start: "check stock again".
  const m2 = await lastId();
  await notify.notifyStockCheck(h.madar, rid, true);
  assert.ok((await since(m2)).every((x) => /^Amended — check stock again: /.test(x.subject)));
  assert.match((await since(m2))[0].html, /A line of this request was amended\./);
  // Nobody to check: the notice says so.
  await run("DELETE FROM mr_roles WHERE role IN ('store_keeper','coordinator')");
  assert.match(await notify.notifyStockCheck(h.madar, rid), /No check-stock email sent: no store keeper for this site or coordinator with an email is set\./);
});

test("1. stock check done, not in stock → approval to buy, to the request approver only, with one-click buttons and the MRF PDF", async () => {
  const h = await setup();
  const rid = await h.raise();
  await mr.submitRequest(await h.eng(), rid);
  const m = await lastId();
  const r = await h.checkAll(rid);
  const rows = await since(m);
  const ref = `MRF-JVC-${Y}-0001`;
  assert.deepEqual(to(rows), [h.TEST], "the engineer who raised it is never emailed for approval");
  const a = rows[0];
  assert.equal(a.subject, `Low stock — approval to buy needed: ${ref} (JVC School Project)`);
  assert.match(a.html, /Dear Test,/);
  assert.match(a.html, /The store checked stock at JVC Store\. The items below are <b>not \(enough\) in stock<\/b>\./);
  assert.match(a.html, /this is the only approval for these items/);
  assert.match(a.html, /http:\/\/localhost:3999\/email\/request\?t=[A-Za-z0-9_-]+&amp;a=approve/);
  assert.match(a.html, /Approve all to buy/);
  assert.match(a.html, /\/email\/request\?t=[A-Za-z0-9_-]+&amp;a=reject/);
  assert.match(a.html, new RegExp(`http://localhost:3999/requests/${rid}"`));
  assert.doesNotMatch(a.html, /You raised this request yourself/);
  assert.equal(a.from_name, "Store Keeper (demo) via Procurement", "sent by whoever finished the stock check");
  assert.equal(a.reply_to, "store@demo.local");
  const files = JSON.parse(a.attachments);
  assert.equal(files.length, 1);
  assert.equal(files[0].filename, `${ref}.pdf`);
  assert.equal(files[0].landscape, true);
  // one personal link per approver
  const l = await links("request", rid);
  assert.equal(l.length, 1);
  assert.equal(l[0].user_id, await h.uid(h.TEST));
  assert.ok((await q.getRequest(rid, h.madar)).approval_sent_at, "approval clock started");
  assert.ok((await q.getLines(rid)).every((x) => x.status === "pending_approval"));
  assert.match(r.notice!, /Stock check done: the items not in stock went to the approver\. Email is off \(no mail server is set up in \.env\.local\): approval email to Test was not sent/);
});

test("1. the approval email goes once, after the last line is checked; none while lines still wait; only the lines to buy are in it", async () => {
  const h = await setup();
  const rid = await h.raise(await h.eng(), {}, [{ description: "Binding wire", unit: "kg", qty: 10, est_price: 4 }, { description: "Cement OPC 50kg", unit: "bag", qty: 2, est_price: 18 }]);
  await mr.submitRequest(await h.eng(), rid);
  const m = await lastId();
  const r1 = await mr.stockCheck(await h.store(), (await h.line(rid, 1)).id, { result: "buy" });
  assert.deepEqual(await since(m), [], "line 2 still waits for its stock check: no approval email yet");
  assert.equal((await q.getRequest(rid, h.madar)).approval_sent_at, null);
  assert.doesNotMatch(r1.notice!, /Stock check done/);
  const r2 = await mr.stockCheck(await h.store(), (await h.line(rid, 2)).id, { result: "auto" });
  assert.equal((await h.line(rid, 2)).status, "in_stock");
  const rows = await since(m);
  assert.equal(rows.length, 1, "one approval email for the whole request");
  assert.match(rows[0].subject, /^Low stock — approval to buy needed: /);
  assert.match(rows[0].html, /Binding wire/);
  assert.doesNotMatch(rows[0].html, /Cement OPC 50kg/, "what is in stock needs no approval and is not in the email");
  assert.ok((await q.getRequest(rid, h.madar)).approval_sent_at);
  assert.match(r2.notice!, /Stock check done: the items not in stock went to the approver\./);
  assert.deepEqual(rows.filter((x) => /for information/.test(x.subject)), [], "the approval email sends no information copy");
});

test("2. 'New requests also go to' copy goes with the check-stock email: no buttons, no links, information subject; empty box sends nothing extra", async () => {
  const h = await setup();
  await mr.saveSettings(await h.test(), { new_request_cc: "site.office@ainalreempro.com, pm@ainalreempro.com" });
  const rid = await h.raise();
  const m = await lastId();
  const r = await mr.submitRequest(await h.eng(), rid);
  const rows = await since(m);
  const copies = rows.filter((x) => /for information/.test(x.subject));
  assert.deepEqual(to(copies), ["pm@ainalreempro.com", "site.office@ainalreempro.com"]);
  for (const c of copies) {
    assert.match(c.subject, /^New request \(for information\): MRF-JVC-\d{4}-\d{4} \(JVC School Project\)$/);
    assert.doesNotMatch(c.html, /\/email\/request\?t=/, "no approve/reject buttons");
    assert.doesNotMatch(c.html, /class="mr-btn"/, "no buttons at all");
    assert.match(c.html, /For your information: Site Engineer \(demo\) raised this material request\. The store is checking stock\./);
    assert.equal(JSON.parse(c.attachments)[0].filename.endsWith(".pdf"), true);
  }
  assert.deepEqual(to(rows.filter((x) => !/for information/.test(x.subject))), ["coordinator@demo.local", "store@demo.local"], "the rest is the check-stock email");
  assert.equal((await links("request", rid)).length, 0, "no links at all before the approval");
  assert.match(r.notice!, /information copy email to site\.office@ainalreempro\.com, pm@ainalreempro\.com/);
  // The approval email after the stock check sends no copy.
  const m1 = await lastId();
  await h.checkAll(rid);
  assert.deepEqual(to(await since(m1)), [h.TEST]);
  // Amended → "Amended request" copy with the "check stock again" email.
  const m2 = await lastId();
  await notify.notifyStockCheck(h.madar, rid, true);
  const rows2 = await since(m2);
  assert.ok(rows2.some((x) => /^Amended — check stock again: /.test(x.subject) && x.intended_to === "store@demo.local"));
  assert.ok(rows2.some((x) => /^Amended request \(for information\): /.test(x.subject)));
  assert.ok(rows2.filter((x) => /for information/.test(x.subject)).every((x) => /amended this material request/.test(x.html)));
  // Amended approval email: its own subject, still no copy.
  const m3 = await lastId();
  await notify.notifyRequestForApproval(h.madar, rid, true);
  assert.deepEqual((await since(m3)).map((x) => [x.intended_to, x.subject.replace(/:.*/, "")]), [[h.TEST, "Amended — approval to buy needed"]]);
  // Empty box: nothing extra.
  await mr.saveSettings(await h.test(), { new_request_cc: "" });
  const rid2 = await h.raise();
  const m4 = await lastId();
  await mr.submitRequest(await h.eng(), rid2);
  assert.deepEqual((await since(m4)).filter((x) => /for information/.test(x.subject)), []);
});

test("the raiser is never sent the approval buttons; the page says why when nobody else can approve", async () => {
  const h = await setup();
  const own = await h.raise(await h.test());
  await mr.submitRequest(await h.test(), own);
  const m = await lastId();
  const r = await h.checkAll(own);
  assert.deepEqual(await since(m), [], "no approval email at all");
  assert.match(r.notice!, /No approval email sent: the only request approver is the person who raised it/);
  // With a second approver, only that one is emailed.
  await mr.addRole(await h.test(), await h.uid("coordinator@demo.local"), "request_approver");
  const m2 = await lastId();
  await notify.notifyRequestForApproval(h.madar, own);
  assert.deepEqual(to(await since(m2)), ["coordinator@demo.local"]);
  assert.deepEqual((await links("request", own)).map((l) => l.user_id), [await h.uid("coordinator@demo.local")], "no link made for the raiser");
});

test("allow approving your own requests: the raiser gets the buttons with a note", async () => {
  const h = await setup();
  await mr.saveSettings(await h.test(), { allow_self_approve: "1" });
  const own = await h.raise(await h.test());
  await mr.submitRequest(await h.test(), own);
  const m = await lastId();
  await h.checkAll(own);
  const rows = await since(m);
  assert.deepEqual(to(rows), [h.TEST]);
  assert.match(rows[0].html, /You raised this request yourself; Settings allows you to approve it\./);
});

test("no request approver with an email: the page says so", async () => {
  const h = await setup();
  await run("DELETE FROM mr_roles WHERE role='request_approver'");
  const rid = await h.raise();
  await mr.submitRequest(await h.eng(), rid);
  const r = await h.checkAll(rid);
  assert.match(r.notice!, /No approval email sent: no request approver with an email is set in Settings\./);
});

test("reminder: new links replace the old ones, no information copy, the approval clock is not restarted", async () => {
  const h = await setup();
  await mr.saveSettings(await h.test(), { new_request_cc: "site.office@ainalreempro.com" });
  const rid = await h.awaiting();
  await run("UPDATE mr_requests SET approval_sent_at='2026-01-02 08:30:00', approval_reminded_at='2026-01-03 08:30:00' WHERE id=?", rid);
  const [first] = await links("request", rid);
  const m = await lastId();
  await notify.notifyRequestForApproval(h.madar, rid, false, null, true);
  const rows = await since(m);
  assert.deepEqual(rows.map((x) => x.intended_to), [h.TEST], "no copy to the information box");
  assert.match(rows[0].subject, /^Reminder — approval to buy still needed: MRF-JVC-\d{4}-\d{4} \(JVC School Project\)$/);
  assert.match(rows[0].html, /waiting for your approval to buy since <b>2 Jan 2026 08:30<\/b>/);
  assert.match(rows[0].html, /Your earlier buttons no longer work/);
  const req = await q.getRequest(rid, h.madar);
  assert.equal(req.approval_sent_at, "2026-01-02 08:30:00");
  assert.equal(req.approval_reminded_at, "2026-01-03 08:30:00", "a reminder does not clear the reminder flag");
  const all2 = await links("request", rid);
  assert.equal(all2.length, 2);
  assert.ok((await one<any>("SELECT replaced_at FROM mr_email_actions WHERE id=?", first.id))!.replaced_at, "older link replaced");
  assert.equal(all2[1].replaced_at, null);
  // A fresh (non-reminder) approval email restarts the clock and clears the reminder/escalation flags.
  await run("UPDATE mr_requests SET approval_escalated_at='2026-01-04 08:30:00' WHERE id=?", rid);
  await notify.notifyRequestForApproval(h.madar, rid, true);
  const r2 = await q.getRequest(rid, h.madar);
  assert.notEqual(r2.approval_sent_at, "2026-01-02 08:30:00");
  assert.equal(r2.approval_reminded_at, null);
  assert.equal(r2.approval_escalated_at, null);
});

test("tool/equipment over the AED limit goes to the purchase approver; to the request approvers if the company has none", async () => {
  const h = await setup();
  await mr.saveSettings(await h.test(), { tool_approval_threshold: "1000" });
  const approval = async (rid: number) => { const m = await lastId(); await h.checkAll(rid); return to(subj(await since(m), /approval to buy needed/)); };
  const big = await h.raise(await h.eng(), { type: "tool" }, [{ description: "Generator 10kVA", unit: "pcs", qty: 1, est_price: 1000 }]);
  await mr.submitRequest(await h.eng(), big);
  assert.deepEqual(await approval(big), ["purchase@demo.local"], "at the limit counts as over");
  const small = await h.raise(await h.eng(), { type: "tool" }, [{ description: "Angle grinder", unit: "pcs", qty: 1, est_price: 999 }]);
  await mr.submitRequest(await h.eng(), small);
  assert.deepEqual(await approval(small), [h.TEST]);
  const mat = await h.raise(await h.eng(), {}, [{ description: "Membrane", unit: "roll", qty: 1, est_price: 5000 }]);
  await mr.submitRequest(await h.eng(), mat);
  assert.deepEqual(await approval(mat), [h.TEST], "materials ignore the tool limit");
  await run("DELETE FROM mr_roles WHERE role='purchase_approver'");
  const m = await lastId();
  await notify.notifyRequestForApproval(h.madar, big);
  assert.deepEqual(to(await since(m)), [h.TEST], "no purchase approver: the request approvers decide");
});

test("3. decided: Approved / Partly approved / Rejected to the raiser, with each line's decision and the MRF PDF", async () => {
  const h = await setup();
  const full = await h.awaiting();
  let m = await lastId();
  await mr.approve(await h.test(), full, (await q.getLines(full)).map((l) => ({ line_id: l.id, action: "approve" as const })));
  let rows = await since(m);
  const dec = rows.filter((x) => x.intended_to === "engineer@demo.local");
  assert.equal(dec.length, 1);
  assert.match(dec[0].subject, /^Approved: MRF-JVC-\d{4}-\d{4} \(JVC School Project\)$/);
  assert.match(dec[0].html, /The approver decided on the items that were not in stock/);
  assert.match(dec[0].html, /Line 1 \(Binding wire\): Approved to buy 10 kg/);
  assert.equal(JSON.parse(dec[0].attachments).length, 1, "the decision carries the MRF PDF");
  assert.equal(dec[0].from_name, "Test via Procurement");
  assert.ok((await q.getLines(full)).every((l) => l.status === "to_buy" && l.to_buy_at && l.approved_at), "approved → to buy, the to-buy clock starts");
  assert.equal(subj(rows, /^Approved — check stock: /).length, 0, "no check-stock email after the approval any more");

  const part = await h.awaiting();
  m = await lastId();
  await mr.approve(await h.test(), part, [{ line_id: (await h.line(part, 1)).id, action: "approve", qty: 4 }, { line_id: (await h.line(part, 2)).id, action: "approve" }]);
  rows = await since(m);
  assert.match(rows.find((x) => x.intended_to === "engineer@demo.local")!.subject, /^Partly approved: /, "less than asked = partly");

  const mix = await h.awaiting();
  m = await lastId();
  await mr.approve(await h.test(), mix, [{ line_id: (await h.line(mix, 1)).id, action: "approve" }, { line_id: (await h.line(mix, 2)).id, action: "reject", reason: "Use stock nails" }]);
  rows = await since(m);
  const e = rows.find((x) => x.intended_to === "engineer@demo.local")!;
  assert.match(e.subject, /^Partly approved: /);
  assert.match(e.html, /Rejected — Use stock nails/);

  const rej = await h.awaiting();
  m = await lastId();
  await mr.approve(await h.test(), rej, (await q.getLines(rej)).map((l) => ({ line_id: l.id, action: "reject" as const, reason: "No" })));
  rows = await since(m);
  assert.deepEqual(to(rows), ["engineer@demo.local"], "nothing to buy, so only the raiser");
  assert.match(rows[0].subject, /^Rejected: /);
});

test("a line still at the stock check cannot be approved: the approval comes after the stock check", async () => {
  const h = await setup();
  const rid = await h.raise();
  await mr.submitRequest(await h.eng(), rid);
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await h.line(rid, 1)).id, action: "approve" }]), /Line 1 is not pending approval/);
});

test("decision while lines still wait: only lines approved so far are counted; no raise-LPO email when none approved", async () => {
  const h = await setup();
  const rid = await h.awaiting();
  const m = await lastId();
  await mr.approve(await h.test(), rid, [{ line_id: (await h.line(rid, 1)).id, action: "reject", reason: "x" }, { line_id: (await h.line(rid, 2)).id, action: "skip" }]);
  const rows = await since(m);
  assert.deepEqual(to(rows), ["engineer@demo.local"]);
  assert.match(rows[0].subject, /^Rejected: /, "no line approved yet, so the email says Rejected");
});

test("5. approved to buy: coordinators get 'raise LPO' with a Raise LPO button; approvers when there is no coordinator", async () => {
  const h = await setup();
  const rid = await h.awaiting();
  let m = await lastId();
  const r = await mr.approve(await h.test(), rid, [{ line_id: (await h.line(rid, 1)).id, action: "approve" }, { line_id: (await h.line(rid, 2)).id, action: "skip" }]);
  let rows = subj(await since(m), /^Approved to buy — raise LPO: /);
  assert.deepEqual(to(rows), ["coordinator@demo.local"]);
  assert.match(rows[0].subject, /^Approved to buy — raise LPO: MRF-JVC-\d{4}-\d{4} \(JVC School Project\)$/);
  assert.match(rows[0].html, new RegExp(`/pos/new\\?site=${await h.site("JVC")}`));
  assert.match(rows[0].html, /Raise LPO/);
  assert.match(rows[0].html, /No further approval is needed/);
  assert.match(rows[0].html, /Binding wire/);
  assert.doesNotMatch(rows[0].html, /Nails/, "only the to-buy lines are listed (Nails still waits for a decision)");
  assert.equal(rows[0].from_name, "Test via Procurement");
  assert.equal(rows[0].attachments, null);
  assert.match(r.notice!, /Next: raise the LPO\./);
  assert.equal(r.next, `po:${await h.site("JVC")}`, "the approver can raise POs, so the app goes straight to it");
  await run("DELETE FROM mr_roles WHERE role='coordinator'");
  m = await lastId();
  await notify.notifyRequestDecided(h.madar, rid, ["x"]);
  assert.deepEqual(to(subj(await since(m), /^Approved to buy — raise LPO: /)), [h.TEST]);
  await run("DELETE FROM mr_roles WHERE role='request_approver'");
  assert.match(await notify.notifyRequestDecided(h.madar, rid, ["x"]), /No raise-LPO email sent: no coordinator or approver with an email is set\./);
});

test("in stock: no approval, no approval email and no raise-LPO email; ready to issue", async () => {
  const h = await setup();
  const rid = await h.raise(await h.eng(), {}, [{ description: "Cement OPC 50kg", unit: "bag", qty: 2, est_price: 18 }]);
  await mr.submitRequest(await h.eng(), rid);
  const m = await lastId();
  const r = await mr.stockCheck(await h.store(), (await h.line(rid, 1)).id, { result: "auto" });
  assert.equal((await h.line(rid, 1)).status, "in_stock");
  assert.deepEqual(await since(m), []);
  assert.equal((await q.getRequest(rid, h.madar)).approval_sent_at, null);
  assert.match(r.notice!, /Stock check done: everything is in stock and ready to issue \(no approval needed\)\./);
});

test("6. PO for approval: subjects per kind, personal links that replace older ones, LPO PDF; request approvers when no purchase approver", async () => {
  const h = await setup();
  let m = await lastId();
  const po = await h.directPo();
  const p = await q.getPo(po, h.madar);
  let rows = await since(m);
  assert.deepEqual(to(rows), ["purchase@demo.local"]);
  assert.equal(rows[0].subject, `Purchase approval needed: ${p.number} · Al Noor Building Materials LLC`);
  assert.match(rows[0].html, /\/email\/po\?t=[A-Za-z0-9_-]+&amp;a=approve/);
  assert.match(rows[0].html, new RegExp(`/pos/${po}/edit`));
  assert.match(rows[0].html, /Coordinator \(demo\) raised a purchase order for JVC School Project/);
  assert.equal(JSON.parse(rows[0].attachments)[0].filename, `${p.number}.pdf`);
  assert.equal(rows[0].from_name, "Coordinator (demo) via Procurement");
  const first = await links("po", po);
  assert.equal(first.length, 1);
  assert.equal(first[0].user_id, await h.uid("purchase@demo.local"));

  m = await lastId();
  await notify.notifyPoForApproval(h.madar, po, "edited");
  assert.match((await since(m))[0].subject, /^PO edited — Purchase approval needed: /);
  assert.match((await since(m))[0].html, /Coordinator \(demo\) edited a purchase order/);
  m = await lastId();
  await notify.notifyPoForApproval(h.madar, po, "again");
  assert.match((await since(m))[0].subject, /^Reminder — Purchase approval needed: /);
  const l = await links("po", po);
  assert.equal(l.length, 3);
  assert.deepEqual(l.map((x) => !!x.replaced_at), [true, true, false], "only the newest link works");

  await run("DELETE FROM mr_roles WHERE role='purchase_approver'");
  m = await lastId();
  await notify.notifyPoForApproval(h.madar, po, "again");
  assert.deepEqual(to(await since(m)), [h.TEST]);
  await run("DELETE FROM mr_roles WHERE role='request_approver'");
  assert.match(await notify.notifyPoForApproval(h.madar, po), /no purchase approver is set, and no request approver has an email/);
});

test("7. PO decided: the raiser of the PO and the coordinators; approved carries the signed LPO and goes to the supplier, rejected the reason", async () => {
  const h = await setup();
  const po = await h.directPo();
  let m = await lastId();
  const r = await mr.decidePo(await h.buyer(), po, true, "");
  let rows = await since(m);
  const num = (await q.getPo(po, h.madar)).number;
  const decided = subj(rows, /^Purchase approved/);
  assert.deepEqual(to(decided), ["coordinator@demo.local"], "the coordinator raised it, so one email (deduplicated)");
  assert.equal(decided[0].subject, `Purchase approved — LPO goes to the supplier: ${num}`);
  assert.match(decided[0].html, /Purchase Approver \(demo\) approved/);
  assert.match(decided[0].html, /signed and stamped/);
  assert.equal(JSON.parse(decided[0].attachments)[0].filename, `${num}.pdf`);
  assert.equal(decided[0].from_name, "Purchase Approver (demo) via Procurement");
  // Approved: the LPO goes to the supplier straight away (here a fake address, so it is not delivered and stays "approved").
  assert.deepEqual(to(subj(rows, /^Local Purchase Order /)), ["sales@alnoor.example"]);
  assert.equal((await q.getPo(po, h.madar)).status, "approved", "not really delivered → not marked Sent");
  assert.deepEqual(subj(rows, /for Accounts/), [], "Accounts get their copy only once it really went to the supplier");
  assert.match(r.notice!, /The LPO is ready to send: press “Mark sent to supplier” once it has gone\./);

  // Raised by Test (an approver, not a coordinator), rejected with a reason.
  const po2 = (await mr.createPo(await h.test(), { site_id: await h.site("JVC"), supplier_id: await h.alnoor(), payment_terms: "Cash", vat_rate: 5 }, [{ description: "Sand", unit: "bag", qty: 3, unit_price: 9 }])).id!;
  m = await lastId();
  await mr.decidePo(await h.buyer(), po2, false, "Too <expensive>");
  rows = await since(m);
  assert.deepEqual(to(rows), ["coordinator@demo.local", h.TEST], "rejected: nothing to the supplier");
  assert.match(rows[0].subject, /^Purchase rejected: LPO-/);
  assert.match(rows[0].html, /Reason: Too &lt;expensive&gt;/);
  assert.doesNotMatch(rows[0].html, /signed and stamped/);
  assert.equal(rows[0].attachments, null);
});

test("13. request-only LPO: no second approval; emailed to the supplier with the LPO PDF; delivered=false with email off or a fake address", async () => {
  const h = await setup();
  const { po, notice, mails: rows } = await h.requestPo(await h.coord(), { delivery_date: daysFromToday(5) });
  const p = await q.getPo(po, h.madar);
  assert.equal(p.status, "approved", "lines already approved to buy: no purchase approval");
  assert.deepEqual(await links("po", po), [], "no purchase approval links");
  assert.deepEqual(rows.map((x) => [x.intended_to, x.status]), [["sales@alnoor.example", "skipped"]], "only the supplier is emailed; fake address → skipped");
  assert.equal(rows[0].subject, `Local Purchase Order ${p.number} (deliver by ${daysFromToday(5)})`);
  assert.equal(JSON.parse(rows[0].attachments)[0].filename, `${p.number}.pdf`);
  assert.match(rows[0].html, /Please send your proforma invoice against this LPO by replying to this email\./);
  assert.equal(rows[0].reply_to, "coordinator@demo.local", "the proforma invoice comes back to whoever raised it");
  assert.match(notice, /not a real email address[\s\S]*The LPO is ready to send/);
  // Direct call: fake address → not delivered, one row to the supplier.
  let m2 = await lastId();
  let r = await notify.notifyPoToSupplier(h.madar, po);
  assert.equal(r.delivered, false);
  assert.deepEqual((await since(m2)).map((x) => [x.intended_to, x.to_addr, x.status]), [["sales@alnoor.example", "sales@alnoor.example", "skipped"]]);
  // A real-looking address, but email is off: logged as "off", still not delivered.
  await run("UPDATE co_suppliers SET email='orders@alnoor-trading.ae' WHERE id=?", await h.alnoor());
  m2 = await lastId();
  r = await notify.notifyPoToSupplier(h.madar, po, null, true);
  assert.equal(r.delivered, false, "email is off: the PO must not be marked Sent");
  assert.deepEqual((await since(m2)).map((x) => [x.intended_to, x.status]), [["orders@alnoor-trading.ae", "off"]]);
  assert.match((await since(m2))[0].subject, /^Copy — Local Purchase Order /);
  assert.match(r.notice, /^Email is off \(no mail server is set up in \.env\.local\): LPO email to /);
  // No address at all: nothing logged, the notice says so.
  await run("UPDATE co_suppliers SET email='' WHERE id=?", await h.alnoor());
  m2 = await lastId();
  r = await notify.notifyPoToSupplier(h.madar, po);
  assert.equal(r.delivered, false);
  assert.deepEqual(await since(m2), []);
  assert.match(r.notice, /No LPO email sent: the supplier has no email address\./);
  assert.equal((await q.getPo(po, h.madar)).status, "approved");
});

test("14. LPO copy to Accounts: users with the Accounts role and the Settings 'Accounts team emails'; sent when the LPO is marked sent", async () => {
  const h = await setup();
  await mr.saveSettings(await h.test(), { accounts_emails: "ap@ainalreempro.com, finance@ainalreempro.com" });
  assert.deepEqual((await notify.accountsTeam(h.madar)).map((p) => p.email).sort(), ["accounts@demo.local", "ap@ainalreempro.com", "finance@ainalreempro.com"]);
  const { po } = await h.requestPo();
  const num = (await q.getPo(po, h.madar)).number;
  const m = await lastId();
  const r = await mr.poTransition(await h.coord(), po, "sent");
  assert.equal((await q.getPo(po, h.madar)).status, "sent");
  const rows = await since(m);
  assert.deepEqual(to(rows), ["accounts@demo.local", "ap@ainalreempro.com", "finance@ainalreempro.com"]);
  for (const x of rows) {
    assert.equal(x.subject, `LPO sent to supplier (for Accounts): ${num} · Al Noor Building Materials LLC`);
    assert.match(x.html, /AED 73\.50/);
    assert.match(x.html, /http:\/\/localhost:3999\/accounts"/);
    assert.equal(JSON.parse(x.attachments)[0].filename, `${num}.pdf`);
  }
  assert.match(r.notice!, /Accounts copy email to ap@ainalreempro\.com, finance@ainalreempro\.com was not sent/);
  // Nobody in the Accounts team: the notice says so.
  await run("DELETE FROM mr_roles WHERE role='accounts'");
  await mr.saveSettings(await h.test(), { accounts_emails: "" });
  assert.deepEqual(await notify.accountsTeam(h.madar), []);
  assert.match(await notify.notifyPoToAccounts(h.madar, po), /No Accounts copy email sent: no Accounts user or Accounts team email is set \(Settings\)\./);
});

test("15. proforma invoice: to the Accounts team with the uploaded file attached; the amount in the subject; a mismatch is flagged", async () => {
  const h = await setup();
  await mr.saveSettings(await h.test(), { accounts_emails: "ap@ainalreempro.com" });
  const { po } = await h.requestPo();
  const num = (await q.getPo(po, h.madar)).number;
  await refuses(async () => await mr.uploadProforma(await h.coord(), po, { file: "pi-1.pdf" }), /once the LPO has been sent to the supplier/);
  await mr.poTransition(await h.coord(), po, "sent");
  let m = await lastId();
  const r = await mr.uploadProforma(await h.coord(), po, { file: "pi-abc123.pdf", original_name: "Proforma 778.pdf", doc_ref: "PI-778", amount: "80" });
  let rows = await since(m);
  assert.deepEqual(to(rows), ["accounts@demo.local", "ap@ainalreempro.com"]);
  assert.equal(rows[0].subject, `Proforma invoice to pay: ${num} · Al Noor Building Materials LLC · AED 80.00`);
  assert.deepEqual(JSON.parse(rows[0].attachments), [{ filename: "Proforma 778.pdf", html: "", upload: "pi-abc123.pdf" }], "the uploaded file is sent as it is");
  assert.match(rows[0].html, /PI-778/);
  assert.match(rows[0].html, /the proforma amount \(AED 80\.00\) is not the LPO total \(AED 73\.50\)/);
  assert.match(r.notice!, /^Proforma invoice saved on LPO-/);
  assert.match(r.notice!, /proforma invoice email to ap@ainalreempro\.com was not sent/);
  // No amount, no original name: no amount in the subject, a file name made from the LPO number, no mismatch warning.
  m = await lastId();
  await mr.uploadProforma(await h.acc(), po, { file: "pi-def456.jpg" });
  rows = await since(m);
  assert.equal(rows[0].subject, `Proforma invoice to pay: ${num} · Al Noor Building Materials LLC`);
  assert.deepEqual(JSON.parse(rows[0].attachments), [{ filename: `${num}-proforma.jpg`, html: "", upload: "pi-def456.jpg" }]);
  assert.doesNotMatch(rows[0].html, /is not the LPO total/);
  // Matching amount: no warning.
  m = await lastId();
  await mr.uploadProforma(await h.coord(), po, { file: "pi-ghi.pdf", amount: "73.50" });
  assert.doesNotMatch((await since(m))[0].html, /is not the LPO total/);
});

test("16. paid: whoever raised the LPO, the coordinators and this site's store keepers; once, not again when the payment is edited", async () => {
  const h = await setup();
  await mr.addRole(await h.test(), await h.uid("engineer@demo.local"), "store_keeper", await h.site("AYL"));
  const { po } = await h.requestPo(await h.test());
  const num = (await q.getPo(po, h.madar)).number;
  await mr.poTransition(await h.test(), po, "sent");
  await refuses(async () => await mr.logPayment(await h.coord(), po, "TT-1"), /Only Accounts/);
  let m = await lastId();
  const r = await mr.logPayment(await h.acc(), po, "TT-5521");
  const rows = await since(m);
  assert.deepEqual(to(rows), ["coordinator@demo.local", h.TEST, "store@demo.local"], "the Ayla-only store keeper is left out");
  assert.equal(rows[0].subject, `Paid — supplier can deliver: ${num} · Al Noor Building Materials LLC`);
  assert.match(rows[0].html, /Accounts paid <b>LPO-[^<]+<\/b> \(reference TT-5521\)/);
  assert.equal(rows[0].from_name, "Accounts (demo) via Procurement");
  assert.match(r.notice!, /^Payment logged\. /);
  m = await lastId();
  await mr.logPayment(await h.acc(), po, "TT-5522");
  assert.deepEqual(await since(m), [], "a corrected reference is not a new payment");
});

test("11. stock running low: request approvers, total over the stores in the subject", async () => {
  const h = await setup();
  const m = await lastId();
  const msg = await notify.notifyLowStock(h.madar, { id: 1, name: "Cement <OPC>", unit: "bag", reorder_level: 20 },
    [{ store_name: "JVC Store", qty: 12.5 }, { store_name: "Ayla Store", qty: 3 }], "Issued on MRF-1");
  const rows = await since(m);
  assert.deepEqual(to(rows), [h.TEST]);
  assert.equal(rows[0].subject, "Stock running low: Cement <OPC> (15.5 bag left)");
  assert.match(rows[0].html, /<b>Cement &lt;OPC&gt;<\/b> is at or below its reorder level: <b>15\.5 bag<\/b>/);
  assert.match(rows[0].html, /What changed it: Issued on MRF-1/);
  assert.match(rows[0].html, /\/stock"/);
  assert.match(msg, /low-stock email to Test/);
  const m2 = await lastId();
  await notify.notifyLowStock(h.madar, { id: 1, name: "Drill", unit: "pcs", reorder_level: 1, is_tool: 1 }, [], "x");
  assert.match((await since(m2))[0].html, /\/stock\?tab=tools/);
  assert.match((await since(m2))[0].subject, /\(0 pcs left\)/);
});

test("stock running low fires through a stock move that takes an item to its reorder level", async () => {
  const h = await setup();
  const m = await lastId();
  await mr.stockMove(await h.store(), { item_id: await h.item("Cement OPC 50kg"), site_id: await h.site("JVC"), kind: "adjust", qty: -100, reason: "Count" });
  const rows = (await since(m)).filter((x) => /^Stock running low: Cement OPC 50kg/.test(x.subject));
  assert.deepEqual(to(rows), [h.TEST]);
  assert.match(rows[0].subject, /\(20 bag left\)/);
});

test("9. tool overdue: coordinators, request approvers and purchase approvers, once each", async () => {
  const h = await setup();
  await mr.addRole(await h.test(), await h.uid(h.TEST), "purchase_approver");
  await mr.addRole(await h.test(), await h.uid("coordinator@demo.local"), "request_approver");
  const m = await lastId();
  await notify.notifyToolOverdue(h.madar, { description: "Core drill", req_number: "MRF-JVC-2026-0009", expected_return: daysFromToday(-2), issued_qty: 1, site_name: "JVC School Project", requester_name: "Eng", issue_location: "Roof", request_id: 9 });
  const rows = await since(m);
  assert.deepEqual(to(rows), ["coordinator@demo.local", "purchase@demo.local", h.TEST]);
  assert.equal(rows[0].subject, "Tool overdue: Core drill (MRF-JVC-2026-0009)");
  assert.match(rows[0].html, /\/requests\/9"/);
});

test("every notify email has the shared layout and a plain-text twin is possible", async () => {
  const h = await setup();
  const rid = await h.raise();
  await mr.submitRequest(await h.eng(), rid);
  for (const r of await all<any>("SELECT html FROM mr_mail_log")) {
    assert.match(r.html, /^<!doctype html>/);
    assert.match(r.html, /this email is an alert only; the record is already saved in the app/);
  }
});

test("over-limit tool request raised by the only purchase approver: nobody gets the buttons (the raiser is skipped)", async () => {
  const h = await setup();
  await mr.saveSettings(await h.test(), { tool_approval_threshold: "1000" });
  const big = await h.raise(await h.buyer(), { type: "tool" }, [{ description: "Generator", unit: "pcs", qty: 1, est_price: 2500 }]);
  await mr.submitRequest(await h.buyer(), big);
  const m = await lastId();
  const r = await h.checkAll(big);
  assert.deepEqual(await since(m), []);
  assert.deepEqual(await links("request", big), []);
  // Actual wording (it says "request approver" although the decider here is the purchase approver).
  assert.match(r.notice!, /No approval email sent: the only request approver is the person who raised it/);
});

test("LPO emails always carry the LPO PDF, with or without Chrome on the server", async () => {
  const h = await setup();
  const { po } = await h.requestPo(await h.coord(), { cc_emails: "pm@ainalreempro.com" });
  const keep = process.env.MR_CHROME_PATH;
  const fake = path.join(TEST_DIR, "chrome.exe");
  fs.writeFileSync(fake, "");
  const send = async (chrome: string) => {
    process.env.MR_CHROME_PATH = chrome;
    const m = await lastId();
    await notify.notifyPoToSupplier(h.madar, po);
    await notify.notifyPoToAccounts(h.madar, po);
    await notify.notifyPoCc(h.madar, po);
    const [supplier, accounts, cc] = await since(m);
    return { supplier, accounts, cc };
  };
  try {
    const w = await send(fake);
    assert.match(w.supplier.html, /our Local Purchase Order <b>[^<]+<\/b> attached/);
    assert.match(w.supplier.html, /LOCAL PURCHASE ORDER/);
    assert.match(w.cc.html, /The LPO is attached\./);
    for (const x of [w.accounts, w.cc]) assert.doesNotMatch(x.html, /LOCAL PURCHASE ORDER|is below/);
    const n = await send("off");
    assert.match(n.supplier.html, /LOCAL PURCHASE ORDER[\s\S]*Binding wire/);
    for (const x of Object.values(n)) {
      assert.match(x.html, /attached/);
      assert.doesNotMatch(x.html, / below[.,<]/);
      const [file] = JSON.parse((await one<any>("SELECT attachments FROM mr_mail_log WHERE id=?", x.id)).attachments);
      assert.match(file.filename, /^LPO-.*\.pdf$/);
      const pdf = await filePdf(file);
      assert.equal(pdf!.subarray(0, 5).toString(), "%PDF-");
    }
    // Only the supplier's email is tied to the LPO (its failure is written there).
    assert.deepEqual([n.supplier.po_id, n.accounts.po_id, n.cc.po_id], [po, null, null]);
  } finally {
    if (keep === undefined) delete process.env.MR_CHROME_PATH; else process.env.MR_CHROME_PATH = keep;
  }
});

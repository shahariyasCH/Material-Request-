// Automatic reminders. runAutomation() is called every 15 minutes by the built-in scheduler
// (instrumentation.ts) and by `npm run cron:auto`. Each reminder is sent once per step and remembered
// in the database, so running it more often never sends duplicates.
//
//  a. Approval waiting      → reminder to the approvers after N hours, then escalation to purchase approvers and admins.
//  b. "To buy" with no PO   → coordinators (or approvers) after N days.
//  c. "Ready to close"      → store keepers of the site and coordinators after N hours.
//  d. Batches expiring      → store keepers and coordinators, N days before the expiry date on the GRN.
//  e. Tools not returned    → whoever has it on the due date, then the coordinator, then the admins.
//  f. Weekly report         → Fridays from 08:00.
//  g. Deliveries to come    → every morning, store keepers and coordinators: LPOs partly delivered, overdue, due today or tomorrow.
//  h. Proforma unpaid       → Accounts, once, N days after the proforma invoice came (the Accounts agent).
//  i. LPOs not sent yet     → every day, whoever raised it and the coordinators: drafts and ready LPOs left for N hours.
//  The Closing agent (lib/agents.ts) closes finished requests in c., before anyone is reminded.
import { all, one, run, val } from "./db";
import { expiringBatches } from "./expiry";
import { APP_URL, button, esc, layout, sendToMany, table } from "./mail";
import { notifyRequestForApproval } from "./notify";
import { companies, getLines, getRequest, requestRef, requestStatus, setting, userById, unsentPos, unsentText, usersWithRole } from "./queries";
import { emailReport } from "./report";
import { waitingPos } from "./receiving";
import { AGENT_NAME, LINE_STATUS, agentAs, money, qtyFmt } from "./shared";
import { accountsTeam } from "./notify";
import { PO_OUT, getPo, getPoLines, poTotals } from "./queries";
import { fmtDate, fmtDateTime, now, today } from "./time";

/** Thresholds, changeable in Settings → Automatic reminders. 0 switches that reminder off. */
export const AUTO_SETTINGS = [
  { key: "auto_approval_remind_hours", label: "Remind the approver after (hours waiting)", def: 24 },
  { key: "auto_approval_escalate_hours", label: "Escalate to purchase approver and admin after (hours)", def: 48 },
  { key: "auto_to_buy_days", label: "Remind about “to buy” lines with no PO after (days)", def: 2 },
  { key: "auto_ready_close_hours", label: "Remind to close “Ready to close” requests after (hours)", def: 24 },
  { key: "auto_expiry_days", label: "Warn about batches expiring within (days)", def: 30 },
  { key: "auto_tool_supervisor_days", label: "Overdue tool: tell the coordinator after (days past due)", def: 3 },
  { key: "auto_tool_admin_days", label: "Overdue tool: tell the admins after (days past due)", def: 7 },
  { key: "auto_delivery_list_hour", label: "Morning list of deliveries still to come, sent from (hour, Dubai time)", def: 7 },
  { key: "auto_unpaid_days", label: "Remind Accounts of a proforma invoice still unpaid after (days)", def: 3 },
  { key: "auto_unsent_po_hours", label: "Remind every day about LPOs not sent to the supplier after (hours)", def: 4 },
] as const;
export type AutoKey = (typeof AUTO_SETTINGS)[number]["key"];

export async function autoSetting(cid: number, key: AutoKey): Promise<number> {
  const def = AUTO_SETTINGS.find((s) => s.key === key)!.def;
  const v = await setting(cid, key, "");
  const n = v === "" ? def : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : def;
}
export async function automationOn(cid: number): Promise<boolean> {
  return await setting(cid, "auto_enabled", "1") !== "0";
}

const hoursAgo = (h: number) => now(new Date(Date.now() - h * 3600_000));
const dayPlus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const admins = async () => await all<{ id: number; name: string; email: string }>("SELECT id, name, email FROM users WHERE is_admin=1 AND active=1");
const uniq = <T extends { id?: number; email?: string | null }>(list: T[]) =>
  list.filter((p, i, a) => p && a.findIndex((x) => x && (x.id ?? x.email) === (p.id ?? p.email)) === i);

async function history(cid: number, entity: string, id: number | null, ref: string | null, action: string, note: string) {
  await run("INSERT INTO mr_history (company_id, entity, entity_id, ref, action, note, created_at) VALUES (?,?,?,?,?,?,?)", cid, entity, id, ref, action, note, now());
}

/** Dubai hour of day and weekday (0 = Sunday). */
function dubaiClock(d = new Date()) {
  const t = new Date(d.getTime() + 4 * 3600_000);
  return { hour: t.getUTCHours(), weekday: t.getUTCDay() };
}

// ---------- a. approval waiting ----------
async function approvals(cid: number, out: string[]) {
  const remindH = await autoSetting(cid, "auto_approval_remind_hours");
  const escH = await autoSetting(cid, "auto_approval_escalate_hours");
  const reqs = await all<any>(
    `SELECT DISTINCT r.id, r.number, r.approval_sent_at since, r.approval_reminded_at, r.approval_escalated_at
     FROM mr_requests r JOIN mr_request_lines l ON l.request_id=r.id
     WHERE r.company_id=? AND r.is_draft=0 AND r.closed_at IS NULL AND r.cancelled_at IS NULL AND l.status='pending_approval'`, cid);
  for (const r of reqs) {
    if (!r.since) continue;
    if (remindH > 0 && !r.approval_reminded_at && r.since <= hoursAgo(remindH)) {
      const msg = await notifyRequestForApproval(cid, r.id, false, null, true);
      await run("UPDATE mr_requests SET approval_reminded_at=? WHERE id=?", now(), r.id);
      await history(cid, "request", r.id, r.number, "Approval reminder sent", `Waiting ${remindH}+ hours. ${msg}`);
      out.push(`${r.number}: approval reminder — ${msg}`);
    }
    if (escH > 0 && !r.approval_escalated_at && r.since <= hoursAgo(escH)) {
      const req = await getRequest(r.id, cid);
      const lines = (await getLines(r.id)).filter((l) => l.status === "pending_approval");
      const people = uniq([...await usersWithRole(cid, "purchase_approver"), ...await admins()]);
      const subject = `Escalated — approval overdue: ${requestRef(req)} (${req.site_name})`;
      const msg = await sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
        <p><b>${esc(requestRef(req))}</b> from ${esc(req.requester_name)} has been waiting for approval since <b>${esc(fmtDateTime(r.since))}</b> (more than ${escH} hours), and the approver has had a reminder.</p>
        ${table(["#", "Item", "Qty", "Unit"], lines.map((l) => [l.line_no, esc(l.description), qtyFmt(l.qty), esc(l.unit)]))}
        ${button(`${APP_URL}/requests/${r.id}`, "Open request")}
        <p style="color:#6b7280;font-size:12px">Sent automatically. Thresholds are in Settings → Automatic reminders.</p>`),
        { nobody: "no purchase approver or admin has an email", what: "escalation" });
      await run("UPDATE mr_requests SET approval_escalated_at=? WHERE id=?", now(), r.id);
      await history(cid, "request", r.id, r.number, "Approval escalated", msg);
      out.push(`${r.number}: escalated — ${msg}`);
    }
  }
}

// ---------- b. to buy, no PO ----------
async function toBuy(cid: number, out: string[]) {
  await run(`UPDATE mr_request_lines SET to_buy_at=NULL, to_buy_reminded_at=NULL WHERE status<>'to_buy' AND to_buy_at IS NOT NULL
       AND request_id IN (SELECT id FROM mr_requests WHERE company_id=?)`, cid);
  await run(`UPDATE mr_request_lines SET to_buy_at=COALESCE(approved_at, stock_checked_at, ?) WHERE status='to_buy' AND to_buy_at IS NULL
       AND request_id IN (SELECT id FROM mr_requests WHERE company_id=?)`, now(), cid);
  const days = await autoSetting(cid, "auto_to_buy_days");
  if (days <= 0) return;
  const lines = await all<any>(
    `SELECT l.* FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id
     WHERE r.company_id=? AND r.closed_at IS NULL AND l.status='to_buy' AND l.to_buy_reminded_at IS NULL AND l.to_buy_at <= ?
     ORDER BY l.request_id, l.line_no`, cid, hoursAgo(days * 24));
  const byReq = new Map<number, any[]>();
  for (const l of lines) (byReq.get(l.request_id) || byReq.set(l.request_id, []).get(l.request_id)!).push(l);
  for (const [rid, ls] of byReq) {
    const req = await getRequest(rid, cid);
    let people = await usersWithRole(cid, "coordinator");
    if (!people.some((p) => p.email)) people = await usersWithRole(cid, "request_approver");
    const subject = `Reminder — still no PO: ${requestRef(req)} (${req.site_name})`;
    const msg = await sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>These lines were marked <b>to buy</b> more than ${days} day${days === 1 ? "" : "s"} ago and no purchase order has been raised yet.</p>
      ${table(["#", "Item", "Qty", "Unit", "To buy since"], ls.map((l) => [l.line_no, esc(l.description), qtyFmt(l.approved_qty ?? l.qty), esc(l.unit), esc(fmtDateTime(l.to_buy_at))]))}
      ${button(`${APP_URL}/pos/new?site=${req.site_id}`, "Raise PO")}${button(`${APP_URL}/requests/${rid}`, "Open request", "#374151")}`),
      { nobody: "no coordinator or approver has an email", what: "to-buy reminder" });
    for (const l of ls) await run("UPDATE mr_request_lines SET to_buy_reminded_at=? WHERE id=?", now(), l.id);
    await history(cid, "request", rid, req.number, "To-buy reminder sent", `${ls.length} line(s) with no PO after ${days} day(s). ${msg}`);
    out.push(`${req.number}: to-buy reminder — ${msg}`);
  }
}

// ---------- c. ready to close ----------
async function readyToClose(cid: number, out: string[]) {
  const hours = await autoSetting(cid, "auto_ready_close_hours");
  const reqs = await all<any>("SELECT * FROM mr_requests WHERE company_id=? AND is_draft=0 AND closed_at IS NULL AND cancelled_at IS NULL", cid);
  for (const r of reqs) {
    const lines = await getLines(r.id);
    const ready = requestStatus(r, lines) === "ready_to_close";
    if (!ready) {
      if (r.ready_since) await run("UPDATE mr_requests SET ready_since=NULL, ready_reminded_at=NULL WHERE id=?", r.id);
      continue;
    }
    // The Closing agent closes it (when switched on); only if it cannot, people are reminded.
    const closed = await (await import("./mr")).closingAgent(cid, r.id);
    if (closed) { out.push(`${r.number}: closed by ${AGENT_NAME}`); continue; }
    if (!r.ready_since) { await run("UPDATE mr_requests SET ready_since=? WHERE id=?", now(), r.id); continue; }
    if (hours <= 0 || r.ready_reminded_at || r.ready_since > hoursAgo(hours)) continue;
    const req = await getRequest(r.id, cid);
    const people = uniq([...await usersWithRole(cid, "store_keeper", r.site_id), ...await usersWithRole(cid, "coordinator")]);
    const subject = `Ready to close: ${requestRef(req)} (${req.site_name})`;
    const msg = await sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>Every line of <b>${esc(requestRef(req))}</b> is finished (issued, returned, rejected or cancelled) since <b>${esc(fmtDateTime(r.ready_since))}</b>, but the request is still open. Please check it and close it.</p>
      ${table(["#", "Item", "Status"], lines.map((l) => [l.line_no, esc(l.description), esc(LINE_STATUS[l.status] || l.status)]))}
      ${button(`${APP_URL}/requests/${r.id}`, "Open and close request")}`),
      { nobody: "no store keeper or coordinator has an email", what: "close reminder" });
    await run("UPDATE mr_requests SET ready_reminded_at=? WHERE id=?", now(), r.id);
    await history(cid, "request", r.id, r.number, "Close reminder sent", msg);
    out.push(`${r.number}: close reminder — ${msg}`);
  }
}

// ---------- d. expiry ----------
async function expiry(cid: number, out: string[]) {
  const days = await autoSetting(cid, "auto_expiry_days");
  if (days <= 0) return;
  const fresh = (await expiringBatches(cid, days)).filter((b) => !b.expiry_alert_sent);
  const bySite = new Map<number, typeof fresh>();
  for (const b of fresh) (bySite.get(b.site_id) || bySite.set(b.site_id, []).get(b.site_id)!).push(b);
  for (const [siteId, list] of bySite) {
    const people = uniq([...await usersWithRole(cid, "store_keeper", siteId), ...await usersWithRole(cid, "coordinator")]);
    const subject = `Materials expiring soon: ${list.length} batch${list.length === 1 ? "" : "es"} at ${list[0].store_name}`;
    const msg = await sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>These batches in <b>${esc(list[0].store_name)}</b> expire within ${days} days (or have expired). Issue them first.</p>
      ${table(["Item", "Left (est.)", "Expires", "Batch date", "GRN / PO"], list.map((b) => [esc(b.item_name), `${qtyFmt(b.qty_left)} ${esc(b.unit)}`,
        `${b.expired ? '<b style="color:#b91c1c">Expired</b> ' : ""}${esc(fmtDate(b.expiry_date))}`, esc(fmtDate(b.batch_date)), `${esc(b.grn_number)} / ${esc(b.po_number)}`]))}
      ${button(`${APP_URL}/stock?expiring=1`, "Open stock")}
      <p style="color:#6b7280;font-size:12px">“Left” assumes the oldest stock is issued first. Each batch is reported once.</p>`),
      { nobody: "no store keeper or coordinator has an email", what: "expiry" });
    for (const b of list) await run("UPDATE mr_grn_lines SET expiry_alert_sent=? WHERE id=?", now(), b.grn_line_id);
    await history(cid, "stock", null, list[0].store_name, "Expiry alert sent", `${list.map((b) => `${b.item_name} (exp ${b.expiry_date})`).join(", ")}. ${msg}`);
    out.push(`${list[0].store_name}: expiry alert — ${msg}`);
  }
}

// ---------- e. tools not returned ----------
/** A tool given out today and due back today is asked for at the end of the working day, not minutes after it went out. */
export const SAME_DAY_HOUR = 17;
export const sameDayWait = (due: string, issuedAt: string | null, t: string, hour: number) => due === t && String(issuedAt || "").slice(0, 10) === t && hour < SAME_DAY_HOUR;

async function tools(cid: number, out: string[]) {
  const supDays = await autoSetting(cid, "auto_tool_supervisor_days");
  const admDays = await autoSetting(cid, "auto_tool_admin_days");
  const t = today(), { hour } = dubaiClock();
  const lines = await all<any>(
    `SELECT l.*, r.number req_number, r.site_id, r.requested_by, s.name site_name, u.name requester_name FROM mr_request_lines l
     JOIN mr_requests r ON r.id=l.request_id JOIN mr_sites s ON s.id=r.site_id JOIN users u ON u.id=r.requested_by
     WHERE r.company_id=? AND l.status='tools_out' AND l.expected_return IS NOT NULL AND l.expected_return <= ?`, cid, t);
  for (const l of lines) {
    const stage = admDays > 0 && t >= dayPlus(l.expected_return, admDays) ? 3 : supDays > 0 && t >= dayPlus(l.expected_return, supDays) ? 2 : 1;
    if (stage <= Number(l.overdue_stage || 0) || sameDayWait(l.expected_return, l.issued_at, t, hour)) continue;
    const holder = await userById(l.requested_by);
    const people = uniq([holder!, ...(stage >= 2 ? await usersWithRole(cid, "coordinator") : []), ...(stage >= 3 ? [...await admins(), ...await usersWithRole(cid, "request_approver")] : [])]);
    const late = Math.round((Date.parse(`${t}T00:00:00Z`) - Date.parse(`${l.expected_return}T00:00:00Z`)) / 86400_000);
    const subject = stage === 1 ? `Tool due back ${late ? `(${late} day${late === 1 ? "" : "s"} late)` : "today"}: ${l.description} (${l.req_number})`
      : `${stage === 3 ? "Escalated to admin" : "Escalated"} — tool ${late} days overdue: ${l.description} (${l.req_number})`;
    const msg = await sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>${stage === 1 ? `This tool is due back to the store ${late ? `since <b>${esc(fmtDate(l.expected_return))}</b>` : "<b>today</b>"}. Please return it.`
        : `This tool was due back on <b>${esc(fmtDate(l.expected_return))}</b> and is still not returned (${late} days late). ${esc(l.requester_name)} has been reminded.`}</p>
      ${table(["Tool", "Qty", "Request", "Site", "Who has it", "Issued to", "Due"], [[esc(l.description), qtyFmt(Number(l.issued_qty) - Number(l.back_qty)), esc(l.req_number), esc(l.site_name), esc(l.requester_name), esc(l.issue_location), esc(fmtDate(l.expected_return))]])}
      ${button(`${APP_URL}/requests/${l.request_id}`, "Open request")}`),
      { nobody: "nobody involved has an email", what: "tool reminder" });
    await run("UPDATE mr_request_lines SET overdue_stage=?, overdue_alert_sent=COALESCE(overdue_alert_sent, ?) WHERE id=?", stage, now(), l.id);
    await history(cid, "request", l.request_id, l.req_number, stage === 1 ? "Tool return reminder sent" : stage === 2 ? "Overdue tool escalated to coordinator" : "Overdue tool escalated to admin", `${l.description}, due ${l.expected_return}. ${msg}`);
    out.push(`${l.req_number}: tool stage ${stage} — ${msg}`);
  }
  // Tools given out without a request: whoever gave them out asks for them back; the same steps up after that.
  const issues = await all<any>(
    `SELECT i.*, s.name site_name, b.name person, b.phone FROM mr_issues i JOIN mr_sites s ON s.id=i.site_id LEFT JOIN mr_borrowers b ON b.id=i.borrower_id
     WHERE i.company_id=? AND i.closed_at IS NULL AND i.expected_return IS NOT NULL AND i.expected_return<>'' AND i.expected_return <= ?`, cid, t);
  for (const i of issues) {
    const stage = admDays > 0 && t >= dayPlus(i.expected_return, admDays) ? 3 : supDays > 0 && t >= dayPlus(i.expected_return, supDays) ? 2 : 1;
    if (stage <= Number(i.overdue_stage || 0) || sameDayWait(i.expected_return, i.issued_at, t, hour)) continue;
    const left = (await all<any>("SELECT it.name, it.unit, l.qty-l.returned_qty-l.lost_qty q FROM mr_issue_lines l JOIN mr_items it ON it.id=l.item_id WHERE l.issue_id=? AND l.is_tool=1", i.id)).filter((x) => Number(x.q) > 1e-9);
    if (!left.length) continue;
    const giver = await userById(i.issued_by);
    const people = uniq([...(giver ? [giver] : []), ...(stage >= 2 ? await usersWithRole(cid, "coordinator") : []), ...(stage >= 3 ? [...await admins(), ...await usersWithRole(cid, "request_approver")] : [])]);
    const late = Math.round((Date.parse(`${t}T00:00:00Z`) - Date.parse(`${i.expected_return}T00:00:00Z`)) / 86400_000);
    const what = left.map((x) => x.name).join(", ");
    const who = i.person || i.location || "the site";
    const subject = stage === 1 ? `Tool due back ${late ? `(${late} day${late === 1 ? "" : "s"} late)` : "today"}: ${what} (${i.number})`
      : `${stage === 3 ? "Escalated to admin" : "Escalated"} — tool ${late} days overdue: ${what} (${i.number})`;
    const msg = await sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>${late ? `This was due back on <b>${esc(fmtDate(i.expected_return))}</b> and is still out` : "This is due back to the store <b>today</b>"}. ${p.id === giver?.id ? `Please get it back from <b>${esc(who)}</b>${i.phone ? ` (${esc(i.phone)})` : ""} and log the return.` : `<b>${esc(who)}</b> has it. ${esc(giver?.name || "The store")} has been reminded.`}</p>
      ${table(["Tool", "Qty", "Issue", "Site", "Who has it", "Where", "Due"], left.map((x) => [esc(x.name), `${qtyFmt(x.q)} ${esc(x.unit)}`, esc(i.number), esc(i.site_name), esc(who), esc(i.location || ""), esc(fmtDate(i.expected_return))]))}
      ${button(`${APP_URL}/tools/${i.id}`, p.id === giver?.id ? "Log the return" : "Open")}`),
      { nobody: "nobody involved has an email", what: "tool reminder" });
    await run("UPDATE mr_issues SET overdue_stage=? WHERE id=?", stage, i.id);
    await history(cid, "issue", i.id, i.number, stage === 1 ? "Tool return reminder sent" : stage === 2 ? "Overdue tool escalated to coordinator" : "Overdue tool escalated to admin", `${what}, due ${i.expected_return}. ${msg}`);
    out.push(`${i.number}: tool stage ${stage} — ${msg}`);
  }
}

// ---------- f. weekly report ----------
async function weeklyReport(cid: number, out: string[], force = false) {
  const { weekday, hour } = dubaiClock();
  const key = `weekly_report:${cid}`;
  const last = await val<string>("SELECT ran_at FROM mr_jobs WHERE name=?", key);
  if (!force && (weekday !== 5 || hour < 8 || (last && last.slice(0, 10) === today()))) return;
  const msg = await emailReport(cid);
  await run("INSERT INTO mr_jobs (name, ran_at) VALUES (?,?) ON DUPLICATE KEY UPDATE ran_at=VALUES(ran_at)", key, now());
  await history(cid, "report", null, null, "Weekly report sent", msg);
  out.push(`weekly report — ${msg}`);
}

// ---------- g. deliveries still to come ----------
/** The LPOs of one store that the site should expect: partly delivered, overdue, due today or due tomorrow. */
export async function deliveriesToExpect(cid: number, siteId: number) {
  const tomorrow = dayPlus(today(), 1);
  return (await waitingPos(cid, [siteId])).filter((p) => p.deliveries > 0 || p.overdue || p.dueToday || p.delivery_date === tomorrow)
    .map((p) => ({ ...p, why: p.deliveries > 0 ? "Part delivered, rest to come" : p.overdue ? "Overdue, nothing received" : p.dueToday ? "Due today" : "Due tomorrow" }));
}
export async function deliveryList(cid: number, out: string[], force = false) {
  const hour = await autoSetting(cid, "auto_delivery_list_hour");
  const key = `delivery_list:${cid}`;
  const last = await val<string>("SELECT ran_at FROM mr_jobs WHERE name=?", key);
  if (!force && (hour <= 0 || dubaiClock().hour < hour || (last && last.slice(0, 10) === today()))) return;
  await run("INSERT INTO mr_jobs (name, ran_at) VALUES (?,?) ON DUPLICATE KEY UPDATE ran_at=VALUES(ran_at)", key, now());
  for (const site of await all<any>("SELECT id, name, store_name FROM mr_sites WHERE company_id=? ORDER BY name", cid)) {
    const list = await deliveriesToExpect(cid, site.id);
    if (!list.length) continue;
    const people = uniq([...await usersWithRole(cid, "store_keeper", site.id), ...await usersWithRole(cid, "coordinator")]);
    const parts = list.filter((p) => p.deliveries > 0).length;
    const subject = `Deliveries to expect at ${site.store_name || site.name}: ${list.length} LPO${list.length === 1 ? "" : "s"}${parts ? ` (${parts} part delivered)` : ""}`;
    const msg = await sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>Goods still expected at <b>${esc(site.store_name || site.name)}</b>. When a truck comes, check it against this list before unloading.</p>
      ${table(["LPO", "Supplier", "Expected", "Already received", "Still to come", "Note"], list.map((x) => [
        esc(x.number), esc(x.supplier_name), x.delivery_date ? esc(fmtDate(x.delivery_date)) : "Not set",
        x.got.length ? esc(x.got.map((l: any) => `${qtyFmt(l.received_qty)} ${l.unit} ${l.description}`).join(", ")) : "—",
        `<b>${esc(x.open.map((l: any) => `${qtyFmt(l.rest)} ${l.unit} ${l.description}`).join(", "))}</b>`,
        x.deliveries > 0 || x.overdue ? `<b style="color:#b45309">${esc(x.why)}</b>` : esc(x.why),
      ]))}
      ${button(`${APP_URL}/receiving`, "Open Receiving")}`),
      { nobody: "no store keeper or coordinator has an email", what: "deliveries list" });
    await history(cid, "po", null, site.store_name || site.name, "Deliveries list sent", `${list.map((x) => `${x.number} (${x.why})`).join(", ")}. ${msg}`);
    out.push(`${site.name}: deliveries list — ${msg}`);
  }
}

// ---------- h. proforma invoice still unpaid (Accounts agent) ----------
async function unpaid(cid: number, out: string[]) {
  const days = await autoSetting(cid, "auto_unpaid_days");
  if (days <= 0) return;
  const ids = await all<{ id: number }>(
    `SELECT id FROM mr_pos WHERE company_id=? AND paid_at IS NULL AND proforma_at IS NOT NULL AND unpaid_reminded_at IS NULL
       AND status IN (${PO_OUT.map(() => "?").join(",")}) AND proforma_at <= ? ORDER BY proforma_at`, cid, ...PO_OUT, hoursAgo(days * 24));
  if (!ids.length) return;
  const rows: string[][] = [];
  for (const { id } of ids) {
    const po = await getPo(id, cid);
    const doc = await one<any>("SELECT * FROM mr_po_docs WHERE po_id=? AND kind='proforma' ORDER BY id DESC LIMIT 1", id);
    const t = poTotals(await getPoLines(id), Number(po.vat_rate));
    rows.push([`<a href="${APP_URL}/pos/${id}">${esc(po.number)}</a>`, esc(po.supplier_name), esc(doc?.doc_ref || "—"),
      `AED ${money(doc?.amount ?? t.grand)}`, esc(fmtDateTime(po.proforma_at))]);
  }
  const subject = `Proforma invoice${ids.length === 1 ? "" : "s"} still unpaid: ${ids.length} LPO${ids.length === 1 ? "" : "s"}`;
  const msg = await sendToMany(cid, await accountsTeam(cid), subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
    <p>The supplier${ids.length === 1 ? "'s proforma invoice" : "s' proforma invoices"} below came more than ${days} day${days === 1 ? "" : "s"} ago and no payment is logged yet.
    The suppliers deliver after payment, so please pay and log the payment in the app.</p>
    ${table(["LPO", "Supplier", "Proforma no.", "Amount", "Received"], rows)}
    ${button(`${APP_URL}/accounts`, "Open Accounts to pay")}
    <p style="color:#6b7280;font-size:12px">Sent once per proforma by ${AGENT_NAME}. Change the days in Settings → Agents.</p>`),
    { by: { name: agentAs("accounts") }, nobody: "no Accounts user or Accounts team email is set (Settings)", what: "unpaid reminder" });
  for (const { id } of ids) await run("UPDATE mr_pos SET unpaid_reminded_at=? WHERE id=?", now(), id);
  await history(cid, "po", null, null, "Unpaid proforma reminder sent", `${ids.length} LPO(s) unpaid after ${days} day(s). ${msg}`);
  out.push(`unpaid reminder (${ids.length}) — ${msg}`);
}

// ---------- i. LPOs not sent to the supplier yet ----------
/** A draft, or a ready LPO nobody emailed, holds its lines back: they are off the "to buy" list but not ordered. Once a day. */
async function unsentLpos(cid: number, out: string[]) {
  const hours = await autoSetting(cid, "auto_unsent_po_hours");
  if (hours <= 0) return;
  const key = `unsent_pos:${cid}`;
  const last = await val<string>("SELECT ran_at FROM mr_jobs WHERE name=?", key);
  if (last && last.slice(0, 10) === today()) return;
  const list = (await unsentPos(cid)).filter((p) => p.since <= hoursAgo(hours));
  if (!list.length) return;
  await run("INSERT INTO mr_jobs (name, ran_at) VALUES (?,?) ON DUPLICATE KEY UPDATE ran_at=VALUES(ran_at)", key, now());
  // The coordinators get the whole list; anyone else who raised one gets their own.
  const coordinators = await usersWithRole(cid, "coordinator");
  const raisers = [...new Set<number>(list.map((p) => p.created_by))].filter((id) => !coordinators.some((c) => c.id === id));
  const active = raisers.length ? await all<any>(`SELECT id, name, email FROM users WHERE active=1 AND id IN (${raisers.map(() => "?").join(",")})`, ...raisers) : [];
  const groups = [{ people: coordinators, pos: list }, ...active.map((u) => ({ people: [u], pos: list.filter((p) => p.created_by === u.id) }))]
    .filter((g, i, a) => g.people.length || a.length === 1);
  const msgs: string[] = [];
  for (const { people, pos } of groups) {
    const subject = `Reminder — ${pos.length} ${unsentText(pos.length)}: ${pos.slice(0, 3).map((p) => p.number).join(", ")}${pos.length > 3 ? "…" : ""}`;
    msgs.push(await sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>The supplier does <b>not</b> have ${pos.length === 1 ? "this LPO" : "these LPOs"} yet, so nothing is on its way. Please open ${pos.length === 1 ? "it" : "each one"} and send it, or cancel it if it is not needed.</p>
      ${table(["LPO", "Supplier", "Site", "Raised by", "Waiting since", "What to do"], pos.map((x) => [
        `<a href="${APP_URL}/pos/${x.id}">${esc(x.number)}</a>`, esc(x.supplier_name), esc(x.site_name), esc(x.created_by_name), esc(fmtDateTime(x.since)),
        x.mail_failed ? "The email to the supplier failed: check the address and email it again, or press Supplier confirmed if they have it" : x.status === "draft" ? "Draft: check it and submit it" : String(x.supplier_email || "").trim() ? "Ready: email it to the supplier" : "Ready: add the supplier's email, or send it yourself and mark it sent",
      ]))}
      ${button(`${APP_URL}/pos`, "Open Purchase Orders")}`),
      { nobody: "nobody who raised them, and no coordinator, has an email", what: "unsent-LPO reminder" }));
  }
  const msg = msgs.join(" ");
  await history(cid, "po", null, null, "Reminder sent: LPOs not sent yet", `${list.map((p) => p.number).join(", ")}. ${msg}`);
  out.push(`${list.length} ${unsentText(list.length)} — ${msg}`);
}

/** One pass of every automatic reminder. Emails go out only between 07:00 and 21:00 Dubai time unless `anyHour`. */
export async function runAutomation(opts: { anyHour?: boolean } = {}): Promise<string[]> {
  const out: string[] = [];
  const { hour } = dubaiClock();
  const quiet = !opts.anyHour && (hour < 7 || hour >= 21);
  for (const c of await companies()) {
    if (!await automationOn(c.id)) continue;
    const lines: string[] = [];
    // Clocks are kept up to date at any hour; emails wait for the morning.
    if (quiet) {
      await run(`UPDATE mr_request_lines SET to_buy_at=COALESCE(approved_at, stock_checked_at, ?) WHERE status='to_buy' AND to_buy_at IS NULL AND request_id IN (SELECT id FROM mr_requests WHERE company_id=?)`, now(), c.id);
      continue;
    }
    for (const step of [approvals, toBuy, readyToClose, expiry, tools, weeklyReport, deliveryList, unpaid, unsentLpos]) {
      try { await step(c.id, lines); } catch (e) { console.error(`[automation] ${c.name} ${step.name}:`, e); }
    }
    out.push(...lines.map((l) => `${c.name}: ${l}`));
  }
  await run("INSERT INTO mr_jobs (name, ran_at) VALUES ('automation',?) ON DUPLICATE KEY UPDATE ran_at=VALUES(ran_at)", now());
  return out;
}

export async function lastAutomationRun(): Promise<string | undefined> {
  return (await one<any>("SELECT ran_at FROM mr_jobs WHERE name='automation'"))?.ran_at;
}

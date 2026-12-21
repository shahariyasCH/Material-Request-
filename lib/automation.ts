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
import { all, one, run, val } from "./db";
import { expiringBatches } from "./expiry";
import { APP_URL, button, esc, layout, sendToMany, table } from "./mail";
import { notifyRequestForApproval } from "./notify";
import { companies, getLines, getRequest, requestRef, requestStatus, setting, userById, usersWithRole } from "./queries";
import { emailReport } from "./report";
import { waitingPos } from "./receiving";
import { LINE_STATUS, qtyFmt } from "./shared";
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
] as const;
export type AutoKey = (typeof AUTO_SETTINGS)[number]["key"];

export function autoSetting(cid: number, key: AutoKey): number {
  const def = AUTO_SETTINGS.find((s) => s.key === key)!.def;
  const v = setting(cid, key, "");
  const n = v === "" ? def : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : def;
}
export function automationOn(cid: number): boolean {
  return setting(cid, "auto_enabled", "1") !== "0";
}

const hoursAgo = (h: number) => now(new Date(Date.now() - h * 3600_000));
const dayPlus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const admins = () => all<{ id: number; name: string; email: string }>("SELECT id, name, email FROM users WHERE is_admin=1 AND active=1");
const uniq = <T extends { id?: number; email?: string | null }>(list: T[]) =>
  list.filter((p, i, a) => p && a.findIndex((x) => x && (x.id ?? x.email) === (p.id ?? p.email)) === i);

function history(cid: number, entity: string, id: number | null, ref: string | null, action: string, note: string) {
  run("INSERT INTO mr_history (company_id, entity, entity_id, ref, action, note, created_at) VALUES (?,?,?,?,?,?,?)", cid, entity, id, ref, action, note, now());
}

/** Dubai hour of day and weekday (0 = Sunday). */
function dubaiClock(d = new Date()) {
  const t = new Date(d.getTime() + 4 * 3600_000);
  return { hour: t.getUTCHours(), weekday: t.getUTCDay() };
}

// ---------- a. approval waiting ----------
function approvals(cid: number, out: string[]) {
  const remindH = autoSetting(cid, "auto_approval_remind_hours");
  const escH = autoSetting(cid, "auto_approval_escalate_hours");
  const reqs = all<any>(
    `SELECT DISTINCT r.id, r.number, COALESCE(r.approval_sent_at, r.submitted_at) since, r.approval_reminded_at, r.approval_escalated_at
     FROM mr_requests r JOIN mr_request_lines l ON l.request_id=r.id
     WHERE r.company_id=? AND r.is_draft=0 AND r.closed_at IS NULL AND r.cancelled_at IS NULL AND l.status='pending_approval'`, cid);
  for (const r of reqs) {
    if (!r.since) continue;
    if (remindH > 0 && !r.approval_reminded_at && r.since <= hoursAgo(remindH)) {
      const msg = notifyRequestForApproval(cid, r.id, false, null, true);
      run("UPDATE mr_requests SET approval_reminded_at=? WHERE id=?", now(), r.id);
      history(cid, "request", r.id, r.number, "Approval reminder sent", `Waiting ${remindH}+ hours. ${msg}`);
      out.push(`${r.number}: approval reminder — ${msg}`);
    }
    if (escH > 0 && !r.approval_escalated_at && r.since <= hoursAgo(escH)) {
      const req = getRequest(r.id, cid);
      const lines = getLines(r.id).filter((l) => l.status === "pending_approval");
      const people = uniq([...usersWithRole(cid, "purchase_approver"), ...admins()]);
      const subject = `Escalated — approval overdue: ${requestRef(req)} (${req.site_name})`;
      const msg = sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
        <p><b>${esc(requestRef(req))}</b> from ${esc(req.requester_name)} has been waiting for approval since <b>${esc(fmtDateTime(r.since))}</b> (more than ${escH} hours), and the approver has had a reminder.</p>
        ${table(["#", "Item", "Qty", "Unit", "Est. AED"], lines.map((l) => [l.line_no, esc(l.description), qtyFmt(l.qty), esc(l.unit), qtyFmt(l.qty * l.est_price)]))}
        ${button(`${APP_URL}/requests/${r.id}`, "Open request")}
        <p style="color:#6b7280;font-size:12px">Sent automatically. Thresholds are in Settings → Automatic reminders.</p>`),
        { nobody: "no purchase approver or admin has an email", what: "escalation" });
      run("UPDATE mr_requests SET approval_escalated_at=? WHERE id=?", now(), r.id);
      history(cid, "request", r.id, r.number, "Approval escalated", msg);
      out.push(`${r.number}: escalated — ${msg}`);
    }
  }
}

// ---------- b. to buy, no PO ----------
function toBuy(cid: number, out: string[]) {
  run(`UPDATE mr_request_lines SET to_buy_at=NULL, to_buy_reminded_at=NULL WHERE status<>'to_buy' AND to_buy_at IS NOT NULL
       AND request_id IN (SELECT id FROM mr_requests WHERE company_id=?)`, cid);
  run(`UPDATE mr_request_lines SET to_buy_at=COALESCE(stock_checked_at, ?) WHERE status='to_buy' AND to_buy_at IS NULL
       AND request_id IN (SELECT id FROM mr_requests WHERE company_id=?)`, now(), cid);
  const days = autoSetting(cid, "auto_to_buy_days");
  if (days <= 0) return;
  const lines = all<any>(
    `SELECT l.* FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id
     WHERE r.company_id=? AND r.closed_at IS NULL AND l.status='to_buy' AND l.to_buy_reminded_at IS NULL AND l.to_buy_at <= ?
     ORDER BY l.request_id, l.line_no`, cid, hoursAgo(days * 24));
  const byReq = new Map<number, any[]>();
  for (const l of lines) (byReq.get(l.request_id) || byReq.set(l.request_id, []).get(l.request_id)!).push(l);
  for (const [rid, ls] of byReq) {
    const req = getRequest(rid, cid);
    let people = usersWithRole(cid, "coordinator");
    if (!people.some((p) => p.email)) people = usersWithRole(cid, "request_approver");
    const subject = `Reminder — still no PO: ${requestRef(req)} (${req.site_name})`;
    const msg = sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>These lines were marked <b>to buy</b> more than ${days} day${days === 1 ? "" : "s"} ago and no purchase order has been raised yet.</p>
      ${table(["#", "Item", "Qty", "Unit", "To buy since"], ls.map((l) => [l.line_no, esc(l.description), qtyFmt(l.approved_qty ?? l.qty), esc(l.unit), esc(fmtDateTime(l.to_buy_at))]))}
      ${button(`${APP_URL}/pos/new?site=${req.site_id}`, "Raise PO")}${button(`${APP_URL}/requests/${rid}`, "Open request", "#374151")}`),
      { nobody: "no coordinator or approver has an email", what: "to-buy reminder" });
    for (const l of ls) run("UPDATE mr_request_lines SET to_buy_reminded_at=? WHERE id=?", now(), l.id);
    history(cid, "request", rid, req.number, "To-buy reminder sent", `${ls.length} line(s) with no PO after ${days} day(s). ${msg}`);
    out.push(`${req.number}: to-buy reminder — ${msg}`);
  }
}

// ---------- c. ready to close ----------
function readyToClose(cid: number, out: string[]) {
  const hours = autoSetting(cid, "auto_ready_close_hours");
  const reqs = all<any>("SELECT * FROM mr_requests WHERE company_id=? AND is_draft=0 AND closed_at IS NULL AND cancelled_at IS NULL", cid);
  for (const r of reqs) {
    const lines = getLines(r.id);
    const ready = requestStatus(r, lines) === "ready_to_close";
    if (!ready) {
      if (r.ready_since) run("UPDATE mr_requests SET ready_since=NULL, ready_reminded_at=NULL WHERE id=?", r.id);
      continue;
    }
    if (!r.ready_since) { run("UPDATE mr_requests SET ready_since=? WHERE id=?", now(), r.id); continue; }
    if (hours <= 0 || r.ready_reminded_at || r.ready_since > hoursAgo(hours)) continue;
    const req = getRequest(r.id, cid);
    const people = uniq([...usersWithRole(cid, "store_keeper", r.site_id), ...usersWithRole(cid, "coordinator")]);
    const subject = `Ready to close: ${requestRef(req)} (${req.site_name})`;
    const msg = sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>Every line of <b>${esc(requestRef(req))}</b> is finished (issued, returned, rejected or cancelled) since <b>${esc(fmtDateTime(r.ready_since))}</b>, but the request is still open. Please check it and close it.</p>
      ${table(["#", "Item", "Status"], lines.map((l) => [l.line_no, esc(l.description), esc(LINE_STATUS[l.status] || l.status)]))}
      ${button(`${APP_URL}/requests/${r.id}`, "Open and close request")}`),
      { nobody: "no store keeper or coordinator has an email", what: "close reminder" });
    run("UPDATE mr_requests SET ready_reminded_at=? WHERE id=?", now(), r.id);
    history(cid, "request", r.id, r.number, "Close reminder sent", msg);
    out.push(`${r.number}: close reminder — ${msg}`);
  }
}

// ---------- d. expiry ----------
function expiry(cid: number, out: string[]) {
  const days = autoSetting(cid, "auto_expiry_days");
  if (days <= 0) return;
  const fresh = expiringBatches(cid, days).filter((b) => !b.expiry_alert_sent);
  const bySite = new Map<number, typeof fresh>();
  for (const b of fresh) (bySite.get(b.site_id) || bySite.set(b.site_id, []).get(b.site_id)!).push(b);
  for (const [siteId, list] of bySite) {
    const people = uniq([...usersWithRole(cid, "store_keeper", siteId), ...usersWithRole(cid, "coordinator")]);
    const subject = `Materials expiring soon: ${list.length} batch${list.length === 1 ? "" : "es"} at ${list[0].store_name}`;
    const msg = sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>These batches in <b>${esc(list[0].store_name)}</b> expire within ${days} days (or have expired). Issue them first.</p>
      ${table(["Item", "Left (est.)", "Expires", "Batch date", "GRN / PO"], list.map((b) => [esc(b.item_name), `${qtyFmt(b.qty_left)} ${esc(b.unit)}`,
        `${b.expired ? '<b style="color:#b91c1c">Expired</b> ' : ""}${esc(fmtDate(b.expiry_date))}`, esc(fmtDate(b.batch_date)), `${esc(b.grn_number)} / ${esc(b.po_number)}`]))}
      ${button(`${APP_URL}/stock?expiring=1`, "Open stock")}
      <p style="color:#6b7280;font-size:12px">“Left” assumes the oldest stock is issued first. Each batch is reported once.</p>`),
      { nobody: "no store keeper or coordinator has an email", what: "expiry" });
    for (const b of list) run("UPDATE mr_grn_lines SET expiry_alert_sent=? WHERE id=?", now(), b.grn_line_id);
    history(cid, "stock", null, list[0].store_name, "Expiry alert sent", `${list.map((b) => `${b.item_name} (exp ${b.expiry_date})`).join(", ")}. ${msg}`);
    out.push(`${list[0].store_name}: expiry alert — ${msg}`);
  }
}

// ---------- e. tools not returned ----------
function tools(cid: number, out: string[]) {
  const supDays = autoSetting(cid, "auto_tool_supervisor_days");
  const admDays = autoSetting(cid, "auto_tool_admin_days");
  const t = today();
  const lines = all<any>(
    `SELECT l.*, r.number req_number, r.site_id, r.requested_by, s.name site_name, u.name requester_name FROM mr_request_lines l
     JOIN mr_requests r ON r.id=l.request_id JOIN mr_sites s ON s.id=r.site_id JOIN users u ON u.id=r.requested_by
     WHERE r.company_id=? AND l.status='tools_out' AND l.expected_return IS NOT NULL AND l.expected_return <= ?`, cid, t);
  for (const l of lines) {
    const stage = admDays > 0 && t >= dayPlus(l.expected_return, admDays) ? 3 : supDays > 0 && t >= dayPlus(l.expected_return, supDays) ? 2 : 1;
    if (stage <= Number(l.overdue_stage || 0)) continue;
    const holder = userById(l.requested_by);
    const people = uniq([holder!, ...(stage >= 2 ? usersWithRole(cid, "coordinator") : []), ...(stage >= 3 ? [...admins(), ...usersWithRole(cid, "request_approver")] : [])]);
    const late = Math.round((Date.parse(`${t}T00:00:00Z`) - Date.parse(`${l.expected_return}T00:00:00Z`)) / 86400_000);
    const subject = stage === 1 ? `Tool due back ${late ? `(${late} day${late === 1 ? "" : "s"} late)` : "today"}: ${l.description} (${l.req_number})`
      : `${stage === 3 ? "Escalated to admin" : "Escalated"} — tool ${late} days overdue: ${l.description} (${l.req_number})`;
    const msg = sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>${stage === 1 ? `This tool is due back to the store ${late ? `since <b>${esc(fmtDate(l.expected_return))}</b>` : "<b>today</b>"}. Please return it.`
        : `This tool was due back on <b>${esc(fmtDate(l.expected_return))}</b> and is still not returned (${late} days late). ${esc(l.requester_name)} has been reminded.`}</p>
      ${table(["Tool", "Qty", "Request", "Site", "Who has it", "Issued to", "Due"], [[esc(l.description), qtyFmt(l.issued_qty), esc(l.req_number), esc(l.site_name), esc(l.requester_name), esc(l.issue_location), esc(fmtDate(l.expected_return))]])}
      ${button(`${APP_URL}/requests/${l.request_id}`, "Open request")}`),
      { nobody: "nobody involved has an email", what: "tool reminder" });
    run("UPDATE mr_request_lines SET overdue_stage=?, overdue_alert_sent=COALESCE(overdue_alert_sent, ?) WHERE id=?", stage, now(), l.id);
    history(cid, "request", l.request_id, l.req_number, stage === 1 ? "Tool return reminder sent" : stage === 2 ? "Overdue tool escalated to coordinator" : "Overdue tool escalated to admin", `${l.description}, due ${l.expected_return}. ${msg}`);
    out.push(`${l.req_number}: tool stage ${stage} — ${msg}`);
  }
}

// ---------- f. weekly report ----------
function weeklyReport(cid: number, out: string[], force = false) {
  const { weekday, hour } = dubaiClock();
  const key = `weekly_report:${cid}`;
  const last = val<string>("SELECT ran_at FROM mr_jobs WHERE key=?", key);
  if (!force && (weekday !== 5 || hour < 8 || (last && last.slice(0, 10) === today()))) return;
  const msg = emailReport(cid);
  run("INSERT INTO mr_jobs (key, ran_at) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET ran_at=excluded.ran_at", key, now());
  history(cid, "report", null, null, "Weekly report sent", msg);
  out.push(`weekly report — ${msg}`);
}

// ---------- g. deliveries still to come ----------
/** The LPOs of one store that the site should expect: partly delivered, overdue, due today or due tomorrow. */
export function deliveriesToExpect(cid: number, siteId: number) {
  const tomorrow = dayPlus(today(), 1);
  return waitingPos(cid, [siteId]).filter((p) => p.deliveries > 0 || p.overdue || p.dueToday || p.delivery_date === tomorrow)
    .map((p) => ({ ...p, why: p.deliveries > 0 ? "Part delivered, rest to come" : p.overdue ? "Overdue, nothing received" : p.dueToday ? "Due today" : "Due tomorrow" }));
}
export function deliveryList(cid: number, out: string[], force = false) {
  const hour = autoSetting(cid, "auto_delivery_list_hour");
  const key = `delivery_list:${cid}`;
  const last = val<string>("SELECT ran_at FROM mr_jobs WHERE key=?", key);
  if (!force && (hour <= 0 || dubaiClock().hour < hour || (last && last.slice(0, 10) === today()))) return;
  run("INSERT INTO mr_jobs (key, ran_at) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET ran_at=excluded.ran_at", key, now());
  for (const site of all<any>("SELECT id, name, store_name FROM mr_sites WHERE company_id=? ORDER BY name", cid)) {
    const list = deliveriesToExpect(cid, site.id);
    if (!list.length) continue;
    const people = uniq([...usersWithRole(cid, "store_keeper", site.id), ...usersWithRole(cid, "coordinator")]);
    const parts = list.filter((p) => p.deliveries > 0).length;
    const subject = `Deliveries to expect at ${site.store_name || site.name}: ${list.length} LPO${list.length === 1 ? "" : "s"}${parts ? ` (${parts} part delivered)` : ""}`;
    const msg = sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p>Goods still expected at <b>${esc(site.store_name || site.name)}</b>. When a truck comes, check it against this list before unloading.</p>
      ${table(["LPO", "Supplier", "Expected", "Already received", "Still to come", "Note"], list.map((x) => [
        esc(x.number), esc(x.supplier_name), x.delivery_date ? esc(fmtDate(x.delivery_date)) : "Not set",
        x.got.length ? esc(x.got.map((l: any) => `${qtyFmt(l.received_qty)} ${l.unit} ${l.description}`).join(", ")) : "—",
        `<b>${esc(x.open.map((l: any) => `${qtyFmt(l.rest)} ${l.unit} ${l.description}`).join(", "))}</b>`,
        x.deliveries > 0 || x.overdue ? `<b style="color:#b45309">${esc(x.why)}</b>` : esc(x.why),
      ]))}
      ${button(`${APP_URL}/receiving`, "Open Receiving")}`),
      { nobody: "no store keeper or coordinator has an email", what: "deliveries list" });
    history(cid, "po", null, site.store_name || site.name, "Deliveries list sent", `${list.map((x) => `${x.number} (${x.why})`).join(", ")}. ${msg}`);
    out.push(`${site.name}: deliveries list — ${msg}`);
  }
}

/** One pass of every automatic reminder. Emails go out only between 07:00 and 21:00 Dubai time unless `anyHour`. */
export function runAutomation(opts: { anyHour?: boolean } = {}): string[] {
  const out: string[] = [];
  const { hour } = dubaiClock();
  const quiet = !opts.anyHour && (hour < 7 || hour >= 21);
  for (const c of companies()) {
    if (!automationOn(c.id)) continue;
    const lines: string[] = [];
    // Clocks are kept up to date at any hour; emails wait for the morning.
    if (quiet) {
      run(`UPDATE mr_request_lines SET to_buy_at=COALESCE(stock_checked_at, ?) WHERE status='to_buy' AND to_buy_at IS NULL AND request_id IN (SELECT id FROM mr_requests WHERE company_id=?)`, now(), c.id);
      continue;
    }
    for (const step of [approvals, toBuy, readyToClose, expiry, tools, weeklyReport, deliveryList]) {
      try { step(c.id, lines); } catch (e) { console.error(`[automation] ${c.name} ${step.name}:`, e); }
    }
    out.push(...lines.map((l) => `${c.name}: ${l}`));
  }
  run("INSERT INTO mr_jobs (key, ran_at) VALUES ('automation',?) ON CONFLICT(key) DO UPDATE SET ran_at=excluded.ran_at", now());
  return out;
}

export function lastAutomationRun(): string | undefined {
  return one<any>("SELECT ran_at FROM mr_jobs WHERE key='automation'")?.ran_at;
}

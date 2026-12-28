import { all, one, run } from "./db";
import { APP_URL, esc, layout, sendToMany, table, type Sender } from "./mail";
import { notifyToolOverdue } from "./notify";
import { companyHasPurchaseApprover, getLines, loadWho, mayApproveRequest, requestStatus, setting, usersWithRole, companies } from "./queries";
import { REQUEST_STATUS, money, qtyFmt } from "./shared";
import { daysAgo, now, today } from "./time";

export type ReportFilter = { from: string; to: string; site?: number; status?: string };

export function defaultFilter(): ReportFilter {
  return { from: daysAgo(90).slice(0, 10), to: today() };
}

/** Requests in the filter, with their worked-out status. */
export async function filteredRequests(cid: number, f: ReportFilter) {
  const rows = await all<any>(
    `SELECT r.*, s.name site_name, s.code site_code, u.name requester_name FROM mr_requests r
     JOIN mr_sites s ON s.id=r.site_id JOIN users u ON u.id=r.requested_by
     WHERE r.company_id=? AND r.is_draft=0 AND substr(r.submitted_at,1,10) BETWEEN ? AND ? ${f.site ? "AND r.site_id=?" : ""}
     ORDER BY r.submitted_at DESC`,
    ...(f.site ? [cid, f.from, f.to, f.site] : [cid, f.from, f.to]),
  );
  const lines = await all<any>(
    `SELECT l.request_id, l.status, l.qty, l.est_price FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id WHERE r.company_id=? AND r.is_draft=0`, cid,
  );
  const byReq = new Map<number, any[]>();
  for (const l of lines) (byReq.get(l.request_id) || byReq.set(l.request_id, []).get(l.request_id)!).push(l);
  const out = rows.map((r) => {
    const ls = byReq.get(r.id) || [];
    return { ...r, status: requestStatus(r, ls), lines: ls.length, value: ls.reduce((s, l) => s + l.qty * l.est_price, 0) };
  });
  return f.status ? out.filter((r) => r.status === f.status) : out;
}

const OPEN_EXCLUDE = ["closed", "cancelled", "rejected", "draft"];
const AGE_BUCKETS = [
  { label: "0–2 days", min: 0, max: 2 }, { label: "3–7 days", min: 3, max: 7 },
  { label: "8–14 days", min: 8, max: 14 }, { label: "Over 14 days", min: 15, max: 1e9 },
];

/** What is waiting for this one person: requests to approve (and their value), POs to approve. */
export async function waitingFor(cid: number, userId: number) {
  const roles = (await all<any>("SELECT role FROM mr_roles WHERE company_id=? AND user_id=?", cid, userId)).map((r) => r.role);
  const selfOk = await setting(cid, "allow_self_approve") === "1";
  // Requests waiting for this person's approval, by the same rule as the Approval Queue: tool/equipment over the limit
  // waits for the purchase approver, everything else for the request approver.
  let req: { n: number; v: number } | null = null;
  const w = roles.includes("request_approver") || roles.includes("purchase_approver") ? await loadWho(userId, cid) : null;
  if (w) {
    const cands = await all<any>(`SELECT r.id, r.type, COALESCE(SUM(l.qty*l.est_price),0) v FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id
        WHERE r.company_id=? AND r.is_draft=0 AND r.closed_at IS NULL AND r.cancelled_at IS NULL AND l.status='pending_approval' ${selfOk ? "" : "AND r.requested_by<>?"}
        GROUP BY r.id, r.type`, ...(selfOk ? [cid] : [cid, userId]));
    let n = 0, v = 0;
    for (const r of cands) if (await mayApproveRequest(cid, w, r, await getLines(r.id))) { n++; v += Number(r.v); }
    req = roles.includes("request_approver") || n > 0 ? { n, v } : null;
  }
  // POs: the purchase approver, or a request approver when the company has no purchase approver (as canDecidePo).
  const po = roles.includes("purchase_approver") || (roles.includes("request_approver") && !await companyHasPurchaseApprover(cid))
    ? await one<any>(`SELECT COUNT(DISTINCT p.id) n, COALESCE(SUM(pl.qty*pl.unit_price*(1+p.vat_rate/100.0)),0) v FROM mr_pos p JOIN mr_po_lines pl ON pl.po_id=p.id
        WHERE p.company_id=? AND p.status='pending_approval'`, cid)
    : null;
  return { requests: req ? { n: Number(req.n), value: Number(req.v) } : null, pos: po ? { n: Number(po.n), value: Number(po.v) } : null };
}

export async function tiles(cid: number) {
  const stale = Number(await setting(cid, "stale_days", "7")) || 7;
  const reqs = await filteredRequests(cid, { from: "2000-01-01", to: "2999-12-31" });
  // Requests with a line waiting for approval, and the value of those lines (estimated prices). The stock check is per line,
  // so a request can wait for approval on one line while another is still being checked.
  const waitingAppr = await one<any>(
    `SELECT COUNT(DISTINCT r.id) n, COALESCE(SUM(l.qty*l.est_price),0) v FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id
     WHERE r.company_id=? AND r.is_draft=0 AND r.closed_at IS NULL AND r.cancelled_at IS NULL AND l.status='pending_approval'`, cid);
  const awaiting = Number(waitingAppr?.n || 0), awaitingValue = Number(waitingAppr?.v || 0);
  // Open requests by age (days since submitted).
  const open = reqs.filter((r) => !OPEN_EXCLUDE.includes(r.status));
  const ageDays = (r: any) => Math.floor((Date.parse(today()) - Date.parse(String(r.submitted_at).slice(0, 10))) / 86400_000);
  const byAge = AGE_BUCKETS.map((b) => ({ ...b, list: open.filter((r) => ageDays(r) >= b.min && ageDays(r) <= b.max) }));
  const staleCutoff = daysAgo(stale);
  const staleList = reqs.filter((r) => !OPEN_EXCLUDE.includes(r.status) && r.submitted_at < staleCutoff);
  const overdue = await overdueTools(cid);
  const low = await lowStock(cid);
  return { awaiting, awaitingValue, stale, staleList, overdue, low, byAge, open };
}

export async function overdueTools(cid: number) {
  return await all<any>(
    `SELECT l.*, r.number req_number, r.site_id, s.name site_name, u.name requester_name FROM mr_request_lines l
     JOIN mr_requests r ON r.id=l.request_id JOIN mr_sites s ON s.id=r.site_id JOIN users u ON u.id=r.requested_by
     WHERE r.company_id=? AND l.status='tools_out' AND l.expected_return < ? ORDER BY l.expected_return`, cid, today(),
  );
}

export async function lowStock(cid: number) {
  return await all<any>(
    `SELECT i.id, i.name, i.unit, i.reorder_level, COALESCE(SUM(sl.qty),0) balance FROM mr_items i
     LEFT JOIN mr_stock_ledger sl ON sl.item_id=i.id WHERE i.company_id=? AND i.hidden=0 AND i.reorder_level > 0
     GROUP BY i.id HAVING balance <= i.reorder_level ORDER BY i.name`, cid,
  );
}

const SPEND_PO = "p.status NOT IN ('cancelled','rejected','pending_approval','draft')";

export async function spend(cid: number, f: ReportFilter) {
  const base = `FROM mr_pos p JOIN mr_po_lines pl ON pl.po_id=p.id JOIN co_suppliers sp ON sp.id=p.supplier_id JOIN mr_sites s ON s.id=p.site_id
     WHERE p.company_id=? AND ${SPEND_PO} AND substr(p.created_at,1,10) BETWEEN ? AND ? ${f.site ? "AND p.site_id=?" : ""}`;
  const args = f.site ? [cid, f.from, f.to, f.site] : [cid, f.from, f.to];
  const amt = "SUM(pl.qty*pl.unit_price*(1+p.vat_rate/100.0))";
  return {
    bySupplier: await all<any>(`SELECT sp.id id, sp.name k, ${amt} amount, COUNT(DISTINCT p.id) pos ${base} GROUP BY sp.id ORDER BY amount DESC`, ...args),
    byProject: await all<any>(`SELECT s.id id, s.name k, ${amt} amount, COUNT(DISTINCT p.id) pos ${base} GROUP BY s.id ORDER BY amount DESC`, ...args),
    byMonth: await all<any>(`SELECT substr(p.created_at,1,7) k, ${amt} amount, COUNT(DISTINCT p.id) pos ${base} GROUP BY k ORDER BY k`, ...args),
  };
}

/** The POs behind a spend bar: same rules and dates as spend(), so the list adds up to the bar. */
export async function spendPoIds(cid: number, f: ReportFilter, supplier?: number): Promise<number[]> {
  return (await all<{ id: number }>(
    `SELECT p.id FROM mr_pos p WHERE p.company_id=? AND ${SPEND_PO} AND substr(p.created_at,1,10) BETWEEN ? AND ?
     ${f.site ? "AND p.site_id=?" : ""} ${supplier ? "AND p.supplier_id=?" : ""}`,
    cid, f.from, f.to, ...(f.site ? [f.site] : []), ...(supplier ? [supplier] : []),
  )).map((r) => r.id);
}

/** Lists opened from a report bar carry report=1 plus the bar's dates, project and supplier. */
export function reportFilterFrom(sp: Record<string, string | undefined>): ReportFilter & { supplier?: number } {
  const d = defaultFilter();
  return { from: sp.from || d.from, to: sp.to || d.to, site: Number(sp.site) || undefined, supplier: Number(sp.supplier) || undefined };
}

export async function supplierHistory(cid: number, f: ReportFilter) {
  return await all<any>(
    `SELECT p.id, p.number, p.status, p.created_at, sp.name supplier, s.name site, SUM(pl.qty*pl.unit_price*(1+p.vat_rate/100.0)) amount
     FROM mr_pos p JOIN mr_po_lines pl ON pl.po_id=p.id JOIN co_suppliers sp ON sp.id=p.supplier_id JOIN mr_sites s ON s.id=p.site_id
     WHERE p.company_id=? AND substr(p.created_at,1,10) BETWEEN ? AND ? ${f.site ? "AND p.site_id=?" : ""}
     GROUP BY p.id ORDER BY sp.name, p.created_at DESC`,
    ...(f.site ? [cid, f.from, f.to, f.site] : [cid, f.from, f.to]),
  );
}

export function countBy<T>(rows: T[], key: (r: T) => string) {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

/** The emailed report (mr_report_html). */
export async function reportHtml(cid: number, forUserId?: number): Promise<string> {
  const company = (await one<any>("SELECT name FROM companies WHERE id=?", cid))?.name || "";
  const t = await tiles(cid);
  const last30 = await spend(cid, { from: daysAgo(30).slice(0, 10), to: today() });
  const spend30 = last30.bySupplier.reduce((s, r) => s + r.amount, 0);
  const newThisWeek = (await filteredRequests(cid, { from: daysAgo(7).slice(0, 10), to: today() })).length;
  const f = defaultFilter();
  const reqs = await filteredRequests(cid, f);
  const sixMonths = await spend(cid, { from: daysAgo(183).slice(0, 10), to: today() });
  const tile = (label: string, v: number | string) =>
    `<td style="border:1px solid #e5e7eb;padding:10px;text-align:center;width:25%"><div style="font-size:22px;font-weight:bold">${v}</div><div style="font-size:12px;color:#6b7280">${esc(label)}</div></td>`;
  const sp = await spend(cid, f);
  const mine = forUserId ? await waitingFor(cid, forUserId) : null;
  const mineParts = mine ? [
    mine.requests ? `<b>${mine.requests.n}</b> request${mine.requests.n === 1 ? "" : "s"} (AED ${money(mine.requests.value)})` : "",
    mine.pos ? `<b>${mine.pos.n}</b> purchase order${mine.pos.n === 1 ? "" : "s"} (AED ${money(mine.pos.value)} incl. VAT)` : "",
  ].filter(Boolean) : [];
  const mineHtml = mineParts.length
    ? `<p style="margin:0 0 10px;padding:10px;background:#fffbeb;border:1px solid #fde68a">Waiting for your approval: ${mineParts.join(" and ")}. ${mine!.requests?.n || mine!.pos?.n ? `<a href="${APP_URL}/approvals">Open the approval queue</a>` : ""}</p>` : "";
  const ageRow = (b: any) => {
    const late = b.min >= t.stale;
    return [late ? `<b style="color:#b91c1c">${esc(b.label)}</b>` : esc(b.label), late && b.list.length ? `<b style="color:#b91c1c">${b.list.length}</b>` : b.list.length,
      esc(b.list.slice(0, 8).map((r: any) => r.number).join(", ") + (b.list.length > 8 ? ` and ${b.list.length - 8} more` : ""))];
  };
  return layout(`Procurement report — ${company}`, `
    ${mineHtml}
    <p style="margin:0 0 10px">Awaiting approval: <b>${t.awaiting}</b> request${t.awaiting === 1 ? "" : "s"} worth <b>AED ${money(t.awaitingValue)}</b> (estimated).</p>
    <p style="margin:0 0 10px">Spend in the last 30 days: <b>AED ${money(spend30)}</b> · New requests this week: <b>${newThisWeek}</b></p>
    <table style="border-collapse:collapse;width:100%"><tr>${tile("Awaiting approval", t.awaiting)}${tile(`Open > ${t.stale} days`, t.staleList.length)}${tile("Tools overdue", t.overdue.length)}${tile("Stock running low", t.low.length)}</tr></table>
    <h3>Open requests by age</h3>${table(["Age", "Requests", "Which"], t.byAge.map(ageRow))}
    <p style="color:#6b7280;font-size:12px;margin-top:4px">Red: older than ${t.stale} days (Settings → Rules).</p>
    <h3>Requests by status (last 90 days)</h3>${table(["Status", "Requests"], countBy(reqs, (r) => REQUEST_STATUS[r.status] || r.status).map(([k, v]) => [esc(k), v]))}
    <h3>Requests by project</h3>${table(["Project", "Requests"], countBy(reqs, (r) => r.site_name).map(([k, v]) => [esc(k), v]))}
    <h3>Requests sitting too long</h3>${t.staleList.length ? table(["Request", "Project", "Status", "Submitted"], t.staleList.map((r) => [esc(r.number), esc(r.site_name), esc(REQUEST_STATUS[r.status]), esc(r.submitted_at)])) : "<p>None.</p>"}
    <h3>Overdue tools</h3>${t.overdue.length ? table(["Tool", "Request", "Who has it", "Due"], t.overdue.map((l) => [esc(l.description), esc(l.req_number), esc(l.requester_name), esc(l.expected_return)])) : "<p>None.</p>"}
    <h3>Spend by supplier (last 90 days)</h3>${sp.bySupplier.length ? table(["Supplier", "POs", "AED incl. VAT"], sp.bySupplier.map((r) => [esc(r.k), r.pos, money(r.amount)])) : "<p>No spend.</p>"}
    <h3>Spend by project</h3>${sp.byProject.length ? table(["Project", "POs", "AED incl. VAT"], sp.byProject.map((r) => [esc(r.k), r.pos, money(r.amount)])) : "<p>No spend.</p>"}
    <h3>Spend by month (last 6 months)</h3>${sixMonths.byMonth.length ? table(["Month", "POs", "AED incl. VAT"], sixMonths.byMonth.map((r) => [esc(r.k), r.pos, money(r.amount)])) : "<p>No spend.</p>"}
    <h3>Stock running low</h3>${t.low.length ? table(["Item", "Balance", "Reorder level"], t.low.map((i) => [esc(i.name), `${qtyFmt(i.balance)} ${esc(i.unit)}`, qtyFmt(i.reorder_level)])) : "<p>None.</p>"}
  `);
}

/** "Report goes to" (comma-separated), else approvers and coordinators. */
export async function reportRecipients(cid: number) {
  const list = (await setting(cid, "report_to")).split(",").map((x) => x.trim()).filter(Boolean);
  if (list.length) return list.map((email) => ({ email, name: email }));
  return [...await usersWithRole(cid, "request_approver"), ...await usersWithRole(cid, "coordinator")];
}

export async function emailReport(cid: number, by?: Sender | null): Promise<string> {
  const company = (await one<any>("SELECT name FROM companies WHERE id=?", cid))?.name || "";
  const html = await reportHtml(cid);
  return await sendToMany(cid, await reportRecipients(cid), `Procurement weekly report — ${company}`, async (p) => (p.id ? await reportHtml(cid, p.id) : html),
    { by, nobody: "nobody is in “Weekly report goes to”, and no approver or coordinator has an email", what: "report",
      files: [{ filename: `Material-Requests-report-${today()}.pdf`, html }] });
}

/** Cron: weekly report, for each company, to its report recipients. */
export async function cronWeeklyReport(): Promise<string[]> {
  const out: string[] = [];
  for (const c of await companies()) out.push(`${c.name}: ${await emailReport(c.id)}`);
  return out;
}

/** Cron: one alert per overdue tool, logged in the request's history. */
export async function cronToolOverdue(): Promise<string[]> {
  const out: string[] = [];
  for (const c of await companies()) {
    for (const l of await overdueTools(c.id)) {
      if (l.overdue_alert_sent) continue;
      const r = await notifyToolOverdue(c.id, l);
      await run("UPDATE mr_request_lines SET overdue_alert_sent=? WHERE id=?", now(), l.id);
      await run(
        "INSERT INTO mr_history (company_id, entity, entity_id, ref, action, note, created_at) VALUES (?,?,?,?,?,?,?)",
        c.id, "request", l.request_id, l.req_number, "Tool overdue alert sent", `${l.description}, due ${l.expected_return}`, now(),
      );
      out.push(`${c.name}: ${l.req_number} ${l.description} — ${r}`);
    }
  }
  return out;
}

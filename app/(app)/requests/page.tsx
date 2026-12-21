import Link from "next/link";
import { Plus, Truck } from "lucide-react";
import { deliveriesToExpect } from "@/lib/automation";
import { receivingSites } from "@/lib/receiving";
import { qtyFmt } from "@/lib/shared";
import { requireCtx } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { filteredRequests, reportFilterFrom } from "@/lib/report";
import { approvableRequests, canApproveRequests, canPage, canDecidePo, canManage, canSeePos, requestProgress, requestStatus, requestRef } from "@/lib/queries";
import { fmtDate, now } from "@/lib/time";
import { Flash, PageHead, ReportScope, Tile } from "@/components/ui";
import { RequestsTable, type ReqDoc, type ReqRow } from "@/components/tables";

export default async function RequestsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const w = ctx.who;
  // Owner/Admin sees every request. Everyone else sees only the requests they raised ("My Requests"),
  // plus a "Waiting for me" tab with requests that need their step now (approve, stock check, issue, tool return).
  const all_ = w.isAdmin;
  const keeper = w.roles.filter((r) => r.role === "store_keeper");
  const keepsAll = keeper.some((r) => r.site_id === null);
  const keeperIds = keeper.map((r) => r.site_id).filter(Boolean) as number[];
  const approver = canApproveRequests(w) || canDecidePo(ctx.cid, w);
  const taskIds = all_ ? [] : [
    ...(approver ? approvableRequests(ctx.cid, w).map((r) => r.id) : []),
    ...(keeper.length || canManage(w)
      ? all<any>(
          `SELECT DISTINCT r.id FROM mr_requests r JOIN mr_request_lines l ON l.request_id=r.id
           WHERE r.company_id=? AND r.is_draft=0 AND l.status IN ('approved_stock_check','in_stock','delivered','tools_out')
           ${canManage(w) || keepsAll ? "" : `AND r.site_id IN (${keeperIds.map(() => "?").join(",") || "0"})`}`,
          ctx.cid, ...(canManage(w) || keepsAll ? [] : keeperIds),
        ).map((r) => r.id)
      : []),
  ];
  // Opened from a History & Reports bar: exactly the requests that bar counts.
  const scope = sp.report === "1" && canPage(w, "reports") ? reportFilterFrom(sp) : null;
  const tab = scope ? "report" : !all_ && sp.tab === "tasks" ? "tasks" : sp.mine === "1" || !all_ ? "mine" : "all";
  const mine = tab === "mine";
  const onlyOwn = !all_ && !taskIds.length;

  let where = "r.company_id=?";
  const args: any[] = [ctx.cid];
  if (scope) {
    const ids = filteredRequests(ctx.cid, { from: scope.from, to: scope.to, site: scope.site }).map((r) => r.id);
    where += ` AND r.id IN (${ids.map(() => "?").join(",") || "0"})`;
    args.push(...ids);
  } else if (tab === "mine") {
    where += " AND r.requested_by=?";
    args.push(w.id);
  } else if (tab === "tasks") {
    where += ` AND r.id IN (${[...new Set(taskIds)].map(() => "?").join(",") || "0"})`;
    args.push(...new Set(taskIds));
  }
  const reqs = all<any>(
    `SELECT r.*, s.name site_name, u.name requester_name FROM mr_requests r JOIN mr_sites s ON s.id=r.site_id
     JOIN users u ON u.id=r.requested_by WHERE ${where} ORDER BY COALESCE(r.submitted_at, r.created_at) DESC LIMIT 2000`, ...args,
  );
  const lines = reqs.length
    ? all<any>(`SELECT request_id, status, qty, est_price, description FROM mr_request_lines WHERE request_id IN (${reqs.map(() => "?").join(",")})`, ...reqs.map((r) => r.id))
    : [];
  // Which requests have a purchase order, and whether one still waits for purchase approval
  const orders = new Map<number, boolean>(all<any>(
    `SELECT l.request_id id, MAX(p.status IN ('draft','pending_approval')) waiting FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id
     JOIN mr_request_lines l ON l.id=pl.request_line_id WHERE p.company_id=? GROUP BY l.request_id`, ctx.cid,
  ).map((o) => [o.id, !!o.waiting]));
  // The papers each request has: its LPOs and GRNs (for people with a role) and GINs
  const docs = new Map<number, ReqDoc[]>();
  const addDocs = (kind: ReqDoc["kind"], found: any[]) => { for (const d of found) (docs.get(d.request_id) || docs.set(d.request_id, []).get(d.request_id)!).push({ kind, id: d.id, number: d.number }); };
  if (canSeePos(w)) {
    addDocs("po", all<any>(`SELECT DISTINCT l.request_id, p.id, p.number FROM mr_pos p JOIN mr_po_lines pl ON pl.po_id=p.id JOIN mr_request_lines l ON l.id=pl.request_line_id
      WHERE p.company_id=? AND p.status NOT IN ('draft','rejected','cancelled') ORDER BY p.id`, ctx.cid));
    addDocs("grn", all<any>(`SELECT DISTINCT l.request_id, g.id, g.number FROM mr_grns g JOIN mr_grn_lines gl ON gl.grn_id=g.id JOIN mr_po_lines pl ON pl.id=gl.po_line_id
      JOIN mr_request_lines l ON l.id=pl.request_line_id WHERE g.company_id=? ORDER BY g.id`, ctx.cid));
  }
  addDocs("gin", all<any>("SELECT request_id, id, number FROM mr_gins WHERE company_id=? ORDER BY id", ctx.cid));
  const by = new Map<number, any[]>();
  for (const l of lines) (by.get(l.request_id) || by.set(l.request_id, []).get(l.request_id)!).push(l);
  const t = now().slice(0, 16);
  const rows: ReqRow[] = reqs.map((r) => {
    const ls = by.get(r.id) || [];
    const status = requestStatus(r, ls);
    const bought = orders.has(r.id) || ls.some((l) => ["pending_approval", "to_buy", "po_raised", "partially_delivered", "delivered"].includes(l.status));
    const p = requestProgress(status, { bought, poWaiting: !!orders.get(r.id) });
    return {
      id: r.id, ref: requestRef(r), site_name: r.site_name, type: r.type, items: ls.map((l) => l.description).join(", "), lines: ls.length,
      requester_name: r.requester_name, required_by: r.required_by, submitted: r.submitted_at || r.created_at,
      value: ls.reduce((s, l) => s + l.qty * l.est_price, 0), status,
      progress: p && { steps: p.steps.map((s) => s.label), at: p.at, next: p.next },
      docs: r.is_draft ? [] : [{ kind: "request" as const, id: r.id, number: requestRef(r) }, ...(docs.get(r.id) || [])],
      overdue: r.required_by < t && !["closed", "cancelled", "rejected", "ready_to_close"].includes(status),
      open: all_ && !["draft", "closed", "cancelled", "rejected"].includes(status),
    };
  }).filter((r) => !(all_ && sp.open === "1") || r.open);
  const n = (...st: string[]) => rows.filter((r) => st.includes(r.status)).length;
  // Deliveries the site should expect (part delivered, overdue, due today or tomorrow), for people who receive goods.
  const expect = !scope && canPage(w, "receiving") ? receivingSites(ctx.cid, w).flatMap((s) => deliveriesToExpect(ctx.cid, s.id)) : [];
  const notClosed = rows.filter((r) => r.open).length;

  return (
    <div>
      <PageHead title={scope ? "Material Requests" : mine ? "My Requests" : tab === "tasks" ? "Waiting for me" : "Material Requests"} sub={scope ? "The requests counted in the report." : mine ? "Requests you raised, with where each one is now." : tab === "tasks" ? "Other people's requests that need your step now: approval, stock check, issue or tool return." : "Every request of this company, from raised to closed."}>
        <Link href="/requests/new" className="btn btn-primary"><Plus className="size-4" aria-hidden />New request (MRF)</Link>
      </PageHead>
      <Flash sp={sp} />
      {scope && <ReportScope back={sp.back} all="/requests" parts={[scope.site ? one<any>("SELECT name FROM mr_sites WHERE id=? AND company_id=?", scope.site, ctx.cid)?.name || "" : "All projects", `${fmtDate(scope.from)} – ${fmtDate(scope.to)}`]} />}
      {!scope && !onlyOwn && (
        <nav aria-label="Which requests" className="mb-4 inline-flex rounded-lg bg-slate-100 p-1 text-sm font-medium">
          {all_ ? (
            <Link href="/requests" aria-current={tab === "all" ? "page" : undefined} className={`rounded-md px-3 py-1.5 ${tab === "all" ? "bg-white text-slate-900 shadow-xs" : "text-slate-600 hover:text-slate-900"}`}>All requests</Link>
          ) : null}
          <Link href="/requests?mine=1" aria-current={mine ? "page" : undefined} className={`rounded-md px-3 py-1.5 ${mine ? "bg-white text-slate-900 shadow-xs" : "text-slate-600 hover:text-slate-900"}`}>My requests</Link>
          {!all_ ? (
            <Link href="/requests?tab=tasks" aria-current={tab === "tasks" ? "page" : undefined} className={`rounded-md px-3 py-1.5 ${tab === "tasks" ? "bg-white text-slate-900 shadow-xs" : "text-slate-600 hover:text-slate-900"}`}>
              Waiting for me <span className="ml-1 rounded-full bg-indigo-100 px-1.5 text-xs text-indigo-700">{new Set(taskIds).size}</span>
            </Link>
          ) : null}
        </nav>
      )}
      {!scope && all_ && (
        <Link href={sp.open === "1" ? "/requests" : "/requests?open=1"}
          className={`mb-4 flex items-center gap-3 rounded-xl px-4 py-3 ring-1 transition ${notClosed ? "bg-rose-50 ring-rose-200 hover:bg-rose-100" : "bg-emerald-50 ring-emerald-200"}`}>
          <span className={`size-3 shrink-0 rounded-full ${notClosed ? "blink bg-rose-500" : "bg-emerald-500"}`} aria-hidden />
          <span className="text-sm font-medium text-slate-900">
            {notClosed ? <><b>{notClosed}</b> request{notClosed === 1 ? " is" : "s are"} not closed yet</> : "Every request is closed"}
          </span>
          {notClosed > 0 && <span className="ml-auto text-sm font-medium text-rose-700">{sp.open === "1" ? "Show all requests" : "Show only these"} →</span>}
        </Link>
      )}
      {expect.length > 0 && (
        <section className="card mb-4 space-y-2" aria-labelledby="expect-h" data-testid="deliveries-to-expect">
          <div className="flex items-center gap-2">
            <Truck className="size-5 text-amber-600" aria-hidden />
            <h2 id="expect-h" className="text-[15px] font-semibold text-slate-900">Deliveries to expect</h2>
            <Link href="/receiving" className="ml-auto text-sm font-medium text-indigo-600 hover:text-indigo-800">Receiving →</Link>
          </div>
          <ul className="divide-y divide-slate-100 text-sm">
            {expect.slice(0, 6).map((p) => (
              <li key={p.id} className="py-2">
                <Link href={`/receiving?gate=${encodeURIComponent(p.number)}`} className="block hover:bg-slate-50">
                  <span className="font-semibold text-slate-900">{p.number}</span> · {p.supplier_name}
                  <span className={`ml-2 rounded-full px-2 py-0.5 text-xs font-medium ${p.deliveries > 0 || p.overdue ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-700"}`}>{p.why}</span>
                  <span className="block text-slate-600">Still to come: {p.open.map((l: any) => `${qtyFmt(l.rest)} ${l.unit} ${l.description}`).join(", ")}</span>
                </Link>
              </li>
            ))}
          </ul>
          {expect.length > 6 && <p className="text-xs text-slate-500">And {expect.length - 6} more on the Receiving page.</p>}
        </section>
      )}
      {!scope && <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="Waiting for stock check" value={n("approved_stock_check")} href="/requests?status=approved_stock_check" />
        <Tile label="Waiting for approval to buy" value={n("pending_approval")} href="/requests?status=pending_approval" />
        <Tile label="To buy or on order" value={n("to_buy", "po_raised", "partially_delivered")} href="/requests?status=to_buy" />
        <Tile label="Ready to issue" value={n("in_stock", "delivered")} href="/requests?status=in_stock" note={n("tools_out") ? `${n("tools_out")} tool request(s) out on site` : undefined} />
      </div>}
      <RequestsTable key={`${sp.status || "all"}-${tab}-${sp.open || ""}-${scope ? `${scope.from}-${scope.to}-${scope.site}` : ""}`} rows={rows} initialStatus={sp.status} />
    </div>
  );
}

import Link from "next/link";
import { Plus, Truck } from "lucide-react";
import { deliveriesToExpect } from "@/lib/automation";
import { receivingSites } from "@/lib/receiving";
import { qtyFmt } from "@/lib/shared";
import { requireCtx } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { filteredRequests, reportFilterFrom } from "@/lib/report";
import { redirect } from "next/navigation";
import { accountsOnly, canRaise, approvableRequests, canApproveRequests, canPage, canDecidePo, canManage, canSeeLpo, canSeePos, isStoreKeeper, requestProgress, requestStatus, requestRef } from "@/lib/queries";
import { fmtDate, now } from "@/lib/time";
import { AlertBar, BottomAction, Flash, PageHead, ReportScope, Segments, Tile } from "@/components/ui";
import { RequestsTable, type ReqDoc, type ReqRow } from "@/components/tables";

export default async function RequestsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const w = ctx.who;
  // Owner/Admin sees every request. Everyone else sees only the requests they raised ("My Requests"),
  // plus a "Waiting for me" tab with requests that need their step now (approve, stock check, issue, tool return).
  // Accounts people start on their own page (they can still open My Requests from a link).
  if (accountsOnly(w) && !Object.keys(sp).length) redirect("/accounts");
  const all_ = w.isAdmin;
  // Store work (Store Keeper role, or the Receiving / Issue to Site page): only at the stores they keep.
  const keeperIds = isStoreKeeper(w) || canManage(w) ? (await receivingSites(ctx.cid, w)).map((s) => s.id) : [];
  const approver = canApproveRequests(w) || await canDecidePo(ctx.cid, w);
  const taskIds = all_ ? [] : [
    ...(approver ? (await approvableRequests(ctx.cid, w)).map((r) => r.id) : []),
    ...(keeperIds.length
      ? (await all<any>(
          `SELECT DISTINCT r.id FROM mr_requests r JOIN mr_request_lines l ON l.request_id=r.id
           WHERE r.company_id=? AND r.is_draft=0 AND r.closed_at IS NULL AND (l.status IN ('approved_stock_check','in_stock','delivered','tools_out')
             OR (l.status='partially_delivered' AND l.is_tool=0 AND COALESCE(l.received_qty,0) > COALESCE(l.issued_qty,0)))
           AND r.site_id IN (${keeperIds.map(() => "?").join(",")})`,
          ctx.cid, ...keeperIds,
        )).map((r) => r.id)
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
    const ids = (await filteredRequests(ctx.cid, { from: scope.from, to: scope.to, site: scope.site })).map((r) => r.id);
    where += ` AND r.id IN (${ids.map(() => "?").join(",") || "0"})`;
    args.push(...ids);
  } else if (tab === "mine") {
    where += " AND r.requested_by=?";
    args.push(w.id);
  } else if (tab === "tasks") {
    where += ` AND r.id IN (${[...new Set(taskIds)].map(() => "?").join(",") || "0"})`;
    args.push(...new Set(taskIds));
  }
  const reqs = await all<any>(
    `SELECT r.*, s.name site_name, u.name requester_name FROM mr_requests r JOIN mr_sites s ON s.id=r.site_id
     JOIN users u ON u.id=r.requested_by WHERE ${where} ORDER BY COALESCE(r.submitted_at, r.created_at) DESC LIMIT 2000`, ...args,
  );
  const lines = reqs.length
    ? await all<any>(`SELECT request_id, status, description FROM mr_request_lines WHERE request_id IN (${reqs.map(() => "?").join(",")})`, ...reqs.map((r) => r.id))
    : [];
  // Which requests have a purchase order, and whether one still waits for purchase approval
  const orders = new Map<number, boolean>((await all<any>(
    `SELECT l.request_id id, MAX(p.status IN ('draft','pending_approval')) waiting FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id
     JOIN mr_request_lines l ON l.id=pl.request_line_id WHERE p.company_id=? GROUP BY l.request_id`, ctx.cid,
  )).map((o) => [o.id, !!o.waiting]));
  // The papers each request has: its LPOs and GRNs (for people with a role) and GINs
  const docs = new Map<number, ReqDoc[]>();
  const addDocs = (kind: ReqDoc["kind"], found: any[]) => { for (const d of found) (docs.get(d.request_id) || docs.set(d.request_id, []).get(d.request_id)!).push({ kind, id: d.id, number: d.number }); };
  if (canSeePos(w) || isStoreKeeper(w)) {
    if (canSeeLpo(w)) addDocs("po", await all<any>(`SELECT DISTINCT l.request_id, p.id, p.number FROM mr_pos p JOIN mr_po_lines pl ON pl.po_id=p.id JOIN mr_request_lines l ON l.id=pl.request_line_id
      WHERE p.company_id=? AND p.status NOT IN ('draft','rejected','cancelled') ORDER BY p.id`, ctx.cid));
    if (canSeePos(w)) addDocs("grn", await all<any>(`SELECT DISTINCT l.request_id, g.id, g.number FROM mr_grns g JOIN mr_grn_lines gl ON gl.grn_id=g.id JOIN mr_po_lines pl ON pl.id=gl.po_line_id
      JOIN mr_request_lines l ON l.id=pl.request_line_id WHERE g.company_id=? ORDER BY g.id`, ctx.cid));
  }
  addDocs("gin", await all<any>("SELECT request_id, id, number FROM mr_gins WHERE company_id=? ORDER BY id", ctx.cid));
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
      status,
      progress: p && { steps: p.steps.map((s) => s.label), at: p.at, next: p.next },
      docs: r.is_draft ? [] : [{ kind: "request" as const, id: r.id, number: requestRef(r) }, ...(docs.get(r.id) || [])],
      overdue: r.required_by < t && !["closed", "cancelled", "rejected", "ready_to_close"].includes(status),
      open: all_ && !["draft", "closed", "cancelled", "rejected"].includes(status),
    };
  }).filter((r) => !(all_ && sp.open === "1") || r.open);
  const n = (...st: string[]) => rows.filter((r) => st.includes(r.status)).length;
  // Deliveries the site should expect (part delivered, overdue, due today or tomorrow), for people who receive goods.
  const expect: Awaited<ReturnType<typeof deliveriesToExpect>> = [];
  if (!scope && canPage(w, "receiving")) for (const s of await receivingSites(ctx.cid, w)) expect.push(...await deliveriesToExpect(ctx.cid, s.id));
  const notClosed = rows.filter((r) => r.open).length;

  return (
    <div>
      <PageHead title={scope ? "Requests" : mine ? "My Requests" : tab === "tasks" ? "Waiting for me" : "Requests"} sub={scope ? "The requests counted in the report." : mine ? "Requests you raised." : tab === "tasks" ? "Requests that need your step now." : "Every request, from raised to closed."}>
        {canRaise(w) && <Link href="/requests/new" className="btn btn-primary max-lg:hidden"><Plus className="size-4" aria-hidden />New request (MRF)</Link>}
      </PageHead>
      <Flash sp={sp} />
      {scope && <ReportScope back={sp.back} all="/requests" parts={[scope.site ? (await one<any>("SELECT name FROM mr_sites WHERE id=? AND company_id=?", scope.site, ctx.cid))?.name || "" : "All projects", `${fmtDate(scope.from)} – ${fmtDate(scope.to)}`]} />}
      {!scope && !onlyOwn && (
        <Segments label="Which requests" items={[
          ...(all_ ? [{ href: "/requests", label: "All", active: tab === "all" && sp.open !== "1" }] : []),
          ...(all_ ? [{ href: "/requests?open=1", label: "Not closed", active: tab === "all" && sp.open === "1", count: notClosed }] : []),
          { href: "/requests?mine=1", label: all_ ? "Mine" : "My requests", active: mine },
          ...(!all_ ? [{ href: "/requests?tab=tasks", label: "Waiting for me", active: tab === "tasks", count: new Set(taskIds).size }] : []),
        ]} />
      )}
      {!scope && all_ && notClosed > 0 && sp.open !== "1" && (
        <AlertBar href="/requests?open=1">{notClosed} request{notClosed === 1 ? " is" : "s are"} not closed yet</AlertBar>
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
      {!scope && <div className="mb-6 grid grid-cols-2 gap-4 max-lg:hidden lg:grid-cols-4">
        <Tile label="Waiting for stock check" value={n("approved_stock_check")} href="/requests?status=approved_stock_check" />
        <Tile label="Waiting for approval to buy" value={n("pending_approval")} href="/requests?status=pending_approval" />
        <Tile label="To buy or on order" value={n("to_buy", "po_raised", "partially_delivered")} href="/requests?status=to_buy" />
        <Tile label="Ready to issue" value={n("in_stock", "delivered")} href="/requests?status=in_stock" note={n("tools_out") ? `${n("tools_out")} tool request(s) out on site` : undefined} />
      </div>}
      <RequestsTable key={`${sp.status || "all"}-${tab}-${sp.open || ""}-${scope ? `${scope.from}-${scope.to}-${scope.site}` : ""}`} rows={rows} initialStatus={sp.status} />
      {canRaise(w) && !scope && <BottomAction href="/requests/new"><Plus className="size-5" aria-hidden />New request</BottomAction>}
    </div>
  );
}

import Link from "next/link";
import { Plus } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { has, requestStatus, requestRef, seesAll } from "@/lib/queries";
import { now } from "@/lib/time";
import { Flash, PageHead, Tile } from "@/components/ui";
import { RequestsTable, type ReqRow } from "@/components/tables";

export default async function RequestsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const w = ctx.who;
  const all_ = seesAll(w) || has(w, "reports");
  const keeperSites = w.roles.filter((r) => r.role === "store_keeper");
  const keepsAll = keeperSites.some((r) => r.site_id === null);
  const keeperIds = keeperSites.map((r) => r.site_id).filter(Boolean) as number[];

  let where = "r.company_id=?";
  const args: any[] = [ctx.cid];
  if (!all_ && !keeperSites.length) {
    where += " AND r.requested_by=?";
    args.push(w.id);
  } else if (!all_) {
    // store keepers: their own, plus submitted requests of their store(s)
    where += keepsAll ? " AND (r.requested_by=? OR r.is_draft=0)" : ` AND (r.requested_by=? OR (r.is_draft=0 AND r.site_id IN (${keeperIds.map(() => "?").join(",") || "0"})))`;
    args.push(w.id, ...(keepsAll ? [] : keeperIds));
  }
  const onlyOwn = !all_ && !keeperSites.length;
  const mine = onlyOwn || sp.mine === "1";
  if (mine && !onlyOwn) {
    where += " AND r.requested_by=?";
    args.push(w.id);
  }
  const reqs = all<any>(
    `SELECT r.*, s.name site_name, u.name requester_name FROM mr_requests r JOIN mr_sites s ON s.id=r.site_id
     JOIN users u ON u.id=r.requested_by WHERE ${where} ORDER BY COALESCE(r.submitted_at, r.created_at) DESC LIMIT 2000`, ...args,
  );
  const lines = reqs.length
    ? all<any>(`SELECT request_id, status, qty, est_price, description FROM mr_request_lines WHERE request_id IN (${reqs.map(() => "?").join(",")})`, ...reqs.map((r) => r.id))
    : [];
  const by = new Map<number, any[]>();
  for (const l of lines) (by.get(l.request_id) || by.set(l.request_id, []).get(l.request_id)!).push(l);
  const t = now().slice(0, 16);
  const rows: ReqRow[] = reqs.map((r) => {
    const ls = by.get(r.id) || [];
    const status = requestStatus(r, ls);
    return {
      id: r.id, ref: requestRef(r), site_name: r.site_name, type: r.type, items: ls.map((l) => l.description).join(", "), lines: ls.length,
      requester_name: r.requester_name, required_by: r.required_by, submitted: r.submitted_at || r.created_at,
      value: ls.reduce((s, l) => s + l.qty * l.est_price, 0), status,
      overdue: r.required_by < t && !["closed", "cancelled", "rejected", "ready_to_close"].includes(status),
    };
  });
  const n = (...st: string[]) => rows.filter((r) => st.includes(r.status)).length;

  return (
    <div>
      <PageHead title={mine ? "My Requests" : "Material Requests"} sub={mine ? "Requests you raised, with where each one is now." : all_ ? "Every request of this company, from raised to closed." : "Your requests and your store's submitted requests."}>
        <Link href="/requests/new" className="btn btn-primary"><Plus className="size-4" aria-hidden />New request (MRF)</Link>
      </PageHead>
      <Flash sp={sp} />
      {!onlyOwn && (
        <nav aria-label="Which requests" className="mb-4 inline-flex rounded-lg bg-slate-100 p-1 text-sm font-medium">
          <Link href="/requests" aria-current={!mine ? "page" : undefined} className={`rounded-md px-3 py-1.5 ${!mine ? "bg-white text-slate-900 shadow-xs" : "text-slate-600 hover:text-slate-900"}`}>{all_ ? "All requests" : "My store"}</Link>
          <Link href="/requests?mine=1" aria-current={mine ? "page" : undefined} className={`rounded-md px-3 py-1.5 ${mine ? "bg-white text-slate-900 shadow-xs" : "text-slate-600 hover:text-slate-900"}`}>My requests</Link>
        </nav>
      )}
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="Waiting for approval" value={n("pending_approval")} href="/requests?status=pending_approval" />
        <Tile label="Waiting for stock check" value={n("approved_stock_check")} href="/requests?status=approved_stock_check" />
        <Tile label="To buy or on order" value={n("to_buy", "po_raised", "partially_delivered")} href="/requests?status=to_buy" />
        <Tile label="Ready to issue" value={n("in_stock", "delivered")} href="/requests?status=in_stock" note={n("tools_out") ? `${n("tools_out")} tool request(s) out on site` : undefined} />
      </div>
      <RequestsTable key={`${sp.status || "all"}-${mine}`} rows={rows} initialStatus={sp.status} />
    </div>
  );
}

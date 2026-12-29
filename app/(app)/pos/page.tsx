import Link from "next/link";
import { redirect } from "next/navigation";
import { MessageSquareText, Plus, Send, ShoppingCart } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { canReports, canSeePos, poCanEdit, canPage, NO_PAGE, unsentPos, unsentText } from "@/lib/queries";
import { spendPoIds, reportFilterFrom } from "@/lib/report";
import { money } from "@/lib/shared";
import { fmtDate } from "@/lib/time";
import { BottomAction, Flash, PageHead, ReportScope } from "@/components/ui";
import { PosTable, type PoRow } from "@/components/tables";

export default async function PosPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "pos")) redirect(NO_PAGE);
  const sp = await searchParams;
  // Opened from a spend bar on History & Reports: exactly the POs that bar adds up.
  const scope = sp.report === "1" && canPage(ctx.who, "reports") ? reportFilterFrom(sp) : null;
  const ids = scope ? await spendPoIds(ctx.cid, scope, scope.supplier) : [];
  const pos = await all<any>(
    `SELECT p.*, s.name site_name, sp.name supplier_name, u.name created_by_name,
       (SELECT SUM(qty*unit_price) FROM mr_po_lines WHERE po_id=p.id) total,
       (SELECT GROUP_CONCAT(DISTINCT r.number) FROM mr_po_lines pl JOIN mr_request_lines l ON l.id=pl.request_line_id JOIN mr_requests r ON r.id=l.request_id WHERE pl.po_id=p.id) req_numbers
     FROM mr_pos p JOIN mr_sites s ON s.id=p.site_id JOIN co_suppliers sp ON sp.id=p.supplier_id JOIN users u ON u.id=p.created_by
     WHERE p.company_id=? ${scope ? `AND p.id IN (${ids.map(() => "?").join(",") || "0"})` : ""} ORDER BY p.id DESC`, ctx.cid, ...ids,
  );
  const rows: PoRow[] = pos.map((p) => ({
    id: p.id, number: p.number, created_at: p.created_at, supplier_name: p.supplier_name, site_name: p.site_name, created_by_name: p.created_by_name,
    grand: Math.round((p.total || 0) * (1 + p.vat_rate / 100) * 100) / 100, payment_ref: p.payment_ref || "", status: p.status, requests: p.req_numbers ? String(p.req_numbers).split(",").join(", ") : "",
  }));
  const toBuy = await all<any>(
    `SELECT s.id, s.name, COUNT(*) n FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id JOIN mr_sites s ON s.id=r.site_id
     WHERE r.company_id=? AND l.status='to_buy' GROUP BY s.id`, ctx.cid,
  );
  // Saved but not with the supplier: nothing is ordered yet, although the lines left the "to buy" list.
  const unsent = !scope && poCanEdit(ctx.who) ? await unsentPos(ctx.cid) : [];
  return (
    <div>
      <PageHead title="Purchase Orders" sub="Orders to suppliers. They are emailed to the supplier.">
        {poCanEdit(ctx.who) && <Link href="/pos/chat" className="btn"><MessageSquareText className="size-4" aria-hidden />LPO by chat</Link>}
        {poCanEdit(ctx.who) && <Link href="/pos/new" className="btn btn-primary max-lg:hidden"><Plus className="size-4" aria-hidden />New PO</Link>}
      </PageHead>
      <Flash sp={sp} />
      {scope && <ReportScope back={sp.back} all="/pos" parts={[
        scope.supplier ? (await one<any>("SELECT name FROM co_suppliers WHERE id=? AND company_id=?", scope.supplier, ctx.cid))?.name || "" : "",
        scope.site ? (await one<any>("SELECT name FROM mr_sites WHERE id=? AND company_id=?", scope.site, ctx.cid))?.name || "" : "All projects",
        `${fmtDate(scope.from)} – ${fmtDate(scope.to)}`, `AED ${money(rows.reduce((s, r) => s + r.grand, 0))}`]} />}
      {!scope && toBuy.length > 0 && poCanEdit(ctx.who) && (
        <div className="card mb-6 flex flex-wrap items-center gap-3 bg-gradient-to-r from-indigo-50 to-white">
          <span className="flex size-9 items-center justify-center rounded-lg bg-indigo-600 text-white"><ShoppingCart className="size-4" aria-hidden /></span>
          <div className="mr-auto">
            <div className="text-sm font-semibold text-slate-900">Waiting to be bought</div>
            <div className="text-[13px] text-slate-600">Items not in stock, approved to buy. Raise an LPO per site: it is emailed to the supplier straight away.</div>
          </div>
          {toBuy.map((t) => <Link key={t.id} href={`/pos/new?site=${t.id}`} className="btn btn-sm">{t.name}: {t.n} line(s) → raise PO</Link>)}
        </div>
      )}
      {unsent.length > 0 && (
        <div className="card mb-6 flex flex-wrap items-center gap-3 bg-gradient-to-r from-amber-50 to-white">
          <span className="flex size-9 items-center justify-center rounded-lg bg-amber-500 text-white"><Send className="size-4" aria-hidden /></span>
          <div className="mr-auto">
            <div className="text-sm font-semibold text-slate-900">{unsent.length} {unsentText(unsent.length)}</div>
            <div className="text-[13px] text-slate-600">The supplier does not have {unsent.length === 1 ? "it" : "them"} yet. Open {unsent.length === 1 ? "it" : "each one"} and send it.</div>
          </div>
          {unsent.slice(0, 6).map((p) => <Link key={p.id} href={`/pos/${p.id}`} className="btn btn-sm">{p.number} · {p.mail_failed ? "email failed" : p.status === "draft" ? "draft" : "ready to send"}</Link>)}
          {unsent.length > 6 && <span className="text-[13px] text-slate-600">and {unsent.length - 6} more in the list below</span>}
        </div>
      )}
      <PosTable key={scope ? JSON.stringify(scope) : "all"} rows={rows} />
      {poCanEdit(ctx.who) && <BottomAction href="/pos/new"><Plus className="size-5" aria-hidden />New PO</BottomAction>}
    </div>
  );
}

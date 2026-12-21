import Link from "next/link";
import { decidePoAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { redirect } from "next/navigation";
import { approvableRequests, canApproveRequests, canDecidePo, canPage, NO_PAGE, getLines, getPoLines, poTotals, requestRef, setting, toolLimit } from "@/lib/queries";
import { REQUEST_TYPE, money } from "@/lib/shared";
import { fmtDateTime } from "@/lib/time";
import { Empty, Flash, PageHead } from "@/components/ui";
import ApproveForm from "@/components/ApproveForm";

export default async function ApprovalsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const w = ctx.who;
  if (!canPage(w, "approvals")) redirect(NO_PAGE);
  const selfOk = setting(ctx.cid, "allow_self_approve") === "1";
  const reqs = approvableRequests(ctx.cid, w);
  const pos = canDecidePo(ctx.cid, w)
    ? all<any>(
        `SELECT p.*, s.name site_name, sp.name supplier_name, u.name created_by_name FROM mr_pos p JOIN mr_sites s ON s.id=p.site_id
         JOIN co_suppliers sp ON sp.id=p.supplier_id JOIN users u ON u.id=p.created_by WHERE p.company_id=? AND p.status='pending_approval' ORDER BY p.created_at`, ctx.cid,
      )
    : [];
  return (
    <div className="space-y-6">
      <PageHead title="Approval Queue" sub="Items the store does not have (after the stock check), waiting for your approval to buy — the only approval. Below: direct purchases (no request) waiting for purchase approval." />
      <Flash sp={sp} />
      {(canApproveRequests(w) || reqs.length > 0) && (
        <section>
          <h2 className="mb-3 text-[15px] font-semibold text-slate-900">Approval to buy — not in stock ({reqs.length})</h2>
          {!reqs.length ? <Empty>Nothing is waiting for approval to buy.</Empty> : (
            <div className="space-y-4">
              {reqs.map((r) => {
                const own = r.requested_by === w.id && !selfOk;
                return (
                  <div key={r.id} className="card">
                    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <Link href={`/requests/${r.id}`} className="link font-semibold">{requestRef(r)}</Link>
                        <span className="ml-2 text-sm text-slate-600">{r.site_name} · {REQUEST_TYPE[r.type]} · by {r.requester_name} · needed {fmtDateTime(r.required_by)}</span>
                      </div>
                      <span className="text-xs text-slate-500">submitted {fmtDateTime(r.submitted_at)}</span>
                    </div>
                    {own ? <p className="text-sm text-slate-600">You raised this request, so another request approver decides.</p>
                      : <ApproveForm requestId={r.id} lines={getLines(r.id)} back="/approvals" />}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
      {canDecidePo(ctx.cid, w) && (
        <section>
          <h2 className="mb-3 text-[15px] font-semibold text-slate-900">Purchases ({pos.length})</h2>
          {!pos.length ? <Empty>No PO is waiting for purchase approval.</Empty> : (
            <div className="card-flush overflow-x-auto">
              <table className="tbl tbl-stack">
                <thead><tr><th>LPO</th><th>Supplier</th><th>Project</th><th>Raised by</th><th className="text-right">AED incl. VAT</th><th>Decide</th></tr></thead>
                <tbody>
                  {pos.map((p) => (
                    <tr key={p.id}>
                      <td><Link href={`/pos/${p.id}`} className="link font-medium">{p.number}</Link></td>
                      <td>{p.supplier_name}</td><td>{p.site_name}</td><td>{p.created_by_name}</td>
                      <td className="text-right tabular-nums">{money(poTotals(getPoLines(p.id), p.vat_rate).grand)}</td>
                      <td className="flex gap-2">
                        <form action={decidePoAction}><input type="hidden" name="id" value={p.id} /><input type="hidden" name="decision" value="approve" /><input type="hidden" name="back" value="/approvals" />
                          <button className="btn btn-success btn-sm" type="submit">Approve purchase</button></form>
                        <form action={decidePoAction} data-confirm={`Reject ${p.number}? Whoever raised it is told why.`} data-confirm-title="Reject purchase" data-confirm-ok="Reject" data-confirm-tone="danger" data-confirm-reason="required">
                          <input type="hidden" name="id" value={p.id} /><input type="hidden" name="decision" value="reject" /><input type="hidden" name="back" value="/approvals" />
                          <button className="btn btn-sm" type="submit">Reject</button></form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

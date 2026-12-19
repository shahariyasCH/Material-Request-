import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { decidePoAction, paymentAction, poTransitionAction, resendPoEmailAction, submitPoDraftAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import PdfButton from "@/components/PdfButton";
import { lpoHtml } from "@/lib/lpo";
import { canDecidePo, canLogPayment, canReports, canSeePos, companyHasPurchaseApprover, getPo, getPoLines, history, keepsSite, poCanEdit, usersWithRole, canPage, NO_PAGE } from "@/lib/queries";
import { qtyFmt } from "@/lib/shared";
import { fmtDateTime } from "@/lib/time";
import { Badge, Dl, Flash, HistoryTable, PageHead } from "@/components/ui";

function Transition({ id, to, label, confirm, tone, reason }: { id: number; to: string; label: string; confirm?: string; tone?: string; reason?: string }) {
  return (
    <form action={poTransitionAction} {...(confirm ? { "data-confirm": confirm, "data-confirm-title": label, "data-confirm-ok": label, "data-confirm-tone": tone, "data-confirm-reason": reason } : {})}>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="to" value={to} />
      <button className={`btn ${tone === "danger" ? "" : "btn-primary"}`} type="submit">{label}</button>
    </form>
  );
}

export default async function PoPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "pos") && !(canPage(ctx.who, "approvals") && canDecidePo(ctx.cid, ctx.who))) redirect(NO_PAGE);
  const { id } = await params;
  const sp = await searchParams;
  const po = getPo(Number(id), ctx.cid);
  if (!po) notFound();
  const w = ctx.who;
  const lines = getPoLines(po.id);
  const edit = poCanEdit(w);
  const received = lines.reduce((s: number, l: any) => s + Number(l.received_qty), 0);
  const grns = all<any>("SELECT g.*, u.name received_by_name FROM mr_grns g JOIN users u ON u.id=g.received_by WHERE g.po_id=? ORDER BY g.id", po.id);
  const grnLines = all<any>("SELECT gl.*, pl.description, pl.unit FROM mr_grn_lines gl JOIN mr_po_lines pl ON pl.id=gl.po_line_id WHERE pl.po_id=?", po.id);
  const requests = [...new Map(lines.filter((l: any) => l.request_id).map((l: any) => [l.request_id, l.req_number])).entries()];
  const directLines = lines.filter((l: any) => !l.request_line_id).length;
  const s = po.status;
  // Who decides this purchase, so someone without the button knows who it is waiting for
  const deciders = s === "pending_approval" && !canDecidePo(ctx.cid, w)
    ? usersWithRole(ctx.cid, companyHasPurchaseApprover(ctx.cid) ? "purchase_approver" : "request_approver") : [];

  return (
    <div className="space-y-6">
      <PageHead title={<span className="flex items-center gap-3">{po.number} <Badge status={s} kind="po" /></span>}
        sub={`${po.supplier_name} · deliver to ${po.site_name} · raised by ${po.created_by_name} ${fmtDateTime(po.created_at)}`}>
        <Link href={`/print/po/${po.id}`} target="_blank" className="btn">Print LPO</Link>
        <a href={`/api/pdf/po/${po.id}`} target="_blank" className="btn">PDF</a>
        {edit && ["draft", "pending_approval", "rejected", "approved"].includes(s) && <Link href={`/pos/${po.id}/edit`} className="btn">{s === "draft" ? "Edit draft" : "Edit PO"}</Link>}
        {edit && s === "draft" && (
          <form action={submitPoDraftAction}><input type="hidden" name="id" value={po.id} /><button className="btn btn-primary" type="submit">Submit for purchase approval</button></form>
        )}
        {edit && s === "pending_approval" && (
          <form action={resendPoEmailAction} data-confirm="Email the purchase approvers again with new Approve / Reject buttons. The buttons in older emails stop working." data-confirm-title="Send approval email again" data-confirm-ok="Send again">
            <input type="hidden" name="id" value={po.id} /><button className="btn" type="submit">Send again</button>
          </form>
        )}
        {canDecidePo(ctx.cid, w) && s === "pending_approval" && (
          <>
            <form action={decidePoAction}><input type="hidden" name="id" value={po.id} /><input type="hidden" name="decision" value="approve" /><button className="btn btn-success" type="submit">Approve purchase</button></form>
            <form action={decidePoAction} data-confirm="Whoever raised it is told why." data-confirm-title={`Reject ${po.number}?`} data-confirm-ok="Reject purchase" data-confirm-tone="danger" data-confirm-reason="required">
              <input type="hidden" name="id" value={po.id} /><input type="hidden" name="decision" value="reject" /><button className="btn" type="submit">Reject purchase</button></form>
          </>
        )}
        {edit && s === "approved" && <Transition id={po.id} to="sent" label="Mark sent to supplier" />}
        {edit && s === "sent" && <Transition id={po.id} to="confirmed" label="Supplier confirmed" />}
        {keepsSite(w, po.site_id) && ["approved", "sent", "confirmed", "partially_delivered"].includes(s) && <Link href={`/pos/${po.id}/receive`} className="btn btn-primary">Receive goods (GRN)</Link>}
        {edit && ["partially_delivered", "fully_delivered"].includes(s) && (
          <Transition id={po.id} to="closed" label="Close PO" confirm={s === "partially_delivered" ? "Received lines become Delivered; lines with nothing received are Cancelled." : "Close this PO?"} />
        )}
        {edit && ["draft", "pending_approval", "rejected", "approved", "sent", "confirmed"].includes(s) && received === 0 && (
          <Transition id={po.id} to="cancelled" label="Cancel PO" confirm="Its lines go back to “Approved – to buy”." tone="danger" reason="optional" />
        )}
      </PageHead>
      <Flash sp={sp} />
      {s === "draft" && (
        <div role="note" className="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-700 ring-1 ring-slate-900/10">
          This PO is a <b>draft</b>. Nobody has been emailed. Check it, then press <b>Submit for purchase approval</b>.
        </div>
      )}
      {s === "pending_approval" && !canDecidePo(ctx.cid, w) && (
        <div role="note" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-600/20">
          Waiting for purchase approval by <b>{deciders.map((d) => d.name).join(", ") || "nobody yet"}</b>{deciders.length ? ", who was emailed" : ""}.
          {" "}Only the purchase approver can approve purchases{w.isAdmin ? <>: change who that is in <Link className="link" href="/settings">Settings → Access &amp; roles</Link></> : ""}.
        </div>
      )}

      <section className="card">
        <Dl items={[
          ["Supplier", <span key="s"><Link className="link" href={`/suppliers/${po.supplier_id}`}>{po.supplier_name}</Link>{po.supplier_phone ? ` · ${po.supplier_phone}` : ""}</span>], ["Deliver to", `${po.site_name} (${po.store_name})`],
          ["Requests", <span key="r">{requests.map(([rid, num], i) => <span key={rid}>{i ? ", " : ""}<Link className="link" href={`/requests/${rid}`}>{num}</Link></span>)}{directLines ? <span className="text-slate-600">{requests.length ? " · " : ""}{directLines} line{directLines === 1 ? "" : "s"} bought directly (no request), into stock</span> : null}</span>],
          ["Payment terms", po.payment_terms], ["Delivery date", po.delivery_date], ["Contact person", po.contact_person],
          ["Quotation", po.quotation_ref ? `${po.quotation_ref}${po.quotation_date ? ` (${po.quotation_date})` : ""}` : ""], ["Notes", po.notes],
          ["Purchase decision", po.decided_at ? `${s === "rejected" ? "Rejected" : "Approved"} by ${po.decided_by_name} ${fmtDateTime(po.decided_at)}` : "Waiting"],
          ["Rejection reason", po.reject_reason], ["Sent", fmtDateTime(po.sent_at)], ["Payment", po.payment_ref ? `${po.payment_ref} (${fmtDateTime(po.paid_at)})` : ""],
        ]} />
      </section>

      <section className="card overflow-x-auto">
        <h2 className="card-title">Delivery progress</h2>
        <table className="tbl tbl-stack">
          <thead><tr><th>Item</th><th>Request</th><th>Requested</th><th>Ordered</th><th>Received</th><th>Line status</th></tr></thead>
          <tbody>
            {lines.map((l: any) => (
              <tr key={l.id}>
                <td>{l.description}</td>
                <td>{l.request_id ? <Link className="link" href={`/requests/${l.request_id}`}>{l.req_number}</Link> : <span className="text-slate-500">Direct purchase</span>}</td>
                <td>{l.request_id ? <>{qtyFmt(l.approved_qty ?? l.asked_qty)} {l.unit}{l.approved_qty != null && Number(l.approved_qty) !== Number(l.asked_qty) ? <div className="text-xs text-slate-500">approved of {qtyFmt(l.asked_qty)}</div> : null}</> : <span className="text-slate-400">—</span>}</td>
                <td>{qtyFmt(l.qty)} {l.unit}{po.quotation_ref ? <div className="text-xs text-slate-500">quote {po.quotation_ref}</div> : null}</td><td>{qtyFmt(l.received_qty)} {l.unit}</td>
                <td><Badge status={l.request_id ? l.line_status : Number(l.received_qty) >= Number(l.qty) - 1e-9 ? "delivered" : Number(l.received_qty) > 0 ? "partially_delivered" : "po_raised"} kind="line" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {canLogPayment(w) && ["sent", "confirmed", "partially_delivered", "fully_delivered", "closed"].includes(s) && (
        <section className="card">
          <h2 className="card-title">Payment</h2>
          <form action={paymentAction} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="id" value={po.id} />
            <div><label className="label" htmlFor="payment_ref">Payment reference *</label><input id="payment_ref" name="payment_ref" defaultValue={po.payment_ref || ""} className="input w-64" required placeholder="Cheque / transfer no." /></div>
            <button className="btn btn-primary" type="submit">{po.payment_ref ? "Update payment" : "Log payment"}</button>
          </form>
        </section>
      )}

      {grns.length > 0 && (
        <section className="card overflow-x-auto">
          <h2 className="card-title">Goods received</h2>
          <table className="tbl tbl-stack">
            <thead><tr><th>GRN</th><th>When / who</th><th>Placed at</th><th>Items</th><th>Photo</th></tr></thead>
            <tbody>
              {grns.map((g) => (
                <tr key={g.id}>
                  <td className="font-medium">{g.number}{g.dn_ref ? <div className="text-xs text-slate-500">DN {g.dn_ref}</div> : null}<div className="mt-1.5"><PdfButton row href={`/api/pdf/grn/${g.id}`} name={g.number} /></div></td>
                  <td>{fmtDateTime(g.created_at)}<div className="text-xs text-slate-500">{g.received_by_name}</div></td>
                  <td>{g.location}</td>
                  <td className="text-xs">{grnLines.filter((x) => x.grn_id === g.id).map((x) => (
                    <div key={x.id}>{x.description}: {qtyFmt(x.qty_received)} {x.unit}{x.qty_rejected ? <span className="text-rose-700"> · {qtyFmt(x.qty_rejected)} rejected ({x.reject_reason})</span> : null}{x.expiry_date ? ` · exp ${x.expiry_date}` : ""}{x.batch_date ? ` · batch ${x.batch_date}` : ""}</div>
                  ))}</td>
                  <td>{g.photo ? <a className="link" href={`/api/file/${g.photo}`} target="_blank">View photo</a> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="card overflow-x-auto">
        <h2 className="card-title">LPO</h2>
        <div className="rounded border border-slate-200 p-4" dangerouslySetInnerHTML={{ __html: lpoHtml(po.id, ctx.cid) }} />
      </section>

      <section className="card"><h2 className="card-title">History</h2><HistoryTable rows={history("po", po.id)} /></section>
    </div>
  );
}

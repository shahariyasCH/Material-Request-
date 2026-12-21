import Link from "next/link";
import { notFound } from "next/navigation";
import {
  amendAction, cancelRequestAction, closeRequestAction, deleteRequestAction, issueGinAction, signGinAction, returnToolAction, stockCheckAction, submitRequestAction,
} from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { zonesFor } from "@/lib/forms";
import {
  canApproveRequests, canSeePos, mayApproveRequest, toolLimit, canManage, canSeeRequest, closable, COMMITTED_LINE, freeStock, getLines, getRequest, history, keepsSite, requestProgress, requestRef, requestStatus, setting, balance, sites,
} from "@/lib/queries";
import { REQUEST_TYPE, UNITS, money, qtyFmt } from "@/lib/shared";
import { daysFromToday, fmtDate, fmtDateTime, today } from "@/lib/time";
import { issueOrder } from "@/lib/expiry";
import { ginsForRequest } from "@/lib/gin";
import PdfButton from "@/components/PdfButton";
import Combo from "@/components/Combo";
import SignaturePad from "@/components/SignaturePad";
import { Badge, Dl, Flash, HistoryTable, PageHead, Stepper } from "@/components/ui";
import { Printer, Pencil, Send, Trash2, XCircle, CheckCheck, FileDown } from "lucide-react";
import ApproveForm from "@/components/ApproveForm";

export default async function RequestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const req = getRequest(Number(id), ctx.cid);
  if (!req || !canSeeRequest(ctx.who, req)) notFound();
  const w = ctx.who;
  const lines = getLines(req.id);
  const status = requestStatus(req, lines);
  const mine = req.requested_by === w.id;
  const manager = canManage(w);
  const keeper = keepsSite(w, req.site_id);
  const selfOk = setting(ctx.cid, "allow_self_approve") === "1";
  const limit = toolLimit(ctx.cid, req, lines);
  const canApprove = mayApproveRequest(ctx.cid, w, req, lines) && (!mine || selfOk);
  const zones = zonesFor(req.site_id);
  const gins = ginsForRequest(req.id);
  // Deliveries (GRNs) for this request's lines, with the batch/expiry dates captured at receiving
  const deliveries = all<any>(
    `SELECT g.id, g.number, g.created_at, g.location, g.photo, g.dn_ref, p.id po_id, p.number po_number, u.name received_by_name,
       rl.line_no, pl.description, pl.unit, gl.qty_received, gl.qty_rejected, gl.reject_reason, gl.batch_date, gl.expiry_date
     FROM mr_grn_lines gl JOIN mr_grns g ON g.id=gl.grn_id JOIN mr_po_lines pl ON pl.id=gl.po_line_id JOIN mr_pos p ON p.id=g.po_id
     JOIN mr_request_lines rl ON rl.id=pl.request_line_id JOIN users u ON u.id=g.received_by
     WHERE rl.request_id=? ORDER BY g.id, rl.line_no`, req.id,
  );
  const items = all<any>("SELECT id, name, unit, is_tool FROM mr_items WHERE company_id=? AND hidden=0 ORDER BY name", ctx.cid);
  const poLinks = all<any>(
    `SELECT DISTINCT p.id, p.number, p.status, p.paid_at, p.proforma_at, pl.request_line_id FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id
     WHERE pl.request_line_id IN (SELECT id FROM mr_request_lines WHERE request_id=?) ORDER BY p.id`, req.id,
  );
  const total = lines.reduce((s, l) => s + l.qty * l.est_price, 0);
  const committed = lines.some((l) => COMMITTED_LINE.includes(l.status));
  const waiting = lines.every((l) => ["draft", "approved_stock_check", "pending_approval", "rejected"].includes(l.status));
  const issued = lines.some((l) => l.issued_qty);
  const canDelete = (mine && (req.is_draft || (waiting && !req.cancelled_at))) || (manager && !req.closed_at && !poLinks.length && !issued);
  const canCancel = (mine || manager) && !req.is_draft && !req.closed_at && !req.cancelled_at && !committed && status !== "rejected";
  // Issuing is optional: the request can be closed while goods still wait in the store.
  const canClose = keeper && closable(req, lines);
  const inStore = lines.filter((l) => ["in_stock", "delivered"].includes(l.status));
  const toCheck = lines.filter((l) => l.status === "approved_stock_check");
  const toIssue = inStore;
  const toolsOut = lines.filter((l) => l.status === "tools_out");
  const amendable = !req.is_draft && (mine || manager) ? lines.filter((l) => ["approved_stock_check", "pending_approval", "to_buy", "in_stock"].includes(l.status)) : [];

  const bought = poLinks.length > 0 || lines.some((l) => ["pending_approval", "to_buy", "po_raised", "partially_delivered", "delivered"].includes(l.status) || (l.status === "rejected" && l.stock_checked_at));
  const has = (f: (l: any) => boolean) => lines.some(f);
  const outPos = poLinks.filter((p) => !["draft", "pending_approval", "rejected", "cancelled"].includes(p.status));
  const unpaid = outPos.some((p) => !p.paid_at);
  const progress = requestProgress(status, { bought, poWaiting: poLinks.some((p) => ["draft", "pending_approval", "approved"].includes(p.status)), unpaid });
  const notes: Record<string, string | undefined> = {
    submit: req.submitted_at ? fmtDateTime(req.submitted_at) : "Draft — not sent yet",
    stock: `Store keeper · ${req.store_name}`,
    approve: has((l) => l.status === "pending_approval") ? "Only the items not in stock" : undefined,
    buy: poLinks.map((p) => p.number).join(", ") || "Coordinator raises the LPO; it is emailed to the supplier and Accounts",
    pay: outPos.length ? (unpaid ? (outPos.some((p) => p.proforma_at) ? "Proforma received — Accounts to pay" : "Waiting for the supplier's proforma invoice") : "Paid by Accounts") : undefined,
    receive: "GRN at the store",
    issue: issued && has((l) => ["approved_stock_check", "pending_approval", "to_buy", "po_raised", "partially_delivered", "delivered", "in_stock"].includes(l.status)) ? "Some lines are already issued" : "Optional — or close with the goods kept in store",
    close: req.closed_at ? fmtDateTime(req.closed_at) : status === "tools_out" ? "After the tools come back" : undefined,
  };

  return (
    <div className="space-y-6">
      <PageHead eyebrow={<Link href="/requests" className="hover:text-slate-700">Requests</Link>} title={<span className="flex flex-wrap items-center gap-3">{requestRef(req)} <Badge status={status} /></span>}
        sub={`${req.site_name} · ${REQUEST_TYPE[req.type]} · raised by ${req.requester_name}${req.submitted_at ? ` · submitted ${fmtDateTime(req.submitted_at)}` : ""}`}>
        {!!req.is_draft && (mine || manager) && <Link href={`/requests/${req.id}/edit`} className="btn"><Pencil className="size-4" aria-hidden />Edit draft</Link>}
        {!!req.is_draft && (mine || manager) && (
          <form action={submitRequestAction}><input type="hidden" name="id" value={req.id} /><button className="btn btn-primary" type="submit"><Send className="size-4" aria-hidden />Submit for stock check</button></form>
        )}
        {!req.is_draft && <Link href={`/print/request/${req.id}`} target="_blank" className="btn"><Printer className="size-4" aria-hidden />Print MRF</Link>}
        {!req.is_draft && <a href={`/api/pdf/request/${req.id}`} target="_blank" className="btn"><FileDown className="size-4" aria-hidden />PDF</a>}
        {canClose && (
          <form action={closeRequestAction} data-confirm={inStore.length ? `Issuing to site is optional. ${inStore.length} line(s) not issued stay in ${req.store_name} as stock (Kept in store). Close the request?` : "Close this request? Every line is issued, returned, rejected or cancelled."} data-confirm-title="Close request" data-confirm-ok="Close request">
            <input type="hidden" name="id" value={req.id} /><button className="btn btn-success" type="submit"><CheckCheck className="size-4" aria-hidden />Close request</button>
          </form>
        )}
        {canCancel && (
          <form action={cancelRequestAction} data-confirm="Every open line becomes Cancelled. Rejected lines stay Rejected." data-confirm-title="Cancel this request?" data-confirm-ok="Cancel request" data-confirm-tone="danger" data-confirm-reason="required">
            <input type="hidden" name="id" value={req.id} /><button className="btn" type="submit"><XCircle className="size-4" aria-hidden />Cancel request</button>
          </form>
        )}
        {canDelete && (
          <form action={deleteRequestAction} data-confirm={`The request, its lines, history and email links are removed. One history line stays.${req.is_draft ? "" : "\nA reason is required."}`}
            data-confirm-title={`Delete ${requestRef(req)}?`} data-confirm-ok="Delete" data-confirm-tone="danger" data-confirm-reason={req.is_draft ? "optional" : "required"}>
            <input type="hidden" name="id" value={req.id} /><button className="btn btn-danger-ghost" type="submit"><Trash2 className="size-4" aria-hidden />Delete</button>
          </form>
        )}
      </PageHead>
      <Flash sp={sp} />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_280px]">
      <div className="min-w-0 space-y-6">

      <section className="card-flush">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <h2 className="text-[15px] font-semibold text-slate-900">Lines <span className="ml-1 font-normal text-slate-400">{lines.length}</span></h2>
          <span className="text-sm text-slate-500">Estimated <span className="font-semibold tabular-nums text-slate-900">AED {money(total)}</span></span>
        </div>
        <div className="overflow-x-auto">
        <table className="tbl tbl-stack">
          <thead><tr><th>#</th><th>Item</th><th>Qty</th><th>Source</th><th className="text-right">Est. AED</th><th>Status</th><th>Issued / PO</th></tr></thead>
          <tbody>
            {lines.map((l) => {
              const pos = poLinks.filter((p) => p.request_line_id === l.id);
              return (
                <tr key={l.id}>
                  <td>{l.line_no}{l.parent_line_id ? <div className="text-[10px] text-slate-400">split</div> : null}</td>
                  <td className="min-w-[180px]">
                    <div className="font-medium text-slate-900">{l.description}{l.is_tool ? <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">Tool</span> : null}</div>
                    <div className="text-xs text-slate-500">{[l.location_of_use, l.purpose].filter(Boolean).join(" · ")}</div>
                    {l.item_name && <div className="text-xs text-slate-500">Stock item: {l.item_name}</div>}
                    {l.has_expiry ? <div className="text-xs text-amber-700">Shelf life: {[l.shelf_life, l.storage_condition, l.expiry_risk && `risk ${l.expiry_risk}`].filter(Boolean).join(" · ") || "yes"}</div> : null}
                    {l.reject_reason && <div className="text-xs text-rose-700">Rejected: {l.reject_reason}</div>}
                  </td>
                  <td className="whitespace-nowrap">
                    <div>{qtyFmt(l.approved_qty ?? l.qty)} {l.unit}</div>
                    <div className="text-xs text-slate-500">{l.approved_qty == null || !l.approved_at ? "asked" : l.approved_qty === l.qty ? "approved to buy" : `approved of ${qtyFmt(l.qty)}`}</div>
                  </td>
                  <td className="whitespace-nowrap">{l.stock_qty != null ? `${qtyFmt(l.stock_qty)} from stock` : l.received_qty ? `${qtyFmt(l.received_qty)} received` : "—"}</td>
                  <td className="text-right tabular-nums">{l.est_price > 0 ? money(l.qty * l.est_price) : <span className="text-slate-300">—</span>}</td>
                  <td><Badge status={l.status} kind="line" /></td>
                  <td className="min-w-[150px] text-xs">
                    {l.issued_qty ? <div>{qtyFmt(l.issued_qty)} to <b>{l.issue_location}</b><br /><span className="text-slate-500">{fmtDateTime(l.issued_at)}</span></div> : null}
                    {l.expected_return && l.status === "tools_out" ? <div className={l.expected_return < today() ? "font-semibold text-rose-700" : ""}>Due back {l.expected_return}</div> : null}
                    {l.returned_at ? <div>Returned {fmtDateTime(l.returned_at)} ({l.return_condition}){l.return_late ? <b className="text-rose-700"> late</b> : null}</div> : null}
                    {pos.map((p) => <div key={p.id}><Link className="link" href={`/pos/${p.id}`}>{p.number}</Link></div>)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </section>

      {lines.some((l) => l.status === "pending_approval") && (
        <section className="card">
          <h2 className="card-title">Approval to buy</h2>
          <p className="mb-4 text-sm text-slate-600">The store checked stock: these items are not (enough) in stock. Approving them is the only approval: the coordinator then raises the LPO, which is emailed to the supplier straight away.</p>
          {limit.needs && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-600/20">Tool/equipment worth AED {money(limit.value)}, at or above the AED {money(limit.threshold)} limit: only the purchase approver can approve it.</p>}
          {canApprove ? <ApproveForm requestId={req.id} lines={lines} />
            : <p className="text-sm text-slate-600">{mayApproveRequest(ctx.cid, w, req, lines) && mine ? "You raised this request, so another approver decides." : toCheck.length ? "The approver is emailed once the store has checked every line." : limit.needs ? "Waiting for the purchase approver. They were emailed." : "Waiting for the request approver. They were emailed."}</p>}
        </section>
      )}

      {toCheck.length > 0 && (
        <section className="card" id="stock-check">
          <h2 className="card-title mb-4">Stock check — {req.store_name}</h2>
          {!keeper ? <p className="text-sm text-slate-600">Submitted. The store keeper of {req.store_name} is next: they check stock. What is in stock needs no approval.</p> : (
            <div className="space-y-3">
              {toCheck.map((l) => {
                const free = l.item_id ? freeStock(l.item_id, req.site_id, l.id) : null;
                return (
                  <form key={l.id} action={stockCheckAction} className="grid grid-cols-1 gap-3 rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5 lg:grid-cols-12">
                    <input type="hidden" name="request_id" value={req.id} /><input type="hidden" name="line_id" value={l.id} />
                    <div className="lg:col-span-3">
                      <div className="font-medium">Line {l.line_no}: {l.description}</div>
                      <div className="text-sm text-slate-600">Needed: <b>{qtyFmt(l.approved_qty ?? l.qty)} {l.unit}</b></div>
                      {free !== null && <div className={`text-sm ${free >= l.approved_qty ? "text-emerald-700" : "text-amber-700"}`}>Free stock of linked item: {qtyFmt(free)} {l.unit}</div>}
                    </div>
                    <div className="lg:col-span-3">
                      <label className="label" htmlFor={`item${l.id}`}>Stock item</label>
                      <select id={`item${l.id}`} name="item_id" defaultValue={l.item_id || ""} className="input">
                        <option value="">— not linked —</option>
                        {items.filter((i) => !!i.is_tool === !!l.is_tool || i.id === l.item_id).map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit}) · free {qtyFmt(freeStock(i.id, req.site_id, l.id))}</option>)}
                      </select>
                    </div>
                    <div className="lg:col-span-3">
                      <label className="label" htmlFor={`new${l.id}`}>…or create a new item</label>
                      <input id={`new${l.id}`} name="new_item_name" className="input" placeholder={l.description} />
                    </div>
                    <div className="lg:col-span-2">
                      <label className="label" htmlFor={`res${l.id}`}>Result</label>
                      <select id={`res${l.id}`} name="result" className="input" defaultValue="auto">
                        <option value="auto">Auto (use free stock)</option><option value="in_stock">In stock</option><option value="buy">Not in stock – buy</option>
                      </select>
                    </div>
                    <div className="flex items-end lg:col-span-1"><button className="btn btn-primary w-full" type="submit">Save</button></div>
                  </form>
                );
              })}
              <p className="text-xs text-slate-500">Auto: enough free stock → In Stock, ready to issue (no approval); none → goes to the approver, to buy; part → the line keeps what the store has and a new line is added for the rest, which goes to the approver. The approver is emailed once every line is checked.</p>
            </div>
          )}
        </section>
      )}

      {toIssue.length > 0 && keeper && (
        <section className="card">
          <h2 className="card-title">Issue to site <span className="font-normal text-slate-400">(optional)</span></h2>
          <p className="mb-4 text-sm text-slate-600">Tick what goes out now. The ticked lines go out together on one Goods Issue Note (GIN), and the store ledger is updated straight away. Not needed every time: you can also close the request and keep the goods in the store.</p>
          <form action={issueGinAction} className="space-y-4">
            <input type="hidden" name="request_id" value={req.id} />
            <div className="space-y-3">
              {toIssue.map((l) => {
                const qty = l.status === "in_stock" ? l.stock_qty : l.received_qty;
                const bal = l.item_id ? balance(l.item_id, req.site_id) : 0;
                const batches = l.item_id ? issueOrder(ctx.cid, l.item_id, req.site_id) : [];
                return (
                  <div key={l.id} className="grid grid-cols-1 gap-3 rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5 lg:grid-cols-12">
                    <label className="flex gap-3 lg:col-span-4">
                      <input type="checkbox" name="line_ids" value={l.id} defaultChecked className="mt-1 size-4" aria-label={`Issue line ${l.line_no}: ${l.description}`} />
                      <span>
                        <span className="block font-medium">Line {l.line_no}: {l.description}</span>
                        <span className="block text-sm text-slate-600">Issue <b>{qtyFmt(qty)} {l.unit}</b> of {qtyFmt(l.qty)} requested · {req.store_name} holds {qtyFmt(bal)}</span>
                        {batches.length > 0 && (
                          <span className="mt-2 block rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900 ring-1 ring-amber-200">
                            <b>Use oldest first:</b>
                            <ol className="mt-0.5 list-decimal pl-4">
                              {batches.map((b) => (
                                <li key={b.grn_line_id}>{qtyFmt(b.qty_left)} {b.unit} expiring <b className={b.expiry_date! < today() ? "text-red-700" : ""}>{fmtDate(b.expiry_date)}</b>{b.expiry_date! < today() ? " (expired — do not issue)" : ""} · {b.grn_number}</li>
                              ))}
                            </ol>
                          </span>
                        )}
                      </span>
                    </label>
                    <div className={l.is_tool ? "lg:col-span-3" : "lg:col-span-4"}>
                      <label className="label" htmlFor={`spec${l.id}`}>Specification / brand</label>
                      <input id={`spec${l.id}`} name={`spec_${l.id}`} className="input" placeholder="e.g. OPC 42.5N, National Cement" />
                    </div>
                    <div className={l.is_tool ? "lg:col-span-3" : "lg:col-span-4"}>
                      <label className="label" htmlFor={`rem${l.id}`}>Remarks</label>
                      <input id={`rem${l.id}`} name={`rem_${l.id}`} className="input" />
                    </div>
                    {!!l.is_tool && (
                      <div className="lg:col-span-2">
                        <label className="label" htmlFor={`ret${l.id}`}>Expected return *</label>
                        <input id={`ret${l.id}`} name={`ret_${l.id}`} type="date" min={today()} defaultValue={daysFromToday(7)} className="input" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div><label className="label" htmlFor="gin_location">Exact unit, area or location it goes to *</label><Combo id="gin_location" name="location" options={zones} required /></div>
              <div><label className="label" htmlFor="gin_dept">Department / trade</label><input id="gin_dept" name="department" className="input" placeholder="e.g. Civil, MEP, Finishing" /></div>
              <div><label className="label" htmlFor="gin_cost">Cost code</label><input id="gin_cost" name="cost_code" className="input" defaultValue={req.project_ref || ""} /></div>
              <div><label className="label" htmlFor="gin_recv">Received by (requester / site rep)</label><input id="gin_recv" name="received_by" className="input" defaultValue={req.requester_name} /></div>
              <div><label className="label" htmlFor="gin_src">Issue from store</label>
                <select id="gin_src" name="source_site_id" className="input" defaultValue={req.site_id}>
                  {sites(ctx.cid).map((st) => <option key={st.id} value={st.id}>{st.id === req.site_id ? `${st.store_name} (this site)` : `${st.store_name} — transfer`}</option>)}
                </select></div>
              <div><label className="label" htmlFor="gin_tn">Transfer note no. (if from another store)</label><input id="gin_tn" name="transfer_note" className="input" /></div>
              <div className="sm:col-span-3"><label className="label" htmlFor="gin_notes">Notes / remarks</label><input id="gin_notes" name="notes" className="input" /></div>
              <div className="sm:col-span-2"><SignaturePad name="signature" label="Received by — signature" /></div>
            </div>
            <div className="flex justify-end"><button className="btn btn-primary" type="submit">Issue and create GIN</button></div>
          </form>
        </section>
      )}

      {toolsOut.length > 0 && keeper && (
        <section className="card">
          <h2 className="card-title mb-4">Tool returns</h2>
          <div className="space-y-3">
            {toolsOut.map((l) => (
              <form key={l.id} action={returnToolAction} className="grid grid-cols-1 gap-3 rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5 lg:grid-cols-12">
                <input type="hidden" name="request_id" value={req.id} /><input type="hidden" name="line_id" value={l.id} />
                <div className="lg:col-span-4"><div className="font-medium">{l.description}</div><div className="text-sm text-slate-600">{qtyFmt(l.issued_qty)} {l.unit} at {l.issue_location} · due {l.expected_return}</div></div>
                <div className="lg:col-span-4"><label className="label" htmlFor={`cond${l.id}`}>Condition it came back in *</label><input id={`cond${l.id}`} name="condition" className="input" required placeholder="Good / needs repair / damaged" /></div>
                <div className="flex items-end lg:col-span-2"><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="restock" value="1" defaultChecked /> Back into stock</label></div>
                <div className="flex items-end lg:col-span-2"><button className="btn btn-primary w-full" type="submit">Log return</button></div>
              </form>
            ))}
          </div>
        </section>
      )}

      {gins.length > 0 && (
        <section className="card-flush">
          <div className="border-b border-slate-100 px-5 py-4"><h2 className="text-[15px] font-semibold text-slate-900">Goods Issue Notes</h2></div>
          <div className="overflow-x-auto">
            <table className="tbl tbl-stack">
              <thead><tr><th>GIN</th><th>Date</th><th>Lines</th><th>Status</th><th>To</th><th>Sign-off</th><th></th></tr></thead>
              <tbody>
                {gins.map((g) => (
                  <tr key={g.id}>
                    <td className="whitespace-nowrap font-semibold">{g.number}</td>
                    <td className="whitespace-nowrap">{fmtDateTime(g.created_at)}<div className="text-xs text-slate-500">{g.issued_by_name}</div></td>
                    <td>{g.n_lines}</td>
                    <td>{g.issue_status === "full" ? "Full issue" : "Partial issue"}{g.source_store ? <div className="text-xs text-slate-500">from {g.source_store}{g.transfer_note ? ` · TN ${g.transfer_note}` : ""}</div> : null}</td>
                    <td>{g.location}{g.received_by_name ? <div className="text-xs text-slate-500">received by {g.received_by_name}{g.signature ? " (signed)" : ""}</div> : null}</td>
                    <td className="text-xs">{g.verified_at ? "Verified" : "Not verified"} · {g.authorised_at ? "Authorised" : "Not authorised"}</td>
                    <td>
                      <div className="flex flex-wrap gap-1.5">
                        <Link className="btn btn-sm" href={`/print/gin/${g.id}`} target="_blank">Print</Link>
                        <a className="btn btn-sm" href={`/api/pdf/gin/${g.id}`} target="_blank">PDF</a>
                        {manager && !g.verified_at && <form action={signGinAction}><input type="hidden" name="request_id" value={req.id} /><input type="hidden" name="gin_id" value={g.id} /><input type="hidden" name="step" value="verify" /><button className="btn btn-sm" type="submit">Verify</button></form>}
                        {w.isAdmin && !g.authorised_at && <form action={signGinAction}><input type="hidden" name="request_id" value={req.id} /><input type="hidden" name="gin_id" value={g.id} /><input type="hidden" name="step" value="authorise" /><button className="btn btn-sm" type="submit">Authorise</button></form>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {amendable.length > 0 && (
        <section className="card">
          <h2 className="card-title mb-4">Amend a line</h2>
          <p className="mb-3 text-sm text-slate-600">Changing quantity, item or unit sends the line back to the store for a new stock check (and clears any approval). Changing only location of use or purpose keeps the stock check and approval.</p>
          <div className="space-y-2">
            {amendable.map((l) => (
              <details key={l.id} className="rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5">
                <summary className="cursor-pointer text-sm font-medium">Line {l.line_no}: {l.description} — {qtyFmt(l.qty)} {l.unit}</summary>
                <form action={amendAction} className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-6">
                  <input type="hidden" name="request_id" value={req.id} /><input type="hidden" name="line_id" value={l.id} />
                  <div className="col-span-2"><label className="label">Item description</label><input name="description" defaultValue={l.description} className="input" /></div>
                  <div><label className="label">Unit</label><select name="unit" defaultValue={l.unit} className="input">{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
                  <div><label className="label">Quantity</label><input name="qty" type="number" step="any" defaultValue={l.qty} className="input" /></div>
                  <div><label className="label">Location of use</label><input name="location_of_use" defaultValue={l.location_of_use || ""} className="input" /></div>
                  <div className="col-span-2 lg:col-span-3"><label className="label">Purpose</label><input name="purpose" defaultValue={l.purpose || ""} className="input" /></div>
                  <div className="col-span-2 lg:col-span-2"><label className="label">Reason for the change *</label><input name="reason" required className="input" /></div>
                  <div className="flex items-end"><button className="btn btn-primary w-full" type="submit">Save amendment</button></div>
                </form>
              </details>
            ))}
          </div>
        </section>
      )}

      {deliveries.length > 0 && (
        <section className="card-flush">
          <div className="border-b border-slate-100 px-5 py-4"><h2 className="text-[15px] font-semibold text-slate-900">Deliveries (GRN) <span className="ml-1 font-normal text-slate-400">{new Set(deliveries.map((d) => d.id)).size}</span></h2></div>
          <div className="overflow-x-auto">
            <table className="tbl tbl-stack">
              <thead><tr><th>GRN</th><th>Line</th><th className="text-right">Received</th><th>Batch / expiry</th><th>Placed at</th><th>Received by</th></tr></thead>
              <tbody>
                {deliveries.map((d, i) => (
                  <tr key={i}>
                    <td className="whitespace-nowrap"><span className="font-medium text-slate-900">{d.number}</span><div className="text-xs text-slate-500">on <Link className="link" href={`/pos/${d.po_id}`}>{d.po_number}</Link>{d.dn_ref ? ` · DN ${d.dn_ref}` : ""}</div>{canSeePos(w) && deliveries[i - 1]?.id !== d.id && <div className="mt-1.5"><PdfButton row href={`/api/pdf/grn/${d.id}`} name={d.number} /></div>}</td>
                    <td>{d.line_no}. {d.description}</td>
                    <td className="num">{qtyFmt(d.qty_received)} {d.unit}{d.qty_rejected ? <div className="text-xs text-rose-700">{qtyFmt(d.qty_rejected)} rejected: {d.reject_reason}</div> : null}</td>
                    <td className="text-xs">{d.batch_date ? <div>Batch {d.batch_date}</div> : null}{d.expiry_date ? <div>Expires {d.expiry_date}</div> : null}{!d.batch_date && !d.expiry_date ? "—" : null}</td>
                    <td>{d.location}{d.photo ? <div><a className="link text-xs" href={`/api/file/${d.photo}`} target="_blank">Photo</a></div> : null}</td>
                    <td className="whitespace-nowrap">{d.received_by_name}<div className="text-xs text-slate-500">{fmtDateTime(d.created_at)}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="card">
        <h2 className="card-title mb-4">Activity</h2>
        <HistoryTable rows={history("request", req.id)} />
      </section>
      </div>
      <aside className="space-y-6">
        <section className="card">
          <h2 className="card-title mb-4">Progress</h2>
          {progress ? <Stepper steps={progress.steps.map((s, i) => ({ label: s.label, done: i < progress.at, note: notes[s.key] }))} /> : <p className="text-sm text-slate-600">{status === "rejected" ? "Every line was rejected." : "This request was cancelled."}</p>}
        </section>
        <section className="card">
          <h2 className="card-title mb-4">Details</h2>
          <Dl cols={1} items={[
            ["Project / building", `${req.site_name} (${req.site_code})`], ["Store", req.store_name], ["Required by", fmtDateTime(req.required_by)],
            ["Delivery location", req.delivery_location], ["Requester's role", req.requester_role], ["Notes", req.notes],
            ["Vehicle type", req.vehicle_type], ["Offloading method", req.offloading_method], ["Offloading crew", req.offloading_crew],
            ["Access checked", req.access_checked ? (req.access_checked === "yes" ? "Yes" : "No") : ""], ["Storage location on site", req.storage_location],
            ["Estimated value", total > 0 ? `AED ${money(total)} (last LPO prices)` : "—"],
            ["Cancelled", req.cancelled_at ? `${fmtDateTime(req.cancelled_at)} — ${req.cancel_reason}` : ""], ["Closed", fmtDateTime(req.closed_at)],
          ]} />
        </section>
      </aside>
      </div>
    </div>
  );
}

import Link from "next/link";
import { notFound } from "next/navigation";
import {
  amendAction, cancelRequestAction, closeRequestAction, deleteRequestAction, issueAction, returnToolAction, stockCheckAction, submitRequestAction,
} from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { zonesFor } from "@/lib/forms";
import {
  canApproveRequests, mayApproveRequest, toolLimit, canManage, canSeeRequest, COMMITTED_LINE, freeStock, getLines, getRequest, history, keepsSite, requestRef, requestStatus, setting, balance,
} from "@/lib/queries";
import { UNITS, money, qtyFmt } from "@/lib/shared";
import { daysFromToday, fmtDate, fmtDateTime, today } from "@/lib/time";
import { issueOrder } from "@/lib/expiry";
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
  // Deliveries (GRNs) for this request's lines, with the batch/expiry dates captured at receiving
  const deliveries = all<any>(
    `SELECT g.id, g.number, g.created_at, g.location, g.photo, g.dn_ref, p.id po_id, p.number po_number, u.name received_by_name,
       rl.line_no, pl.description, pl.unit, gl.qty_received, gl.qty_rejected, gl.reject_reason, gl.batch_date, gl.expiry_date
     FROM mr_grn_lines gl JOIN mr_grns g ON g.id=gl.grn_id JOIN mr_po_lines pl ON pl.id=gl.po_line_id JOIN mr_pos p ON p.id=g.po_id
     JOIN mr_request_lines rl ON rl.id=pl.request_line_id JOIN users u ON u.id=g.received_by
     WHERE rl.request_id=? ORDER BY g.id, rl.line_no`, req.id,
  );
  const items = all<any>("SELECT id, name, unit FROM mr_items WHERE company_id=? AND hidden=0 ORDER BY name", ctx.cid);
  const poLinks = all<any>(
    `SELECT DISTINCT p.id, p.number, p.status, pl.request_line_id FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id
     WHERE pl.request_line_id IN (SELECT id FROM mr_request_lines WHERE request_id=?) ORDER BY p.id`, req.id,
  );
  const total = lines.reduce((s, l) => s + l.qty * l.est_price, 0);
  const committed = lines.some((l) => COMMITTED_LINE.includes(l.status));
  const waiting = lines.every((l) => ["draft", "pending_approval", "rejected"].includes(l.status));
  const issued = lines.some((l) => l.issued_qty);
  const canDelete = (mine && (req.is_draft || (waiting && !req.cancelled_at))) || (manager && !req.closed_at && !poLinks.length && !issued);
  const canCancel = (mine || manager) && !req.is_draft && !req.closed_at && !req.cancelled_at && !committed && status !== "rejected";
  const canClose = keeper && !req.is_draft && !req.closed_at && status === "ready_to_close";
  const toCheck = lines.filter((l) => l.status === "approved_stock_check");
  const toIssue = lines.filter((l) => ["in_stock", "delivered"].includes(l.status));
  const toolsOut = lines.filter((l) => l.status === "tools_out");
  const amendable = !req.is_draft && (mine || manager) ? lines.filter((l) => ["pending_approval", "approved_stock_check", "to_buy", "in_stock"].includes(l.status)) : [];

  const bought = poLinks.length > 0 || lines.some((l) => ["to_buy", "po_raised", "partially_delivered", "delivered"].includes(l.status));
  const has = (f: (l: any) => boolean) => lines.some(f);
  const steps = [
    { label: "Submitted", done: !req.is_draft, note: req.submitted_at ? fmtDateTime(req.submitted_at) : "Draft — not sent yet" },
    { label: "Approved", done: has((l) => l.approved_qty != null), note: has((l) => l.status === "pending_approval") ? "Request approver decides each line" : undefined },
    { label: "Stock checked", done: has((l) => !!l.stock_checked_at), note: `Store keeper · ${req.store_name}` },
    { label: "Purchased", done: poLinks.some((p) => !["pending_approval", "rejected", "cancelled"].includes(p.status)), skip: !bought, note: poLinks.map((p) => p.number).join(", ") || "Coordinator raises an LPO" },
    { label: "Received", done: has((l) => l.received_qty > 0), skip: !bought, note: "GRN at the store" },
    { label: "Issued to site", done: has((l) => !!l.issued_qty) },
    { label: "Closed", done: !!req.closed_at, note: req.closed_at ? fmtDateTime(req.closed_at) : undefined },
  ];
  const ended = req.cancelled_at || status === "rejected";

  return (
    <div className="space-y-6">
      <PageHead eyebrow={<Link href="/requests" className="hover:text-slate-700">Requests</Link>} title={<span className="flex flex-wrap items-center gap-3">{requestRef(req)} <Badge status={status} /></span>}
        sub={`${req.site_name} · ${req.type === "tool" ? "Tool/Equipment" : "Material"} · raised by ${req.requester_name}${req.submitted_at ? ` · submitted ${fmtDateTime(req.submitted_at)}` : ""}`}>
        {!!req.is_draft && (mine || manager) && <Link href={`/requests/${req.id}/edit`} className="btn"><Pencil className="size-4" aria-hidden />Edit draft</Link>}
        {!!req.is_draft && (mine || manager) && (
          <form action={submitRequestAction}><input type="hidden" name="id" value={req.id} /><button className="btn btn-primary" type="submit"><Send className="size-4" aria-hidden />Submit for approval</button></form>
        )}
        {!req.is_draft && <Link href={`/print/request/${req.id}`} target="_blank" className="btn"><Printer className="size-4" aria-hidden />Print MRF</Link>}
        {!req.is_draft && <a href={`/api/pdf/request/${req.id}`} target="_blank" className="btn"><FileDown className="size-4" aria-hidden />PDF</a>}
        {canClose && (
          <form action={closeRequestAction} data-confirm="Close this request? Every line is issued, returned, rejected or cancelled." data-confirm-title="Close request" data-confirm-ok="Close request">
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
                    <div className="font-medium text-slate-900">{l.description}</div>
                    <div className="text-xs text-slate-500">{[l.location_of_use, l.purpose].filter(Boolean).join(" · ")}</div>
                    {l.item_name && <div className="text-xs text-slate-500">Stock item: {l.item_name}</div>}
                    {l.has_expiry ? <div className="text-xs text-amber-700">Shelf life: {[l.shelf_life, l.storage_condition, l.expiry_risk && `risk ${l.expiry_risk}`].filter(Boolean).join(" · ") || "yes"}</div> : null}
                    {l.reject_reason && <div className="text-xs text-rose-700">Rejected: {l.reject_reason}</div>}
                  </td>
                  <td className="whitespace-nowrap">
                    <div>{qtyFmt(l.approved_qty ?? l.qty)} {l.unit}</div>
                    <div className="text-xs text-slate-500">{l.approved_qty == null ? "asked" : l.approved_qty === l.qty ? "approved" : `approved of ${qtyFmt(l.qty)}`}</div>
                  </td>
                  <td className="whitespace-nowrap">{l.stock_qty != null ? `${qtyFmt(l.stock_qty)} from stock` : l.received_qty ? `${qtyFmt(l.received_qty)} received` : "—"}</td>
                  <td className="text-right tabular-nums">{money(l.qty * l.est_price)}</td>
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
          <h2 className="card-title mb-4">Approval</h2>
          {limit.needs && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-600/20">Tool/equipment worth AED {money(limit.value)}, at or above the AED {money(limit.threshold)} limit: only the purchase approver can approve it.</p>}
          {canApprove ? <ApproveForm requestId={req.id} lines={lines} />
            : <p className="text-sm text-slate-600">{mayApproveRequest(ctx.cid, w, req, lines) && mine ? "You raised this request, so another approver decides." : limit.needs ? "Waiting for the purchase approver. They were emailed." : "Waiting for the request approver. They were emailed."}</p>}
        </section>
      )}

      {toCheck.length > 0 && (
        <section className="card" id="stock-check">
          <h2 className="card-title mb-4">Stock check — {req.store_name}</h2>
          {!keeper ? <p className="text-sm text-slate-600">Approved. The store keeper of {req.store_name} is next: they check stock.</p> : (
            <div className="space-y-3">
              {toCheck.map((l) => {
                const free = l.item_id ? freeStock(l.item_id, req.site_id, l.id) : null;
                return (
                  <form key={l.id} action={stockCheckAction} className="grid grid-cols-1 gap-3 rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5 lg:grid-cols-12">
                    <input type="hidden" name="request_id" value={req.id} /><input type="hidden" name="line_id" value={l.id} />
                    <div className="lg:col-span-3">
                      <div className="font-medium">Line {l.line_no}: {l.description}</div>
                      <div className="text-sm text-slate-600">Approved: <b>{qtyFmt(l.approved_qty)} {l.unit}</b></div>
                      {free !== null && <div className={`text-sm ${free >= l.approved_qty ? "text-emerald-700" : "text-amber-700"}`}>Free stock of linked item: {qtyFmt(free)} {l.unit}</div>}
                    </div>
                    <div className="lg:col-span-3">
                      <label className="label" htmlFor={`item${l.id}`}>Stock item</label>
                      <select id={`item${l.id}`} name="item_id" defaultValue={l.item_id || ""} className="input">
                        <option value="">— not linked —</option>
                        {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit}) · free {qtyFmt(freeStock(i.id, req.site_id, l.id))}</option>)}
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
              <p className="text-xs text-slate-500">Auto: enough free stock → In Stock; none → to buy; part → the line keeps what the store has and a new line is added for the rest (to buy), with the same approval.</p>
            </div>
          )}
        </section>
      )}

      {toIssue.length > 0 && keeper && (
        <section className="card">
          <h2 className="card-title mb-4">Issue to site</h2>
          <datalist id="zones">{zones.map((z) => <option key={z} value={z} />)}</datalist>
          <div className="space-y-3">
            {toIssue.map((l) => {
              const qty = l.status === "in_stock" ? l.stock_qty : l.received_qty;
              const bal = l.item_id ? balance(l.item_id, req.site_id) : 0;
              const batches = l.item_id ? issueOrder(ctx.cid, l.item_id, req.site_id) : [];
              return (
                <form key={l.id} action={issueAction} className="grid grid-cols-1 gap-3 rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5 lg:grid-cols-12">
                  <input type="hidden" name="request_id" value={req.id} /><input type="hidden" name="line_id" value={l.id} />
                  <div className="lg:col-span-4">
                    <div className="font-medium">Line {l.line_no}: {l.description}</div>
                    <div className="text-sm text-slate-600">Issue <b>{qtyFmt(qty)} {l.unit}</b> · store holds {qtyFmt(bal)}</div>
                    {batches.length > 0 && (
                      <div className="mt-2 rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900 ring-1 ring-amber-200">
                        <b>Use oldest first:</b>
                        <ol className="mt-0.5 list-decimal pl-4">
                          {batches.map((b) => (
                            <li key={b.grn_line_id}>{qtyFmt(b.qty_left)} {b.unit} expiring <b className={b.expiry_date! < today() ? "text-red-700" : ""}>{fmtDate(b.expiry_date)}</b>{b.expiry_date! < today() ? " (expired — do not issue)" : ""} · {b.grn_number}</li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>
                  <div className={req.type === "tool" ? "lg:col-span-4" : "lg:col-span-6"}>
                    <label className="label" htmlFor={`loc${l.id}`}>Exact unit, area or location it goes to *</label>
                    <input id={`loc${l.id}`} name="location" list="zones" className="input" required />
                  </div>
                  {req.type === "tool" && (
                    <div className="lg:col-span-2">
                      <label className="label" htmlFor={`ret${l.id}`}>Expected return *</label>
                      <input id={`ret${l.id}`} name="expected_return" type="date" min={today()} defaultValue={daysFromToday(7)} className="input" required />
                    </div>
                  )}
                  <div className="flex items-end lg:col-span-2"><button className="btn btn-primary w-full" type="submit">Issue</button></div>
                </form>
              );
            })}
          </div>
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

      {amendable.length > 0 && (
        <section className="card">
          <h2 className="card-title mb-4">Amend a line</h2>
          <p className="mb-3 text-sm text-slate-600">Changing quantity, item or unit sends the line back to the approver and clears its approval and stock check. Changing only location of use or purpose keeps the approval.</p>
          <div className="space-y-2">
            {amendable.map((l) => (
              <details key={l.id} className="rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5">
                <summary className="cursor-pointer text-sm font-medium">Line {l.line_no}: {l.description} — {qtyFmt(l.qty)} {l.unit}</summary>
                <form action={amendAction} className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-6">
                  <input type="hidden" name="request_id" value={req.id} /><input type="hidden" name="line_id" value={l.id} />
                  <div className="col-span-2"><label className="label">Item description</label><input name="description" defaultValue={l.description} className="input" /></div>
                  <div><label className="label">Unit</label><select name="unit" defaultValue={l.unit} className="input">{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
                  <div><label className="label">Quantity</label><input name="qty" type="number" step="any" defaultValue={l.qty} className="input" /></div>
                  <div><label className="label">Est. unit price</label><input name="est_price" type="number" step="any" defaultValue={l.est_price} className="input" /></div>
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
                    <td className="whitespace-nowrap"><span className="font-medium text-slate-900">{d.number}</span><div className="text-xs text-slate-500">on <Link className="link" href={`/pos/${d.po_id}`}>{d.po_number}</Link>{d.dn_ref ? ` · DN ${d.dn_ref}` : ""}</div></td>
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
          {ended ? <p className="text-sm text-slate-600">{req.cancelled_at ? "This request was cancelled." : "Every line was rejected."}</p> : <Stepper steps={steps} />}
        </section>
        <section className="card">
          <h2 className="card-title mb-4">Details</h2>
          <Dl cols={1} items={[
            ["Project / building", `${req.site_name} (${req.site_code})`], ["Store", req.store_name], ["Required by", fmtDateTime(req.required_by)],
            ["Delivery location", req.delivery_location], ["Requester's role", req.requester_role], ["Notes", req.notes],
            ["Vehicle type", req.vehicle_type], ["Offloading method", req.offloading_method], ["Offloading crew", req.offloading_crew],
            ["Access checked", req.access_checked ? (req.access_checked === "yes" ? "Yes" : "No") : ""], ["Storage location on site", req.storage_location],
            ["Estimated value", `AED ${money(total)}`],
            ["Cancelled", req.cancelled_at ? `${fmtDateTime(req.cancelled_at)} — ${req.cancel_reason}` : ""], ["Closed", fmtDateTime(req.closed_at)],
          ]} />
        </section>
      </aside>
      </div>
    </div>
  );
}

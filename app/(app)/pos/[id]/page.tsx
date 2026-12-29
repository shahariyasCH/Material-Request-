import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import PhotoInput from "@/components/PhotoInput";
import { INVOICE_STATE, invoiceState, invoiceSums } from "@/lib/invoices";
import { decidePoAction, emailPoToSupplierAction, paymentAction, poTransitionAction, resendPoEmailAction, submitPoDraftAction, uploadProformaAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { supplierLink } from "@/lib/agents";
import CopyLink from "@/components/CopyLink";
import { all } from "@/lib/db";
import PdfButton from "@/components/PdfButton";
import { lpoHtml } from "@/lib/lpo";
import { canAccounts, canOpenPo, canSeeBank, canSeePos, canDecidePo, canLogPayment, canReports, canSeeRequest, canUploadProforma, canUploadTaxInvoice, companyHasPurchaseApprover, getPo, getPoLines, history, keepsSite, poCanEdit, poDocs, poTotals, supplierMail, usersWithRole, canPage, NO_PAGE, PO_OUT } from "@/lib/queries";
import { money, qtyFmt } from "@/lib/shared";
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

/** For a store keeper who sees the goods, not the prices: the amounts in the history go. */
const noMoney = (h: any) => {
  const cut = (t: unknown) => (typeof t === "string" ? t.replace(/( · )?AED\s?-?[\d,]+(\.\d+)?/g, "").replace(/^ · /, "") : t);
  return /price|amount|vat|total/i.test(h.field || "") ? { ...h, field: null, note: cut(h.note) } : { ...h, note: cut(h.note), old_value: cut(h.old_value), new_value: cut(h.new_value) };
};

export default async function PoPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const po = await getPo(Number(id), ctx.cid);
  if (!po) notFound();
  // Purchase Orders page, Accounts, the purchase approver, or whoever receives for this LPO's store (from Receiving).
  const receives = canPage(ctx.who, "receiving") && keepsSite(ctx.who, po.site_id);
  if (!(await canOpenPo(ctx.cid, ctx.who, po.site_id))) redirect(NO_PAGE);
  const w = ctx.who;
  // Store keeper here only to receive: sees the goods, not the prices, proforma or payment.
  const goodsOnly = receives && !canPage(w, "pos") && !canAccounts(w) && !(canPage(w, "approvals") && await canDecidePo(ctx.cid, w));
  const lines = await getPoLines(po.id);
  const edit = poCanEdit(w);
  const received = lines.reduce((s: number, l: any) => s + Number(l.received_qty), 0);
  const grns = await all<any>("SELECT g.*, u.name received_by_name FROM mr_grns g JOIN users u ON u.id=g.received_by WHERE g.po_id=? ORDER BY g.id", po.id);
  const grnLines = await all<any>("SELECT gl.*, pl.description, pl.unit FROM mr_grn_lines gl JOIN mr_po_lines pl ON pl.id=gl.po_line_id WHERE pl.po_id=?", po.id);
  const requests = [...new Map(lines.filter((l: any) => l.request_id).map((l: any) => [l.request_id, l.req_number])).entries()];
  // The request number is a link only for people who may open that request (Accounts, for example, may not).
  const opens = new Set(requests.length ? (await all<any>(`SELECT id, requested_by, site_id, is_draft FROM mr_requests WHERE id IN (${requests.map(() => "?").join(",")})`, ...requests.map(([rid]) => rid)))
    .filter((r) => canSeeRequest(w, r)).map((r) => r.id) : []);
  const reqNo = (rid: number, num: string) => (opens.has(rid) ? <Link className="link" href={`/requests/${rid}`}>{num}</Link> : num);
  const opensSupplier = !goodsOnly && (canPage(w, "suppliers") || canPage(w, "pos")); // the same rule as the supplier page
  const directLines = lines.filter((l: any) => !l.request_line_id).length;
  const s = po.status;
  const allDocs = await poDocs(po.id);
  const docs = allDocs.filter((d: any) => d.kind === "proforma");
  const taxInvoices = allDocs.filter((d: any) => d.kind === "tax_invoice");
  const sums = invoiceSums(lines, allDocs, Number(po.vat_rate)), invState = invoiceState(sums, s === "closed");
  // Accounts agent: the supplier's private upload link (for whoever buys or pays; made the first time it is shown).
  const out = PO_OUT.includes(s);
  const uploadLink = out && canUploadProforma(w) && !goodsOnly ? await supplierLink(ctx.cid, po.id) : null;
  const totals = poTotals(lines, Number(po.vat_rate));
  const hasEmail = !!String(po.supplier_email || "").trim();
  const mail = await supplierMail(po);
  const mailFailed = mail.failed && !goodsOnly && ["approved", "sent", "confirmed", "partially_delivered"].includes(s);
  const cancelable = received === 0 && !po.paid_at && ["draft", "pending_approval", "rejected", "approved", "sent", "confirmed", "partially_delivered"].includes(s);
  // Who decides this purchase, so someone without the button knows who it is waiting for
  const deciders = s === "pending_approval" && !await canDecidePo(ctx.cid, w)
    ? await usersWithRole(ctx.cid, await companyHasPurchaseApprover(ctx.cid) ? "purchase_approver" : "request_approver") : [];

  return (
    <div className="space-y-6">
      <PageHead title={<span className="flex items-center gap-3">{po.number} <Badge status={s} kind="po" /></span>}
        sub={`${po.supplier_name} · deliver to ${po.site_name} · raised by ${po.created_by_name} ${fmtDateTime(po.created_at)}`}>
        {!goodsOnly && <Link href={`/print/po/${po.id}`} target="_blank" className="btn">Print LPO</Link>}
        {!goodsOnly && <PdfButton href={`/api/pdf/po/${po.id}`} name={po.number} label="Download PDF" className="btn" />}
        {edit && !grns.length && ["draft", "pending_approval", "rejected", "approved"].includes(s) && <Link href={`/pos/${po.id}/edit`} className="btn">{s === "draft" ? "Edit draft" : "Edit PO"}</Link>}
        {edit && s === "draft" && (
          <form action={submitPoDraftAction}><input type="hidden" name="id" value={po.id} /><button className="btn btn-primary" type="submit">{directLines ? "Submit for purchase approval" : "Submit and email to supplier"}</button></form>
        )}
        {edit && s === "approved" && (
          <form action={emailPoToSupplierAction}><input type="hidden" name="id" value={po.id} /><button className="btn btn-primary" type="submit" disabled={!hasEmail} title={hasEmail ? undefined : "Add the supplier's email on the supplier page first"}>Email LPO to supplier</button></form>
        )}
        {edit && ["sent", "confirmed", "partially_delivered"].includes(s) && hasEmail && (
          <form action={emailPoToSupplierAction} data-confirm={`Email ${po.number} to ${po.supplier_email} again?`} data-confirm-title="Email LPO again" data-confirm-ok="Email again">
            <input type="hidden" name="id" value={po.id} /><button className="btn" type="submit">Email LPO again</button>
          </form>
        )}
        {edit && s === "pending_approval" && (
          <form action={resendPoEmailAction} data-confirm="Email the purchase approvers again with new Approve / Reject buttons. The buttons in older emails stop working." data-confirm-title="Send approval email again" data-confirm-ok="Send again">
            <input type="hidden" name="id" value={po.id} /><button className="btn" type="submit">Send again</button>
          </form>
        )}
        {await canDecidePo(ctx.cid, w) && s === "pending_approval" && (
          <>
            <form action={decidePoAction}><input type="hidden" name="id" value={po.id} /><input type="hidden" name="decision" value="approve" /><button className="btn btn-success" type="submit">Approve purchase</button></form>
            <form action={decidePoAction} data-confirm="Whoever raised it is told why." data-confirm-title={`Reject ${po.number}?`} data-confirm-ok="Reject purchase" data-confirm-tone="danger" data-confirm-reason="required">
              <input type="hidden" name="id" value={po.id} /><input type="hidden" name="decision" value="reject" /><button className="btn" type="submit">Reject purchase</button></form>
          </>
        )}
        {edit && s === "approved" && (
          <form action={poTransitionAction} data-confirm="Only if you sent the LPO yourself (not by the app's email). Accounts get their copy." data-confirm-title="Mark sent to supplier" data-confirm-ok="Mark sent">
            <input type="hidden" name="id" value={po.id} /><input type="hidden" name="to" value="sent" /><button className="btn" type="submit">Mark sent to supplier</button>
          </form>
        )}
        {edit && s === "sent" && <Transition id={po.id} to="confirmed" label="Supplier confirmed" />}
        {keepsSite(w, po.site_id) && ["approved", "sent", "confirmed", "partially_delivered"].includes(s) && <Link href={`/pos/${po.id}/receive`} className="btn btn-primary">Receive goods (GRN)</Link>}
        {edit && ["partially_delivered", "fully_delivered"].includes(s) && (
          <Transition id={po.id} to="closed" label="Close PO" confirm={s === "partially_delivered" ? "Nothing more is expected on this LPO. Lines with goods received stay with what came; lines with nothing received are Cancelled." : "Close this PO?"} />
        )}
        {edit && cancelable && (
          <Transition id={po.id} to="cancelled" label="Cancel PO" confirm={`${mail.reached ? "The supplier already has this LPO and is not told by the app: call or email them that it is cancelled.\n" : ""}Its lines go back to “Approved – to buy”.`} tone="danger" reason="optional" />
        )}
      </PageHead>
      <Flash sp={sp} />
      {mailFailed && (
        <div role="alert" className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-900 ring-1 ring-rose-600/20">
          <b>The email to the supplier did not go out.</b>{!edit ? null : hasEmail ? <> Press <b>{s === "approved" ? "Email LPO to supplier" : "Email LPO again"}</b>. It goes to {po.supplier_email}: check that this address is right.</> : <> Add the supplier&apos;s email address first, then send it again.</>}
        </div>
      )}
      {s === "draft" && !goodsOnly && (
        <div role="note" className="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-700 ring-1 ring-slate-900/10">
          This PO is a <b>draft</b>. Nobody has been emailed. Check it, then press <b>{directLines ? "Submit for purchase approval" : "Submit and email to supplier"}</b>.
        </div>
      )}
      {s === "approved" && !goodsOnly && (
        <div role="note" className="rounded-lg bg-sky-50 px-4 py-3 text-sm text-sky-900 ring-1 ring-sky-600/20">
          Ready to go to the supplier, but <b>not emailed yet</b>{hasEmail ? " (email was off or the address is not a real one)" : `: ${po.supplier_name} has no email address`}.
          {" "}{hasEmail ? <>Press <b>Email LPO to supplier</b>.</> : <>Add it on the {opensSupplier ? <Link className="link" href={`/suppliers/${po.supplier_id}`}>supplier page</Link> : "supplier page"}, or send the LPO yourself and press <b>Mark sent to supplier</b>.</>}
        </div>
      )}
      {out && s !== "closed" && !po.paid_at && !goodsOnly && (
        <div role="note" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-600/20">
          <b>Not paid yet.</b> {docs.length ? "The proforma invoice is with Accounts for payment." : "Waiting for the supplier's proforma invoice: upload it below when it comes, and Accounts are emailed."}
          {" "}The supplier delivers after payment (receiving is still possible if the goods come first).
        </div>
      )}
      {s === "pending_approval" && !await canDecidePo(ctx.cid, w) && (
        <div role="note" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-600/20">
          Waiting for purchase approval by <b>{deciders.map((d) => d.name).join(", ") || "nobody yet"}</b>{deciders.length ? ", who was emailed" : ""}.
          {" "}Only the purchase approver can approve purchases{w.isAdmin ? <>: change who that is in <Link className="link" href="/settings">Settings → Access &amp; roles</Link></> : ""}.
        </div>
      )}

      <section className="card">
        <Dl items={[
          ["Supplier", <span key="s">{opensSupplier ? <Link className="link" href={`/suppliers/${po.supplier_id}`}>{po.supplier_name}</Link> : po.supplier_name}{po.supplier_phone ? ` · ${po.supplier_phone}` : ""}</span>], ["Deliver to", `${po.site_name} (${po.store_name})`],
          ["Requests", <span key="r">{requests.map(([rid, num], i) => <span key={rid}>{i ? ", " : ""}{reqNo(rid, num)}</span>)}{directLines ? <span className="text-slate-600">{requests.length ? " · " : ""}{directLines} line{directLines === 1 ? "" : "s"} bought directly (no request), into stock</span> : null}</span>],
          ["Payment terms", po.payment_terms], ["Delivery date", po.delivery_date], ["Contact person", po.contact_person],
          ["Quotation", po.quotation_ref ? `${po.quotation_ref}${po.quotation_date ? ` (${po.quotation_date})` : ""}` : ""], ["Notes", po.notes],
          ["Purchase decision", po.decided_at ? `${s === "rejected" ? "Rejected" : "Approved"} by ${po.decided_by_name} ${fmtDateTime(po.decided_at)}` : s === "pending_approval" ? "Waiting" : out ? "Not needed: the request was approved" : ""],
          ["Rejection reason", po.reject_reason], ["Sent", fmtDateTime(po.sent_at)], ["Supplier email", po.supplier_email], ["CC copies to", po.cc_emails],
          ["Supplier bank account", canSeeBank(w) && po.supplier_bank ? <span key="bank" className="whitespace-pre-line">{po.supplier_bank}</span> : ""],
          ["Total incl. VAT", `AED ${money(totals.grand)}`],
          ["Proforma invoice", docs.length ? `${docs[0].doc_ref ? `No. ${docs[0].doc_ref} · ` : ""}${docs[0].amount != null ? `AED ${money(docs[0].amount)} · ` : ""}uploaded ${fmtDateTime(docs[0].uploaded_at)}` : out ? "Not received yet" : ""],
          ["Payment", po.payment_ref ? `${po.payment_ref} (${fmtDateTime(po.paid_at)})` : out ? "Not paid yet" : ""],
          ["Tax invoice", taxInvoices.length ? `${taxInvoices[0].doc_ref ? `No. ${taxInvoices[0].doc_ref} · ` : ""}${taxInvoices[0].amount != null ? `AED ${money(taxInvoices[0].amount)} · ` : ""}uploaded ${fmtDateTime(taxInvoices[0].uploaded_at)}` : ""],
        ].filter(([k]) => !goodsOnly || !["Payment terms", "Quotation", "Purchase decision", "Rejection reason", "Supplier email", "CC copies to", "Supplier bank account", "Total incl. VAT", "Proforma invoice", "Payment", "Tax invoice"].includes(k as string)) as [string, React.ReactNode][]} />
      </section>

      {out && !goodsOnly && (allDocs.length > 0 || canUploadProforma(w)) && (
        <section className="card" id="proforma">
          <h2 className="card-title" id="invoices">Supplier invoices</h2>
          <p className="mb-4 text-sm text-slate-600">The supplier&apos;s proforma invoice (to pay) and, after delivery, the tax invoice. Each one is saved on the LPO and emailed to the Accounts team.</p>
          {uploadLink && (
            <div className="mb-4 rounded-lg bg-indigo-50/60 p-3 ring-1 ring-indigo-600/10">
              <div className="mb-2 text-sm text-indigo-950"><b>Supplier upload link</b> · the supplier uploads the proforma and the tax invoice here, no sign-in. It is in the LPO email; you can also send it by WhatsApp.</div>
              <CopyLink path={uploadLink} label="Supplier upload link" />
            </div>
          )}
          {allDocs.length > 0 && (
            <ul className="mb-4 divide-y divide-slate-100 rounded-lg ring-1 ring-slate-900/5">
              {allDocs.map((d: any) => (
                <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${d.kind === "tax_invoice" ? "bg-emerald-50 text-emerald-700" : "bg-sky-50 text-sky-700"}`}>{d.kind === "tax_invoice" ? "Tax invoice" : "Proforma"}</span>
                  {d.grn_number && <span className="text-slate-600">for {d.grn_number}</span>}
                  <a className="link font-medium" href={`/api/file/${d.file}`} target="_blank" rel="noreferrer">{d.original_name || `${d.kind === "tax_invoice" ? "Tax invoice" : "Proforma"} ${d.id}`}</a>
                  {d.doc_ref && <span>No. {d.doc_ref}</span>}
                  {d.amount != null && <span className={d.kind === "proforma" && Math.abs(Number(d.amount) - totals.grand) > 0.009 ? "font-medium text-amber-700" : ""}>AED {money(d.amount)}{d.kind === "proforma" && Math.abs(Number(d.amount) - totals.grand) > 0.009 ? ` (LPO total AED ${money(totals.grand)})` : ""}</span>}
                  {d.doc_date && <span>{d.doc_date}</span>}
                  <span className="text-slate-500">{d.uploaded_by_name} · {fmtDateTime(d.uploaded_at)}{d.kind === "proforma" && d.id === docs[0]?.id && docs.length > 1 ? " · latest" : ""}</span>
                  {d.notes && <span className="w-full text-xs text-slate-500">{d.notes}</span>}
                </li>
              ))}
            </ul>
          )}
          {taxInvoices.length > 0 && (
            <p className={`mb-4 rounded-lg px-4 py-3 text-sm ring-1 ${invState === "over" || invState === "not-come" ? "bg-rose-50 text-rose-900 ring-rose-200" : "bg-slate-50 text-slate-700 ring-slate-200"}`} data-testid="invoice-sums">
              Tax invoices: <b>AED {money(sums.invoiced)}</b> of AED {money(sums.total)} on this LPO{sums.noAmount ? ` (${sums.noAmount} without an amount)` : ""} · goods delivered so far: AED {money(sums.delivered)}.
              {" "}<b>{INVOICE_STATE[invState]}</b>
            </p>
          )}
          {canUploadProforma(w) && s !== "closed" && (
            <form action={uploadProformaAction} encType="multipart/form-data" className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end">
              <input type="hidden" name="id" value={po.id} />
              <div className="sm:col-span-2"><label className="label" htmlFor="pi_kind">Type</label>
                <select id="pi_kind" name="kind" className="input" defaultValue={sp.inv === "tax" || (grns.length && (docs.length || po.paid_at)) ? "tax_invoice" : "proforma"}><option value="proforma">{docs.length ? "Revised proforma" : "Proforma invoice"}</option><option value="tax_invoice">Tax invoice</option></select></div>
              <div className="sm:col-span-3"><label className="label" htmlFor="pi_file">File (PDF or photo) *</label><input id="pi_file" name="file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required className="input" /></div>
              <div className="sm:col-span-2"><label className="label" htmlFor="pi_ref">Invoice no.</label><input id="pi_ref" name="doc_ref" className="input" /></div>
              <div className="sm:col-span-2"><label className="label" htmlFor="pi_amt">Amount (AED)</label><input id="pi_amt" name="amount" type="number" step="any" min="0" className="input" placeholder={money(totals.grand)} /></div>
              <div className="sm:col-span-1"><label className="label" htmlFor="pi_notes">Note</label><input id="pi_notes" name="notes" className="input" /></div>
              {grns.length > 0 && <div className="sm:col-span-10"><label className="label" htmlFor="pi_grn">Tax invoice for</label>
                <select id="pi_grn" name="grn_id" className="input" defaultValue=""><option value="">The whole LPO, or not sure</option>{grns.map((g) => <option key={g.id} value={g.id}>{g.number}: {grnLines.filter((x) => x.grn_id === g.id && x.qty_received > 0).map((x) => `${qtyFmt(x.qty_received)} ${x.unit} ${x.description}`).join(", ") || "nothing accepted"}</option>)}</select></div>}
              <div className="sm:col-span-2"><button className="btn btn-primary w-full" type="submit">Upload &amp; email Accounts</button></div>
            </form>
          )}
        </section>
      )}

      <section className="card overflow-x-auto">
        <h2 className="card-title">Delivery progress</h2>
        <table className="tbl tbl-stack">
          <thead><tr><th>Item</th><th>Request</th><th>Requested</th><th>Ordered</th><th>Received</th><th>Line status</th></tr></thead>
          <tbody>
            {lines.map((l: any) => (
              <tr key={l.id}>
                <td>{l.description}</td>
                <td>{l.request_id ? reqNo(l.request_id, l.req_number) : <span className="text-slate-500">Direct purchase</span>}</td>
                <td>{l.request_id ? <>{qtyFmt(l.approved_qty ?? l.asked_qty)} {l.unit}{l.approved_qty != null && Number(l.approved_qty) !== Number(l.asked_qty) ? <div className="text-xs text-slate-500">approved of {qtyFmt(l.asked_qty)}</div> : null}</> : <span className="text-slate-400">—</span>}</td>
                <td>{qtyFmt(l.qty)} {l.unit}{po.quotation_ref ? <div className="text-xs text-slate-500">quote {po.quotation_ref}</div> : null}</td><td>{qtyFmt(l.received_qty)} {l.unit}</td>
                <td><Badge status={l.request_id ? l.line_status : Number(l.received_qty) >= Number(l.qty) - 1e-9 ? "delivered" : Number(l.received_qty) > 0 ? "partially_delivered" : "po_raised"} kind="line" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {canLogPayment(w) && out && (
        <section className="card">
          <h2 className="card-title">Payment</h2>
          {!docs.length && !po.paid_at && <p className="mb-3 text-sm text-amber-800">No proforma invoice uploaded yet. You can still log a payment.</p>}
          <form action={paymentAction} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="id" value={po.id} />
            <div><label className="label" htmlFor="payment_ref">Payment reference *</label><input id="payment_ref" name="payment_ref" defaultValue={po.payment_ref || ""} className="input w-64" required placeholder="Cheque / transfer no." /></div>
            <button className="btn btn-primary" type="submit">{po.payment_ref ? "Update payment" : "Log payment"}</button>
          </form>
        </section>
      )}

      {grns.length > 0 && (
        <section className="card scroll-mt-24 overflow-x-auto" id="received">
          <h2 className="card-title">Goods received</h2>
          <table className="tbl tbl-stack">
            <thead><tr><th>GRN</th><th>When / who</th><th>Placed at</th><th>Items</th><th>Photo</th><th>Tax invoice</th></tr></thead>
            <tbody>
              {grns.map((g) => (
                <tr key={g.id}>
                  <td className="font-medium">{g.number}{g.dn_ref ? <div className="text-xs text-slate-500">DN {g.dn_ref}</div> : null}{canSeePos(w) && <div className="mt-1.5"><PdfButton row href={`/api/pdf/grn/${g.id}`} name={g.number} /></div>}</td>
                  <td>{fmtDateTime(g.created_at)}<div className="text-xs text-slate-500">{g.received_by_name}</div></td>
                  <td>{g.location}</td>
                  <td className="text-xs">{grnLines.filter((x) => x.grn_id === g.id).map((x) => (
                    <div key={x.id}>{x.description}: {qtyFmt(x.qty_received)} {x.unit}{x.qty_rejected ? <span className="text-rose-700"> · {qtyFmt(x.qty_rejected)} rejected ({x.reject_reason})</span> : null}{x.expiry_date ? ` · exp ${x.expiry_date}` : ""}{x.batch_date ? ` · batch ${x.batch_date}` : ""}</div>
                  ))}</td>
                  <td>{g.photo ? <a className="link" href={`/api/file/${g.photo}`} target="_blank">View photo</a> : "—"}</td>
                  <td className="min-w-52 text-sm">
                    {taxInvoices.filter((d: any) => d.grn_id === g.id).map((d: any) => <div key={d.id} className="text-emerald-700">{goodsOnly ? <>Saved{d.doc_ref ? ` · No. ${d.doc_ref}` : ""}</> : <a className="link" href={`/api/file/${d.file}`} target="_blank" rel="noreferrer">{d.doc_ref ? `No. ${d.doc_ref}` : "View"}</a>}</div>)}
                    {out && canUploadTaxInvoice(w, po.site_id) && (
                      <details className="mt-1">
                        <summary className="btn btn-sm w-fit cursor-pointer list-none">{taxInvoices.some((d: any) => d.grn_id === g.id) ? "Add another" : "Add tax invoice"}</summary>
                        <form action={uploadProformaAction} encType="multipart/form-data" className="mt-2 space-y-2 text-left">
                          <input type="hidden" name="id" value={po.id} /><input type="hidden" name="kind" value="tax_invoice" /><input type="hidden" name="grn_id" value={g.id} />
                          <div><label className="label" htmlFor={`ti_f_${g.id}`}>Photo or PDF *</label><PhotoInput id={`ti_f_${g.id}`} name="file" accept="image/jpeg,image/png,image/webp,application/pdf" required className="input py-2" /></div>
                          <div><label className="label" htmlFor={`ti_r_${g.id}`}>Invoice number</label><input id={`ti_r_${g.id}`} name="doc_ref" className="input" autoComplete="off" /></div>
                          <div><label className="label" htmlFor={`ti_a_${g.id}`}>Total on the invoice (AED)</label><input id={`ti_a_${g.id}`} name="amount" type="number" step="any" min="0" inputMode="decimal" className="input" /></div>
                          <button className="btn btn-primary btn-sm w-full" type="submit">Save tax invoice</button>
                        </form>
                      </details>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {!goodsOnly && (
        <section className="card overflow-x-auto">
          <h2 className="card-title">LPO</h2>
          <div className="rounded border border-slate-200 p-4" dangerouslySetInnerHTML={{ __html: await lpoHtml(po.id, ctx.cid) }} />
        </section>
      )}

      <section className="card"><h2 className="card-title">History</h2><HistoryTable rows={goodsOnly ? (await history("po", po.id)).map(noMoney) : await history("po", po.id)} /></section>
    </div>
  );
}

import Link from "next/link";
import { redirect } from "next/navigation";
import { paymentAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { canAccounts, canLogPayment, canUploadProforma, NO_PAGE, PO_OUT } from "@/lib/queries";
import { invoiceState, invoiceSums } from "@/lib/invoices";
import { money } from "@/lib/shared";
import { fmtDateTime } from "@/lib/time";
import { Badge, Flash, PageHead } from "@/components/ui";

/**
 * Accounts: the LPOs that went to suppliers, by payment stage.
 * 1. Proforma received → to pay (log the payment here; purchasing and the store are emailed that the supplier can deliver).
 * 2. Sent, waiting for the supplier's proforma invoice.
 * 3. Paid (latest).
 */
export default async function AccountsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!canAccounts(ctx.who)) redirect(NO_PAGE);
  const sp = await searchParams;
  const pay = canLogPayment(ctx.who);
  const statuses = PO_OUT.map((s) => `'${s}'`).join(",");
  const pos = await all<any>(
    `SELECT p.*, s.name site_name, sp.name supplier_name, u.name created_by_name, pu.name paid_by_name,
       ROUND((SELECT COALESCE(SUM(qty*unit_price),0) FROM mr_po_lines WHERE po_id=p.id) * (1 + p.vat_rate/100.0), 2) grand,
       ROUND((SELECT COALESCE(SUM(received_qty*unit_price),0) FROM mr_po_lines WHERE po_id=p.id) * (1 + p.vat_rate/100.0), 2) arrived,
       d.id doc_id, d.file doc_file, d.original_name doc_name, d.doc_ref, d.amount doc_amount, d.uploaded_at doc_at,
       (SELECT COUNT(*) FROM mr_po_docs x WHERE x.po_id=p.id AND x.kind='proforma') n_docs
     FROM mr_pos p JOIN mr_sites s ON s.id=p.site_id JOIN co_suppliers sp ON sp.id=p.supplier_id JOIN users u ON u.id=p.created_by
     LEFT JOIN users pu ON pu.id=p.paid_by
     LEFT JOIN mr_po_docs d ON d.id=(SELECT MAX(id) FROM mr_po_docs WHERE po_id=p.id AND kind='proforma')
     WHERE p.company_id=? AND p.status IN (${statuses})
     ORDER BY COALESCE(d.uploaded_at, p.sent_at, p.created_at)`, ctx.cid,
  );
  // Every tax invoice of these LPOs: there may be one per part delivery.
  const bills = await all<any>("SELECT d.id, d.po_id, d.grn_id, d.kind, d.file, d.doc_ref, d.amount, g.number grn FROM mr_po_docs d LEFT JOIN mr_grns g ON g.id=d.grn_id WHERE d.company_id=? AND d.kind='tax_invoice' ORDER BY d.id", ctx.cid);
  const up = canUploadProforma(ctx.who);
  const Tax = ({ p }: { p: any }) => {
    const mine = bills.filter((b) => b.po_id === p.id), sums = { ...invoiceSums([], mine, 0), total: Number(p.grand), delivered: Number(p.arrived) }, st = invoiceState(sums, p.status === "closed");
    return (
      <div className="text-sm">
        {mine.map((b) => <div key={b.id}><a className="link" href={`/api/file/${b.file}`} target="_blank" rel="noreferrer">{b.doc_ref ? `No. ${b.doc_ref}` : "View"}</a>{b.amount != null && <span className="text-xs text-slate-500"> AED {money(b.amount)}</span>}{b.grn && <span className="text-xs text-slate-500"> · {b.grn}</span>}</div>)}
        {mine.length > 0 && !["full", "done"].includes(st) && <div className="text-xs text-amber-700">{st === "no-amount" ? "Amount not written" : `${st === "over" ? "More than the LPO" : st === "not-come" ? "More than was delivered" : "Part"}: AED ${money(sums.invoiced)} of ${money(st === "not-come" ? sums.delivered : sums.total)}`}</div>}
        {!mine.length && <span className="text-xs text-amber-700">Not received</span>}
        {up && p.status !== "closed" && (!mine.length || st === "part" || st === "short") && <div><Link className="link text-xs" href={`/pos/${p.id}?inv=tax#proforma`}>Upload</Link></div>}
      </div>
    );
  };
  // Closed with a tax invoice and no proforma (goods on credit): nothing more will come, so it is here to pay.
  const billed = (p: any) => bills.filter((b) => b.po_id === p.id);
  const toPay = pos.filter((p) => !p.paid_at && (p.doc_id || (p.status === "closed" && billed(p).length)));
  const waiting = pos.filter((p) => !p.paid_at && !p.doc_id && p.status !== "closed");
  const paid = pos.filter((p) => p.paid_at).sort((a, b) => String(b.paid_at).localeCompare(String(a.paid_at))).slice(0, 50);
  const sum = (list: any[]) => money(list.reduce((t, p) => t + Number(p.doc_amount ?? (p.doc_id ? p.grand : invoiceSums([], billed(p), 0).invoiced || p.arrived)), 0));

  const Lpo = ({ p }: { p: any }) => (
    <td className="whitespace-nowrap">
      <Link className="link font-semibold" href={`/pos/${p.id}`}>{p.number}</Link>
      <div className="mt-0.5"><Badge status={p.status} kind="po" /></div>
    </td>
  );

  return (
    <div className="space-y-6">
      <PageHead title="Accounts" sub="Pay the supplier's proforma, then log the payment." />
      <Flash sp={sp} />

      <section className="card-flush">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <h2 className="text-[15px] font-semibold text-slate-900">Invoice received — to pay <span className="ml-1 font-normal text-slate-400">{toPay.length}</span></h2>
          {toPay.length > 0 && <span className="text-sm text-slate-500">Total <span className="font-semibold tabular-nums text-slate-900">AED {sum(toPay)}</span></span>}
        </div>
        {toPay.length === 0 ? <p className="px-5 py-6 text-sm text-slate-500">Nothing to pay right now.</p> : (
          <div className="overflow-x-auto">
            <table className="tbl tbl-stack">
              <thead><tr><th>LPO</th><th>Supplier</th><th>Project</th><th className="text-right">LPO total</th><th>Invoice</th><th>{pay ? "Log payment" : "Payment"}</th></tr></thead>
              <tbody>
                {toPay.map((p) => {
                  const diff = p.doc_amount != null && Math.abs(Number(p.doc_amount) - Number(p.grand)) > 0.009;
                  return (
                    <tr key={p.id}>
                      <Lpo p={p} />
                      <td>{p.supplier_name}<div className="text-xs text-slate-500">{p.payment_terms || ""}</div></td>
                      <td>{p.site_name}</td>
                      <td className="num">AED {money(p.grand)}</td>
                      <td className="min-w-[200px]">{!p.doc_id ? <><span className="text-xs text-slate-500">Tax invoice</span><Tax p={p} /></> : <>
                        <a className="link" href={`/api/file/${p.doc_file}`} target="_blank" rel="noreferrer">{p.doc_name || "Proforma invoice"}</a>
                        <div className="text-xs text-slate-500">{[p.doc_ref && `No. ${p.doc_ref}`, fmtDateTime(p.doc_at), p.n_docs > 1 && `${p.n_docs} versions`].filter(Boolean).join(" · ")}</div>
                        {p.doc_amount != null && <div className={`text-xs ${diff ? "font-medium text-amber-700" : "text-slate-600"}`}>AED {money(p.doc_amount)}{diff ? " — not the LPO total, check" : ""}</div>}
                      </>}</td>
                      <td className="min-w-[230px]">
                        {pay ? (
                          <form action={paymentAction} className="flex items-center gap-2">
                            <input type="hidden" name="id" value={p.id} /><input type="hidden" name="back" value="accounts" />
                            <input name="payment_ref" required className="input" placeholder="Cheque / transfer no." aria-label={`Payment reference for ${p.number}`} />
                            <button className="btn btn-primary btn-sm whitespace-nowrap" type="submit">Paid</button>
                          </form>
                        ) : <span className="text-sm text-slate-500">Not paid yet</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card-flush">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-[15px] font-semibold text-slate-900">Sent — waiting for the supplier's proforma <span className="ml-1 font-normal text-slate-400">{waiting.length}</span></h2>
          <p className="mt-0.5 text-[13px] text-slate-500">The supplier uploads the proforma through the link in the LPO email (or you or purchasing upload it on the LPO); you are emailed then.</p>
        </div>
        {waiting.length === 0 ? <p className="px-5 py-6 text-sm text-slate-500">None.</p> : (
          <div className="overflow-x-auto">
            <table className="tbl tbl-stack">
              <thead><tr><th>LPO</th><th>Supplier</th><th>Project</th><th className="text-right">LPO total</th><th>Sent</th><th>Raised by</th><th>Proforma</th><th>Tax invoice</th></tr></thead>
              <tbody>
                {waiting.map((p) => (
                  <tr key={p.id}>
                    <Lpo p={p} />
                    <td>{p.supplier_name}</td><td>{p.site_name}</td><td className="num">AED {money(p.grand)}</td>
                    <td className="whitespace-nowrap">{fmtDateTime(p.sent_at) || "—"}</td><td>{p.created_by_name}</td>
                    <td>{up ? <Link className="btn btn-sm" href={`/pos/${p.id}#proforma`}>Upload proforma</Link> : <span className="text-slate-400">Waiting</span>}</td>
                    <td><Tax p={p} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card-flush">
        <div className="border-b border-slate-100 px-5 py-4"><h2 className="text-[15px] font-semibold text-slate-900">Paid <span className="ml-1 font-normal text-slate-400">latest {paid.length}</span></h2></div>
        {paid.length === 0 ? <p className="px-5 py-6 text-sm text-slate-500">No payments logged yet.</p> : (
          <div className="overflow-x-auto">
            <table className="tbl tbl-stack">
              <thead><tr><th>LPO</th><th>Supplier</th><th className="text-right">Amount</th><th>Payment ref.</th><th>Paid</th><th>Proforma</th><th>Tax invoice</th></tr></thead>
              <tbody>
                {paid.map((p) => (
                  <tr key={p.id}>
                    <Lpo p={p} />
                    <td>{p.supplier_name}<div className="text-xs text-slate-500">{p.site_name}</div></td>
                    <td className="num">AED {money(p.doc_amount ?? p.grand)}</td>
                    <td>{p.payment_ref}</td>
                    <td className="whitespace-nowrap">{fmtDateTime(p.paid_at)}<div className="text-xs text-slate-500">{p.paid_by_name}</div></td>
                    <td>{p.doc_file ? <a className="link text-sm" href={`/api/file/${p.doc_file}`} target="_blank" rel="noreferrer">View</a> : <span className="text-slate-400">—</span>}</td>
                    <td><Tax p={p} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

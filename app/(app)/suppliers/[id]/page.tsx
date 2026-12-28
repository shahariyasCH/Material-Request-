import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { saveSupplierAction, setSupplierActiveAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { canSeeBank, canSettings, poCanEdit, canPage, NO_PAGE } from "@/lib/queries";
import { money, qtyFmt } from "@/lib/shared";
import { supplierDetail } from "@/lib/suppliers";
import { fmtDate, fmtDateTime } from "@/lib/time";
import { Badge, Dl, Empty, Flash, HistoryTable, PageHead, Tile } from "@/components/ui";
import SupplierFields from "@/components/SupplierFields";

export default async function SupplierPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!canPage(w, "suppliers") && !canPage(w, "pos")) redirect(NO_PAGE);
  const { id } = await params;
  const sp = await searchParams;
  const d = await supplierDetail(ctx.cid, Number(id));
  if (!d) notFound();
  const { sup } = d;
  const canEdit = poCanEdit(w) || canSettings(w);
  const history = d.history.map((h) => (h.entity === "po" ? { ...h, action: `${h.ref}: ${h.action}` } : h));

  return (
    <div className="space-y-6">
      <PageHead eyebrow={<Link href="/suppliers" className="hover:text-slate-700">Suppliers</Link>}
        title={<span className="flex items-center gap-3">{sup.name}{!sup.active && <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500">Inactive</span>}</span>}
        sub={sup.categories || "No items or categories recorded yet."}>
        {poCanEdit(w) && sup.active ? <Link href="/pos/new" className="btn btn-primary">New PO</Link> : null}
      </PageHead>
      <Flash sp={sp} />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="POs" value={d.pos.filter((p) => p.status !== "cancelled").length} />
        <Tile label="Spend (approved POs)" value={`AED ${money(d.spend)}`} note="Including VAT" />
        <Tile label="Last quote" value={d.lastQuote ? fmtDate(d.lastQuote) : "—"} />
        <Tile label="Last delivery" value={d.lastDelivery ? fmtDate(d.lastDelivery) : "—"} />
      </div>

      <section className="card">
        <h2 className="card-title">Contact</h2>
        <Dl items={[
          ["Contact person", sup.contact_person || "—"], ["Phone", sup.phone || "—"], ["Email", sup.email || "—"],
          ["TRN", sup.trn || "—"], ["Trade licence no.", sup.trade_licence || "—"], ["Address", sup.address || "—"],
          ...(canSeeBank(w) ? [["Bank account", sup.bank_account ? <span key="b" className="whitespace-pre-line">{sup.bank_account}</span> : "—"] as [string, React.ReactNode]] : []),
        ] as [string, React.ReactNode][]} />
      </section>

      <section className="card-flush">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-[15px] font-semibold text-slate-900">Price history</h2>
          <p className="text-sm text-slate-500">Every item bought from {sup.name}, newest first.</p>
        </div>
        {!d.prices.length ? <div className="p-5"><Empty title="Nothing bought yet" /></div> : (
          <div className="overflow-x-auto">
            <table className="tbl tbl-stack">
              <thead><tr><th>Quote date</th><th>Item</th><th className="text-right">Qty</th><th className="text-right">Unit price AED</th><th className="text-right">Delivered</th><th>LPO</th><th>Status</th></tr></thead>
              <tbody>
                {d.prices.map((p, i) => (
                  <tr key={i}>
                    <td className="whitespace-nowrap">{fmtDate(p.quote_date)}{p.quotation_ref ? <div className="text-xs text-slate-500">Quote {p.quotation_ref}</div> : null}</td>
                    <td className="font-medium text-slate-900">{p.description}</td>
                    <td className="num">{qtyFmt(p.qty)} {p.unit}</td>
                    <td className="num font-medium">{money(p.unit_price)}</td>
                    <td className="num">{qtyFmt(p.received_qty)} {p.unit}</td>
                    <td><Link className="link" href={`/pos/${p.po_id}`}>{p.number}</Link></td>
                    <td><Badge status={p.status} kind="po" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="card">
          <h2 className="card-title">Deliveries</h2>
          {!d.grns.length ? <Empty title="No deliveries yet" /> : (
            <ul className="divide-y divide-slate-100 text-sm">
              {d.grns.map((g) => (
                <li key={g.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                  <span><span className="font-medium text-slate-900">{g.number}</span> on <Link className="link" href={`/pos/${g.po_id}`}>{g.po_number}</Link></span>
                  <span className="text-slate-500">{fmtDateTime(g.created_at)} · {g.received_by_name} · {g.location}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="card">
          <h2 className="card-title">History</h2>
          <p className="card-sub">Changes to this supplier and everything that happened on its POs.</p>
          <div className="max-h-[28rem] overflow-y-auto pr-1" tabIndex={0} role="region" aria-label="Price history"><HistoryTable rows={history} /></div>
        </section>
      </div>

      {canEdit && (
        <section className="card">
          <h2 className="card-title">Edit supplier</h2>
          <form action={saveSupplierAction} className="space-y-4">
            <input type="hidden" name="id" value={sup.id} />
            <SupplierFields s={sup} bank={canSeeBank(w)} />
            <div className="flex flex-wrap justify-end gap-2">
              <button className="btn btn-primary" type="submit">Save supplier</button>
            </div>
          </form>
          <form action={setSupplierActiveAction} className="mt-3 flex justify-end"
            {...(sup.active ? { "data-confirm": `Make ${sup.name} inactive? It is no longer offered on new POs. Its history stays.`, "data-confirm-title": "Make supplier inactive", "data-confirm-ok": "Make inactive" } : {})}>
            <input type="hidden" name="id" value={sup.id} /><input type="hidden" name="active" value={sup.active ? "0" : "1"} />
            <button className="btn" type="submit">{sup.active ? "Make inactive" : "Make active again"}</button>
          </form>
        </section>
      )}
    </div>
  );
}

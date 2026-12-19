import Link from "next/link";
import { gpsPoint, gpsText, mapLink } from "@/lib/geo";
import { redirect } from "next/navigation";
import { AlertTriangle, PackageCheck } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { canManage, canSeePos, isStoreKeeper, canPage, NO_PAGE } from "@/lib/queries";
import { grnLog, receivingSites, waitingPos } from "@/lib/receiving";
import { qtyFmt } from "@/lib/shared";
import { fmtDate, fmtDateTime } from "@/lib/time";
import PdfButton from "@/components/PdfButton";
import { Badge, Empty, Flash, PageHead, Tile } from "@/components/ui";

export default async function ReceivingPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!canPage(w, "receiving")) redirect(NO_PAGE);
  const sp = await searchParams;
  const stores = receivingSites(ctx.cid, w);
  const store = Number(sp.store) || 0;
  const ids = store && stores.some((s) => s.id === store) ? [store] : stores.map((s) => s.id);
  const waiting = waitingPos(ctx.cid, ids);
  const rejectedOnly = sp.show === "rejected";
  const log = grnLog(ctx.cid, ids, { days: 60, rejectedOnly });
  const rejected30 = grnLog(ctx.cid, ids, { days: 30, rejectedOnly: true });
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const grnsWeek = new Set(log.filter((l) => l.created_at.slice(0, 10) >= weekAgo).map((l) => l.grn_id)).size;
  const q = (o: Record<string, string>) => {
    const p = new URLSearchParams({ ...(store ? { store: String(store) } : {}), ...(rejectedOnly ? { show: "rejected" } : {}), ...o });
    for (const [k, v] of [...p]) if (!v) p.delete(k);
    return `/receiving${p.size ? `?${p}` : ""}`;
  };

  return (
    <div className="space-y-6">
      <PageHead title="Receiving" sub="Goods arriving at your store: receive them against their LPO, say exactly where they were placed, and turn away anything wet, torn or damaged." />
      <Flash sp={sp} />
      {stores.length > 1 && (
        <nav aria-label="Store" className="flex flex-wrap gap-1.5">
          <Link href={q({ store: "" })} aria-current={!store ? "page" : undefined} className={`btn btn-sm ${!store ? "btn-primary" : ""}`}>All stores</Link>
          {stores.map((s) => <Link key={s.id} href={q({ store: String(s.id) })} aria-current={store === s.id ? "page" : undefined} className={`btn btn-sm ${store === s.id ? "btn-primary" : ""}`}>{s.store_name}</Link>)}
        </nav>
      )}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="Waiting to be received" value={waiting.length} note="Approved LPOs with goods still to come" />
        <Tile label="Delivery overdue" value={waiting.filter((p) => p.overdue).length} warn={waiting.some((p) => p.overdue)} note="Past the LPO's delivery date" />
        <Tile label="Received this week" value={grnsWeek} note="Goods-received notes (GRN)" />
        <Tile label="Rejected / damaged" value={rejected30.length} warn={rejected30.length > 0} note="Lines in the last 30 days" href={q({ show: "rejected" })} />
      </div>

      <section className="card-flush">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-[15px] font-semibold text-slate-900">Waiting to be received</h2>
          <p className="text-sm text-slate-500">Earliest expected delivery first. Open one to log what arrived.</p>
        </div>
        {!waiting.length ? <div className="p-5"><Empty title="Nothing on its way">Approved LPOs for your store show here until all goods are in.</Empty></div> : (
          <div className="overflow-x-auto">
            <table className="tbl tbl-stack">
              <thead><tr><th>LPO</th><th>Supplier</th><th>Store</th><th>Expected</th><th>Still to come</th><th>Status</th><th><span className="sr-only">Receive</span></th></tr></thead>
              <tbody>
                {waiting.map((p) => (
                  <tr key={p.id}>
                    <td className="whitespace-nowrap"><Link className="font-semibold text-slate-900 hover:text-indigo-600" href={`/pos/${p.id}`}>{p.number}</Link>{canSeePos(w) && <div className="mt-1.5"><PdfButton row href={`/api/pdf/po/${p.id}`} name={p.number} /></div>}</td>
                    <td>{p.supplier_name}{p.supplier_phone ? <div className="text-xs text-slate-500">{p.supplier_phone}</div> : null}</td>
                    <td>{p.store_name}</td>
                    <td className="whitespace-nowrap">{p.delivery_date ? <span className={p.overdue ? "inline-flex items-center gap-1 font-semibold text-rose-700" : ""}>{p.overdue && <AlertTriangle className="size-3.5" aria-hidden />}{fmtDate(p.delivery_date)}{p.overdue ? " · overdue" : ""}</span> : <span className="text-slate-400">Not set</span>}</td>
                    <td className="text-[13px]">{p.open.map((l: any, i: number) => <div key={i}>{qtyFmt(Number(l.qty) - Number(l.received_qty))} {l.unit} {l.description}</div>)}</td>
                    <td><Badge status={p.status} kind="po" /></td>
                    <td className="text-right"><Link href={`/pos/${p.id}/receive`} className="btn btn-primary btn-sm"><PackageCheck className="size-4" aria-hidden />Receive</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card-flush">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-[15px] font-semibold text-slate-900">{rejectedOnly ? "Rejected and damaged goods" : "Goods received"}</h2>
            <p className="text-sm text-slate-500">Last 60 days, newest first. Rejected quantities are flagged in red.</p>
          </div>
          <nav aria-label="Goods received" className="inline-flex rounded-lg bg-slate-100 p-1 text-sm font-medium">
            <Link href={q({ show: "" })} aria-current={!rejectedOnly ? "page" : undefined} className={`rounded-md px-3 py-1 ${!rejectedOnly ? "bg-white text-slate-900 shadow-xs" : "text-slate-600"}`}>All</Link>
            <Link href={q({ show: "rejected" })} aria-current={rejectedOnly ? "page" : undefined} className={`rounded-md px-3 py-1 ${rejectedOnly ? "bg-white text-slate-900 shadow-xs" : "text-slate-600"}`}>Rejected only</Link>
          </nav>
        </div>
        {!log.length ? <div className="p-5"><Empty title={rejectedOnly ? "Nothing rejected" : "Nothing received yet"} /></div> : (
          <div className="overflow-x-auto">
            <table className="tbl tbl-stack">
              <thead><tr><th>GRN</th><th>Item</th><th className="text-right">Accepted</th><th>Rejected / damaged</th><th>Batch / expiry</th><th>Placed at</th><th>Received by</th></tr></thead>
              <tbody>
                {log.map((l, i) => (
                  <tr key={i} className={l.qty_rejected > 0 ? "bg-rose-50/50" : ""}>
                    <td className="whitespace-nowrap"><span className="font-medium text-slate-900">{l.number}</span><div className="text-xs text-slate-500"><Link className="link" href={`/pos/${l.po_id}`}>{l.po_number}</Link> · {l.supplier_name}{l.dn_ref ? ` · DN ${l.dn_ref}` : ""}</div>{canSeePos(w) && log[i - 1]?.grn_id !== l.grn_id && <div className="mt-1.5"><PdfButton row href={`/api/pdf/grn/${l.grn_id}`} name={l.number} /></div>}</td>
                    <td>{l.description}</td>
                    <td className="num">{qtyFmt(l.qty_received)} {l.unit}</td>
                    <td>{l.qty_rejected > 0 ? <span className="inline-flex items-start gap-1 font-medium text-rose-700"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />{qtyFmt(l.qty_rejected)} {l.unit}: {l.reject_reason}</span> : <span className="text-slate-300">—</span>}</td>
                    <td className="text-xs">{l.batch_date ? <div>Batch {l.batch_date}</div> : null}{l.expiry_date ? <div>Expires {l.expiry_date}</div> : null}{!l.batch_date && !l.expiry_date ? <span className="text-slate-300">—</span> : null}</td>
                    <td>{l.location}<div className="text-xs text-slate-500">{l.store_name}{l.photo ? <> · <a className="link" href={`/api/file/${l.photo}`} target="_blank">Photo</a></> : null}</div>
                      {l.gps_check && <div className={`text-xs ${l.gps_check === "away" ? "font-medium text-amber-800" : l.gps_check === "on_site" ? "text-emerald-700" : "text-slate-500"}`}>
                        {l.gps_lat != null ? <a className="hover:underline" href={mapLink(l.gps_lat, l.gps_lng)} target="_blank" rel="noreferrer">{gpsText(l)}<span className="block text-slate-500 underline">{gpsPoint(l)}</span></a> : gpsText(l)}</div>}</td>
                    <td className="whitespace-nowrap">{l.received_by_name}<div className="text-xs text-slate-500">{fmtDateTime(l.created_at)}</div></td>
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

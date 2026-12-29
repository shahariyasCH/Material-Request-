import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertTriangle, CircleCheck, CircleX, Mic, PackageCheck, Search, Truck } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { canManage, canSeeLpo, canSeePos, isStoreKeeper, canPage, NO_PAGE, PO_OUT } from "@/lib/queries";
import { gateCheck, grnLog, receivingSites, waitingPos } from "@/lib/receiving";
import { qtyFmt } from "@/lib/shared";
import { fmtDate, fmtDateTime } from "@/lib/time";
import PdfButton from "@/components/PdfButton";
import { AlertBar, Badge, BottomAction, Empty, Flash, PageHead, Segments, Tile } from "@/components/ui";

export default async function ReceivingPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!canPage(w, "receiving")) redirect(NO_PAGE);
  const sp = await searchParams;
  const stores = await receivingSites(ctx.cid, w);
  const store = Number(sp.store) || 0;
  const ids = store && stores.some((s) => s.id === store) ? [store] : stores.map((s) => s.id);
  const waiting = await waitingPos(ctx.cid, ids);
  const gateText = String(sp.gate || "").trim();
  const gate = gateText ? await gateCheck(ctx.cid, ids, gateText) : null;
  const rejectedOnly = sp.show === "rejected";
  const log = await grnLog(ctx.cid, ids, { days: 60, rejectedOnly });
  const rejected30 = await grnLog(ctx.cid, ids, { days: 30, rejectedOnly: true });
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const grnsWeek = new Set(log.filter((l) => l.created_at.slice(0, 10) >= weekAgo).map((l) => l.grn_id)).size;
  const q = (o: Record<string, string>) => {
    const p = new URLSearchParams({ ...(store ? { store: String(store) } : {}), ...(rejectedOnly ? { show: "rejected" } : {}), ...(gateText ? { gate: gateText } : {}), ...o });
    for (const [k, v] of [...p]) if (!v) p.delete(k);
    return `/receiving${p.size ? `?${p}` : ""}`;
  };

  return (
    <div className="space-y-6">
      <PageHead title="Receiving" sub="Check in deliveries that arrive at your store.">
        <Link href="/receiving/chat" className="btn btn-primary max-lg:hidden"><Mic className="size-4" aria-hidden />Receive by chat</Link>
      </PageHead>
      <Flash sp={sp} />
      {stores.length > 1 && (
        <Segments label="Store" items={[{ href: q({ store: "" }), label: "All stores", active: !store }, ...stores.map((s) => ({ href: q({ store: String(s.id) }), label: s.store_name, active: store === s.id }))]} />
      )}
      {waiting.some((p) => p.overdue) && <div className="lg:hidden"><AlertBar href="#waiting-h">{waiting.filter((p) => p.overdue).length} deliver{waiting.filter((p) => p.overdue).length === 1 ? "y is" : "ies are"} late</AlertBar></div>}
      <section className="card space-y-3" aria-labelledby="gate-h" data-testid="gate-check">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-indigo-50 text-indigo-600"><Truck className="size-5" aria-hidden /></span>
          <div>
            <h2 id="gate-h" className="text-[15px] font-semibold text-slate-900">Truck at the gate?</h2>
            <p className="text-sm text-slate-500">Before unloading, type the LPO number or the supplier name from the delivery note to see what we are still expecting.</p>
          </div>
        </div>
        <form action="/receiving" className="flex gap-2">
          {store ? <input type="hidden" name="store" value={store} /> : null}
          <label htmlFor="gate" className="sr-only">LPO number or supplier</label>
          <input id="gate" name="gate" defaultValue={gateText} placeholder="e.g. 021 or Hard Block" className="input flex-1" autoComplete="off" enterKeyHint="search" />
          <button className="btn btn-primary" type="submit"><Search className="size-4" aria-hidden />Check</button>
        </form>
        {gate && (
          <div className="space-y-3" role="status">
            {gate.open.map((p) => (
              <div key={p.id} className="rounded-xl bg-emerald-50 p-4 ring-1 ring-emerald-200">
                <div className="flex flex-wrap items-center gap-2">
                  <CircleCheck className="size-5 text-emerald-600" aria-hidden />
                  <b className="text-slate-900">{p.number}</b><span className="text-slate-600">· {p.supplier_name} · {p.store_name}</span><Badge status={p.status} kind="po" />
                </div>
                <p className="mt-2 text-sm font-medium text-emerald-900">Expected. Still to come on this LPO:</p>
                <ul className="mt-1 space-y-0.5 text-base font-semibold text-slate-900">
                  {p.open.map((l: any, i: number) => <li key={i}>{qtyFmt(l.rest)} {l.unit} {l.description}<span className="ml-1 text-xs font-normal text-slate-500">of {qtyFmt(l.qty)} ordered</span></li>)}
                </ul>
                {p.deliveries > 0 && <p className="mt-2 text-sm text-amber-900"><b>Part already arrived</b> ({p.deliveries} deliver{p.deliveries === 1 ? "y" : "ies"}, last on {fmtDateTime(p.lastDelivery)}): {p.got.map((l: any) => `${qtyFmt(l.received_qty)} ${l.unit} ${l.description}`).join(", ")}. This truck should bring the rest.</p>}
                <p className="mt-2 text-xs text-slate-600">Check the truck carries only these items and no more than these quantities.</p>
                <Link href={`/pos/${p.id}/receive`} className="btn btn-primary mt-3"><PackageCheck className="size-4" aria-hidden />Receive this delivery</Link>
              </div>
            ))}
            {gate.done.map((p) => (
              <div key={p.id} className="rounded-xl bg-rose-50 p-4 ring-1 ring-rose-200">
                <div className="flex flex-wrap items-center gap-2">
                  <CircleX className="size-5 text-rose-600" aria-hidden />
                  <b className="text-slate-900">{p.number}</b><span className="text-slate-600">· {p.supplier_name} · {p.store_name}</span><Badge status={p.status} kind="po" />
                </div>
                <p className="mt-2 text-sm text-rose-900"><b>Already fully received{p.lastDelivery ? ` (last delivery ${fmtDateTime(p.lastDelivery)})` : ""}.</b> Nothing more is expected on this LPO: do not unload without asking purchasing.</p>
              </div>
            ))}
            {!gate.open.length && !gate.done.length && (
              <p className="flex items-start gap-2 rounded-xl bg-amber-50 p-4 text-sm text-amber-950 ring-1 ring-amber-200">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>No LPO for your store matches “{gateText}”. <b>This truck is not expected.</b> Do not unload: check the LPO number on the delivery note, or call purchasing.</span>
              </p>
            )}
          </div>
        )}
      </section>

      <div className="grid grid-cols-2 gap-4 max-lg:hidden lg:grid-cols-4">
        <Tile label="Waiting to be received" value={waiting.length} note="Approved LPOs with goods still to come" />
        <Tile label="Delivery overdue" value={waiting.filter((p) => p.overdue).length} warn={waiting.some((p) => p.overdue)} note="Past the LPO's delivery date" />
        <Tile label="Received this week" value={grnsWeek} note="Goods-received notes (GRN)" />
        <Tile label="Rejected / damaged" value={rejected30.length} warn={rejected30.length > 0} note="Lines in the last 30 days" href={q({ show: "rejected" })} />
      </div>

      <section className="card-flush scroll-mt-24" id="waiting-h">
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
                    <td className="whitespace-nowrap"><Link className="font-semibold text-slate-900 hover:text-indigo-600" href={`/pos/${p.id}`}>{p.number}</Link>{canSeeLpo(w) && <div className="mt-1.5"><PdfButton row href={`/api/pdf/po/${p.id}`} name={p.number} /></div>}</td>
                    <td>{p.supplier_name}{p.supplier_phone ? <div className="text-xs text-slate-500">{p.supplier_phone}</div> : null}</td>
                    <td>{p.store_name}</td>
                    <td className="whitespace-nowrap">{p.delivery_date ? <span className={p.overdue ? "inline-flex items-center gap-1 font-semibold text-rose-700" : ""}>{p.overdue && <AlertTriangle className="size-3.5" aria-hidden />}{fmtDate(p.delivery_date)}{p.overdue ? " · overdue" : ""}</span> : <span className="text-slate-400">Not set</span>}</td>
                    <td className="text-[13px]">{p.open.map((l: any, i: number) => <div key={i}>{qtyFmt(l.rest)} {l.unit} {l.description}{Number(l.received_qty) > 0 ? <span className="text-xs text-amber-700"> · {qtyFmt(l.received_qty)} of {qtyFmt(l.qty)} already in</span> : null}</div>)}
                      {p.deliveries > 0 && <div className="mt-0.5 text-xs font-medium text-amber-800">Part delivered · last {fmtDateTime(p.lastDelivery)}</div>}</td>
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
                    <td className="whitespace-nowrap"><span className="font-medium text-slate-900">{l.number}</span><div className="text-xs text-slate-500"><Link className="link" href={`/pos/${l.po_id}`}>{l.po_number}</Link> · {l.supplier_name}{l.dn_ref ? ` · DN ${l.dn_ref}` : ""}</div>{log[i - 1]?.grn_id !== l.grn_id && <div className="mt-1 text-xs">{l.tax_n ? <span className="text-emerald-700">Tax invoice saved</span> : PO_OUT.includes(l.po_status) && Number(l.accepted) > 0 ? <Link className="link" href={`/pos/${l.po_id}#received`}>Add tax invoice</Link> : null}</div>}{canSeePos(w) && log[i - 1]?.grn_id !== l.grn_id && <div className="mt-1.5"><PdfButton row href={`/api/pdf/grn/${l.grn_id}`} name={l.number} /></div>}</td>
                    <td>{l.description}</td>
                    <td className="num">{qtyFmt(l.qty_received)} {l.unit}</td>
                    <td>{l.qty_rejected > 0 ? <span className="inline-flex items-start gap-1 font-medium text-rose-700"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />{qtyFmt(l.qty_rejected)} {l.unit}: {l.reject_reason}</span> : <span className="text-slate-300">—</span>}</td>
                    <td className="text-xs">{l.batch_date ? <div>Batch {l.batch_date}</div> : null}{l.expiry_date ? <div>Expires {l.expiry_date}</div> : null}{!l.batch_date && !l.expiry_date ? <span className="text-slate-300">—</span> : null}</td>
                    <td>{l.location}<div className="text-xs text-slate-500">{l.store_name}{l.photo ? <> · <a className="link" href={`/api/file/${l.photo}`} target="_blank">Photo</a></> : null}</div></td>
                    <td className="whitespace-nowrap">{l.received_by_name}<div className="text-xs text-slate-500">{fmtDateTime(l.created_at)}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <BottomAction href="/receiving/chat"><Mic className="size-5" aria-hidden />Receive by chat</BottomAction>
    </div>
  );
}

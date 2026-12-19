import { notFound, redirect } from "next/navigation";
import { receiveAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { zonesFor } from "@/lib/forms";
import { getPo, getPoLines, keepsSite } from "@/lib/queries";
import { qtyFmt } from "@/lib/shared";
import { today } from "@/lib/time";
import { Flash, PageHead } from "@/components/ui";
import { REJECT_REASONS } from "@/lib/receiving";
import Link from "next/link";
import DeliveryNoteReader from "@/components/DeliveryNoteReader";
import GpsCapture from "@/components/GpsCapture";
import { one } from "@/lib/db";
import { dnReaderReady } from "@/lib/dnreader";

export default async function ReceivePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const po = getPo(Number(id), ctx.cid);
  if (!po) notFound();
  if (!keepsSite(ctx.who, po.site_id)) redirect(`/pos/${po.id}?err=Only the store keeper of the PO's site, or a manager, can receive.`);
  if (!["approved", "sent", "confirmed", "partially_delivered"].includes(po.status)) redirect(`/pos/${po.id}?err=Goods can be received only on a PO that is approved, sent, confirmed or partly delivered.`);
  const lines = getPoLines(po.id).filter((l: any) => Number(l.received_qty) < Number(l.qty));
  const zones = zonesFor(po.site_id);
  const site = one<any>("SELECT lat, lng, radius_m FROM mr_sites WHERE id=?", po.site_id);
  return (
    <div>
      <PageHead eyebrow={<Link href="/receiving" className="hover:text-slate-700">Receiving</Link>} title={`Receive goods — ${po.number}`}
        sub={`${po.supplier_name} → ${po.store_name}. Count what arrived, reject anything wet, torn or damaged with a reason, and say exactly where it was placed.`} />
      <Flash sp={sp} />
      <form action={receiveAction} encType="multipart/form-data" className="space-y-4">
        <input type="hidden" name="po_id" value={po.id} />
        <input type="hidden" name="po_line_ids" value={lines.map((l: any) => l.id).join(",")} />
        <datalist id="zones">{zones.map((z) => <option key={z} value={z} />)}</datalist>
        <datalist id="reject-reasons">{REJECT_REASONS.map((r) => <option key={r} value={r} />)}</datalist>
        <section className="card grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div><label className="label" htmlFor="location">Exact unit, area or location where the goods were placed *</label><input id="location" name="location" list="zones" required className="input" /></div>
          <div><label className="label" htmlFor="dn_ref">Delivery note reference</label><input id="dn_ref" name="dn_ref" className="input" /></div>
          <div className="hidden sm:block" aria-hidden />
          <DeliveryNoteReader poId={po.id} ready={dnReaderReady()} />
          <GpsCapture site={{ name: po.site_name, lat: site?.lat ?? null, lng: site?.lng ?? null, radius: site?.radius_m ?? 300 }} secureUrl={process.env.APP_HTTPS_URL || ""} />
        </section>
        <section className="card overflow-x-auto">
          <table className="tbl tbl-stack">
            <thead><tr><th>Item</th><th>Still to come</th><th>Accepted now</th><th>Rejected / damaged</th><th>Reason</th><th>Batch / mfg date</th><th>Expiry date</th></tr></thead>
            <tbody>
              {lines.map((l: any) => {
                const rest = Number(l.qty) - Number(l.received_qty);
                return (
                  <tr key={l.id}>
                    <td>{l.description}<div className="text-xs text-slate-500">{l.req_number || "Direct purchase · goes into stock"}{l.has_expiry ? " · shelf-life item: batch or expiry date required" : ""}</div></td>
                    <td className="whitespace-nowrap">{qtyFmt(rest)} {l.unit}</td>
                    <td><input name={`qty_${l.id}`} type="number" step="any" min="0" max={rest} defaultValue={rest} className="input w-24" aria-label="Accepted now" /></td>
                    <td><input name={`rej_${l.id}`} type="number" step="any" min="0" className="input w-20" aria-label="Rejected" /></td>
                    <td><input name={`rr_${l.id}`} list="reject-reasons" className="input" placeholder="Pick or type, e.g. wet bags" aria-label="Reject reason" /></td>
                    <td><input name={`batch_${l.id}`} type="date" className="input" aria-label="Batch date" disabled={!l.has_expiry} /></td>
                    <td><input name={`exp_${l.id}`} type="date" min={today()} className="input" aria-label="Expiry date" disabled={!l.has_expiry} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
        <div className="form-actions flex justify-end"><button className="btn btn-primary" type="submit">Save GRN</button></div>
      </form>
    </div>
  );
}

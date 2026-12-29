import { notFound, redirect } from "next/navigation";
import { receiveAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { zonesFor } from "@/lib/forms";
import { getPo, getPoLines, keepsSite } from "@/lib/queries";
import { fmtDateTime, today } from "@/lib/time";
import { Flash, PageHead } from "@/components/ui";
import { REJECT_REASONS } from "@/lib/receiving";
import ReceiveLines from "@/components/ReceiveLines";
import { History } from "lucide-react";
import Link from "next/link";
import DeliveryNoteReader from "@/components/DeliveryNoteReader";
import Combo from "@/components/Combo";
import PhotoInput from "@/components/PhotoInput";
import { all } from "@/lib/db";
import { dnReaderReady } from "@/lib/dnreader";

export default async function ReceivePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const po = await getPo(Number(id), ctx.cid);
  if (!po) notFound();
  if (!keepsSite(ctx.who, po.site_id)) redirect(`/pos/${po.id}?err=Only the store keeper of the PO's site, or a manager, can receive.`);
  if (!["approved", "sent", "confirmed", "partially_delivered"].includes(po.status)) redirect(`/pos/${po.id}?err=Goods can be received only on a PO that is approved, sent, confirmed or partly delivered.`);
  const lines = (await getPoLines(po.id)).filter((l: any) => Number(l.received_qty) < Number(l.qty));
  const zones = await zonesFor(po.site_id);
  // Deliveries already received on this LPO, so the store keeper sees that this truck is the rest of the order.
  const earlier = await all<any>(
    `SELECT g.id, g.number, g.created_at, g.dn_ref, u.name received_by_name,
       GROUP_CONCAT(CONCAT(gl.qty_received + 0, ' ', pl.unit, ' ', pl.description) SEPARATOR ', ') items
     FROM mr_grns g JOIN users u ON u.id=g.received_by JOIN mr_grn_lines gl ON gl.grn_id=g.id JOIN mr_po_lines pl ON pl.id=gl.po_line_id
     WHERE g.po_id=? AND gl.qty_received > 0 GROUP BY g.id ORDER BY g.id`, po.id);
  return (
    <div>
      <PageHead eyebrow={<Link href="/receiving" className="hover:text-slate-700">Receiving</Link>} title={`Receive goods — ${po.number}`}
        sub={`${po.supplier_name} → ${po.store_name}. Count what is on the truck and type only what arrived, reject anything wet, torn or damaged with a reason, and say exactly where it was placed.`} />
      <Flash sp={sp} />
      {!po.paid_at && (
        <div role="note" className="mb-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-600/20">
          <b>Not paid yet:</b> Accounts has not logged a payment for {po.number}. Normally the supplier delivers after payment. You can still receive the goods if they arrived — tell purchasing.
        </div>
      )}
      {earlier.length > 0 && (
        <div className="mb-4 flex items-start gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-200" data-testid="earlier-deliveries">
          <History className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div>
            <b>Part of this LPO already arrived</b> in {earlier.length} earlier deliver{earlier.length === 1 ? "y" : "ies"}:
            <ul className="mt-1 list-disc pl-5">{earlier.map((g) => <li key={g.id}>{g.number} on {fmtDateTime(g.created_at)} by {g.received_by_name}{g.dn_ref ? ` · DN ${g.dn_ref}` : ""}: {g.items}</li>)}</ul>
            <p className="mt-1">This truck should bring only what is listed under “Still to come”.</p>
          </div>
        </div>
      )}
      <form action={receiveAction} encType="multipart/form-data" className="space-y-4">
        <input type="hidden" name="po_id" value={po.id} />
        <input type="hidden" name="po_line_ids" value={lines.map((l: any) => l.id).join(",")} />
        <section className="card grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div><label className="label" htmlFor="location">Exact unit, area or location where the goods were placed *</label><Combo id="location" name="location" options={zones} required /></div>
          <div><label className="label" htmlFor="dn_ref">Delivery note reference</label><input id="dn_ref" name="dn_ref" className="input" /></div>
          <div className="hidden sm:block" aria-hidden />
          <DeliveryNoteReader poId={po.id} ready={dnReaderReady()} />
        </section>
        <ReceiveLines today={today()} reasons={[...REJECT_REASONS]} lines={lines.map((l: any) => ({
          id: l.id, description: l.description, unit: l.unit, qty: Number(l.qty), received: Number(l.received_qty),
          rest: Number(l.qty) - Number(l.received_qty), has_expiry: l.has_expiry ? 1 : 0, note: l.req_number || "Direct purchase · goes into stock",
        }))} />
        <section className="card" aria-labelledby="tax-h">
          <h2 className="card-title" id="tax-h">Tax invoice from the driver <span className="font-normal text-slate-500">(only if you got one)</span></h2>
          <p className="mb-3 text-sm text-slate-600">Take a photo of it. It may be for only what came today: that is fine. Accounts gets it by email. If it comes later, add it on the LPO.</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div><label className="label" htmlFor="tax_file">Photo or PDF</label><PhotoInput id="tax_file" name="tax_file" accept="image/jpeg,image/png,image/webp,application/pdf" className="input py-2" /></div>
            <div><label className="label" htmlFor="tax_ref">Invoice number</label><input id="tax_ref" name="tax_ref" className="input" autoComplete="off" /></div>
            <div><label className="label" htmlFor="tax_amount">Total on the invoice (AED)</label><input id="tax_amount" name="tax_amount" type="number" step="any" min="0" inputMode="decimal" className="input" /></div>
          </div>
        </section>
        <div className="form-actions flex justify-end"><button className="btn btn-primary" type="submit">Save GRN</button></div>
      </form>
    </div>
  );
}

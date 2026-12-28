import { issueGinAction } from "@/app/actions";
import { zonesFor } from "@/lib/forms";
import { balance, sites } from "@/lib/queries";
import { qtyFmt } from "@/lib/shared";
import { daysFromToday, fmtDate, today } from "@/lib/time";
import { issueOrder } from "@/lib/expiry";
import Combo from "@/components/Combo";
import SignaturePad from "@/components/SignaturePad";

/** The Goods Issue Note form: the ticked lines (In Stock or Delivered) go out together on one GIN. */
export default async function IssueForm({ cid, req, lines }: { cid: number; req: any; lines: any[] }) {
  const zones = await zonesFor(req.site_id);
  return (
    <form action={issueGinAction} className="space-y-4">
      <input type="hidden" name="request_id" value={req.id} />
      <div className="space-y-3">
        {await Promise.all(lines.map(async (l) => {
          const qty = l.status === "in_stock" ? l.stock_qty : l.received_qty;
          const bal = l.item_id ? await balance(l.item_id, req.site_id) : 0;
          const batches = l.item_id ? await issueOrder(cid, l.item_id, req.site_id) : [];
          return (
            <div key={l.id} className="grid grid-cols-1 gap-3 rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5 lg:grid-cols-12">
              <label className="flex gap-3 lg:col-span-4">
                <input type="checkbox" name="line_ids" value={l.id} defaultChecked className="mt-1 size-4" aria-label={`Issue line ${l.line_no}: ${l.description}`} />
                <span>
                  <span className="block font-medium">Line {l.line_no}: {l.description}</span>
                  <span className="block text-sm text-slate-600">
                    Issue <b>{qtyFmt(qty)} {l.unit}</b> of {qtyFmt(l.qty)} requested · {l.status === "in_stock" ? "from stock" : "delivered on LPO"} · {req.store_name} holds {qtyFmt(bal)}
                  </span>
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
        }))}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div><label className="label" htmlFor="gin_location">Exact unit, area or location it goes to *</label><Combo id="gin_location" name="location" options={zones} required /></div>
        <div><label className="label" htmlFor="gin_dept">Department / trade</label><input id="gin_dept" name="department" className="input" placeholder="e.g. Civil, MEP, Finishing" /></div>
        <div><label className="label" htmlFor="gin_cost">Cost code</label><input id="gin_cost" name="cost_code" className="input" defaultValue={req.project_ref || ""} /></div>
        <div><label className="label" htmlFor="gin_recv">Received by (requester / site rep)</label><input id="gin_recv" name="received_by" className="input" defaultValue={req.requester_name} /></div>
        <div><label className="label" htmlFor="gin_src">Issue from store</label>
          <select id="gin_src" name="source_site_id" className="input" defaultValue={req.site_id}>
            {(await sites(cid)).map((st) => <option key={st.id} value={st.id}>{st.id === req.site_id ? `${st.store_name} (this site)` : `${st.store_name} — transfer`}</option>)}
          </select></div>
        <div><label className="label" htmlFor="gin_tn">Transfer note no. (if from another store)</label><input id="gin_tn" name="transfer_note" className="input" /></div>
        <div className="sm:col-span-3"><label className="label" htmlFor="gin_notes">Notes / remarks</label><input id="gin_notes" name="notes" className="input" /></div>
        <div className="sm:col-span-2"><SignaturePad name="signature" label="Received by — signature" /></div>
      </div>
      <div className="flex justify-end"><button className="btn btn-primary" type="submit">Issue and create GIN</button></div>
    </form>
  );
}

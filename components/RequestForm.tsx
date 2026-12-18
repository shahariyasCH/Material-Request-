"use client";
import { useState } from "react";
import { saveRequestAction } from "@/app/actions";
import { UNITS, money, qtyFmt } from "@/lib/shared";

type Line = {
  description: string; unit: string; qty: string; est_price: string; location_of_use: string; purpose: string;
  has_expiry: boolean; shelf_life: string; storage_condition: string; expiry_risk: string;
};
const blank = (): Line => ({ description: "", unit: "pcs", qty: "", est_price: "", location_of_use: "", purpose: "", has_expiry: false, shelf_life: "", storage_condition: "", expiry_risk: "" });

export default function RequestForm(props: {
  id?: number; sites: { id: number; name: string; code: string; store: string }[]; zones: Record<number, string[]>; items: string[];
  stock: { name: string; unit: string; free: Record<number, number> }[];
  header?: Record<string, any>; lines?: Partial<Line>[];
}) {
  const h = props.header || {};
  const [site, setSite] = useState<number>(h.site_id || props.sites[0]?.id);
  const [lines, setLines] = useState<Line[]>(props.lines?.length ? props.lines.map((l) => ({ ...blank(), ...l, qty: String(l.qty ?? ""), est_price: String(l.est_price ?? ""), has_expiry: !!l.has_expiry })) : [blank()]);
  const set = (i: number, k: keyof Line, v: any) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const total = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.est_price) || 0), 0);
  const zones = props.zones[site] || [];
  const storeOf = (id: number) => props.sites.find((x) => x.id === id)?.store || "store";
  /** Live stock check: is what's being typed already in stock? */
  const stockNote = (l: Line) => {
    const name = l.description.trim().toLowerCase();
    if (name.length < 3) return null;
    const hits = props.stock.filter((x) => x.name.toLowerCase() === name || (name.length >= 4 && x.name.toLowerCase().includes(name)));
    if (!hits.length) return null;
    const here = hits.filter((x) => x.free[site] > 0);
    const elsewhere = hits.flatMap((x) => Object.entries(x.free).filter(([sid]) => Number(sid) !== site).map(([sid, q]) => `${qtyFmt(q)} ${x.unit} at ${storeOf(Number(sid))}`));
    if (here.length) {
      return (
        <p role="status" className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800 ring-1 ring-amber-600/20">
          Already in stock: {here.map((x) => `${x.name}, ${qtyFmt(x.free[site])} ${x.unit} free at ${storeOf(site)}`).join("; ")}. The store can issue it; nothing needs buying.
        </p>
      );
    }
    return (
      <p role="status" className="mt-1 text-xs text-slate-500">
        Not in stock at {storeOf(site)}.{elsewhere.length ? ` Available elsewhere: ${elsewhere.join("; ")}.` : ""}
      </p>
    );
  };

  return (
    <form action={saveRequestAction} className="space-y-4">
      {props.id && <input type="hidden" name="id" value={props.id} />}
      <input type="hidden" name="lines_json" value={JSON.stringify(lines)} />
      <datalist id="zones">{zones.map((z) => <option key={z} value={z} />)}</datalist>
      <datalist id="items">{props.items.map((z) => <option key={z} value={z} />)}</datalist>

      <section className="card">
        <h2 className="card-title">Request</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="label" htmlFor="site_id">Project or building *</label>
            <select id="site_id" name="site_id" className="input" value={site} onChange={(e) => setSite(Number(e.target.value))} required>
              {props.sites.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="type">Type *</label>
            <select id="type" name="type" className="input" defaultValue={h.type || "material"}>
              <option value="material">Material</option><option value="tool">Tool / Equipment</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="required_by">Required by (date and time) *</label>
            <input id="required_by" name="required_by" type="datetime-local" className="input" required defaultValue={h.required_by ? String(h.required_by).replace(" ", "T").slice(0, 16) : ""} />
          </div>
          <div>
            <label className="label" htmlFor="requester_role">Your role</label>
            <input id="requester_role" name="requester_role" className="input" placeholder="e.g. Site Engineer" defaultValue={h.requester_role || ""} />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="delivery_location">Delivery location</label>
            <input id="delivery_location" name="delivery_location" list="zones" className="input" placeholder="Gate, floor or zone" defaultValue={h.delivery_location || ""} />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="notes">Notes</label>
            <input id="notes" name="notes" className="input" defaultValue={h.notes || ""} />
          </div>
        </div>
      </section>

      <section className="card">
        <h2 className="card-title">Delivery &amp; offloading</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div><label className="label" htmlFor="vehicle_type">Vehicle type</label><input id="vehicle_type" name="vehicle_type" className="input" placeholder="Pickup, 3-ton, trailer…" defaultValue={h.vehicle_type || ""} /></div>
          <div><label className="label" htmlFor="offloading_method">Offloading method</label><input id="offloading_method" name="offloading_method" className="input" placeholder="Manual, forklift, crane" defaultValue={h.offloading_method || ""} /></div>
          <div><label className="label" htmlFor="offloading_crew">Offloading crew</label><input id="offloading_crew" name="offloading_crew" className="input" defaultValue={h.offloading_crew || ""} /></div>
          <div><label className="label" htmlFor="access_checked">Access checked?</label>
            <select id="access_checked" name="access_checked" className="input" defaultValue={h.access_checked || ""}>
              <option value="">—</option><option value="yes">Yes</option><option value="no">No</option>
            </select></div>
          <div><label className="label" htmlFor="storage_location">Storage location on site</label><input id="storage_location" name="storage_location" list="zones" className="input" defaultValue={h.storage_location || ""} /></div>
        </div>
      </section>

      <section className="card">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="card-title mb-0">Items</h2>
          <div className="text-sm text-slate-600">Estimated value: <b className="tabular-nums">AED {money(total)}</b></div>
        </div>
        <div className="space-y-3">
          {lines.map((l, i) => (
            <fieldset key={i} className="rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5">
              <legend className="px-1 text-xs font-semibold text-slate-500">Line {i + 1}</legend>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-12">
                <div className="col-span-2 lg:col-span-4">
                  <label className="label" htmlFor={`d${i}`}>Item description *</label>
                  <input id={`d${i}`} list="items" className="input" value={l.description} onChange={(e) => set(i, "description", e.target.value)} />
                  {stockNote(l)}
                </div>
                <div className="lg:col-span-2">
                  <label className="label" htmlFor={`u${i}`}>Unit *</label>
                  <select id={`u${i}`} className="input" value={l.unit} onChange={(e) => set(i, "unit", e.target.value)}>
                    {UNITS.map((u) => <option key={u}>{u}</option>)}
                  </select>
                </div>
                <div className="lg:col-span-2">
                  <label className="label" htmlFor={`q${i}`}>Quantity *</label>
                  <input id={`q${i}`} type="number" min="0" step="any" className="input" value={l.qty} onChange={(e) => set(i, "qty", e.target.value)} />
                </div>
                <div className="lg:col-span-2">
                  <label className="label" htmlFor={`p${i}`}>Est. unit price (AED) *</label>
                  <input id={`p${i}`} type="number" min="0" step="any" className="input" value={l.est_price} onChange={(e) => set(i, "est_price", e.target.value)} />
                </div>
                <div className="flex items-end lg:col-span-2">
                  <button type="button" className="btn btn-sm w-full" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>Remove line</button>
                </div>
                <div className="col-span-2 lg:col-span-4">
                  <label className="label" htmlFor={`lu${i}`}>Location of use</label>
                  <input id={`lu${i}`} list="zones" className="input" value={l.location_of_use} onChange={(e) => set(i, "location_of_use", e.target.value)} />
                </div>
                <div className="col-span-2 lg:col-span-5">
                  <label className="label" htmlFor={`pu${i}`}>Purpose</label>
                  <input id={`pu${i}`} className="input" value={l.purpose} onChange={(e) => set(i, "purpose", e.target.value)} />
                </div>
                <div className="col-span-2 flex items-end lg:col-span-3">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={l.has_expiry} onChange={(e) => set(i, "has_expiry", e.target.checked)} /> Has expiry?
                  </label>
                </div>
                {l.has_expiry && (
                  <>
                    <div className="col-span-2 lg:col-span-4"><label className="label" htmlFor={`sl${i}`}>Shelf-life period</label><input id={`sl${i}`} className="input" placeholder="e.g. 12 months" value={l.shelf_life} onChange={(e) => set(i, "shelf_life", e.target.value)} /></div>
                    <div className="col-span-2 lg:col-span-4"><label className="label" htmlFor={`sc${i}`}>Storage condition</label><input id={`sc${i}`} className="input" placeholder="e.g. dry, shaded" value={l.storage_condition} onChange={(e) => set(i, "storage_condition", e.target.value)} /></div>
                    <div className="col-span-2 lg:col-span-4"><label className="label" htmlFor={`er${i}`}>Expiry risk</label>
                      <select id={`er${i}`} className="input" value={l.expiry_risk} onChange={(e) => set(i, "expiry_risk", e.target.value)}>
                        <option value="">—</option><option>Low</option><option>Medium</option><option>High</option>
                      </select></div>
                  </>
                )}
              </div>
            </fieldset>
          ))}
        </div>
        <button type="button" className="btn mt-3" onClick={() => setLines((ls) => [...ls, blank()])}>+ Add line</button>
      </section>

      <div className="flex flex-wrap justify-end gap-2">
        <button className="btn" type="submit" name="intent" value="draft">Save draft</button>
        <button className="btn btn-primary" type="submit" name="intent" value="submit">Save &amp; submit for approval</button>
      </div>
    </form>
  );
}

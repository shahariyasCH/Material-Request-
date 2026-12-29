"use client";
import { useState } from "react";
import { saveRequestAction } from "@/app/actions";
import Combo from "@/components/Combo";
import { useKeepForm } from "@/components/FormKeeper";
import { UNITS, qtyFmt } from "@/lib/shared";

type Line = {
  description: string; unit: string; qty: string; est_price: string; location_of_use: string; purpose: string;
  has_expiry: boolean; is_tool: boolean; shelf_life: string; storage_condition: string; expiry_risk: string;
};
const blank = (): Line => ({ description: "", unit: "pcs", qty: "", est_price: "", location_of_use: "", purpose: "", has_expiry: false, is_tool: false, shelf_life: "", storage_condition: "", expiry_risk: "" });
type Kind = "material" | "tool" | "mixed";

export default function RequestForm(props: {
  id?: number; sites: { id: number; name: string; code: string; store: string }[]; zones: Record<number, string[]>; items: { name: string; tool: boolean; units: string[] }[];
  stock: { name: string; unit: string; free: Record<number, number> }[];
  header?: Record<string, any>; lines?: Partial<Line>[];
  /** The requester's position, from their account (Users page). Shown, not typed. */
  role?: string;
}) {
  const h = props.header || {};
  const [site, setSite] = useState<number>(h.site_id || props.sites[0]?.id);
  const [lines, setLines] = useState<Line[]>(props.lines?.length ? props.lines.map((l) => ({ ...blank(), ...l, qty: String(l.qty ?? ""), est_price: String(l.est_price ?? ""), has_expiry: !!l.has_expiry, is_tool: !!l.is_tool })) : [blank()]);
  const set = (i: number, k: keyof Line, v: any) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const [type, setType] = useState<Kind>(h.type || "material");
  const isTool = (l: Line) => (type === "mixed" ? l.is_tool : type === "tool");
  const names = (tool: boolean) => props.items.filter((x) => x.tool === tool).map((x) => x.name);
  /** The kind of a name on the Stock list; undefined when it is not there (or is there as both). */
  const known = (name: string) => {
    const hits = props.items.filter((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
    return hits.length === 1 ? hits[0].tool : undefined;
  };
  /** The unit(s) the store counts this item in; empty when it is not on the Stock list. Stock is only found in the same unit. */
  const unitsOf = (name: string) => props.items.filter((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase()).flatMap((x) => x.units).filter((u) => UNITS.includes(u));
  /** Going to Material + Tools keeps what each line was; a name on the Stock list knows its own kind. */
  const changeType = (next: Kind) => {
    if (next === "mixed") setLines((ls) => ls.map((l) => ({ ...l, is_tool: known(l.description) ?? isTool(l) })));
    setType(next);
  };
  const describe = (i: number, v: string) => setLines((ls) => ls.map((l, j) => {
    if (j !== i) return l;
    const units = unitsOf(v);
    return { ...l, description: v, is_tool: known(v) ?? l.is_tool, unit: !units.length || units.includes(l.unit) ? l.unit : units[0] };
  }));
  /** A tool typed on a material request (or the other way round): offer the request type that holds both. */
  const kindNote = (l: Line) => {
    const k = known(l.description);
    if (type === "mixed" || k === undefined || k === isTool(l)) return null;
    return (
      <p role="status" className="mt-1 rounded-md bg-sky-50 px-2 py-1 text-xs text-sky-900 ring-1 ring-sky-600/20">
        {l.description.trim()} is a {k ? "tool" : "material"}, not a {k ? "material" : "tool"}.{" "}
        <button type="button" className="font-semibold underline" onClick={() => changeType("mixed")}>Change this request to Material + Tools</button>
      </p>
    );
  };
  /** Another unit than the store's would miss the stock and go to buying: say so, and put it right in one tap. */
  const unitNote = (l: Line, i: number) => {
    const units = unitsOf(l.description);
    if (!units.length || units.includes(l.unit)) return null;
    return (
      <p role="status" className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900 ring-1 ring-amber-600/20">
        The store counts this in {units.join(" or ")}.{" "}
        <button type="button" className="font-semibold underline" onClick={() => set(i, "unit", units[0])}>Use {units[0]}</button>
      </p>
    );
  };
  // After an error the page comes back: put back the site, type and every line that was typed.
  const keepKey = props.id ? `request:${props.id}` : "request:new";
  const keep = useKeepForm(keepKey, () => ({ site, type, lines }), (s) => { setSite(s.site); setType(s.type); setLines(s.lines); });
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
    <form action={saveRequestAction} onSubmit={keep} data-keep="own" data-keep-key={keepKey} className="space-y-4">
      {props.id && <input type="hidden" name="id" value={props.id} />}
      <input type="hidden" name="lines_json" value={JSON.stringify(lines)} />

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
            <select id="type" name="type" className="input" value={type} onChange={(e) => changeType(e.target.value as Kind)}>
              <option value="material">Material</option><option value="tool">Tool / Equipment</option><option value="mixed">Material + Tools</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="required_by">Required by (date and time) *</label>
            <input id="required_by" name="required_by" type="datetime-local" className="input" required defaultValue={h.required_by ? String(h.required_by).replace(" ", "T").slice(0, 16) : ""} />
          </div>
          <div>
            <span className="label" id="requester_role">Your role</span>
            <div aria-labelledby="requester_role" className="input flex items-center bg-slate-50 text-slate-700" title="From your account. Owner/Admin sets it on the Users page.">{props.role || <span className="text-slate-400">Not set — ask Owner/Admin</span>}</div>
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="delivery_location">Delivery location</label>
            <Combo id="delivery_location" name="delivery_location" options={zones} placeholder="Gate, floor or zone" defaultValue={h.delivery_location || ""} />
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
          <div><label className="label" htmlFor="storage_location">Storage location on site</label><Combo id="storage_location" name="storage_location" options={zones} defaultValue={h.storage_location || ""} /></div>
        </div>
      </section>

      <section className="card">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="card-title mb-0">Items</h2>
        </div>
        <div className="space-y-3">
          {lines.map((l, i) => (
            <fieldset key={i} className="rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5">
              <legend className="px-1 text-xs font-semibold text-slate-500">Line {i + 1}</legend>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-12">
                <div className="col-span-2 lg:col-span-6">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <label className="label" htmlFor={`d${i}`}>Item description *</label>
                    {type === "mixed" && (
                      <span role="radiogroup" aria-label={`Line ${i + 1} is a`} className="mb-1 inline-flex rounded-md bg-slate-200/70 p-0.5 text-xs font-medium">
                        {[false, true].map((t) => (
                          <button key={String(t)} type="button" role="radio" aria-checked={l.is_tool === t} disabled={known(l.description) === !t} onClick={() => set(i, "is_tool", t)}
                            className={`rounded px-2 py-1 disabled:opacity-40 max-md:min-h-10 max-md:px-4 max-md:text-sm ${l.is_tool === t ? "bg-white text-slate-900 shadow-xs" : "text-slate-600"}`}>{t ? "Tool" : "Material"}</button>
                        ))}
                      </span>
                    )}
                  </div>
                  <Combo id={`d${i}`} options={names(isTool(l))} placeholder="Type or pick from the list" required={!!String(l.qty).trim()} value={l.description} onChange={(v) => describe(i, v)} />
                  {kindNote(l)}
                  {stockNote(l)}
                </div>
                <div className="lg:col-span-2">
                  <label className="label" htmlFor={`u${i}`}>Unit *</label>
                  <select id={`u${i}`} className="input" value={l.unit} onChange={(e) => set(i, "unit", e.target.value)}>
                    {UNITS.map((u) => <option key={u}>{u}</option>)}
                  </select>
                  {unitNote(l, i)}
                </div>
                <div className="lg:col-span-2">
                  <label className="label" htmlFor={`q${i}`}>Quantity *</label>
                  <input id={`q${i}`} type="number" min="0" step="any" className="input" value={l.qty} onChange={(e) => set(i, "qty", e.target.value)} />
                </div>
                <div className="flex items-end lg:col-span-2">
                  <button type="button" className="btn btn-sm w-full" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>Remove line</button>
                </div>
                <div className="col-span-2 lg:col-span-4">
                  <label className="label" htmlFor={`lu${i}`}>Location of use</label>
                  <Combo id={`lu${i}`} options={zones} value={l.location_of_use} onChange={(v) => set(i, "location_of_use", v)} />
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
        {type !== "material" && <p className="mt-2 text-xs text-slate-500">Tools go out on loan: the store sets a return date when issuing and logs them back in. Materials are used up.</p>}
      </section>

      <div className="form-actions flex flex-wrap justify-end gap-2">
        <button className="btn" type="submit" name="intent" value="draft">Save draft</button>
        <button className="btn btn-primary" type="submit" name="intent" value="submit">Save &amp; submit for stock check</button>
      </div>
    </form>
  );
}

"use client";

import { useState } from "react";
import { siteUnitAction } from "@/app/actions";
import { UNITS, qtyFmt } from "@/lib/shared";
import { hasAlt, unitText } from "@/lib/units";

type Item = { id: number; name: string; unit: string; alt_unit: string | null; alt_per: number | null };

/** "1 m³ = 15 wheelbarrows" for one item. */
export default function UnitForm({ items, start }: { items: Item[]; start: number }) {
  const [id, setId] = useState(start ? String(start) : "");
  const item = items.find((i) => String(i.id) === id);
  // Kept in m³ (or another big unit) already: it stays. Kept in wheelbarrows: it changes over to m³.
  const bigOf = (i?: Item) => (!i || (i.unit === "wheelbarrow" && !hasAlt(i)) ? "m³" : i.unit);
  const smallOf = (i?: Item) => (i && hasAlt(i) ? i.alt_unit! : "wheelbarrow");
  const perOf = (i?: Item) => (i && hasAlt(i) ? String(i.alt_per) : "");
  const [big, setBig] = useState(bigOf(item));
  const [small, setSmall] = useState(smallOf(item));
  const [per, setPer] = useState(perOf(item));
  const p = Number(per);
  return (
    <form action={siteUnitAction} className="card space-y-4 p-4">
      <div>
        <label className="label" htmlFor="u-item">Which item?</label>
        <select id="u-item" name="id" required className="input min-h-12 text-[16px]" value={id} onChange={(e) => { const i = items.find((x) => String(x.id) === e.target.value); setId(e.target.value); setBig(bigOf(i)); setSmall(smallOf(i)); setPer(perOf(i)); }}>
          <option value="" disabled>Choose, e.g. black sand</option>
          {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div><label className="label" htmlFor="u-big">Supplier brings it in</label>
          <select id="u-big" name="big" className="input min-h-12 text-[16px]" value={big} onChange={(e) => setBig(e.target.value)}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
        <div><label className="label" htmlFor="u-small">Site uses it in</label>
          <select id="u-small" name="small" className="input min-h-12 text-[16px]" value={small} onChange={(e) => setSmall(e.target.value)}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
      </div>
      <div>
        <label className="label" htmlFor="u-per">1 {big} = how many {unitText(small, 2)}?</label>
        <input id="u-per" name="per" required type="number" min="0" step="any" inputMode="decimal" className="input min-h-14 text-center text-2xl font-semibold" value={per} onChange={(e) => setPer(e.target.value)} />
        <p className="mt-1 text-sm text-slate-500">Count it once on site: how many {unitText(small, 2)} it takes to move 1 {big}. Fill them the way the workers normally do.</p>
      </div>
      {item && p > 0 && big !== small && (
        <p className="rounded-xl bg-sky-50 px-4 py-3 text-[15px] text-sky-900" role="status">
          A delivery of 3 {big} becomes <b>{qtyFmt(3 * p)} {unitText(small, 3 * p)}</b>. Giving out 10 {unitText(small, 10)} takes off <b>{qtyFmt(10 / p)} {big}</b>.
          {item.unit === small && <> This item is counted in {unitText(small, 2)} now: its stock will be shown in {big}, the amount stays the same.</>}
        </p>
      )}
      <button type="submit" className="btn btn-primary min-h-14 w-full justify-center text-[17px]">Save</button>
    </form>
  );
}

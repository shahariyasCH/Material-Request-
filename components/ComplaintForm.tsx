"use client";

import { useMemo, useState } from "react";
import { Camera } from "lucide-react";
import Combo from "@/components/Combo";
import PhotoInput from "@/components/PhotoInput";
import { useKeepForm } from "@/components/FormKeeper";
import { reportComplaintAction } from "@/app/actions";

type Stock = { item_id: number; name: string; unit: string; site_id: number; qty: number };
const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
const labelOf = (s: Stock) => `${s.name} (${s.unit})`;

/** A damaged tool in the store. */
export default function ComplaintForm({ stores, stock }: { stores: { id: number; store_name: string }[]; stock: Stock[] }) {
  const [storeId, setStoreId] = useState(stores[0]?.id ?? 0);
  const [tool, setTool] = useState("");
  const [qty, setQty] = useState("1");
  const [problem, setProblem] = useState("");
  const keep = useKeepForm("tool-complaint", () => ({ storeId, tool, qty, problem }), (s) => { setStoreId(s.storeId); setTool(s.tool); setQty(s.qty); setProblem(s.problem); });
  const here = useMemo(() => stock.filter((s) => s.site_id === storeId), [stock, storeId]);
  const it = here.find((s) => labelOf(s) === tool);
  return (
    <form action={reportComplaintAction} onSubmit={keep} data-keep="own" data-keep-key="tool-complaint" className="card space-y-4">
      {stores.length > 1 ? (
        <div><label className="label" htmlFor="site_id">Store</label>
          <select id="site_id" name="site_id" className="input" value={storeId} onChange={(e) => { setStoreId(Number(e.target.value)); setTool(""); }}>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.store_name}</option>)}
          </select></div>
      ) : <input type="hidden" name="site_id" value={storeId} />}
      <div>
        <label className="label" htmlFor="tool">Which tool? *</label>
        <Combo id="tool" options={here.map((s) => ({ value: labelOf(s), note: `${fmt(s.qty)} in store` }))} value={tool} onChange={setTool} placeholder="Type to search" />
        <input type="hidden" name="item_id" value={it?.item_id ?? ""} />
        {tool && !it && <p className="mt-1 text-sm text-rose-700">Pick a tool from the list.</p>}
        {!here.length && <p className="mt-1 text-sm text-rose-700">This store has no tools in stock.</p>}
      </div>
      <div><label className="label" htmlFor="qty">How many{it ? ` (${it.unit})` : ""} *</label><input id="qty" name="qty" className="input" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} required /></div>
      <div><label className="label" htmlFor="problem">What is wrong with it? *</label><textarea id="problem" name="problem" rows={2} className="input" required maxLength={300} value={problem} onChange={(e) => setProblem(e.target.value)} /></div>
      <div>
        <label className="label flex items-center gap-1.5" htmlFor="photo"><Camera className="size-4" aria-hidden />Photo</label>
        <PhotoInput id="photo" name="photo" accept="image/jpeg,image/png,image/webp" capture="environment" className="input py-2" />
      </div>
      <button type="submit" className="btn btn-primary min-h-14 w-full justify-center text-[17px]">Save complaint</button>
    </form>
  );
}

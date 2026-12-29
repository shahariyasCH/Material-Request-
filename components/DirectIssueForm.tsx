"use client";

import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import Combo from "@/components/Combo";
import { BackBy, usualDue, WhoFields, type Person, type ToKind } from "@/components/WhoFields";
import { useKeepForm } from "@/components/FormKeeper";
import { directIssueAction } from "@/app/actions";

type Store = { id: number; store_name: string; zones: string[]; floors: { id: number; name: string }[] };
type Stock = { item_id: number; name: string; unit: string; is_tool: boolean; site_id: number; qty: number };
type Row = { key: number; label: string; qty: string };

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
const labelOf = (s: Stock) => `${s.name} (${s.unit})`;

/** Issue a tool: out of a store with no request, to a site area, an employee or an outside person. It must come back. */
export default function DirectIssueForm({ stores, stock, people, today, days }: { stores: Store[]; stock: Stock[]; people: Person[]; today: string; days: { d: number; date: string }[] }) {
  const [storeId, setStoreId] = useState(stores[0]?.id ?? 0);
  const [kind, setKind] = useState<ToKind>("site");
  const [personId, setPersonId] = useState("");
  const [floor, setFloor] = useState("");
  const [rows, setRows] = useState<Row[]>([{ key: 1, label: "", qty: "1" }]);
  const [due, setDue] = useState(() => usualDue("site", days));
  // The date follows who takes it, until another date is chosen.
  const pickKind = (k: ToKind) => { setKind(k); if (due === usualDue(kind, days)) setDue(usualDue(k, days)); };
  // After a refusal the form comes back as it was filled in. The button's spinner is BusyFeedback's: it ends with the answer.
  const keep = useKeepForm("direct-issue", () => ({ storeId, kind, personId, rows, due, floor }), (s) => { setFloor(s.floor || ""); setStoreId(s.storeId); setKind(s.kind); setPersonId(s.personId); setRows(s.rows); setDue(s.due); });

  const here = useMemo(() => stock.filter((s) => s.site_id === storeId), [stock, storeId]);
  const byLabel = useMemo(() => new Map(here.map((s) => [labelOf(s), s])), [here]);
  const options = here.map((s) => ({ value: labelOf(s), note: `${fmt(s.qty)} in store` }));
  const store = stores.find((s) => s.id === storeId);
  const used = (r: Row) => !!r.label.trim() || !rows.some((x) => x.label.trim());
  const setRow = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  return (
    <form action={directIssueAction} onSubmit={keep} data-keep="own" data-keep-key="direct-issue" className="space-y-5">
      <section className="card space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">1. From which store</h2>
        {stores.length > 1 ? (
          <select name="site_id" className="input" value={storeId} onChange={(e) => { setStoreId(Number(e.target.value)); setFloor(""); setRows([{ key: Date.now(), label: "", qty: "1" }]); }}>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.store_name}</option>)}
          </select>
        ) : (
          <><input type="hidden" name="site_id" value={storeId} /><p className="text-slate-700">{store?.store_name}</p></>
        )}
      </section>

      <section className="card space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">2. Give to</h2>
        <WhoFields kind={kind} setKind={pickKind} personId={personId} setPersonId={setPersonId} people={people} zones={store?.zones || []} floors={store?.floors} floor={floor} setFloor={setFloor} />
      </section>

      <section className="card space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">3. Which tool</h2>
        {!here.length && <p className="text-sm text-rose-700">This store has no tools or equipment in stock. On the Stock page, an item can be moved to Tools & equipment.</p>}
        <ul className="space-y-3">
          {rows.map((r, i) => {
            const it = byLabel.get(r.label);
            const over = it && Number(r.qty) > it.qty + 1e-9;
            return (
              <li key={r.key} className="rounded-2xl border border-slate-200 p-3">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                    <label className="label" htmlFor={`item-${r.key}`}>Tool {i + 1}</label>
                    <Combo id={`item-${r.key}`} options={options} value={r.label} onChange={(v) => setRow(r.key, { label: v })} placeholder="Type to search" />
                    {/* An extra row left empty is not sent. */}
                    <input type="hidden" name={used(r) ? "item_id" : undefined} value={it?.item_id ?? ""} />
                  </div>
                  <div className="min-w-0 flex-1 sm:w-28 sm:flex-none">
                    <label className="label" htmlFor={`qty-${r.key}`}>Qty{it ? ` (${it.unit})` : ""}</label>
                    <input id={`qty-${r.key}`} name={used(r) ? "qty" : undefined} className="input" inputMode="decimal" value={r.qty} onChange={(e) => setRow(r.key, { qty: e.target.value })} />
                  </div>
                  {rows.length > 1 && (
                    <button type="button" className="grid size-11 shrink-0 place-items-center rounded-xl text-slate-500 hover:bg-slate-100" aria-label={`Remove tool ${i + 1}`}
                      onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}><Trash2 className="size-5" aria-hidden /></button>
                  )}
                </div>
                {r.label && !it && <p className="mt-1 text-sm text-rose-700">Pick an item from the list.</p>}
                {it && <p className={`mt-1 text-sm ${over ? "text-rose-700" : "text-slate-500"}`}>{fmt(it.qty)} {it.unit} in store.</p>}
              </li>
            );
          })}
        </ul>
        <button type="button" className="btn w-full justify-center" onClick={() => setRows((rs) => [...rs, { key: Date.now(), label: "", qty: "1" }])}><Plus className="size-4" aria-hidden />Add another tool</button>
      </section>

      <section className="card space-y-3">
        <h2 className="text-lg font-semibold text-slate-900">4. Must come back by</h2>
        <BackBy days={days} due={due} setDue={setDue} today={today} />
        <div><label className="label" htmlFor="notes">Notes</label><textarea id="notes" name="notes" rows={2} className="input" /></div>
      </section>

      <button type="submit" className="btn btn-primary min-h-14 w-full justify-center text-[17px]">Issue now</button>
    </form>
  );
}

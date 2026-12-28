"use client";

import { useMemo, useState } from "react";
import { Building2, HardHat, IdCard, Plus, Trash2, Upload } from "lucide-react";
import Combo from "@/components/Combo";
import { directIssueAction } from "@/app/actions";

type Store = { id: number; store_name: string; zones: string[] };
type Stock = { item_id: number; name: string; unit: string; is_tool: boolean; site_id: number; qty: number };
type Person = { id: number; kind: "employee" | "outside"; name: string; emp_no: string | null; eid_no: string | null; phone: string | null; company_name: string | null; has_eid: number };
type Row = { key: number; label: string; qty: string };

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
const labelOf = (s: Stock) => `${s.name} (${s.unit})`;

const KINDS = [
  { v: "site", label: "Site", note: "An area or floor", icon: Building2 },
  { v: "employee", label: "Employee", note: "Name or ID", icon: HardHat },
  { v: "outside", label: "Outside person", note: "Emirates ID", icon: IdCard },
] as const;

/** Direct issue: out of a store with no request, to a site area, an employee or an outside person. */
export default function DirectIssueForm({ stores, stock, people, today }: { stores: Store[]; stock: Stock[]; people: Person[]; today: string }) {
  const [storeId, setStoreId] = useState(stores[0]?.id ?? 0);
  const [kind, setKind] = useState<"site" | "employee" | "outside">("site");
  const [personId, setPersonId] = useState("");
  const [rows, setRows] = useState<Row[]>([{ key: 1, label: "", qty: "" }]);
  const [busy, setBusy] = useState(false);

  const here = useMemo(() => stock.filter((s) => s.site_id === storeId), [stock, storeId]);
  const byLabel = useMemo(() => new Map(here.map((s) => [labelOf(s), s])), [here]);
  const options = here.map((s) => ({ value: labelOf(s), note: `${fmt(s.qty)} in store` }));
  const store = stores.find((s) => s.id === storeId);
  const list = people.filter((p) => p.kind === kind);
  const person = list.find((p) => String(p.id) === personId);
  const setRow = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  return (
    <form action={directIssueAction} onSubmit={() => setBusy(true)} className="space-y-5">
      <section className="card space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">1. From which store</h2>
        {stores.length > 1 ? (
          <select name="site_id" className="input" value={storeId} onChange={(e) => { setStoreId(Number(e.target.value)); setRows([{ key: Date.now(), label: "", qty: "" }]); }}>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.store_name}</option>)}
          </select>
        ) : (
          <><input type="hidden" name="site_id" value={storeId} /><p className="text-slate-700">{store?.store_name}</p></>
        )}
      </section>

      <section className="card space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">2. Give to</h2>
        <input type="hidden" name="to_kind" value={kind} />
        <div role="radiogroup" aria-label="Give to" className="grid grid-cols-3 gap-2">
          {KINDS.map((k) => (
            <button key={k.v} type="button" role="radio" aria-checked={kind === k.v} onClick={() => { setKind(k.v); setPersonId(""); }}
              className={`flex min-h-24 flex-col items-center justify-center gap-1 rounded-2xl border-2 p-2 text-center transition ${kind === k.v ? "border-sand-400 bg-sand-100" : "border-slate-200 bg-white"}`}>
              <k.icon className="size-6 text-slate-700" aria-hidden />
              <span className="text-[15px] font-semibold leading-tight text-slate-900">{k.label}</span>
              <span className="text-xs text-slate-500">{k.note}</span>
            </button>
          ))}
        </div>

        {kind !== "site" && (
          <div className="space-y-3">
            {list.length > 0 && (
              <div>
                <label className="label" htmlFor="borrower_id">{kind === "employee" ? "Employee" : "Person"}</label>
                <select id="borrower_id" name="borrower_id" className="input" value={personId} onChange={(e) => setPersonId(e.target.value)}>
                  <option value="">+ New {kind === "employee" ? "employee" : "outside person"}</option>
                  {list.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}{p.emp_no ? ` · ${p.emp_no}` : ""}{p.company_name ? ` · ${p.company_name}` : ""}{p.eid_no ? ` · EID ${p.eid_no}` : ""}</option>
                  ))}
                </select>
              </div>
            )}
            {!person && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="name">Full name{kind === "outside" ? " *" : ""}</label>
                  <input id="name" name="name" className="input" required={kind === "outside"} autoComplete="off" />
                </div>
                {kind === "employee" ? (
                  <div><label className="label" htmlFor="emp_no">Employee ID</label><input id="emp_no" name="emp_no" className="input" autoComplete="off" /></div>
                ) : (
                  <div><label className="label" htmlFor="eid_no">Emirates ID number</label><input id="eid_no" name="eid_no" className="input" inputMode="numeric" placeholder="784-XXXX-XXXXXXX-X" autoComplete="off" /></div>
                )}
                {kind === "outside" && <div><label className="label" htmlFor="company_name">Company (subcontractor)</label><input id="company_name" name="company_name" className="input" autoComplete="off" /></div>}
                <div><label className="label" htmlFor="phone">Phone</label><input id="phone" name="phone" className="input" inputMode="tel" autoComplete="off" /></div>
              </div>
            )}
            {kind === "employee" && !person && <p className="text-sm text-slate-500">Write the name, the employee ID, or both.</p>}
            {kind === "outside" && (
              <div>
                <label className="label" htmlFor="eid">Emirates ID photo{person?.has_eid ? " (on file; add a new one only to replace it)" : " *"}</label>
                <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border-2 border-dashed border-slate-300 px-4 text-slate-700">
                  <Upload className="size-5" aria-hidden />
                  <input id="eid" name="eid" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment" required={!person?.has_eid} className="min-w-0 flex-1 text-sm" />
                </label>
                <p className="mt-1 text-xs text-slate-500">Take a photo of the front of the card, or choose a PDF. Kept private; only store keepers and managers see it.</p>
              </div>
            )}
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="location">{kind === "site" ? "Where on site *" : "Where it will be used"}</label>
            <Combo id="location" name="location" options={store?.zones || []} placeholder="Building, floor or area" required={kind === "site"} />
          </div>
          <div><label className="label" htmlFor="purpose">For what work</label><input id="purpose" name="purpose" className="input" placeholder="e.g. Block work, 2nd floor" /></div>
        </div>
      </section>

      <section className="card space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">3. Tools and equipment</h2>
        {!here.length && <p className="text-sm text-rose-700">This store has no tools or equipment in stock. On the Stock page, an item can be moved to Tools.</p>}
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
                    <input type="hidden" name="item_id" value={it?.item_id ?? ""} />
                  </div>
                  <div className="min-w-0 flex-1 sm:w-28 sm:flex-none">
                    <label className="label" htmlFor={`qty-${r.key}`}>Qty{it ? ` (${it.unit})` : ""}</label>
                    <input id={`qty-${r.key}`} name="qty" className="input" inputMode="decimal" value={r.qty} onChange={(e) => setRow(r.key, { qty: e.target.value })} />
                  </div>
                  {rows.length > 1 && (
                    <button type="button" className="grid size-11 shrink-0 place-items-center rounded-xl text-slate-500 hover:bg-slate-100" aria-label={`Remove tool ${i + 1}`}
                      onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}><Trash2 className="size-5" aria-hidden /></button>
                  )}
                </div>
                {r.label && !it && <p className="mt-1 text-sm text-rose-700">Pick an item from the list.</p>}
                {it && <p className={`mt-1 text-sm ${over ? "text-rose-700" : "text-slate-500"}`}>Tracked until it comes back. {fmt(it.qty)} {it.unit} in store.</p>}
              </li>
            );
          })}
        </ul>
        <button type="button" className="btn w-full justify-center" onClick={() => setRows((rs) => [...rs, { key: Date.now(), label: "", qty: "" }])}><Plus className="size-4" aria-hidden />Add another tool</button>
        <div>
          <label className="label" htmlFor="expected_return">Must come back by</label>
          <input id="expected_return" name="expected_return" type="date" min={today} className="input" />
        </div>
        <div><label className="label" htmlFor="notes">Notes</label><textarea id="notes" name="notes" rows={2} className="input" /></div>
      </section>

      <button type="submit" disabled={busy} className="btn btn-primary min-h-14 w-full justify-center text-[17px]">{busy ? "Saving…" : "Issue now"}</button>
    </form>
  );
}

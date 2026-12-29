"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, Search } from "lucide-react";
import { qtyFmt } from "@/lib/shared";
import { altText, ruleText } from "@/lib/units";
import type { StockRow } from "@/components/tables";

/** Phones and tablets: every item with its number. A tap shows each store, and Goods in / out / count for that item. */
export default function StockList({ rows, stores, actions, keeps }: { rows: StockRow[]; stores: { id: number; store_name: string }[]; actions?: Record<number, React.ReactNode>; keeps: number[] }) {
  const [find, setFind] = useState("");
  const [open, setOpen] = useState(0);
  const shown = useMemo(() => {
    const words = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter((r) => words.every((w) => r.name.toLowerCase().includes(w)));
  }, [rows, find]);
  return (
    <section aria-label="Stock list" className="space-y-3">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-slate-400" aria-hidden />
        <input type="search" className="input min-h-13 pl-12! text-[17px]" placeholder="Search an item" aria-label="Search the stock list" value={find} onChange={(e) => setFind(e.target.value)} autoComplete="off" />
      </div>
      {!shown.length && <p className="card p-5 text-center text-slate-600">{rows.length ? "Nothing with that name." : "No items yet."}</p>}
      <ul className="space-y-2">
        {shown.map((r) => {
          const on = open === r.id;
          // The store to start in: one of this person's that has the item, else their first.
          const at = keeps.find((s) => (r[`s_${s}`] || 0) > 0) ?? keeps[0];
          return (
            <li key={r.id} className="rounded-2xl bg-white shadow-xs ring-1 ring-slate-900/10">
              <button type="button" aria-expanded={on} onClick={() => setOpen(on ? 0 : r.id)} className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-2 text-left">
                <span className="min-w-0 text-[16px] font-medium break-words text-slate-900">{r.name}{altText(r, r.total) && <span className="block text-sm font-normal text-slate-500">{altText(r, r.total)}</span>}{r.low && <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-amber-50 px-1.5 py-px text-xs font-semibold text-amber-800 ring-1 ring-amber-600/20"><AlertTriangle className="size-3" aria-hidden />Low</span>}</span>
                <span className="flex shrink-0 items-center gap-2 text-[16px] tabular-nums"><b className={`font-semibold ${r.total > 0 ? "text-slate-900" : "text-slate-400"}`}>{qtyFmt(r.total)}</b><span className="text-slate-500">{r.unit}</span><ChevronDown className={`size-5 text-slate-400 transition-transform ${on ? "rotate-180" : ""}`} aria-hidden /></span>
              </button>
              {on && (
                <div className="space-y-3 border-t border-slate-100 px-4 py-3">
                  <ul className="text-[15px]">
                    {stores.map((s) => <li key={s.id} className="flex justify-between gap-3 py-1"><span className="text-slate-600">{s.store_name}</span><span className="font-semibold tabular-nums">{qtyFmt(r[`s_${s.id}`] || 0)}{altText(r, r[`s_${s.id}`] || 0) && <span className="font-normal text-slate-500"> = {altText(r, r[`s_${s.id}`] || 0)}</span>}</span></li>)}
                    {ruleText(r) && <li className="py-1 text-sm text-slate-500">{ruleText(r)}</li>}
                    {!!r.out && <li className="flex justify-between gap-3 py-1"><span className="text-slate-600">Given out, must come back</span><span className="font-semibold tabular-nums text-amber-700">{qtyFmt(r.out)}</span></li>}
                  </ul>
                  {at !== undefined && (
                    <div className="grid grid-cols-3 gap-2">
                      {[["in", "Goods in"], ["out", "Goods out"], ["count", "Correct"]].map(([j, label]) => (
                        <Link key={j} href={`/stock/do/${j}?item=${r.id}&store=${at}`} aria-label={`${label}: ${r.name}`} className="btn min-h-12 justify-center px-2">{label}</Link>
                      ))}
                    </div>
                  )}
                  {actions?.[r.id] && <details><summary className="flex min-h-10 cursor-pointer items-center text-sm font-medium text-slate-600">Reorder level and more</summary><div className="pt-2">{actions[r.id]}</div></details>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

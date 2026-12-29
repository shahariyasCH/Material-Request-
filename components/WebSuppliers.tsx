"use client";

import { useRef, useState } from "react";
import { ExternalLink, Globe, LoaderCircle } from "lucide-react";
import { Answer, WebSources } from "@/components/AiAnswer";
import type { WebResult } from "@/lib/ai";

type Item = { name: string; unit: string; qty: number };
type Found = { busy?: boolean; web?: WebResult; err?: string };
const MOST = 5;
const keyOf = (i: Item) => `${i.name.trim().toLowerCase()}|${i.unit}`;
const google = (i: Item) => `https://www.google.com/search?gl=ae&hl=en&q=${encodeURIComponent(`${i.name} supplier Dubai UAE price offer discount`)}`;

/** Before an LPO: suppliers in the UAE with a good price or a discount, from the internet. Shown only here, to the person who tapped; not saved. */
export default function WebSuppliers({ items, on }: { items: Item[]; /** The server can search (it has a Gemini key); without it only the Google links work. */ on: boolean }) {
  const [found, setFound] = useState<Record<string, Found>>({});
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const list = items.filter((i, n) => i.name.trim() && items.findIndex((x) => keyOf(x) === keyOf(i)) === n);
  if (!list.length) return null;
  const now = list.slice(0, MOST), put = (k: string, f: Found) => setFound((m) => ({ ...m, [k]: f }));

  const search = async (which: Item[]) => {
    if (running.current) return;
    running.current = true; setBusy(true);
    which.forEach((i) => put(keyOf(i), { busy: true }));
    const wait = [...which];
    const one = async () => {
      for (let i = wait.shift(); i; i = wait.shift()) {
        try {
          const res = await fetch("/api/suppliers-web", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ item: i.name, unit: i.unit, qty: i.qty }) });
          const out = await res.json().catch(() => null);
          put(keyOf(i), res.ok && out?.web ? { web: out.web } : { err: out?.message || "The internet search gave no answer. Try again." });
        } catch { put(keyOf(i), { err: "No connection. Try again." }); }
      }
    };
    await Promise.all([one(), one()]);
    running.current = false; setBusy(false);
  };

  return (
    <section className="rounded-2xl bg-sky-50 p-4 ring-1 ring-sky-200" aria-label="Suppliers on the internet">
      <div className="flex flex-wrap items-center gap-3">
        <Globe className="size-5 shrink-0 text-sky-700" aria-hidden />
        <p className="min-w-0 flex-1 basis-52 text-[15px] text-sky-950"><b className="block">Cheaper on the internet?</b>Find UAE suppliers with a good price or a discount for {list.length === 1 ? list[0].name : "these items"}.</p>
        {on && <button type="button" className="btn btn-primary min-h-12 max-sm:w-full max-sm:justify-center" disabled={busy} onClick={() => search(now)}>{busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Globe className="size-4" aria-hidden />}{busy ? "Searching…" : "Search the internet"}</button>}
      </div>
      {list.length > MOST && on && <p className="mt-2 text-sm text-sky-900">Searches the first {MOST} items. Tap Search next to another item for that one.</p>}
      <ul className="mt-3 space-y-2">
        {list.map((i) => {
          const f = found[keyOf(i)];
          return (
            <li key={keyOf(i)} className="rounded-xl bg-white p-3 ring-1 ring-slate-900/10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 text-[15px] font-semibold break-words text-slate-900">{i.name}</span>
                <span className="flex gap-2">
                  {on && list.length > 1 && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => search([i])} aria-label={`Search ${i.name}`}>Search</button>}
                  <a href={google(i)} target="_blank" rel="noopener noreferrer" className="btn btn-sm" aria-label={`Open Google for ${i.name}`}><ExternalLink className="size-4" aria-hidden />Google</a>
                </span>
              </div>
              <div role="status">
                {f?.busy && <p className="mt-2 text-sm text-slate-600">Looking at suppliers in the UAE…</p>}
                {f?.err && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{f.err}</p>}
              </div>
              {f?.web && <div className="mt-3 space-y-3 text-[15px] text-slate-800"><Answer text={f.web.answer || ""} /><WebSources web={f.web} /></div>}
            </li>
          );
        })}
      </ul>
      {Object.values(found).some((f) => f.web) && <p className="mt-3 text-sm text-sky-950">From web pages, not checked by the app: call the supplier and ask for a quotation before you buy. To use a new one, type its name in the Supplier box of the LPO. This list is not saved.</p>}
    </section>
  );
}

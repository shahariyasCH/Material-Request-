"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, ChevronLeft, Minus, Plus, Search, Trash2 } from "lucide-react";
import { useKeepForm } from "@/components/FormKeeper";
import { BackBy, usualDue, WhoFields, type Person, type ToKind } from "@/components/WhoFields";
import { directIssueAction, stockJobAction } from "@/app/actions";
import { UNITS } from "@/lib/shared";
import { altText, hasAlt, toAlt, unitText } from "@/lib/units";

export type Job = "in" | "out" | "move" | "count";
/** qty: what each store holds; kept: the part of it that open requests wait for (goods out and move only). */
type Item = { id: number; name: string; unit: string; /** Also given out in this unit: alt_per of them make one. */ alt_unit: string | null; alt_per: number | null; tool: boolean; qty: Record<number, number>; kept: Record<number, number> };
type Store = { id: number; store_name: string; zones: string[]; floors: { id: number; name: string }[] };
/** id 0: an item new to the list (goods in only). unit: the one typed in (m³ or wheelbarrow). */
type Row = { key: number; id: number; name: string; unit: string; tool: boolean; qty: string };

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
/** A typed quantity: "1,000" and "1,00,000" are thousands, "2,5" is two and a half. */
const num = (t: string) => {
  const v = t.trim();
  return v ? Number(/^[1-9]\d{0,2}(,\d{2,3})*,\d{3}(\.\d*)?$/.test(v) ? v.replace(/,/g, "") : v.replace(",", ".")) : NaN;
};

const onJob = () => window.location.pathname.startsWith("/stock/do/");
let open = 0; // job forms on screen
let leaving = false;
/** Goes back past every history entry of the stock jobs (the extra one that catches Back, and those a refused save left). */
function leave(otherwise: () => void) {
  if (leaving) return;
  leaving = true;
  let timer: ReturnType<typeof setTimeout>;
  const stop = () => { clearTimeout(timer); window.removeEventListener("popstate", again); leaving = false; };
  const go = () => { clearTimeout(timer); timer = setTimeout(() => { stop(); if (onJob()) otherwise(); }, 700); window.history.back(); }; // nothing to go back to: the list
  const again = () => { if (onJob()) go(); else stop(); };
  window.addEventListener("popstate", again);
  go();
}
/** Back onto a job that was saved or left would show an empty form: go on to the page before it. */
const skipOld = () => { if (!open && !leaving && onJob()) leave(() => window.location.replace("/stock")); };
const ASK: Record<Job, { pick: string; qty: string; save: string }> = {
  in: { pick: "What came in?", qty: "How many came", save: "Save goods in" },
  out: { pick: "What did they take?", qty: "How many", save: "Save goods out" },
  move: { pick: "What are you moving?", qty: "How many", save: "Move now" },
  count: { pick: "What did you count?", qty: "Real number", save: "Save count" },
};

/** The four big buttons of the Stock page, all the same way: tap the items and type how many, then one short question and Save. */
export default function StockDo({ job, items, stores, others, people, today, days, first, item = 0, floor: startFloor = "", from }: {
  job: Job; items: Item[]; stores: Store[]; others: { id: number; store_name: string }[]; people: Person[]; today: string; days: { d: number; date: string }[]; first: number; item?: number; /** Goods out opened from a floor: that floor is chosen. */ floor?: string; from: string;
}) {
  const [storeId, setStoreId] = useState(first);
  // Opened from an item on the Stock list: that item is already chosen.
  const chosen = items.find((i) => i.id === item && (job === "in" || job === "count" || (i.qty[first] || 0) > 1e-9));
  // The supplier brings m³; the store gives out, moves and counts wheelbarrows.
  const usual = (i: Item) => (job !== "in" && hasAlt(i) ? i.alt_unit! : i.unit);
  const [rows, setRows] = useState<Row[]>(chosen ? [{ key: 1, id: chosen.id, name: chosen.name, unit: usual(chosen), tool: chosen.tool, qty: "" }] : []);
  const [picking, setPicking] = useState(!chosen);
  const [last, setLast] = useState(false);
  const [armed, setArmed] = useState(true); // Save comes up where Next was: a double tap must not save
  const [find, setFind] = useState("");
  const [fresh, setFresh] = useState<{ name: string; unit: string; tool: boolean } | null>(null);
  const [problem, setProblem] = useState("");
  const [kind, setKind] = useState<ToKind>("site");
  const [personId, setPersonId] = useState("");
  const [due, setDue] = useState(() => usualDue("site", days));
  // The date follows who takes it, until another date is chosen.
  const pickKind = (k: ToKind) => { setKind(k); if (due === usualDue(kind, days)) setDue(usualDue(k, days)); };
  const [toId, setToId] = useState(0);
  const [floor, setFloor] = useState(startFloor);
  const top = useRef<HTMLDivElement>(null);
  const key = useRef(2);
  // After a refusal everything is as it was, on the last step.
  const keep = useKeepForm(`stock-${job}`, () => ({ storeId, rows, kind, personId, due, toId, floor }), (s) => {
    // The item's units were changed meanwhile: how many is asked again, in a unit it has now.
    const rows = s.rows.map((r) => { const i = items.find((x) => x.id === r.id); return i && r.unit !== i.unit && !(hasAlt(i) && r.unit === i.alt_unit) ? { ...r, unit: usual(i), qty: "" } : r; });
    setFloor(s.floor || ""); setStoreId(s.storeId); setRows(rows); setKind(s.kind); setPersonId(s.personId); setDue(s.due); setToId(s.toId);
    key.current = Math.max(0, ...s.rows.map((r) => r.key)) + 1; setPicking(false); setLast(rows.every((r, n) => r === s.rows[n])); sending.current = false;
  });

  const ask = ASK[job];
  const store = stores.find((s) => s.id === storeId);
  const inStore = (id: number) => items.find((i) => i.id === id)?.qty[storeId] || 0;
  const keptOf = (id: number) => items.find((i) => i.id === id)?.kept[storeId] || 0;
  const free = (id: number) => Math.max(0, inStore(id) - keptOf(id));
  /** The same amounts in the unit the row is typed in. */
  const two = (r: Row) => { const i = items.find((x) => x.id === r.id); return i && hasAlt(i) ? i : null; };
  const inUnit = (r: Row, q: number) => { const i = two(r); return i && r.unit === i.alt_unit ? toAlt(i, q) : q; };
  const other = (r: Row) => { const i = two(r), q = num(r.qty); return !i || Number.isNaN(q) ? "" : r.unit === i.alt_unit ? `${fmt(q / i.alt_per!)} ${i.unit}` : altText(i, q); };
  const needsStock = job === "out" || job === "move";
  const shown = useMemo(() => {
    const words = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((i) => (!needsStock || (i.qty[storeId] || 0) > 1e-5) && words.every((w) => i.name.toLowerCase().includes(w)));
  }, [items, find, storeId, needsStock]);
  const targets = others.filter((s) => s.id !== storeId);
  const to = targets.find((s) => s.id === toId);
  const tools = rows.some((r) => items.find((i) => i.id === r.id)?.tool ?? r.tool); // as the item is now, not when it was picked
  const up = () => requestAnimationFrame(() => top.current?.scrollIntoView({ block: "start" }));
  const setRow = (k: number, patch: Partial<Row>) => { setProblem(""); setRows((rs) => rs.map((r) => (r.key === k ? { ...r, ...patch } : r))); };

  const add = (r: Omit<Row, "key" | "qty">) => {
    const there = rows.find((x) => (r.id ? x.id === r.id : !x.id && x.name.toLowerCase() === r.name.toLowerCase() && x.unit === r.unit));
    const k = there?.key ?? key.current++;
    if (!there) setRows((rs) => [...rs, { ...r, key: k, qty: "" }]);
    setPicking(false); setFind(""); setFresh(null); setProblem("");
    setTimeout(() => document.getElementById(`q-${k}`)?.focus(), 50); // straight to the number
  };
  const step = (r: Row, by: number) => setRow(r.key, { qty: fmt(Math.max(0, (num(r.qty) || 0) + by)) });
  const wrong = (r: Row) => {
    const q = num(r.qty);
    if (Number.isNaN(q) || q < 0 || (job !== "count" && q === 0)) return job === "count" ? "Type the number you counted." : "Type how many.";
    const f = fmt(inUnit(r, free(r.id)));
    if (needsStock && q > Number(f) + 1e-9) return keptOf(r.id) ? `Only ${f} ${unitText(r.unit, Number(f))} free. ${fmt(inUnit(r, keptOf(r.id)))} are kept for requests: give those from Issue to Site.` : `Only ${f} ${unitText(r.unit, Number(f))} in this store.`;
    return "";
  };
  const next = () => {
    const bad = rows.find(wrong);
    if (bad) { setProblem(`${bad.name}: ${wrong(bad)}`); document.getElementById(`q-${bad.key}`)?.focus(); return; }
    setArmed(false); setTimeout(() => setArmed(true), 600);
    setLast(true); up();
  };
  const swapStore = (id: number) => {
    // Goods in and a count work in every store; goods out and a move keep the items the other store has too.
    const left = needsStock ? rows.filter((r) => (items.find((i) => i.id === r.id)?.qty[id] || 0) > 1e-9) : rows;
    setFloor(""); setStoreId(id); setRows(left); if (!left.length) setPicking(true); setToId(0); setProblem("");
  };

  // Back (the arrow at the top, or the phone's own) goes one step back, not out of the job with everything typed lost.
  const router = useRouter();
  const list = from === "issue" ? "/issue" : "/stock";
  /** true: a step back was made, or the person stays. false: leave. */
  const stepBack = () => {
    if (!rows.length) return false;
    if (last) { setLast(false); setPicking(false); up(); return true; }
    if (picking) { if (fresh) setFresh(null); else setPicking(false); setFind(""); up(); return true; }
    return rows.some((r) => r.qty.trim()) && !window.confirm("Leave? Nothing is saved yet.");
  };
  const back = useRef(stepBack);
  back.current = stepBack;
  const sending = useRef(false);
  const some = rows.length > 0;
  useEffect(() => { // the phone's Back button takes this extra entry first
    if (some && !window.history.state?.stockGuard) window.history.pushState({ stockGuard: true }, "", window.location.href);
  }, [some]);
  useEffect(() => {
    open++;
    const onPop = () => {
      if (sending.current || leaving || !onJob()) return;
      if (!back.current()) leave(() => router.replace(list));
      else if (!window.history.state?.stockGuard) window.history.pushState({ stockGuard: true }, "", window.location.href);
    };
    const onClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement)?.closest?.("a[aria-label='Back']")) return;
      e.preventDefault(); e.stopPropagation();
      if (!back.current()) router.push(list);
    };
    window.removeEventListener("popstate", skipOld);
    window.addEventListener("popstate", onPop);
    window.addEventListener("click", onClick, true);
    return () => { open--; window.removeEventListener("popstate", onPop); window.removeEventListener("click", onClick, true); window.addEventListener("popstate", skipOld); };
  }, [router, list]);

  return (
    <form action={job === "out" ? directIssueAction : stockJobAction} onSubmit={(e) => { sending.current = true; keep(e); }} data-keep="own" data-keep-key={`stock-${job}`} className="space-y-4">
      <div ref={top} className="scroll-mt-24" />
      <input type="hidden" name={job === "out" ? "from" : "job"} value={job === "out" ? from : job} />
      <input type="hidden" name="site_id" value={storeId} />
      {rows.map((r) => (
        <span key={r.key} hidden>
          <input type="hidden" name="item_id" value={r.id || ""} /><input type="hidden" name="qty" value={Number.isNaN(num(r.qty)) ? r.qty : num(r.qty)} /><input type="hidden" name="unit" value={r.id ? r.unit : ""} />
          {job === "in" && <><input type="hidden" name="new_name" value={r.id ? "" : r.name} /><input type="hidden" name="new_unit" value={r.unit} /><input type="hidden" name="new_tool" value={r.tool ? "1" : "0"} /></>}
        </span>
      ))}

      {!last && (
        stores.length > 1 ? (
          <div className="card p-4">
            <label className="label" htmlFor="which-store">Your store</label>
            <select id="which-store" className="input min-h-12 text-[16px]" value={storeId} onChange={(e) => swapStore(Number(e.target.value))}>
              {stores.map((s) => <option key={s.id} value={s.id}>{s.store_name}</option>)}
            </select>
          </div>
        ) : <p className="text-[15px] text-slate-600">Store: <b className="font-semibold text-slate-900">{store?.store_name}</b></p>
      )}

      {/* 1a. Pick an item. The keyboard stays away until the search box is tapped, so the whole list is in view. */}
      {!last && picking && (
        <section className="space-y-3" aria-label="Pick an item">
          <h2 className="text-xl font-semibold text-slate-900">{ask.pick}</h2>
          {fresh ? (
            <div className="card space-y-4 p-4">
              <div><label className="label" htmlFor="new-name">Name of the new item</label><input id="new-name" className="input min-h-12 text-[16px]" value={fresh.name} maxLength={191} onChange={(e) => setFresh({ ...fresh, name: e.target.value })} /></div>
              <div><label className="label" htmlFor="new-unit">Counted in</label>
                <select id="new-unit" className="input min-h-12 text-[16px]" value={fresh.unit} onChange={(e) => setFresh({ ...fresh, unit: e.target.value })}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
              <div role="radiogroup" aria-label="Kind of item" className="grid grid-cols-2 gap-2">
                {([[false, "Material", "Gets used up"], [true, "Tool", "Must come back"]] as const).map(([t, label, note]) => (
                  <button key={label} type="button" role="radio" aria-checked={fresh.tool === t} onClick={() => setFresh({ ...fresh, tool: t })}
                    className={`min-h-16 rounded-2xl border-2 px-3 text-left ${fresh.tool === t ? "border-sand-400 bg-sand-100" : "border-slate-200 bg-white"}`}>
                    <span className="block text-[16px] font-semibold text-slate-900">{label}</span><span className="block text-sm text-slate-500">{note}</span>
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <button type="button" className="btn min-h-12 flex-1 justify-center" onClick={() => setFresh(null)}>Back to the list</button>
                <button type="button" className="btn btn-primary min-h-12 flex-1 justify-center" disabled={!fresh.name.trim()}
                  onClick={() => {
                    const name = fresh.name.trim(), named = items.filter((i) => i.name.trim().toLowerCase() === name.toLowerCase());
                    // Also when it is on the list in m³ and this is its second unit (wheelbarrow).
                    const same = named.find((i) => hasAlt(i) && i.alt_unit === fresh.unit) || named.find((i) => i.unit === fresh.unit);
                    add(same ? { id: same.id, name: same.name, unit: fresh.unit, tool: same.tool } : { id: 0, name, unit: fresh.unit, tool: fresh.tool });
                  }}>Add it</button>
              </div>
            </div>
          ) : (
            <>
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-slate-400" aria-hidden />
                <input type="search" className="input min-h-13 pl-12! text-[17px]" placeholder="Search an item" aria-label="Search an item" value={find} onChange={(e) => setFind(e.target.value)} autoComplete="off" />
              </div>
              {job === "in" && (
                <button type="button" onClick={() => setFresh({ name: find.trim(), unit: "pcs", tool: false })} className="flex min-h-14 w-full items-center gap-3 rounded-2xl border-2 border-dashed border-sand-400 bg-white px-4 text-left text-[16px] font-semibold text-slate-900">
                  <Plus className="size-5 shrink-0" aria-hidden />{find.trim() ? <>Add “{find.trim()}” as a new item</> : "Not on the list? Add a new item"}
                </button>
              )}
              {!shown.length && <p className="card p-5 text-center text-slate-600">{find.trim() ? "Nothing with that name." : needsStock ? "This store is empty." : "No items yet."}{needsStock && find.trim() ? " Only items this store has are shown." : ""}</p>}
              <ul className="space-y-2">
                {shown.map((i) => {
                  const on = rows.some((r) => r.id === i.id);
                  return (
                    <li key={i.id}>
                      <button type="button" onClick={() => add({ id: i.id, name: i.name, unit: usual(i), tool: i.tool })}
                        className={`flex min-h-14 w-full items-center justify-between gap-3 rounded-2xl px-4 py-2 text-left shadow-xs ring-1 ${on ? "bg-sand-100 ring-sand-400" : "bg-white ring-slate-900/10 hover:bg-slate-50"}`}>
                        <span className="min-w-0 text-[16px] font-medium break-words text-slate-900">{i.name}{i.tool && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">Tool</span>}</span>
                        <span className="flex shrink-0 items-center gap-2 text-[15px] text-slate-600 tabular-nums"><span className="text-right">{fmt(needsStock ? free(i.id) : i.qty[storeId] || 0)} {i.unit}{hasAlt(i) && <span className="block text-xs text-slate-500">{altText(i, needsStock ? free(i.id) : i.qty[storeId] || 0)}</span>}{needsStock && keptOf(i.id) > 0 && <span className="block text-xs text-slate-500">{fmt(keptOf(i.id))} kept for requests</span>}</span>{on && <Check className="size-5 text-emerald-600" aria-label="Chosen" />}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {rows.length > 0 && <button type="button" className="btn min-h-12 w-full justify-center" onClick={() => { setPicking(false); setFind(""); }}><ChevronLeft className="size-5" aria-hidden />Back to my {rows.length} item{rows.length === 1 ? "" : "s"}</button>}
            </>
          )}
        </section>
      )}

      {/* 1b. How many of each. */}
      {!last && !picking && (
        <section className="space-y-3" aria-label="How many">
          <h2 className="text-xl font-semibold text-slate-900">{ask.pick}</h2>
          <ul className="space-y-3">
            {rows.map((r) => {
              const has = Number(fmt(inUnit(r, needsStock ? free(r.id) : inStore(r.id)))), kept = needsStock ? inUnit(r, keptOf(r.id)) : 0, over = needsStock && num(r.qty) > has + 1e-9;
              const diff = job === "count" && !Number.isNaN(num(r.qty)) ? Number(fmt(num(r.qty) - has)) : 0, i2 = two(r);
              return (
                <li key={r.key} className="card space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 pt-1.5 text-[17px] font-semibold break-words text-slate-900">{r.name}{!r.id && <span className="ml-2 text-sm font-medium text-sand-ink">New</span>}</p>
                    <button type="button" className="grid size-11 shrink-0 place-items-center rounded-xl text-slate-500 hover:bg-slate-100" aria-label={`Remove ${r.name}`}
                      onClick={() => { const left = rows.filter((x) => x.key !== r.key); setRows(left); setProblem(""); if (!left.length) setPicking(true); }}><Trash2 className="size-5" aria-hidden /></button>
                  </div>
                  {i2 && (
                    <div role="radiogroup" aria-label={`Unit for ${r.name}`} className="grid grid-cols-2 gap-2">
                      {[i2.alt_unit!, i2.unit].map((u) => (
                        <button key={u} type="button" role="radio" aria-checked={r.unit === u} onClick={() => setRow(r.key, { unit: u })}
                          className={`min-h-12 rounded-2xl border-2 px-2 text-[16px] font-semibold text-slate-900 ${r.unit === u ? "border-sand-400 bg-sand-100" : "border-slate-200 bg-white"}`}>{unitText(u, 2)}</button>
                      ))}
                    </div>
                  )}
                  <div>
                    <label className="label" htmlFor={`q-${r.key}`}>{ask.qty} ({unitText(r.unit, i2 ? 2 : 1)}){other(r) && <span className="ml-1 font-normal text-slate-500">= {other(r)}</span>}</label>
                    <div className="flex gap-2">
                      <button type="button" className="grid size-14 shrink-0 place-items-center rounded-2xl border border-slate-300 bg-white" aria-label="One less" onClick={() => step(r, -1)}><Minus className="size-6" aria-hidden /></button>
                      <input id={`q-${r.key}`} className="input min-h-14 min-w-0 flex-1 text-center text-2xl font-semibold tabular-nums" inputMode="decimal" autoComplete="off" value={r.qty} onChange={(e) => setRow(r.key, { qty: e.target.value })} onBlur={() => { if (!Number.isNaN(num(r.qty)) && fmt(num(r.qty)) !== r.qty) setRow(r.key, { qty: fmt(num(r.qty)) }); }} />
                      <button type="button" className="grid size-14 shrink-0 place-items-center rounded-2xl border border-slate-300 bg-white" aria-label="One more" onClick={() => step(r, 1)}><Plus className="size-6" aria-hidden /></button>
                    </div>
                    <p className={`mt-2 flex min-h-8 flex-wrap items-center justify-between gap-2 text-[15px] ${over ? "font-semibold text-rose-700" : "text-slate-600"}`}>
                      <span>{job === "count" ? `The system says ${fmt(has)} ${i2 ? unitText(r.unit, has) : r.unit}` : `${over ? "Only " : ""}${fmt(has)} ${i2 ? unitText(r.unit, has) : r.unit} ${kept ? `free, ${fmt(kept)} kept for requests` : "in this store"}`}
                        {!!diff && <b className={`ml-2 ${diff > 0 ? "text-emerald-700" : "text-rose-700"}`}>{diff > 0 ? `${fmt(diff)} more` : `${fmt(-diff)} less`}</b>}</span>
                      {needsStock && <button type="button" className="btn btn-sm" onClick={() => setRow(r.key, { qty: fmt(has) })}>All of it</button>}
                      {job === "count" && <button type="button" className="btn btn-sm" onClick={() => setRow(r.key, { qty: "0" })}>None left</button>}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
          <button type="button" className="flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-sand-400 bg-white text-[16px] font-semibold text-slate-900" onClick={() => { setPicking(true); up(); }}><Plus className="size-5" aria-hidden />Add another item</button>
          {problem && <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 font-medium text-rose-800">{problem}</p>}
          <Bar><button type="button" className="btn btn-primary min-h-14 w-full justify-center text-[17px]" onClick={next}>Next<ArrowRight className="size-5" aria-hidden /></button></Bar>
        </section>
      )}

      {/* 2. One question, what will be saved, and Save. Kept in the page while hidden, so going back loses nothing. */}
      <div className={last ? "space-y-4" : "hidden"}>
        <section className="card p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-[17px] font-semibold text-slate-900">{store?.store_name}</h2>
            <button type="button" className="btn btn-sm" onClick={() => { setLast(false); setPicking(false); up(); }}><ChevronLeft className="size-4" aria-hidden />Change</button>
          </div>
          <ul className="divide-y divide-slate-100">
            {rows.map((r) => <li key={r.key} className="flex items-baseline justify-between gap-3 py-2 text-[16px]"><span className="min-w-0 break-words text-slate-900">{r.name}</span>
              <span className="shrink-0 font-semibold tabular-nums">{job === "count" ? <><span className="font-normal text-slate-500">{fmt(inUnit(r, inStore(r.id)))} → </span>{fmt(num(r.qty))}</> : `${job === "in" ? "+" : "−"}${fmt(num(r.qty))}`} {two(r) ? unitText(r.unit, num(r.qty)) : r.unit}{other(r) && <span className="block text-right text-sm font-normal text-slate-500">{other(r)}</span>}</span></li>)}
          </ul>
        </section>

        {job === "out" && (
          <>
            <section className="card space-y-4 p-4">
              <h2 className="text-[17px] font-semibold text-slate-900">Who took it?</h2>
              <WhoFields kind={kind} setKind={pickKind} personId={personId} setPersonId={setPersonId} people={people} zones={store?.zones || []} floors={store?.floors} floor={floor} setFloor={setFloor} />
            </section>
            {tools && (
              <section className="card space-y-3 p-4">
                <h2 className="text-[17px] font-semibold text-slate-900">Tools must come back by</h2>
                <BackBy days={days} due={due} setDue={setDue} today={today} />
              </section>
            )}
          </>
        )}
        {job === "move" && (
          <section className="card space-y-3 p-4">
            <h2 className="text-[17px] font-semibold text-slate-900">To which store?</h2>
            <input type="hidden" name="to_site_id" value={toId || ""} />
            <div role="radiogroup" aria-label="To which store" className="space-y-2">
              {targets.map((s) => (
                <button key={s.id} type="button" role="radio" aria-checked={toId === s.id} onClick={() => setToId(s.id)}
                  className={`flex min-h-14 w-full items-center justify-between rounded-2xl border-2 px-4 text-left text-[16px] font-semibold text-slate-900 ${toId === s.id ? "border-sand-400 bg-sand-100" : "border-slate-200 bg-white"}`}>{s.store_name}{toId === s.id && <Check className="size-5" aria-hidden />}</button>
              ))}
              {!targets.length && <p className="text-slate-600">There is no other store.</p>}
            </div>
          </section>
        )}
        {job !== "out" && (
          <section className="card p-4">
            <label className="label" htmlFor="note">{job === "in" ? "Who brought it? (optional)" : "Note (optional)"}</label>
            <input id="note" name="note" className="input min-h-12 text-[16px]" maxLength={200} autoComplete="off" />
          </section>
        )}
        <Bar><button type="submit" disabled={!last || !armed || (job === "move" && !to)} className="btn btn-primary min-h-14 w-full justify-center text-[17px]"><Check className="size-5" aria-hidden />{ask.save}</button></Bar>
      </div>
    </form>
  );
}

/** The big button: at the bottom of a phone, under the form on a computer. */
function Bar({ children }: { children: React.ReactNode }) {
  return <div className="bottom-action no-print max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-20 max-lg:bg-gradient-to-t max-lg:from-[var(--page-bg)] max-lg:via-[var(--page-bg)] max-lg:to-transparent max-lg:px-4 max-lg:pt-6 max-lg:pb-[max(1rem,env(safe-area-inset-bottom))]"><div className="mx-auto max-w-2xl">{children}</div></div>;
}

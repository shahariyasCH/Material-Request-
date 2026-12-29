import Link from "next/link";
import { redirect } from "next/navigation";
import { CircleCheck, Plus, Trash2, Undo2, Wrench } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { canPage, NO_PAGE } from "@/lib/queries";
import { receivingSites } from "@/lib/receiving";
import { directIssues } from "@/lib/direct";
import { COMPLAINT_STATUS, complaints, toolCounts, toolsOut } from "@/lib/tools";
import { qtyFmt } from "@/lib/shared";
import { fmtDate, today } from "@/lib/time";
import { BottomAction, EmptyState, Flash, PageHead, Segments } from "@/components/ui";
import PdfButton from "@/components/PdfButton";
import { deleteToolHistoryAction, finishComplaintAction, sendToRepairAction } from "@/app/actions";

export const metadata = { title: "Tools" };

const VIEWS = ["out", "complaints", "all"] as const;

/** Tools: give out, get back, and fix what is damaged. Three lists, one big button. */
export default async function ToolsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!canPage(w, "issue")) redirect(NO_PAGE);
  const sp = await searchParams;
  const stores = await receivingSites(ctx.cid, w);
  const store = stores.some((s) => s.id === Number(sp.store)) ? Number(sp.store) : 0;
  const ids = store ? [store] : stores.map((s) => s.id);
  const view = VIEWS.find((v) => v === sp.view) ?? "out";
  const url = (v: string, st = store) => `/tools?view=${v}${st ? `&store=${st}` : ""}`;
  const [counts, out, open, done, issues] = await Promise.all([
    toolCounts(ctx.cid, ids),
    view === "out" ? toolsOut(ctx.cid, ids) : [],
    view === "complaints" ? complaints(ctx.cid, ids, "open") : [],
    view === "complaints" ? complaints(ctx.cid, ids, "closed", 20) : [],
    view === "all" ? directIssues(ctx.cid, ids, "tools") : [],
  ]);
  const action = view === "complaints" ? { href: "/tools/complaint", label: "New complaint" } : { href: "/tools/new", label: "Issue a tool" };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHead title="Tools" sub="Every tool given out must come back.">
        <Link href="/tools/complaint" className={`btn max-lg:hidden ${view === "complaints" ? "btn-primary" : ""}`}><Wrench className="size-4" aria-hidden />New complaint</Link>
        <Link href="/tools/new" className={`btn max-lg:hidden ${view === "complaints" ? "" : "btn-primary"}`}><Plus className="size-4" aria-hidden />Issue a tool</Link>
      </PageHead>
      <Flash sp={sp} />
      <Segments label="Tools" items={[
        { href: url("out"), label: "Out now", active: view === "out", count: counts.out },
        { href: url("complaints"), label: "Complaints", active: view === "complaints", count: counts.complaints },
        { href: url("all"), label: "History", active: view === "all" },
      ]} />
      {stores.length > 1 && (
        <nav aria-label="Store" className="mb-4 flex flex-wrap gap-1.5">
          <Link href={url(view, 0)} aria-current={!store ? "page" : undefined} className={`btn btn-sm ${!store ? "btn-primary" : ""}`}>All stores</Link>
          {stores.map((s) => <Link key={s.id} href={url(view, s.id)} aria-current={store === s.id ? "page" : undefined} className={`btn btn-sm ${store === s.id ? "btn-primary" : ""}`}>{s.store_name}</Link>)}
        </nav>
      )}

      {view === "out" && (!out.length
        ? <EmptyState icon={CircleCheck} title="No tools are out">Tap Issue a tool to give one out.</EmptyState>
        : (
          <>
            {canPage(w, "stock") && <div className="mb-3 flex justify-end max-lg:hidden"><PdfButton href="/api/pdf/stock/tools-out" name="the tools out list" /></div>}
            <ul className="space-y-3">
              {out.map((o) => (
                <li key={o.key} className={`card flex flex-wrap items-center gap-x-4 gap-y-3 p-4 ${o.late ? "ring-2 ring-rose-300" : ""}`}>
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="text-[17px] font-semibold text-slate-900">{o.description} <span className="font-normal whitespace-nowrap text-slate-500">{qtyFmt(o.qty)} {o.unit}</span></p>
                    <p className="text-[15px] text-slate-700">{o.atSite ? "At" : "With"} {o.holder || "?"}{o.place && o.place !== o.holder ? ` · ${o.place}` : ""}</p>
                    <p className={`text-[15px] ${o.late ? "font-semibold text-rose-700" : "text-slate-500"}`}>{o.expected_return ? `${o.late ? "Late: was due" : "Back by"} ${fmtDate(o.expected_return)}` : "No return date"}</p>
                    <p className="mt-0.5 text-xs text-slate-500"><Link className="link" href={o.href}>{o.number}</Link> · {o.store_name} · given {fmtDate(o.issued_at)}</p>
                  </div>
                  <Link href={o.back} aria-label={`Return ${o.description} (${o.number})`} className="btn btn-primary min-h-12 justify-center text-[16px] max-sm:w-full"><Undo2 className="size-5" aria-hidden />Return</Link>
                </li>
              ))}
            </ul>
          </>
        ))}

      {view === "complaints" && (
        <>
          {!open.length
            ? <EmptyState icon={CircleCheck} title="No tool complaints">A tool that is returned damaged shows here. For a tool in the store, tap New complaint.</EmptyState>
            : (
              <ul className="space-y-3">
                {open.map((c) => <li key={c.id}><Complaint c={c} /></li>)}
              </ul>
            )}
          {done.length > 0 && (
            <section className="mt-6">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[15px] font-semibold text-slate-900">Finished</h2>
                {w.isAdmin && <DeleteHistory what="complaint" company={ctx.cid} store={store} />}
              </div>
              <ul className="card divide-y divide-slate-100 p-0">
                {done.map((c) => (
                  <li key={c.id} className="flex items-center gap-2 px-4 py-3 text-sm"><div className="min-w-0 flex-1">
                    <p className="font-medium text-slate-900">{c.item_name} · {[c.fixed_qty > 0 && `${qtyFmt(c.fixed_qty)} fixed`, c.scrap_qty > 0 && `${qtyFmt(c.scrap_qty)} written off`].filter(Boolean).join(", ")}</p>
                    <p className="text-slate-500">{c.problem}{c.result_note ? ` → ${c.result_note}` : ""}</p>
                    <p className="text-xs text-slate-500">{c.number} · {c.store_name} · {fmtDate(c.closed_at)} · {c.closed_by_name}</p>
                  </div>{w.isAdmin && <DeleteHistory what="complaint" company={ctx.cid} store={store} id={c.id} number={c.number} />}</li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {view === "all" && (!issues.length
        ? <EmptyState icon={Wrench} title="No tools given out yet">Tap Issue a tool to give one out.</EmptyState>
        : (
          <>
          {w.isAdmin && issues.some((d) => d.closed_at) && <div className="mb-3 flex justify-end"><DeleteHistory what="issue" company={ctx.cid} store={store} /></div>}
          <ul className="card divide-y divide-slate-100 p-0">
            {issues.map((d) => {
              const late = !d.closed_at && d.expected_return && d.expected_return < today();
              return (
                <li key={d.id} className="flex items-center">
                  <Link href={`/tools/${d.id}`} className="block min-w-0 flex-1 px-4 py-3.5 hover:bg-slate-50">
                    <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className="font-semibold text-slate-900">{d.person || d.location}</span>
                      <span className={`text-sm font-medium ${d.closed_at ? "text-emerald-700" : late ? "text-rose-700" : "text-violet-700"}`}>{d.closed_at ? "Finished" : late ? "Late" : "Out"}</span>
                    </span>
                    <span className="block text-[15px] text-slate-700">{d.lines.map((l: any) => `${l.item_name} ${qtyFmt(l.qty)} ${l.unit}`).join(", ")}</span>
                    <span className="block text-xs text-slate-500">{d.number} · {d.store_name} · {fmtDate(d.issued_at)}</span>
                  </Link>
                  {w.isAdmin && !!d.closed_at && <div className="pr-3"><DeleteHistory what="issue" company={ctx.cid} store={store} id={d.id} number={d.number} /></div>}
                </li>
              );
            })}
          </ul>
          </>
        ))}
      <BottomAction href={action.href}><Plus className="size-5" aria-hidden />{action.label}</BottomAction>
    </div>
  );
}

/** Owner/Admin: deletes one finished record (id), or every finished one of the stores shown. */
function DeleteHistory({ what, company, store, id, number }: { what: "issue" | "complaint"; company: number; store: number; id?: number; number?: string }) {
  const many = what === "issue" ? "finished tool records" : "finished complaints";
  return (
    <form action={deleteToolHistoryAction} className="shrink-0" data-confirm={`This cannot be undone. Stock does not change, and ${what === "issue" ? "tools still out stay on the list" : "open complaints stay"}.`}
      data-confirm-title={id ? `Delete ${number}?` : `Delete all ${many}${store ? " of this store" : ""}?`} data-confirm-ok={id ? "Delete" : "Delete all"} data-confirm-tone="danger">
      <input type="hidden" name="what" value={what} /><input type="hidden" name="company" value={company} /><input type="hidden" name="store" value={store || ""} />
      {id ? <input type="hidden" name="id" value={id} /> : <input type="hidden" name="all" value="1" />}
      {id
        ? <button type="submit" aria-label={`Delete ${number}`} className="btn btn-danger-ghost size-11 justify-center p-0"><Trash2 className="size-5" aria-hidden /></button>
        : <button type="submit" className="btn btn-danger-ghost min-h-11"><Trash2 className="size-4" aria-hidden />Delete all finished</button>}
    </form>
  );
}

/** One open complaint with its next steps: send for repair, fixed, cannot be fixed. */
function Complaint({ c }: { c: any }) {
  const many = c.left > 1 + 1e-9;
  const qty = many && (
    <div><label className="label" htmlFor={`q-${c.id}`}>How many ({c.unit})</label><input id={`q-${c.id}`} name="qty" className="input" inputMode="decimal" defaultValue={qtyFmt(c.left)} required /></div>
  );
  return (
    <article className="card space-y-3 p-4">
      <div className="flex gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[17px] font-semibold text-slate-900">{c.item_name} <span className="font-normal whitespace-nowrap text-slate-500">{qtyFmt(c.left)} {c.unit}</span></p>
          <p className="text-[15px] text-slate-700">{c.problem}</p>
          <p className="mt-1"><span className={`inline-block rounded-full px-2.5 py-0.5 text-sm font-medium ring-1 ${c.status === "repair" ? "bg-sky-50 text-sky-700 ring-sky-200" : "bg-amber-50 text-amber-800 ring-amber-200"}`}>{COMPLAINT_STATUS[c.status]}{c.status === "repair" && c.repair_place ? ` at ${c.repair_place}` : ""}</span></p>
          <p className="mt-1 text-xs text-slate-500">{c.number} · {c.store_name} · {fmtDate(c.reported_at)} · {c.reported_by_name}{c.person ? ` · was with ${c.person}` : ""}{c.ref_number ? ` · ${c.ref_number}` : ""}</p>
        </div>
        {c.photo && (
          <a href={`/api/file/${c.photo}`} target="_blank" rel="noopener" className="shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/file/${c.photo}`} alt={`${c.item_name}: the damage`} className="size-20 rounded-xl border border-slate-200 object-cover" loading="lazy" />
          </a>
        )}
      </div>
      {c.status === "reported" && (
        <form action={sendToRepairAction} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="id" value={c.id} />
          <div className="min-w-0 flex-1 basis-48"><label className="label" htmlFor={`w-${c.id}`}>Workshop (optional)</label><input id={`w-${c.id}`} name="place" className="input" maxLength={200} /></div>
          <button type="submit" className="btn min-h-11 justify-center max-sm:w-full"><Wrench className="size-4" aria-hidden />Send for repair</button>
        </form>
      )}
      <form action={finishComplaintAction} className="space-y-2">
        <input type="hidden" name="id" value={c.id} /><input type="hidden" name="result" value="fixed" />
        {qty}
        <button type="submit" className="btn btn-primary min-h-12 w-full justify-center text-[16px]"><CircleCheck className="size-5" aria-hidden />Fixed: back in stock</button>
      </form>
      <details className="rounded-2xl border border-slate-200 p-3 [&[open]>summary]:mb-3">
        <summary className="flex min-h-8 cursor-pointer items-center font-medium text-slate-700">Cannot be fixed</summary>
        <form action={finishComplaintAction} className="space-y-3">
          <input type="hidden" name="id" value={c.id} /><input type="hidden" name="result" value="scrap" />
          {many && <div><label className="label" htmlFor={`sq-${c.id}`}>How many ({c.unit})</label><input id={`sq-${c.id}`} name="qty" className="input" inputMode="decimal" defaultValue={qtyFmt(c.left)} required /></div>}
          <div><label className="label" htmlFor={`sn-${c.id}`}>Why? *</label><input id={`sn-${c.id}`} name="note" className="input" required maxLength={300} /></div>
          <button type="submit" className="btn btn-danger min-h-11 w-full justify-center">Write it off</button>
        </form>
      </details>
    </article>
  );
}

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Camera, CircleCheck, IdCard, Undo2 } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { canPage, keepsSite, NO_PAGE } from "@/lib/queries";
import { getDirectIssue } from "@/lib/direct";
import { ISSUE_TO, type IssueTo } from "@/lib/mr";
import { qtyFmt } from "@/lib/shared";
import { fmtDate, fmtDateTime, today } from "@/lib/time";
import { Flash, PageHead } from "@/components/ui";
import { returnDirectAction } from "@/app/actions";

const COND: Record<string, string> = { good: "Good", damaged: "Damaged", lost: "Lost" };

export default async function DirectIssuePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const d = await getDirectIssue(Number(id), ctx.cid);
  if (!d) notFound();
  if (!keepsSite(ctx.who, d.site_id)) redirect(canPage(ctx.who, "issue") ? "/issue?err=Only the store keeper of this store, or a manager, can open it." : NO_PAGE);
  const out = d.lines.filter((l: any) => l.is_tool && l.out_qty > 1e-9);
  const late = !d.closed_at && d.expected_return && d.expected_return < today();
  const status = d.closed_at ? (d.lines.some((l: any) => l.is_tool) ? "All back" : "Issued") : late ? "Overdue" : "Tools out";
  const tone = d.closed_at ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : late ? "bg-rose-50 text-rose-700 ring-rose-200" : "bg-violet-50 text-violet-700 ring-violet-200";

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHead eyebrow={<Link href="/issue?view=direct" className="hover:text-slate-700">Issue to Site</Link>}
        title={<>{d.number} <span className={`ml-2 inline-block rounded-full px-2.5 py-0.5 align-middle text-sm font-medium ring-1 ${tone}`}>{status}</span></>}
        sub={`From ${d.store_name} · ${fmtDateTime(d.issued_at)} by ${d.issued_by_name}`} />
      <Flash sp={sp} />

      <section className="card">
        <h2 className="mb-3 text-[15px] font-semibold text-slate-900">Given to</h2>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="text-slate-500">Type</dt><dd className="font-medium text-slate-900">{ISSUE_TO[d.to_kind as IssueTo]}</dd></div>
          {d.person && <div><dt className="text-slate-500">Name</dt><dd className="font-medium text-slate-900">{d.person}</dd></div>}
          {d.emp_no && <div><dt className="text-slate-500">Employee ID</dt><dd>{d.emp_no}</dd></div>}
          {d.eid_no && <div><dt className="text-slate-500">Emirates ID no.</dt><dd>{d.eid_no}</dd></div>}
          {d.company_name && <div><dt className="text-slate-500">Company</dt><dd>{d.company_name}</dd></div>}
          {d.phone && <div><dt className="text-slate-500">Phone</dt><dd><a className="link" href={`tel:${d.phone}`}>{d.phone}</a></dd></div>}
          {d.location && <div><dt className="text-slate-500">Where</dt><dd>{d.location}</dd></div>}
          {d.purpose && <div><dt className="text-slate-500">For</dt><dd>{d.purpose}</dd></div>}
          {d.expected_return && <div><dt className="text-slate-500">Back by</dt><dd className={late ? "font-semibold text-rose-700" : ""}>{fmtDate(d.expected_return)}{late ? " (overdue)" : ""}</dd></div>}
          {d.notes && <div className="sm:col-span-2"><dt className="text-slate-500">Notes</dt><dd>{d.notes}</dd></div>}
        </dl>
        {d.eid_file && (
          <a href={`/api/file/${d.eid_file}`} target="_blank" rel="noopener" className="btn mt-4"><IdCard className="size-4" aria-hidden />View Emirates ID</a>
        )}
      </section>

      <section className="card-flush">
        <h2 className="border-b border-slate-100 px-5 py-4 text-[15px] font-semibold text-slate-900">Tools and equipment</h2>
        <ul className="divide-y divide-slate-100">
          {d.lines.map((l: any) => (
            <li key={l.id} className="space-y-3 px-5 py-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <span className="font-medium text-slate-900">{l.item_name}</span>
                  <span className="ml-2 text-sm text-slate-500">{qtyFmt(l.qty)} {l.unit} {l.is_tool ? "· tool" : "· material (used up)"}</span>
                </div>
                {l.is_tool ? (
                  <span className={`text-sm font-medium ${l.out_qty > 1e-9 ? "text-violet-700" : "text-emerald-700"}`}>
                    {l.out_qty > 1e-9 ? `${qtyFmt(l.out_qty)} still out` : "All back"}
                    {l.returned_qty > 0 && l.out_qty > 1e-9 ? ` · ${qtyFmt(l.returned_qty)} back` : ""}
                    {l.lost_qty > 0 ? ` · ${qtyFmt(l.lost_qty)} lost` : ""}
                  </span>
                ) : null}
              </div>
              {!!l.is_tool && l.out_qty > 1e-9 && (
                <form action={returnDirectAction} className="space-y-2 rounded-2xl bg-slate-50 p-3">
                  <input type="hidden" name="issue_id" value={d.id} />
                  <input type="hidden" name="line_id" value={l.id} />
                  <input type="hidden" name="qty" value={qtyFmt(l.out_qty)} />
                  <input type="hidden" name="condition" value="good" />
                  <label className="label flex items-center gap-1.5" htmlFor={`ph-${l.id}`}><Camera className="size-4" aria-hidden />Photo of the tool as it came back *</label>
                  <input id={`ph-${l.id}`} name="photo" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" required className="input py-2" />
                  <button type="submit" className="btn btn-primary min-h-12 w-full justify-center">
                    <CircleCheck className="size-5" aria-hidden />Mark returned: all {qtyFmt(l.out_qty)} {l.unit} back, good
                  </button>
                </form>
              )}
              {!!l.is_tool && l.out_qty > 1e-9 && (
                <details className="rounded-2xl border border-slate-200 p-3 [&[open]>summary]:mb-3">
                  <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-medium text-slate-800"><Undo2 className="size-4" aria-hidden />Part back, damaged or lost</summary>
                  <form action={returnDirectAction} className="grid gap-3 sm:grid-cols-2">
                    <input type="hidden" name="issue_id" value={d.id} />
                    <input type="hidden" name="line_id" value={l.id} />
                    <div><label className="label" htmlFor={`q-${l.id}`}>How many came back ({l.unit})</label>
                      <input id={`q-${l.id}`} name="qty" className="input" inputMode="decimal" defaultValue={qtyFmt(l.out_qty)} required /></div>
                    <fieldset>
                      <legend className="label">Condition</legend>
                      <div className="flex gap-2">
                        {Object.entries(COND).map(([v, t]) => (
                          <label key={v} className="flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-200 text-sm has-[:checked]:border-sand-400 has-[:checked]:bg-sand-100">
                            <input type="radio" name="condition" value={v} defaultChecked={v === "good"} className="sr-only" />{t}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-2">
                      <input type="checkbox" name="restock" value="1" className="size-5" /> If damaged: still usable, put it back in stock
                    </label>
                    <div className="sm:col-span-2"><label className="label" htmlFor={`p-${l.id}`}>Photo of the tool as it came back (needed unless lost)</label>
                      <input id={`p-${l.id}`} name="photo" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="input py-2" /></div>
                    <div className="sm:col-span-2"><label className="label" htmlFor={`n-${l.id}`}>Note (needed if damaged or lost)</label>
                      <input id={`n-${l.id}`} name="note" className="input" placeholder="What is damaged, or how it was lost" /></div>
                    <button type="submit" className="btn btn-primary justify-center sm:col-span-2">Save return</button>
                  </form>
                </details>
              )}
            </li>
          ))}
        </ul>
      </section>

      {d.returns.length > 0 && (
        <section className="card">
          <h2 className="mb-3 text-[15px] font-semibold text-slate-900">Returns</h2>
          <ul className="space-y-2 text-sm">
            {d.returns.map((r: any) => (
              <li key={r.id} className="flex flex-wrap justify-between gap-2">
                <span><span className="font-medium text-slate-900">{r.item_name}</span> {qtyFmt(r.qty)} {r.unit} · {COND[r.cond]}{r.cond === "damaged" ? (r.restocked ? " · back in stock" : " · not in stock") : ""}{r.note ? ` · ${r.note}` : ""}</span>
                <span className="text-slate-500">{fmtDateTime(r.returned_at)} · {r.by_name}</span>
                {r.photo && (
                  <a href={`/api/file/${r.photo}`} target="_blank" rel="noopener" className="basis-full">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/file/${r.photo}`} alt={`${r.item_name} as it came back`} className="mt-1 h-28 w-auto rounded-xl border border-slate-200 object-cover" loading="lazy" />
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!out.length && d.lines.some((l: any) => l.is_tool) && <p className="text-center text-sm text-emerald-700">Every tool on {d.number} is accounted for.</p>}
    </div>
  );
}

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Undo2, Upload } from "lucide-react";
import { setFloorAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { activityRange } from "@/lib/activity";
import { floorMoves, floorsOf, usedOf, type FloorMove } from "@/lib/floors";
import { canPage, keepsSite, stockSites, NO_PAGE } from "@/lib/queries";
import { one } from "@/lib/db";
import { qtyFmt } from "@/lib/shared";
import { altText, unitText } from "@/lib/units";
import { fmtDate, fmtDateTime } from "@/lib/time";
import { toolsOut } from "@/lib/tools";
import { BottomAction, Empty, Flash, PageHead, Segments } from "@/components/ui";

const SHOWN = 30;

/** One floor: the tools there now, the materials it used, and who gave what and when. /stock/floors/0?site=… : what has no floor written. */
export default async function FloorPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!canPage(w, "stock")) redirect(NO_PAGE);
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const none = id === "0";
  const floor = none ? null : await one<any>("SELECT * FROM mr_floors WHERE id=?", Number(id) || 0);
  if (!none && !floor) notFound();
  const site = (await stockSites(ctx.cid, w)).find((s) => s.id === (none ? Number(sp.site) : floor.site_id));
  if (!site) notFound();
  const range = activityRange(sp);
  const [every, moved, out] = await Promise.all([floorsOf(site.id, true), floorMoves(ctx.cid, site.id, range), toolsOut(ctx.cid, [site.id])]);
  const known = new Set(every.map((f) => f.id));
  const here = (f: number | null) => (none ? !f || !known.has(f) : f === floor.id);
  const moves = moved.filter((m) => here(m.floor_id));
  const tools = out.filter((t) => here(t.floor_id));
  const used = usedOf(moves);
  const keeper = keepsSite(w, site.id);
  const targets = every.filter((f) => f.active && f.id !== floor?.id);
  // One card per issue or GIN, with all its items.
  const notes = new Map<string, FloorMove[]>();
  for (const m of moves) notes.set(`${m.source}${m.id}`, [...(notes.get(`${m.source}${m.id}`) || []), m]);
  const list = [...notes.values()], shown = sp.all === "1" ? list.slice(0, 500) : list.slice(0, SHOWN);
  const link = (o: Record<string, string>) => {
    const p = new URLSearchParams({ ...(none ? { site: String(site.id) } : {}), ...(range.period === "week" || range.period === "month" ? { act: range.period } : {}), ...o });
    for (const [k, v] of [...p]) if (!v) p.delete(k);
    return `/stock/floors/${id}${p.size ? `?${p}` : ""}`;
  };
  const what = (m: { item: string; qty: number; unit: string; alt_unit: string | null; alt_per: number | null }) => (altText(m, m.qty) ? `${altText(m, m.qty)} (${qtyFmt(m.qty)} ${m.unit})` : `${qtyFmt(m.qty)} ${unitText(m.unit, m.qty)}`);
  const card = "rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-900/10";
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHead eyebrow={<Link href={`/stock/floors?site=${site.id}`} className="hover:text-slate-700">Floors</Link>} title={none ? "Other place or no floor" : floor.name} sub={none ? `${site.name}. Things given to another place, or with no floor written. If something belongs to a floor, put it there below.` : site.name}>
        {keeper && !none && !!floor.active && <Link href={`/stock/do/out?floor=${floor.id}`} className="btn btn-primary max-lg:hidden"><Upload className="size-4" aria-hidden />Give to this floor</Link>}
      </PageHead>
      <Flash sp={sp} />

      {tools.length > 0 && (
        <section className="space-y-2" aria-labelledby="tools-h">
          <h2 id="tools-h" className="text-lg font-semibold text-slate-900">Tools there now</h2>
          <ul className="space-y-2">
            {tools.map((t) => (
              <li key={t.key} className={`${card} flex items-center justify-between gap-3`}>
                <span className="min-w-0"><span className="block text-[17px] font-semibold break-words text-slate-900">{qtyFmt(t.qty)} × {t.description}</span>
                  <span className="block text-[15px] text-slate-600">{!t.atSite && `${t.holder} · `}{t.expected_return ? <span className={t.late ? "font-semibold text-rose-700" : ""}>{t.late ? "Late, was due " : "Back by "}{fmtDate(t.expected_return)}</span> : `since ${fmtDate(t.issued_at)}`}</span></span>
                {keeper && canPage(w, "issue") && <Link href={t.back} className="btn min-h-12 shrink-0" aria-label={`Return ${t.description}`}><Undo2 className="size-4" aria-hidden />Return</Link>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-2" aria-labelledby="used-h">
        <h2 id="used-h" className="text-lg font-semibold text-slate-900">Materials used</h2>
        <Segments label="Period" items={[["", "All"], ["month", "This month"], ["week", "This week"]].map(([act, label]) => ({ href: link({ act }), label, active: (range.period === "all" ? "" : range.period) === act }))} />
        {!used.length ? <div className="card"><Empty title={range.period === "all" ? "No materials yet" : "Nothing in this period"} /></div> : (
          <ul className="divide-y divide-slate-100 rounded-2xl bg-white px-4 shadow-xs ring-1 ring-slate-900/10">
            {used.map((u) => (
              <li key={u.key} className="flex min-h-14 items-center justify-between gap-3 py-2">
                <span className="min-w-0 text-[16px] font-medium break-words text-slate-900">{u.item}</span>
                <span className="shrink-0 text-right text-[17px] font-semibold tabular-nums text-slate-900">{altText(u, u.qty) || `${qtyFmt(u.qty)} ${unitText(u.unit, u.qty)}`}{altText(u, u.qty) && <span className="block text-sm font-normal text-slate-500">{qtyFmt(u.qty)} {u.unit}</span>}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {list.length > 0 && (
        <section className="space-y-2" aria-labelledby="who-h">
          <h2 id="who-h" className="text-lg font-semibold text-slate-900">Who gave what</h2>
          <ul className="space-y-2">
            {shown.map((ms) => {
              const m = ms[0];
              return (
                <li key={`${m.source}${m.id}`} className={`${card} space-y-1`}>
                  <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm text-slate-500"><span>{fmtDateTime(m.at)}</span>
                    {m.source === "issue" && canPage(w, "issue") ? <Link href={`/tools/${m.id}`} className="link">{m.number}</Link> : <span>{m.number}</span>}</p>
                  <ul className="text-[16px] font-medium text-slate-900">{ms.map((x, i) => <li key={i} className="break-words">{x.item}: {what(x)}{x.tool && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">Tool</span>}</li>)}</ul>
                  <p className="text-[15px] break-words text-slate-600">{[m.location, m.to && `to ${m.to}`, m.purpose].filter(Boolean).join(" · ")}{m.by && ` · given by ${m.by}`}</p>
                  {keeper && (!none || targets.length > 0) && (
                    <details>
                      <summary className="flex min-h-10 cursor-pointer items-center text-sm font-medium text-indigo-700">{none ? "Put on a floor" : "Wrong floor? Change it"}</summary>
                      <form action={setFloorAction} className="flex gap-2 pt-1">
                        <input type="hidden" name="back" value={link({})} /><input type="hidden" name="source" value={m.source} /><input type="hidden" name="id" value={m.id} />
                        <select name="floor" required defaultValue="" className="input min-h-12 min-w-0 flex-1 text-[16px]" aria-label={`Right floor for ${m.number}`}>
                          <option value="" disabled>Choose the floor</option>
                          {targets.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                          {!none && <option value="other">Other place (not on a floor)</option>}
                        </select>
                        <button type="submit" className="btn btn-primary min-h-12">Save</button>
                      </form>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
          {list.length > shown.length && (sp.all === "1" ? <p className="text-center text-sm text-slate-500">The newest {shown.length} of {list.length}. Choose a period to see less.</p>
            : <Link href={link({ all: "1" })} scroll={false} className="btn min-h-12 w-full justify-center">Show all {list.length}</Link>)}
        </section>
      )}
      {keeper && !none && !!floor.active && <BottomAction href={`/stock/do/out?floor=${floor.id}`}><Upload className="size-5" aria-hidden />Give to this floor</BottomAction>}
    </div>
  );
}

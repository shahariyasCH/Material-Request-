import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CalendarClock, IdCard } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { canPage, canReports, canSeeRequest, keepsSite, seesAll, storeLimited, NO_PAGE } from "@/lib/queries";
import { getDirectIssue } from "@/lib/direct";
import { getRequestTool } from "@/lib/tools";
import { ISSUE_TO, type IssueTo } from "@/lib/mr";
import { qtyFmt } from "@/lib/shared";
import { daysFromToday, fmtDate, fmtDateTime, today } from "@/lib/time";
import { Flash, PageHead } from "@/components/ui";
import ToolReturnForm from "@/components/ToolReturnForm";
import { extendToolAction } from "@/app/actions";

const COND: Record<string, string> = { good: "Good, back in stock", damaged: "Damaged", lost: "Lost, written off" };

/** /tools/12 is an issue without a request; /tools/r34 is a tool line of a request. Both: who has it, and the return. */
export default async function ToolPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const m = /^(r?)(\d{1,9})$/.exec(id);
  if (!m) notFound();
  const w = ctx.who;
  // People who see the tools in Stock, Reports or the AI open it to read; only who keeps the store logs the return.
  const reads = seesAll(w) || canReports(w) || canPage(w, "ai") || (canPage(w, "stock") && !storeLimited(w));
  const allowed = (siteId: number) => {
    if (keepsSite(w, siteId)) return true;
    if (!reads) redirect(canPage(w, "issue") ? "/tools?err=Only the store keeper of this store, or a manager, can open it." : NO_PAGE);
    return false;
  };
  const list = canPage(w, "issue");

  if (m[1]) {
    const l = await getRequestTool(Number(m[2]), ctx.cid);
    if (!l) notFound();
    const keeper = allowed(l.site_id);
    return (
      <Shell list={list} sp={sp} title={l.description} open={l.out_qty > 1e-9} due={l.expected_return} sub={`${l.number} · from ${l.store_name} · ${fmtDateTime(l.issued_at)}${l.issued_by_name ? ` by ${l.issued_by_name}` : ""}`}>
        <Facts rows={[["With", l.requester], ["Where", l.issue_location], ["Request", canSeeRequest(w, { requested_by: l.requested_by, site_id: l.site_id, is_draft: 0 }) ? <Link key="r" className="link" href={`/requests/${l.request_id}`}>{l.number}</Link> : l.number], ["Given out", `${qtyFmt(l.issued_qty)} ${l.unit}`]]} due={l.expected_return} open={l.out_qty > 1e-9} />
        {keeper && l.out_qty > 1e-9 && (
          <section className="card space-y-3 p-4">
            <h2 className="text-lg font-semibold text-slate-900">Return <span className="font-normal text-slate-500">{qtyFmt(l.out_qty)} {l.unit} still out</span></h2>
            <ToolReturnForm key={l.out_qty} source="request" lineId={l.id} out={l.out_qty} unit={l.unit} />
          </section>
        )}
        {keeper && l.out_qty > 1e-9 && <Longer source="request" id={l.id} />}
        <Returns rows={l.returns.map((r: any) => ({ ...r, item_name: l.description, unit: l.unit }))} />
      </Shell>
    );
  }

  const d = await getDirectIssue(Number(m[2]), ctx.cid);
  if (!d) notFound();
  const keeper = allowed(d.site_id);
  return (
    <Shell list={list} sp={sp} title={d.number} open={!d.closed_at} due={d.expected_return} sub={`From ${d.store_name} · ${fmtDateTime(d.issued_at)} by ${d.issued_by_name}`}>
      <section className="space-y-3">
        {d.lines.map((l: any) => (
          <div key={l.id} className="card space-y-3 p-4">
            <h2 className="flex flex-wrap items-baseline justify-between gap-x-3 text-lg font-semibold text-slate-900">
              <span>{l.item_name} <span className="font-normal text-slate-500">{qtyFmt(l.qty)} {l.unit}</span></span>
              <span className={`text-[15px] font-medium ${l.is_tool && l.out_qty > 1e-9 ? "text-violet-700" : "text-emerald-700"}`}>{!l.is_tool ? "Used up" : l.out_qty > 1e-9 ? `${qtyFmt(l.out_qty)} still out` : "Finished"}</span>
            </h2>
            {keeper && !!l.is_tool && l.out_qty > 1e-9 && <ToolReturnForm key={l.out_qty} source="issue" issueId={d.id} lineId={l.id} out={l.out_qty} unit={l.unit} />}
          </div>
        ))}
      </section>
      <Facts due={d.expected_return} open={!d.closed_at} rows={[
        ["Given to", d.person || ISSUE_TO[d.to_kind as IssueTo]], ["Type", d.person ? ISSUE_TO[d.to_kind as IssueTo] : null], ["Employee ID", d.emp_no], ["Emirates ID no.", keeper && d.eid_no], ["Company", d.company_name],
        ["Phone", d.phone && <a className="link" href={`tel:${d.phone}`}>{d.phone}</a>], ["Where", d.location], ["For", d.purpose], ["Notes", d.notes],
      ]}>
        {keeper && d.eid_file && <a href={`/api/file/${d.eid_file}`} target="_blank" rel="noopener" className="btn mt-4"><IdCard className="size-4" aria-hidden />View Emirates ID</a>}
      </Facts>
      {keeper && !d.closed_at && <Longer source="issue" id={d.id} />}
      <Returns rows={d.returns} />
    </Shell>
  );
}

const isLate = (open: boolean, due?: string | null) => open && !!due && due < today();

function Shell({ list, sp, title, sub, open, due, children }: { list: boolean; sp: Record<string, string>; title: string; sub: string; open: boolean; due?: string | null; children: React.ReactNode }) {
  const late = isLate(open, due);
  const tone = !open ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : late ? "bg-rose-50 text-rose-700 ring-rose-200" : "bg-violet-50 text-violet-700 ring-violet-200";
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <PageHead eyebrow={list ? <Link href="/tools" className="hover:text-slate-700">Tools</Link> : "Tools"}
        title={<>{title} <span className={`ml-2 inline-block rounded-full px-2.5 py-0.5 align-middle text-sm font-medium ring-1 ${tone}`}>{!open ? "Finished" : late ? "Late" : "Out"}</span></>} sub={sub} />
      <Flash sp={sp} />
      {children}
    </div>
  );
}

function Facts({ rows, due, open, children }: { rows: [string, React.ReactNode][]; due?: string | null; open: boolean; children?: React.ReactNode }) {
  const late = isLate(open, due);
  return (
    <section className="card p-4">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-[15px]">
        {rows.filter(([, v]) => v).map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-sm text-slate-500">{k}</dt><dd className="font-medium break-words text-slate-900">{v}</dd></div>)}
        {due && <div><dt className="text-sm text-slate-500">Back by</dt><dd className={late ? "font-semibold text-rose-700" : "font-medium text-slate-900"}>{fmtDate(due)}{late ? " (late)" : ""}</dd></div>}
      </dl>
      {children}
    </section>
  );
}

/** The person needs it longer: a new return date. */
function Longer({ source, id }: { source: "issue" | "request"; id: number }) {
  return (
    <details className="card p-4 [&[open]>summary]:mb-3">
      <summary className="flex min-h-8 cursor-pointer items-center gap-2 font-medium text-slate-800"><CalendarClock className="size-5" aria-hidden />Needed longer? Change the return date</summary>
      <form action={extendToolAction} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="source" value={source} /><input type="hidden" name="id" value={id} />
        <div className="min-w-0 flex-1 basis-48"><label className="label" htmlFor="new-date">New return date</label><input id="new-date" name="date" type="date" min={today()} defaultValue={daysFromToday(7)} required className="input" /></div>
        <button type="submit" className="btn min-h-11 justify-center max-sm:w-full">Save date</button>
      </form>
    </details>
  );
}

function Returns({ rows }: { rows: any[] }) {
  if (!rows.length) return null;
  return (
    <section className="card p-4">
      <h2 className="mb-3 text-[15px] font-semibold text-slate-900">Came back</h2>
      <ul className="space-y-3">
        {rows.map((r) => (
          <li key={r.id} className="flex gap-3 text-[15px]">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-slate-900">{r.item_name} {qtyFmt(r.qty)} {r.unit} · {COND[r.cond]}{r.cond === "damaged" && r.restocked ? ", back in stock" : ""}</p>
              {r.note && <p className="text-slate-700">{r.note}</p>}
              <p className="text-xs text-slate-500">{fmtDateTime(r.returned_at)} · {r.by_name}</p>
            </div>
            {r.photo && (
              <a href={`/api/file/${r.photo}`} target="_blank" rel="noopener" className="shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/file/${r.photo}`} alt={`${r.item_name} as it came back`} className="size-20 rounded-xl border border-slate-200 object-cover" loading="lazy" />
              </a>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

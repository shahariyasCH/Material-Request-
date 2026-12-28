import Link from "next/link";
import { redirect } from "next/navigation";
import { PackageOpen, Plus } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { canPage, NO_PAGE } from "@/lib/queries";
import { issueQueue, receivingSites } from "@/lib/receiving";
import { qtyFmt } from "@/lib/shared";
import { fmtDate, today } from "@/lib/time";
import { Badge, BottomAction, Empty, Flash, PageHead, Segments } from "@/components/ui";
import { directIssues, toolsOutCount } from "@/lib/direct";
import { ISSUE_TO, type IssueTo } from "@/lib/mr";
import NotIssueButton from "@/components/NotIssueButton";

export default async function IssuePage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!canPage(w, "issue")) redirect(NO_PAGE);
  const sp = await searchParams;
  const stores = await receivingSites(ctx.cid, w);
  const store = Number(sp.store) || 0;
  const ids = store && stores.some((s) => s.id === store) ? [store] : stores.map((s) => s.id);
  const view = sp.view === "direct" || sp.view === "out" ? sp.view : "requests";
  const [queue, outCount] = await Promise.all([issueQueue(ctx.cid, ids), toolsOutCount(ctx.cid, ids)]);
  const direct = view === "requests" ? [] : await directIssues(ctx.cid, ids, view === "out" ? "out" : "all");
  const q = (extra: string) => `/issue?${[store ? `store=${store}` : "", extra].filter(Boolean).join("&")}`;
  const fromStock = queue.reduce((n, r) => n + r.lines.filter((l: any) => l.status === "in_stock").length, 0);
  const delivered = queue.reduce((n, r) => n + r.lines.filter((l: any) => l.status === "delivered").length, 0);

  return (
    <div className="space-y-6">
      <PageHead title="Issue to Site"
        sub="Give items from your store to the site. Stock goes down.">
        <Link href="/issue/direct/new" className="btn btn-primary max-lg:hidden"><Plus className="size-4" aria-hidden />New direct issue</Link>
      </PageHead>
      <Flash sp={sp} />
      <Segments label="Issue to Site" items={[
        { href: q(""), label: "From requests", active: view === "requests", count: queue.length },
        { href: q("view=direct"), label: "Direct issue", active: view === "direct" },
        { href: q("view=out"), label: "Tools out", active: view === "out", count: outCount },
      ]} />
      {stores.length > 1 && (
        <nav aria-label="Store" className="flex flex-wrap gap-1.5">
          <Link href={`/issue${view === "requests" ? "" : `?view=${view}`}`} aria-current={!store ? "page" : undefined} className={`btn btn-sm ${!store ? "btn-primary" : ""}`}>All stores</Link>
          {stores.map((s) => <Link key={s.id} href={`/issue?store=${s.id}${view === "requests" ? "" : `&view=${view}`}`} aria-current={store === s.id ? "page" : undefined} className={`btn btn-sm ${store === s.id ? "btn-primary" : ""}`}>{s.store_name}</Link>)}
        </nav>
      )}

      {view === "requests" && (
      <section className="card-flush">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-[15px] font-semibold text-slate-900">Ready to issue <span className="ml-1 font-normal text-slate-400">{queue.length}</span></h2>
          {queue.length > 0 && <p className="mt-0.5 text-sm text-slate-500">{fromStock} line(s) in stock · {delivered} line(s) delivered</p>}
        </div>
        {!queue.length ? (
          <div className="p-5"><Empty title="Nothing to issue right now" icon={PackageOpen}>Lines appear here when the stock check finds them in stock, or when they are delivered on an LPO.</Empty></div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {queue.map((r) => (
              <li key={r.id} className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-start md:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <Link href={`/requests/${r.id}`} className="link font-semibold">{r.number}</Link>
                    <span className="text-sm text-slate-600">{r.site_name} · {r.requester_name}</span>
                    {r.required_by && <span className={`text-xs ${r.required_by < today() ? "font-semibold text-rose-700" : "text-slate-500"}`}>needed by {fmtDate(r.required_by)}</span>}
                  </div>
                  <ul className="mt-2 space-y-1.5">
                    {r.lines.map((l: any) => (
                      <li key={l.id} className="flex flex-wrap items-center gap-2 text-sm">
                        <Badge status={l.status} kind="line" />
                        <span className="text-slate-900">{l.description}</span>
                        <span className="tabular-nums text-slate-500">{qtyFmt(l.ready)} {l.unit}</span>
                        {!!l.is_tool && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">Tool</span>}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="flex shrink-0 gap-2 self-start max-md:w-full max-md:[&>*]:flex-1">
                  <NotIssueButton requestId={r.id} number={r.number} lines={r.lines.map((l: any) => ({ id: l.id, description: l.description, ready: qtyFmt(l.ready), unit: l.unit }))} />
                  <Link href={`/issue/${r.id}`} className="btn btn-primary justify-center"><PackageOpen className="size-4" aria-hidden />Issue</Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      )}

      {view !== "requests" && (
        <section className="card-flush">
          <div className="border-b border-slate-100 px-5 py-4">
            <h2 className="text-[15px] font-semibold text-slate-900">{view === "out" ? "Tools out now" : "Direct issues"} <span className="ml-1 font-normal text-slate-400">{direct.length}</span></h2>
            <p className="mt-0.5 text-sm text-slate-500">{view === "out" ? "Tools given out without a request that have not all come back. Overdue first." : "Items given from the store without a request, newest first."}</p>
          </div>
          {!direct.length ? (
            <div className="p-5"><Empty title={view === "out" ? "No tools out" : "No direct issues yet"} icon={PackageOpen}>Use New direct issue to give items to a site, an employee or an outside person.</Empty></div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {direct.map((d) => {
                const late = !d.closed_at && d.expected_return && d.expected_return < today();
                return (
                  <li key={d.id}>
                    <Link href={`/issue/direct/${d.id}`} className="block px-5 py-4 hover:bg-slate-50">
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <span className="link font-semibold">{d.number}</span>
                        <span className="text-sm text-slate-700">{d.person || d.location} <span className="text-slate-400">· {ISSUE_TO[d.to_kind as IssueTo]}{d.emp_no ? ` · ${d.emp_no}` : ""}{d.company_name ? ` · ${d.company_name}` : ""}</span></span>
                        {!d.closed_at && d.expected_return && <span className={`text-xs ${late ? "font-semibold text-rose-700" : "text-slate-500"}`}>{late ? "overdue · " : ""}back by {fmtDate(d.expected_return)}</span>}
                        {d.closed_at && d.lines.some((l: any) => l.is_tool) && <span className="text-xs text-emerald-700">all back</span>}
                      </div>
                      <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
                        {d.lines.map((l: any) => (
                          <li key={l.id}>{l.item_name} <span className="tabular-nums text-slate-500">{qtyFmt(l.qty)} {l.unit}{l.is_tool && l.out_qty > 1e-9 && l.out_qty < l.qty ? ` (${qtyFmt(l.out_qty)} out)` : ""}</span></li>
                        ))}
                      </ul>
                      <div className="mt-1 text-xs text-slate-400">{d.store_name} · {fmtDate(d.issued_at.slice(0, 10))} · {d.issued_by_name}</div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      <BottomAction href="/issue/direct/new"><Plus className="size-5" aria-hidden />New direct issue</BottomAction>
    </div>
  );
}

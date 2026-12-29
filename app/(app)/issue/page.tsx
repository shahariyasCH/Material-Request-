import Link from "next/link";
import { redirect } from "next/navigation";
import { PackageOpen, Upload, Wrench } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { canPage, NO_PAGE } from "@/lib/queries";
import { issueQueue, receivingSites } from "@/lib/receiving";
import { directIssues } from "@/lib/direct";
import { qtyFmt } from "@/lib/shared";
import { fmtDate, today } from "@/lib/time";
import { Badge, Empty, Flash, PageHead } from "@/components/ui";
import NotIssueButton from "@/components/NotIssueButton";

export default async function IssuePage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!canPage(w, "issue")) redirect(NO_PAGE);
  const sp = await searchParams;
  const stores = await receivingSites(ctx.cid, w);
  const store = Number(sp.store) || 0;
  const ids = store && stores.some((s) => s.id === store) ? [store] : stores.map((s) => s.id);
  const [queue, direct] = await Promise.all([issueQueue(ctx.cid, ids), directIssues(ctx.cid, ids, "all", 10)]);
  const fromStock = queue.reduce((n, r) => n + r.lines.filter((l: any) => l.status === "in_stock").length, 0);
  const delivered = queue.reduce((n, r) => n + r.lines.filter((l: any) => l.status !== "in_stock").length, 0);
  // A part-delivered line can be issued, but not ended with "Not issue": more is still to come on its LPO.
  const inStore = (r: any) => r.lines.filter((l: any) => l.status !== "partially_delivered");

  return (
    <div className="space-y-6">
      <PageHead title="Issue to Site"
        sub="Give items from your store to the site. Stock goes down.">
        <Link href="/tools" className="btn"><Wrench className="size-4" aria-hidden />Tools</Link>
        <Link href={`/stock/do/out?from=issue${store ? `&store=${store}` : ""}`} className="btn btn-primary"><Upload className="size-4" aria-hidden />Give without a request</Link>
      </PageHead>
      <Flash sp={sp} />
      {stores.length > 1 && (
        <nav aria-label="Store" className="flex flex-wrap gap-1.5">
          <Link href="/issue" aria-current={!store ? "page" : undefined} className={`btn btn-sm ${!store ? "btn-primary" : ""}`}>All stores</Link>
          {stores.map((s) => <Link key={s.id} href={`/issue?store=${s.id}`} aria-current={store === s.id ? "page" : undefined} className={`btn btn-sm ${store === s.id ? "btn-primary" : ""}`}>{s.store_name}</Link>)}
        </nav>
      )}

      <section className="card-flush">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-[15px] font-semibold text-slate-900">Ready to issue <span className="ml-1 font-normal text-slate-400">{queue.length}</span></h2>
          {queue.length > 0 && <p className="mt-0.5 text-sm text-slate-500">{fromStock} line(s) in stock · {delivered} line(s) delivered</p>}
        </div>
        {!queue.length ? (
          <div className="p-5"><Empty title="Nothing to issue right now" icon={PackageOpen}>Lines appear here when the stock check finds them in stock, or when all or a part of them is delivered on an LPO.</Empty></div>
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
                        {l.status === "partially_delivered" && <span className="text-xs text-slate-500">more to come</span>}
                        {!!l.is_tool && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">Tool</span>}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="flex shrink-0 gap-2 self-start max-md:w-full max-md:[&>*]:flex-1">
                  {inStore(r).length > 0 && <NotIssueButton requestId={r.id} number={r.number} lines={inStore(r).map((l: any) => ({ id: l.id, description: l.description, ready: qtyFmt(l.ready), unit: l.unit }))} />}
                  <Link href={`/issue/${r.id}`} className="btn btn-primary justify-center"><PackageOpen className="size-4" aria-hidden />Issue</Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {direct.length > 0 && (
        <section className="card-flush">
          <div className="border-b border-slate-100 px-5 py-4"><h2 className="text-[15px] font-semibold text-slate-900">Given without a request</h2></div>
          <ul className="divide-y divide-slate-100">
            {direct.map((d) => (
              <li key={d.id}><Link href={`/tools/${d.id}`} className="block px-5 py-3.5 hover:bg-slate-50">
                <span className="block font-semibold text-slate-900">{d.person || d.location}</span>
                <span className="block text-[15px] text-slate-700">{d.lines.map((l: any) => `${l.item_name} ${qtyFmt(l.qty)} ${l.unit}`).join(", ")}</span>
                <span className="block text-xs text-slate-500">{d.number} · {d.store_name} · {fmtDate(d.issued_at)}{d.closed_at ? "" : " · tools still out"}</span>
              </Link></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

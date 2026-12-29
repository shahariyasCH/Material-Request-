import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { building, floorsBySite } from "@/lib/floors";
import { canPage, canSettings, stockSites, NO_PAGE } from "@/lib/queries";
import { fmtDate, today } from "@/lib/time";
import { Empty, Flash, PageHead, Segments } from "@/components/ui";

/** Stock → Floors: the building, roof on top. A tap on a floor shows what it used and which tools are there. */
export default async function FloorsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!canPage(w, "stock")) redirect(NO_PAGE);
  const sp = await searchParams;
  const [stores, every] = await Promise.all([stockSites(ctx.cid, w), floorsBySite(ctx.cid, true)]);
  const list = stores.filter((s) => every[s.id]?.length);
  const site = list.find((s) => s.id === Number(sp.site)) || list[0];
  const b = site ? await building(ctx.cid, site.id) : null;
  const t = today();
  const card = (f: { id: number; name: string; active: boolean; materials: number; tools: number; late: number; last: string }) => (
    <li key={f.id}>
      <Link href={f.id ? `/stock/floors/${f.id}` : `/stock/floors/0?site=${site!.id}`} className="card flex min-h-20 items-center gap-4 p-4 transition-shadow hover:shadow-md">
        <span className="min-w-0 flex-1">
          <span className="block text-xl leading-tight font-semibold text-slate-900">{f.name}{!f.active && <span className="ml-2 text-sm font-medium text-slate-500">(not used any more)</span>}</span>
          <span className="mt-1 block text-[15px] text-slate-600">
            {f.materials || f.tools ? [f.materials ? `${f.materials} material${f.materials === 1 ? "" : "s"} used` : "", f.tools ? `${f.tools} tool${f.tools === 1 ? "" : "s"} there now` : ""].filter(Boolean).join(" · ") : "Nothing yet"}
            {f.late > 0 && <span className="font-semibold text-rose-700"> · {f.late} late</span>}
          </span>
        </span>
        {f.last && <span className="shrink-0 text-right text-sm text-slate-500">Last<br />{f.last.slice(0, 10) === t ? "today" : fmtDate(f.last)}</span>}
        <ChevronRight className="size-6 shrink-0 text-slate-400" aria-hidden />
      </Link>
    </li>
  );
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <PageHead eyebrow={<Link href="/stock" className="hover:text-slate-700">Stock</Link>} title="Floors" sub={site ? `${site.name}. Tap a floor to see what went there.` : "What went to each floor."} />
      <Flash sp={sp} />
      {list.length > 1 && <Segments label="Site" items={list.map((s) => ({ href: `/stock/floors?site=${s.id}`, label: s.name, active: s.id === site!.id }))} />}
      {!b ? <section className="card"><Empty title="No floors yet">{canSettings(w) ? <Link className="link" href="/settings">Add the floors of a site in Settings, under Stores &amp; zones.</Link> : "Ask the office to add the floors of your site in Settings."}</Empty></section> : (
        <ul className="space-y-2" aria-label={`Floors of ${site!.name}, the top one first`}>
          {b.floors.map(card)}
          {b.none && card(b.none)}
        </ul>
      )}
    </div>
  );
}

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { canPage, promisedAll, sites, NO_PAGE } from "@/lib/queries";
import { receivingSites, waitingPos } from "@/lib/receiving";
import { borrowers } from "@/lib/direct";
import { zonesFor } from "@/lib/forms";
import { floorsOf } from "@/lib/floors";
import { daysFromToday, today } from "@/lib/time";
import { AlertBar, Empty, Flash, PageHead } from "@/components/ui";
import StockDo, { type Job } from "@/components/StockDo";

const TITLE: Record<Job, [string, string]> = {
  in: ["Goods in", "Things came into the store."],
  out: ["Goods out", "Someone took things."],
  move: ["Move to another store", "Send things to a different store."],
  count: ["Correct a count", "The real number is different."],
};

/** /stock/do/in, out, move and count: the big buttons of the Stock page. */
export default async function StockDoPage({ params, searchParams }: { params: Promise<{ job: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  const { job } = await params;
  const sp = await searchParams;
  if (!Object.hasOwn(TITLE, job)) notFound();
  const j = job as Job;
  if (!canPage(w, "stock") && !(j === "out" && canPage(w, "issue"))) redirect(NO_PAGE);
  const stores = (await receivingSites(ctx.cid, w)).filter((s) => s.active);
  const ids = stores.map((s) => s.id);
  const [items, bal, people, every, coming, kept] = await Promise.all([
    all<any>("SELECT id, name, unit, alt_unit, alt_per, is_tool FROM mr_items WHERE company_id=? AND hidden=0 ORDER BY name", ctx.cid),
    all<any>("SELECT item_id, site_id, SUM(qty) q FROM mr_stock_ledger WHERE company_id=? GROUP BY item_id, site_id", ctx.cid),
    j === "out" ? borrowers(ctx.cid) : [],
    j === "move" ? sites(ctx.cid) : [],
    j === "in" && canPage(w, "receiving") ? waitingPos(ctx.cid, ids) : [],
    j === "out" || j === "move" ? promisedAll(ctx.cid, ids) : null, // what open requests wait for cannot go out here
  ]);
  const withZones = await Promise.all(stores.map(async (s) => ({ id: s.id, store_name: s.store_name, zones: j === "out" ? await zonesFor(s.id) : [], floors: j === "out" ? (await floorsOf(s.id)).map((f) => ({ id: f.id, name: f.name })) : [] })));
  // From a floor's page: its store and the floor are chosen.
  const at = withZones.find((s) => s.floors.some((f) => f.id === Number(sp.floor)));
  const qty = new Map<number, Record<number, number>>();
  for (const b of bal) if (ids.includes(b.site_id)) qty.set(b.item_id, { ...qty.get(b.item_id), [b.site_id]: Number(b.q) });
  const issue = sp.from === "issue" || !canPage(w, "stock");
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <PageHead eyebrow={<Link href={issue ? "/issue" : "/stock"} className="hover:text-slate-700">{issue ? "Issue to Site" : "Stock"}</Link>} title={TITLE[j][0]} sub={TITLE[j][1]} />
      <Flash sp={sp} />
      {coming.length > 0 && <AlertBar href="/receiving">Came with an LPO? Use Receiving ({coming.length} expected)</AlertBar>}
      {!stores.length
        ? <section className="card"><Empty title="No store">You are not the store keeper of any store.</Empty></section>
        : <StockDo key={`${j}-${sp.item || ""}-${at ? sp.floor : ""}`} job={j} item={Number(sp.item) || 0} stores={withZones} others={every.map((s: any) => ({ id: s.id, store_name: s.store_name }))} people={people} from={issue ? "issue" : "stock"}
            floor={at ? String(Number(sp.floor)) : ""}
            first={at ? at.id : ids.includes(Number(sp.store)) ? Number(sp.store) : ids[0]} today={today()} days={[0, 1, 3, 7, 30].map((d) => ({ d, date: daysFromToday(d) }))}
            items={items.map((i) => ({ id: i.id, name: i.name, unit: i.unit, alt_unit: i.alt_unit || null, alt_per: i.alt_per === null ? null : Number(i.alt_per), tool: !!i.is_tool, qty: qty.get(i.id) || {}, kept: kept?.get(i.id) || {} }))} />}
    </div>
  );
}

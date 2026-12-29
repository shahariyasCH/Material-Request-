import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRightLeft, Building2, ChevronRight, Download, ListChecks, Mic, Scale, Trash2, Truck, Upload, Wrench } from "lucide-react";
import { createItemAction, deleteItemAction, setItemToolAction, updateItemAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { canManage, isStoreKeeper, keepsSite, seesAll, stockSites, storeLimited, canPage, NO_PAGE } from "@/lib/queries";
import { UNITS, qtyFmt } from "@/lib/shared";
import { fmtDate, fmtDateTime, today } from "@/lib/time";
import { AlertBar, BottomAction, Empty, Flash, PageHead, Segments, Tile } from "@/components/ui";
import { StockTable, type StockRow } from "@/components/tables";
import StockList from "@/components/StockList";
import PdfButton from "@/components/PdfButton";
import { PeriodFilter, Pager, rangeParams, rangeText } from "@/components/PeriodFilter";
import { activityRange, movements } from "@/lib/activity";
import { autoSetting } from "@/lib/automation";
import { expiringBatches } from "@/lib/expiry";
import { toolCounts, toolsOut } from "@/lib/tools";
import { floorsBySite } from "@/lib/floors";
import { ruleText } from "@/lib/units";

const JOBS = [
  { job: "in", label: "Goods in", note: "Things came into the store", icon: Download, tone: "text-emerald-600" },
  { job: "out", label: "Goods out", note: "Someone took things", icon: Upload, tone: "text-rose-600" },
  { job: "move", label: "Move to another store", note: "Send things to a different store", icon: Truck, tone: "text-sky-600" },
  { job: "count", label: "Correct a count", note: "The real number is different", icon: ListChecks, tone: "text-amber-600" },
];

export default async function StockPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!canPage(w, "stock")) redirect(NO_PAGE);
  const sp = await searchParams;
  const tools = sp.tab === "tools";
  const tab = tools ? "tools" : "";
  // A store keeper tied to stores sees only those stores; everyone else every store.
  const stores = await stockSites(ctx.cid, w);
  const limited = storeLimited(w);
  // Only the stores listed: stock in a closed store is not counted, or the total would not match them.
  const seen = (siteId: number) => stores.some((s) => s.id === siteId);
  const allItems = await all<any>("SELECT * FROM mr_items WHERE company_id=? AND hidden=0 ORDER BY name", ctx.cid);
  const items = allItems.filter((i) => !!i.is_tool === tools);
  const toolCount = allItems.filter((i) => i.is_tool).length;
  // Tools out: issued on a request, or given out directly on the Tools page.
  const out = await toolsOut(ctx.cid, limited ? stores.map((s) => s.id) : undefined);
  const now = today();
  const expiryDays = await autoSetting(ctx.cid, "auto_expiry_days") || 30;
  const expiring = tools ? [] : (await expiringBatches(ctx.cid, expiryDays)).filter((b) => !b.is_tool && seen(b.site_id));
  const bal = (await all<any>("SELECT item_id, site_id, SUM(qty) q FROM mr_stock_ledger WHERE company_id=? GROUP BY item_id, site_id", ctx.cid)).filter((b) => seen(b.site_id));
  const myStores = stores.filter((s) => keepsSite(w, s.id));
  const canWork = canManage(w) || isStoreKeeper(w);
  const rows: StockRow[] = items.map((i) => {
    const r: any = { id: i.id, name: i.name, unit: i.unit, category: i.category || "", reorder: i.reorder_level, total: 0, alt_unit: i.alt_unit || null, alt_per: i.alt_per === null ? null : Number(i.alt_per) };
    for (const b of bal.filter((x) => x.item_id === i.id)) {
      r[`s_${b.site_id}`] = Number(b.q);
      r.total += Number(b.q);
    }
    r.low = i.reorder_level > 0 && r.total <= i.reorder_level;
    if (tools) r.out = out.filter((o) => o.item_id === i.id).reduce((t, o) => t + o.qty, 0);
    return r;
  });
  const actions: Record<number, React.ReactNode> = {};
  if (canWork) {
    for (const i of items) {
      actions[i.id] = (
        <div className="flex items-center gap-1">
          <form action={updateItemAction} className="flex gap-1">
            <input type="hidden" name="id" value={i.id} />
            <input type="hidden" name="tab" value={tab} />
            <input name="reorder_level" type="number" step="any" min="0" defaultValue={i.reorder_level} className="input h-8 min-h-8 w-20 py-1" aria-label={`Reorder level for ${i.name}`} />
            <button className="btn btn-sm" type="submit">Set</button>
          </form>
          <form action={setItemToolAction} data-confirm={tools ? `Move “${i.name}” to Materials? Materials are used up and do not come back.` : `Move “${i.name}” to Tools? Tools must always come back: what was given out directly before counts as out until it is returned.`} data-confirm-title={tools ? "Move to Materials" : "Move to Tools"} data-confirm-ok="Move">
            <input type="hidden" name="id" value={i.id} />
            <input type="hidden" name="tab" value={tab} />
            <input type="hidden" name="is_tool" value={tools ? "0" : "1"} />
            <button className="btn btn-sm btn-ghost" type="submit" title={tools ? "Move to Materials" : "Move to Tools & equipment"} aria-label={`Move ${i.name} to ${tools ? "Materials" : "Tools & equipment"}`}>
              <ArrowRightLeft className="size-4" aria-hidden />
            </button>
          </form>
          {!tools && <Link href={`/stock/units?item=${i.id}`} className="btn btn-sm btn-ghost" title={ruleText(i) || "Also count in another unit (m³ and wheelbarrows)"} aria-label={`Units of ${i.name}`}><Scale className="size-4" aria-hidden /></Link>}
          {canManage(w) && (
            <form action={deleteItemAction} data-confirm={`Delete “${i.name}”? Refused while it is in stock, on an open request or on an open PO. An item with history is hidden instead.`} data-confirm-title="Delete stock item" data-confirm-ok="Delete" data-confirm-tone="danger">
              <input type="hidden" name="id" value={i.id} />
              <input type="hidden" name="tab" value={tab} />
              <button className="btn btn-sm btn-danger-ghost" type="submit" aria-label={`Delete ${i.name}`}><Trash2 className="size-4" aria-hidden /></button>
            </form>
          )}
        </div>
      );
    }
  }
  const broken = myStores.length && canPage(w, "issue") ? (await toolCounts(ctx.cid, myStores.map((s) => s.id))).complaints : 0;
  const floors = await floorsBySite(ctx.cid, true);
  const withFloors = stores.filter((s) => floors[s.id]?.length);
  const two = allItems.filter((i) => ruleText(i)).length;
  const wide = "card flex min-h-16 items-center gap-4 p-4 transition-shadow hover:shadow-md";
  const range = activityRange(sp);
  const moves = await movements(ctx.cid, tools, range, Number(sp.apage), undefined, limited ? stores.map((s) => s.id) : undefined);
  const keep: [string, string][] = tools ? [["tab", "tools"]] : [];
  const low = rows.filter((r) => r.low).length;
  const overdue = out.filter((o) => o.late);
  const tabCls = (on: boolean) => `-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 pb-3 text-sm font-medium transition max-md:min-h-11 ${on ? "border-indigo-600 text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800"}`;
  const count = (n: number, on: boolean) => <span className={`rounded-full px-2 py-px text-xs font-semibold ${on ? "bg-indigo-50 text-indigo-700" : "bg-slate-100 text-slate-600"}`}>{n}</span>;

  return (
    <div className="space-y-6">
      <PageHead title="Stock" sub="What each store has. Tap a number to correct it.">
        <PdfButton href={`/api/pdf/stock/balances${tools ? "?tab=tools" : ""}`} name={tools ? "the tools list" : "the materials list"} label="Download stock PDF" className="btn" />
        <Link href="/stock/chat" className="btn btn-primary max-lg:hidden"><Mic className="size-4" aria-hidden />Stock by voice</Link>
      </PageHead>
      <Flash sp={sp} />
      {myStores.length > 0 && (
        <nav aria-label="What are you doing?" className="space-y-3">
          <h2 className="text-lg font-semibold text-slate-900">What are you doing?</h2>
          <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {JOBS.map((j) => (
              <li key={j.job}><Link href={`/stock/do/${j.job}`} className="card flex h-full min-h-32 flex-col gap-1 p-4 transition-shadow hover:shadow-md">
                <j.icon className={`mb-2 size-9 ${j.tone}`} aria-hidden />
                <span className="text-[17px] leading-tight font-semibold text-slate-900">{j.label}</span>
                <span className="text-sm text-slate-500">{j.note}</span>
              </Link></li>
            ))}
          </ul>
          {canPage(w, "issue") && (
            <Link href="/tools?view=complaints" className="card flex min-h-16 items-center gap-4 p-4 transition-shadow hover:shadow-md">
              <Wrench className="size-7 shrink-0 text-slate-700" aria-hidden />
              <span className="min-w-0 flex-1"><span className="block text-[17px] font-semibold text-slate-900">Not working</span><span className="block text-sm text-slate-500">{broken ? `${broken} tool complaint${broken === 1 ? "" : "s"} open` : "Report a damaged tool"}</span></span>
              <ChevronRight className="size-5 text-slate-400" aria-hidden />
            </Link>
          )}
        </nav>
      )}
      <div className="!mt-3 grid gap-3 lg:grid-cols-2">
        {withFloors.length > 0 && (
          <Link href="/stock/floors" className={wide}>
            <Building2 className="size-7 shrink-0 text-indigo-700" aria-hidden />
            <span className="min-w-0 flex-1"><span className="block text-[17px] font-semibold text-slate-900">Floors</span><span className="block text-sm text-slate-500">What each floor used, and the tools there</span></span>
            <ChevronRight className="size-5 text-slate-400" aria-hidden />
          </Link>
        )}
        {canWork && (
          <Link href="/stock/units" className={wide}>
            <Scale className="size-7 shrink-0 text-slate-700" aria-hidden />
            <span className="min-w-0 flex-1"><span className="block text-[17px] font-semibold text-slate-900">m³ and wheelbarrows</span><span className="block text-sm text-slate-500">{two ? `${two} item${two === 1 ? "" : "s"} counted in both` : "Sand and aggregate: count in both"}</span></span>
            <ChevronRight className="size-5 text-slate-400" aria-hidden />
          </Link>
        )}
      </div>
      <Segments label="Stock type" items={[
        { href: "/stock", label: "Materials", active: !tools, count: allItems.length - toolCount },
        { href: "/stock?tab=tools", label: "Tools", active: tools, count: toolCount },
      ]} />
      {!tools && low > 0 && <div className="lg:hidden"><AlertBar href={sp.low === "1" ? "/stock" : "/stock?low=1"}>{sp.low === "1" ? "Showing only items running low. Show all" : `${low} item${low === 1 ? " is" : "s are"} running low`}</AlertBar></div>}
      {tools && overdue.length > 0 && <div className="lg:hidden"><AlertBar href="/stock?tab=tools#out-h">{overdue.length} tool{overdue.length === 1 ? " is" : "s are"} past the return date</AlertBar></div>}
      {tools ? (
        <div className="grid grid-cols-2 gap-4 max-lg:hidden lg:grid-cols-4">
          <Tile label="Tools & equipment" value={rows.length} />
          <Tile label="In the stores" value={qtyFmt(rows.reduce((t, r) => t + r.total, 0))} note="Pieces ready to issue" />
          <Tile label="Out on loan" value={qtyFmt(out.reduce((t, o) => t + o.qty, 0))} note={`${out.length} issue${out.length === 1 ? "" : "s"} not returned`} />
          <Tile label="Overdue" value={overdue.length} warn={overdue.length > 0} note="Past the return date" />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 max-lg:hidden lg:grid-cols-4">
          <Tile label="Materials" value={rows.length} />
          <Tile label="Stores" value={stores.length} />
          <Tile label="Running low" value={low} warn={low > 0} note="At or below the reorder level" />
          <Tile label="Movements" value={moves.total} note={`${rangeText(range)[0].toUpperCase()}${rangeText(range).slice(1)}, listed below`} />
        </div>
      )}
      <div className="lg:hidden"><StockList key={`${tab}${sp.low || ""}`} rows={!tools && sp.low === "1" ? rows.filter((r) => r.low) : rows} stores={stores.map((s) => ({ id: s.id, store_name: s.store_name }))} actions={canWork ? actions : undefined} keeps={myStores.map((s) => s.id)} /></div>
      <div className="max-lg:hidden"><StockTable key={sp.low === "1" ? "low" : "all"} tools={tools} rows={!tools && sp.low === "1" ? rows.filter((r) => r.low) : rows} stores={stores.map((s) => ({ id: s.id, store_name: s.store_name }))} actions={canWork ? actions : undefined} editable={myStores.map((s) => s.id)} /></div>

      {!tools && (
        <section className={`card-flush ${expiring.length ? "" : "max-lg:hidden"}`} id="expiring">
          <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div><h2 className="text-[15px] font-semibold text-slate-900">Expiring within {expiryDays} days</h2>
            <p className="mt-0.5 text-xs text-slate-500">From the expiry dates typed on GRNs, for stock still in the stores (oldest is assumed issued first). Issue these first.</p></div>
            <PdfButton href="/api/pdf/stock/expiring" name="the expiring stock list" />
          </div>
          {!expiring.length ? <div className="p-5"><Empty title="Nothing expiring soon">Batches with an expiry date within {expiryDays} days show here.</Empty></div> : (
            <div className="overflow-x-auto">
              <table className="tbl tbl-stack">
                <thead><tr><th>Item</th><th>Store</th><th className="text-right">Left (est.)</th><th>Expires</th><th>Batch date</th><th>GRN / PO</th></tr></thead>
                <tbody>
                  {expiring.map((b) => (
                    <tr key={b.grn_line_id}>
                      <td className="font-medium">{b.item_name}</td><td>{b.store_name}</td>
                      <td className="text-right tabular-nums">{qtyFmt(b.qty_left)} {b.unit}</td>
                      <td className={b.expired ? "font-semibold text-red-700" : "text-amber-800"}>{b.expired ? "Expired " : ""}{fmtDate(b.expiry_date)}</td>
                      <td>{fmtDate(b.batch_date)}</td><td className="text-slate-600">{b.grn_number} / {b.po_number}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tools && (
        <section className="card-flush scroll-mt-24" id="out-h">
          <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div><h2 className="text-[15px] font-semibold text-slate-900">Tools out now</h2>
            <p className="mt-0.5 text-xs text-slate-500">Given out and not returned yet. The return is logged on the Tools page.</p></div>
            <PdfButton href="/api/pdf/stock/tools-out" name="the tools out list" />
          </div>
          {!out.length ? <div className="p-5"><Empty title="No tools are out">Tools given out show here until they come back.</Empty></div> : (
            <div className="overflow-x-auto">
              <table className="tbl tbl-stack">
                <thead><tr><th>Tool</th><th className="text-right">Qty</th><th>Request / issue</th><th>Store</th><th>Issued to</th><th>Issued</th><th>Due back</th></tr></thead>
                <tbody>
                  {out.map((o) => {
                    const late = o.late;
                    return (
                      <tr key={o.key} className={late ? "bg-rose-50/60" : ""}>
                        <td className="font-medium text-slate-900">{o.description}</td>
                        <td className="num">{qtyFmt(o.qty)} {o.unit}</td>
                        <td><Link className="link" href={o.back}>{o.number}</Link></td>
                        <td className="whitespace-nowrap">{o.store_name}</td>
                        <td>{o.holder}{o.place && <div className="text-xs text-slate-500">{o.place}</div>}</td>
                        <td className="whitespace-nowrap text-slate-500">{fmtDate(o.issued_at)}</td>
                        <td className="whitespace-nowrap">
                          {fmtDate(o.expected_return)}
                          {late && <span className="ml-2 rounded-full bg-rose-100 px-1.5 py-px text-[11px] font-semibold text-rose-700">Overdue</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {canWork && (
        <div className="max-w-2xl">
          <section className="card">
            <h2 className="card-title">{tools ? "Add tool or equipment" : "Add material"}</h2>
            <p className="card-sub">Lines on requests are matched to items by name and unit.{tools ? " Tools are issued on loan and logged back in." : ""}</p>
            <form action={createItemAction} className="grid grid-cols-2 gap-4">
              <input type="hidden" name="is_tool" value={tools ? "1" : "0"} />
              <div className="col-span-2"><label className="label" htmlFor="i_name">Name</label><input id="i_name" name="name" className="input" required placeholder={tools ? "e.g. Concrete vibrator" : "e.g. Cement OPC 50kg"} /></div>
              <div><label className="label" htmlFor="i_unit">Unit</label><select id="i_unit" name="unit" className="input">{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
              <div><label className="label" htmlFor="i_cat">Category</label><input id="i_cat" name="category" className="input" /></div>
              {myStores.length > 0 && <div><label className="label" htmlFor="i_qty">Quantity in store now</label><input id="i_qty" name="qty" type="number" inputMode="decimal" step="any" min="0" className="input" placeholder="e.g. 50" /></div>}
              <div><label className="label" htmlFor="i_re">Reorder level</label><input id="i_re" name="reorder_level" type="number" inputMode="decimal" step="any" min="0" className="input" /></div>
              {myStores.length === 1 && <input type="hidden" name="site_id" value={myStores[0].id} />}
              {myStores.length > 1 && <div className="col-span-2 sm:col-span-1"><label className="label" htmlFor="i_store">Store</label><select id="i_store" name="site_id" className="input" defaultValue=""><option value="">Choose the store</option>{myStores.map((s) => <option key={s.id} value={s.id}>{s.store_name}</option>)}</select></div>}
              <div className={`flex items-end justify-end ${myStores.length > 1 ? "col-span-2 sm:col-span-1" : myStores.length ? "col-span-2" : ""}`}><button className="btn btn-primary" type="submit">{tools ? "Add tool" : "Add material"}</button></div>
            </form>
          </section>
        </div>
      )}

      <section className="card-flush">
        <div className="space-y-4 border-b border-slate-100 px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <div><h2 className="text-[15px] font-semibold text-slate-900">Latest {tools ? "tool" : "material"} movements</h2>
            <span className="text-sm text-slate-500">{moves.total} {moves.total === 1 ? "movement" : "movements"} · {rangeText(range)}</span></div>
            <PdfButton href={`/api/pdf/stock/movements?${new URLSearchParams([...keep, ...rangeParams(range)])}`} name="the movements list" />
          </div>
          <PeriodFilter path="/stock" keep={keep} range={range} label="Movement period" />
        </div>
        {!moves.rows.length ? <div className="p-5"><Empty>No movements in this period.</Empty></div> : <div className="overflow-x-auto">
          <table className="tbl tbl-stack">
            <thead><tr><th>When</th><th>Store</th><th>Item</th><th>Movement</th><th className="text-right">Qty</th><th>Reason</th><th>By</th></tr></thead>
            <tbody>
              {moves.rows.map((m) => (
                <tr key={m.id}>
                  <td className="whitespace-nowrap text-slate-500">{fmtDateTime(m.created_at)}</td><td className="whitespace-nowrap">{m.store_name}</td><td className="font-medium text-slate-900">{m.item_name}</td>
                  <td><span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">{m.movement}</span></td>
                  <td className={`num font-medium ${m.qty < 0 ? "text-rose-700" : "text-emerald-700"}`}>{m.qty > 0 ? "+" : ""}{qtyFmt(m.qty)} {m.unit}</td>
                  <td className="text-slate-500">{m.reason}</td><td>{m.user_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>}
        {moves.pages > 1 && <div className="border-t border-slate-100 px-5 py-3"><Pager path="/stock" keep={keep} range={range} list={moves} /></div>}
      </section>
      <BottomAction href="/stock/chat"><Mic className="size-5" aria-hidden />Stock by voice</BottomAction>
    </div>
  );
}

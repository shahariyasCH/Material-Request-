import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRightLeft, Mic, Trash2 } from "lucide-react";
import { createItemAction, deleteItemAction, setItemToolAction, stockMoveAction, updateItemAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { canManage, isStoreKeeper, keepsSite, seesAll, stockSites, storeLimited, canPage, NO_PAGE } from "@/lib/queries";
import { UNITS, qtyFmt } from "@/lib/shared";
import { fmtDate, fmtDateTime, today } from "@/lib/time";
import { AlertBar, BottomAction, Empty, Flash, PageHead, Segments, Tile } from "@/components/ui";
import { StockTable, type StockRow } from "@/components/tables";
import PdfButton from "@/components/PdfButton";
import { PeriodFilter, Pager, rangeParams, rangeText } from "@/components/PeriodFilter";
import { activityRange, movements } from "@/lib/activity";
import { autoSetting } from "@/lib/automation";
import { expiringBatches } from "@/lib/expiry";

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
  const seen = (siteId: number) => !limited || stores.some((s) => s.id === siteId);
  const allItems = await all<any>("SELECT * FROM mr_items WHERE company_id=? AND hidden=0 ORDER BY name", ctx.cid);
  const items = allItems.filter((i) => !!i.is_tool === tools);
  const toolCount = allItems.filter((i) => i.is_tool).length;
  // Tools out on loan: issued on a tool request and not returned yet.
  const out = (await all<any>(
    `SELECT l.id, l.item_id, l.description, l.unit, l.issued_qty, l.issue_location, l.issued_at, l.expected_return,
            r.id req_id, r.number req_number, r.site_id, s.store_name, u.name requester
     FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id JOIN mr_sites s ON s.id=r.site_id LEFT JOIN users u ON u.id=r.requested_by
     WHERE r.company_id=? AND l.status='tools_out' ORDER BY l.expected_return, l.id`, ctx.cid,
  )).filter((o) => seen(o.site_id)).map((o) => ({ ...o, key: `r${o.id}`, href: `/requests/${o.req_id}` }));
  // …and tools given out directly (Issue to Site → Direct issue), to a site, an employee or an outside person.
  out.push(...(await all<any>(
    `SELECT l.id, l.item_id, it.name description, it.unit, (l.qty - l.returned_qty - l.lost_qty) issued_qty,
            COALESCE(b.name, i.location) issue_location, i.issued_at, i.expected_return, i.number req_number, i.site_id, s.store_name, i.id issue_id
     FROM mr_issue_lines l JOIN mr_issues i ON i.id=l.issue_id JOIN mr_items it ON it.id=l.item_id JOIN mr_sites s ON s.id=i.site_id
     LEFT JOIN mr_borrowers b ON b.id=i.borrower_id
     WHERE i.company_id=? AND l.is_tool=1 AND l.qty - l.returned_qty - l.lost_qty > 1e-9`, ctx.cid,
  )).filter((o) => seen(o.site_id)).map((o) => ({ ...o, key: `d${o.id}`, href: `/issue/direct/${o.issue_id}`, requester: null })));
  out.sort((a, b) => String(a.expected_return || "9999").localeCompare(String(b.expected_return || "9999")));
  const now = today();
  const expiryDays = await autoSetting(ctx.cid, "auto_expiry_days") || 30;
  const expiring = tools ? [] : (await expiringBatches(ctx.cid, expiryDays)).filter((b) => !b.is_tool && seen(b.site_id));
  const bal = (await all<any>("SELECT item_id, site_id, SUM(qty) q FROM mr_stock_ledger WHERE company_id=? GROUP BY item_id, site_id", ctx.cid)).filter((b) => seen(b.site_id));
  const myStores = stores.filter((s) => keepsSite(w, s.id));
  const canWork = canManage(w) || isStoreKeeper(w);
  const rows: StockRow[] = items.map((i) => {
    const r: any = { id: i.id, name: i.name, unit: i.unit, category: i.category || "", reorder: i.reorder_level, total: 0 };
    for (const b of bal.filter((x) => x.item_id === i.id)) {
      r[`s_${b.site_id}`] = Number(b.q);
      r.total += Number(b.q);
    }
    r.low = i.reorder_level > 0 && r.total <= i.reorder_level;
    if (tools) r.out = out.filter((o) => o.item_id === i.id).reduce((t, o) => t + Number(o.issued_qty), 0);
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
          <form action={setItemToolAction}>
            <input type="hidden" name="id" value={i.id} />
            <input type="hidden" name="tab" value={tab} />
            <input type="hidden" name="is_tool" value={tools ? "0" : "1"} />
            <button className="btn btn-sm btn-ghost" type="submit" title={tools ? "Move to Materials" : "Move to Tools & equipment"} aria-label={`Move ${i.name} to ${tools ? "Materials" : "Tools & equipment"}`}>
              <ArrowRightLeft className="size-4" aria-hidden />
            </button>
          </form>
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
  const range = activityRange(sp);
  const moves = await movements(ctx.cid, tools, range, Number(sp.apage), undefined, limited ? stores.map((s) => s.id) : undefined);
  const keep: [string, string][] = tools ? [["tab", "tools"]] : [];
  const low = rows.filter((r) => r.low).length;
  const overdue = out.filter((o) => o.expected_return && o.expected_return < now);
  const tabCls = (on: boolean) => `-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 pb-3 text-sm font-medium transition max-md:min-h-11 ${on ? "border-indigo-600 text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800"}`;
  const count = (n: number, on: boolean) => <span className={`rounded-full px-2 py-px text-xs font-semibold ${on ? "bg-indigo-50 text-indigo-700" : "bg-slate-100 text-slate-600"}`}>{n}</span>;

  return (
    <div className="space-y-6">
      <PageHead title="Stock" sub="What each store has. Tap a number to correct it.">
        <PdfButton href={`/api/pdf/stock/balances${tools ? "?tab=tools" : ""}`} name={tools ? "the tools list" : "the materials list"} label="Download stock PDF" className="btn" />
        <Link href="/stock/chat" className="btn btn-primary max-lg:hidden"><Mic className="size-4" aria-hidden />Stock by voice</Link>
      </PageHead>
      <Flash sp={sp} />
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
          <Tile label="Out on loan" value={qtyFmt(out.reduce((t, o) => t + Number(o.issued_qty), 0))} note={`${out.length} issue${out.length === 1 ? "" : "s"} not returned`} />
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
      <StockTable key={sp.low === "1" ? "low" : "all"} tools={tools} rows={!tools && sp.low === "1" ? rows.filter((r) => r.low) : rows} stores={stores.map((s) => ({ id: s.id, store_name: s.store_name }))} actions={canWork ? actions : undefined} editable={myStores.map((s) => s.id)} />

      {!tools && (
        <section className="card-flush" id="expiring">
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
            <p className="mt-0.5 text-xs text-slate-500">Issued on tool requests and not returned yet. The store logs the return on the request.</p></div>
            <PdfButton href="/api/pdf/stock/tools-out" name="the tools out list" />
          </div>
          {!out.length ? <div className="p-5"><Empty title="No tools are out">Tools issued on a tool request, or given out directly on Issue to Site, show here until they come back.</Empty></div> : (
            <div className="overflow-x-auto">
              <table className="tbl tbl-stack">
                <thead><tr><th>Tool</th><th className="text-right">Qty</th><th>Request / issue</th><th>Store</th><th>Issued to</th><th>Issued</th><th>Due back</th></tr></thead>
                <tbody>
                  {out.map((o) => {
                    const late = o.expected_return && o.expected_return < now;
                    return (
                      <tr key={o.key} className={late ? "bg-rose-50/60" : ""}>
                        <td className="font-medium text-slate-900">{o.description}</td>
                        <td className="num">{qtyFmt(o.issued_qty)} {o.unit}</td>
                        <td><Link className="link" href={o.href}>{o.req_number}</Link>{o.requester && <div className="text-xs text-slate-500">{o.requester}</div>}</td>
                        <td className="whitespace-nowrap">{o.store_name}</td>
                        <td>{o.issue_location}</td>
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
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="card">
            <h2 className="card-title">Opening stock, adjustment or count</h2>
            <p className="card-sub">Needs a reason. A store can never go below 0. Every change is kept in the ledger.</p>
            {!myStores.length ? <Empty title="You do not keep any store" /> : (
              <form action={stockMoveAction} className="grid grid-cols-2 gap-4">
                <input type="hidden" name="tab" value={tab} />
                <div className="col-span-2"><label className="label" htmlFor="m_item">Item</label>
                  <select id="m_item" name="item_id" className="input" required>{items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}</select>
                  {!items.length && <p className="hint">Add {tools ? "a tool" : "an item"} first.</p>}</div>
                <div><label className="label" htmlFor="m_site">Store</label>
                  <select id="m_site" name="site_id" className="input">{myStores.map((s) => <option key={s.id} value={s.id}>{s.store_name}</option>)}</select></div>
                <div><label className="label" htmlFor="m_kind">Movement</label>
                  <select id="m_kind" name="kind" className="input"><option value="opening">Opening stock (+)</option><option value="adjust">Adjustment (+ or −)</option><option value="count">Set to counted quantity (=)</option></select></div>
                <div><label className="label" htmlFor="m_qty">Quantity</label><input id="m_qty" name="qty" type="number" step="any" className="input" required /><p className="hint">Adjustment: use − to reduce. Set to count: type what is in the store now.</p></div>
                <div><label className="label" htmlFor="m_reason">Reason</label><input id="m_reason" name="reason" className="input" required placeholder="Count, damage, found…" /></div>
                <div className="col-span-2 flex justify-end"><button className="btn btn-primary" type="submit">Save movement</button></div>
              </form>
            )}
          </section>
          <section className="card">
            <h2 className="card-title">{tools ? "Add tool or equipment" : "Add material"}</h2>
            <p className="card-sub">Lines on requests are matched to items by name and unit.{tools ? " Tools are issued on loan and logged back in." : ""}</p>
            <form action={createItemAction} className="grid grid-cols-2 gap-4">
              <input type="hidden" name="is_tool" value={tools ? "1" : "0"} />
              <div className="col-span-2"><label className="label" htmlFor="i_name">Name</label><input id="i_name" name="name" className="input" required placeholder={tools ? "e.g. Concrete vibrator" : "e.g. Cement OPC 50kg"} /></div>
              <div><label className="label" htmlFor="i_unit">Unit</label><select id="i_unit" name="unit" className="input">{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
              <div><label className="label" htmlFor="i_cat">Category</label><input id="i_cat" name="category" className="input" /></div>
              <div><label className="label" htmlFor="i_re">Reorder level</label><input id="i_re" name="reorder_level" type="number" step="any" min="0" className="input" /></div>
              <div className="flex items-end justify-end"><button className="btn btn-primary" type="submit">{tools ? "Add tool" : "Add material"}</button></div>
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

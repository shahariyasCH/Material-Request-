import { redirect } from "next/navigation";
import { Trash2 } from "lucide-react";
import { createItemAction, deleteItemAction, stockMoveAction, updateItemAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { canManage, isStoreKeeper, keepsSite, seesAll, sites } from "@/lib/queries";
import { UNITS, qtyFmt } from "@/lib/shared";
import { fmtDateTime } from "@/lib/time";
import { Empty, Flash, PageHead, Tile } from "@/components/ui";
import { StockTable, type StockRow } from "@/components/tables";

export default async function StockPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!(canManage(w) || isStoreKeeper(w) || seesAll(w))) redirect("/requests");
  const sp = await searchParams;
  const stores = sites(ctx.cid);
  const items = all<any>("SELECT * FROM mr_items WHERE company_id=? AND hidden=0 ORDER BY name", ctx.cid);
  const bal = all<any>("SELECT item_id, site_id, SUM(qty) q FROM mr_stock_ledger WHERE company_id=? GROUP BY item_id, site_id", ctx.cid);
  const myStores = stores.filter((s) => keepsSite(w, s.id));
  const canWork = canManage(w) || isStoreKeeper(w);
  const rows: StockRow[] = items.map((i) => {
    const r: any = { id: i.id, name: i.name, unit: i.unit, category: i.category || "", reorder: i.reorder_level, total: 0 };
    for (const b of bal.filter((x) => x.item_id === i.id)) {
      r[`s_${b.site_id}`] = Number(b.q);
      r.total += Number(b.q);
    }
    r.low = i.reorder_level > 0 && r.total <= i.reorder_level;
    return r;
  });
  const actions: Record<number, React.ReactNode> = {};
  if (canWork) {
    for (const i of items) {
      actions[i.id] = (
        <div className="flex items-center gap-1">
          <form action={updateItemAction} className="flex gap-1">
            <input type="hidden" name="id" value={i.id} />
            <input name="reorder_level" type="number" step="any" min="0" defaultValue={i.reorder_level} className="input h-8 min-h-8 w-20 py-1" aria-label={`Reorder level for ${i.name}`} />
            <button className="btn btn-sm" type="submit">Set</button>
          </form>
          {canManage(w) && (
            <form action={deleteItemAction} data-confirm={`Delete “${i.name}”? Refused while it is in stock, on an open request or on an open PO. An item with history is hidden instead.`} data-confirm-title="Delete stock item" data-confirm-ok="Delete" data-confirm-tone="danger">
              <input type="hidden" name="id" value={i.id} />
              <button className="btn btn-sm btn-danger-ghost" type="submit" aria-label={`Delete ${i.name}`}><Trash2 className="size-4" aria-hidden /></button>
            </form>
          )}
        </div>
      );
    }
  }
  const moves = all<any>(
    `SELECT l.*, i.name item_name, i.unit, s.store_name, u.name user_name FROM mr_stock_ledger l JOIN mr_items i ON i.id=l.item_id
     JOIN mr_sites s ON s.id=l.site_id LEFT JOIN users u ON u.id=l.user_id WHERE l.company_id=? ORDER BY l.id DESC LIMIT 40`, ctx.cid,
  );
  const low = rows.filter((r) => r.low).length;

  return (
    <div className="space-y-6">
      <PageHead title="Stock" sub="Click a store's number to correct it. Each change is saved as a ledger movement with a reason." />
      <Flash sp={sp} />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="Stock items" value={rows.length} />
        <Tile label="Stores" value={stores.length} />
        <Tile label="Running low" value={low} warn={low > 0} note="At or below the reorder level" />
        <Tile label="Recent movements" value={moves.length} note="Shown in the ledger below" />
      </div>
      <StockTable rows={rows} stores={stores.map((s) => ({ id: s.id, store_name: s.store_name }))} actions={canWork ? actions : undefined} editable={myStores.map((s) => s.id)} />

      {canWork && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="card">
            <h2 className="card-title">Opening stock, adjustment or count</h2>
            <p className="card-sub">Needs a reason. A store can never go below 0. Every change is kept in the ledger.</p>
            {!myStores.length ? <Empty title="You do not keep any store" /> : (
              <form action={stockMoveAction} className="grid grid-cols-2 gap-4">
                <div className="col-span-2"><label className="label" htmlFor="m_item">Item</label>
                  <select id="m_item" name="item_id" className="input" required>{items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}</select></div>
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
            <h2 className="card-title">Add stock item</h2>
            <p className="card-sub">Lines on requests are matched to items by name and unit.</p>
            <form action={createItemAction} className="grid grid-cols-2 gap-4">
              <div className="col-span-2"><label className="label" htmlFor="i_name">Name</label><input id="i_name" name="name" className="input" required /></div>
              <div><label className="label" htmlFor="i_unit">Unit</label><select id="i_unit" name="unit" className="input">{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
              <div><label className="label" htmlFor="i_cat">Category</label><input id="i_cat" name="category" className="input" /></div>
              <div><label className="label" htmlFor="i_re">Reorder level</label><input id="i_re" name="reorder_level" type="number" step="any" min="0" className="input" /></div>
              <div className="flex items-end justify-end"><button className="btn btn-primary" type="submit">Add item</button></div>
            </form>
          </section>
        </div>
      )}

      <section className="card-flush">
        <div className="border-b border-slate-100 px-5 py-4"><h2 className="text-[15px] font-semibold text-slate-900">Latest ledger movements</h2></div>
        <div className="overflow-x-auto">
          <table className="tbl tbl-stack">
            <thead><tr><th>When</th><th>Store</th><th>Item</th><th>Movement</th><th className="text-right">Qty</th><th>Reason</th><th>By</th></tr></thead>
            <tbody>
              {moves.map((m) => (
                <tr key={m.id}>
                  <td className="whitespace-nowrap text-slate-500">{fmtDateTime(m.created_at)}</td><td className="whitespace-nowrap">{m.store_name}</td><td className="font-medium text-slate-900">{m.item_name}</td>
                  <td><span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">{m.movement}</span></td>
                  <td className={`num font-medium ${m.qty < 0 ? "text-rose-700" : "text-emerald-700"}`}>{m.qty > 0 ? "+" : ""}{qtyFmt(m.qty)} {m.unit}</td>
                  <td className="text-slate-500">{m.reason}</td><td>{m.user_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// Batches still in stock, worked out from the GRNs (batch and expiry dates typed on receiving).
// Stock is issued oldest first, so what is left in a store is the most recent receipts:
// the store's balance is shared out over its GRN lines from the newest back.
import { all } from "./db";
import { daysFromToday, today } from "./time";

export type Batch = {
  grn_line_id: number; grn_number: string; po_number: string; item_id: number; item_name: string; unit: string;
  site_id: number; store_name: string; is_tool: number; received_at: string; batch_date: string | null; expiry_date: string | null;
  qty_left: number; expiry_alert_sent: string | null;
};

/** Batches with stock left. Filter by item and/or store; leave both out for the whole company. */
export async function batchesInStock(cid: number, opts: { itemId?: number; siteId?: number } = {}): Promise<Batch[]> {
  const where = ["g.company_id=?"]; const args: any[] = [cid];
  if (opts.itemId) { where.push("pl.item_id=?"); args.push(opts.itemId); }
  if (opts.siteId) { where.push("g.site_id=?"); args.push(opts.siteId); }
  const rows = await all<any>(
    `SELECT gl.id grn_line_id, g.number grn_number, p.number po_number, pl.item_id, i.name item_name, i.unit, i.alt_unit, i.alt_per, pl.unit bought_in, i.is_tool, g.site_id, s.store_name,
            g.created_at received_at, gl.batch_date, gl.expiry_date, gl.qty_received, gl.expiry_alert_sent
     FROM mr_grn_lines gl JOIN mr_grns g ON g.id=gl.grn_id JOIN mr_po_lines pl ON pl.id=gl.po_line_id JOIN mr_pos p ON p.id=g.po_id
     JOIN mr_items i ON i.id=pl.item_id JOIN mr_sites s ON s.id=g.site_id
     WHERE ${where.join(" AND ")} AND gl.qty_received > 0 ORDER BY g.created_at DESC, gl.id DESC`, ...args);
  const bal = new Map<string, number>();
  const balRows = await all<any>(
    `SELECT item_id, site_id, SUM(qty) q FROM mr_stock_ledger WHERE company_id=? ${opts.itemId ? "AND item_id=?" : ""} ${opts.siteId ? "AND site_id=?" : ""} GROUP BY item_id, site_id`,
    ...[cid, opts.itemId, opts.siteId].filter((x) => x !== undefined));
  for (const b of balRows) bal.set(`${b.item_id}:${b.site_id}`, Math.max(0, Number(b.q)));
  const out: Batch[] = [];
  for (const r of rows) {
    const k = `${r.item_id}:${r.site_id}`;
    const left = bal.get(k) || 0;
    if (left <= 0) continue;
    // Received in bags, kept in tons since: the same amount in the unit of the stock.
    if (r.bought_in !== r.unit && r.bought_in === r.alt_unit && Number(r.alt_per) > 0) r.qty_received = Number(r.qty_received) / Number(r.alt_per);
    const take = Math.min(left, Number(r.qty_received));
    bal.set(k, left - take);
    out.push({ ...r, qty_left: take });
  }
  return out;
}

/** In-stock batches that expire within `days` (or have expired), soonest first. */
export async function expiringBatches(cid: number, days: number, opts: { itemId?: number; siteId?: number } = {}): Promise<(Batch & { expired: boolean })[]> {
  const limit = daysFromToday(days);
  const t = today();
  return (await batchesInStock(cid, opts))
    .filter((b) => b.expiry_date && b.expiry_date <= limit)
    .map((b) => ({ ...b, expired: b.expiry_date! < t }))
    .sort((a, b) => a.expiry_date!.localeCompare(b.expiry_date!));
}

/** For the issue form: the batches of one item in one store with an expiry date, the one to use first at the top. */
export async function issueOrder(cid: number, itemId: number, siteId: number): Promise<Batch[]> {
  return (await batchesInStock(cid, { itemId, siteId }))
    .filter((b) => b.expiry_date)
    .sort((a, b) => a.expiry_date!.localeCompare(b.expiry_date!));
}

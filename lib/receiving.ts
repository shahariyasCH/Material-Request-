import { all } from "./db";
import { ISSUABLE_LINE, keepsSite, readyQty, sites, type Who } from "./queries";
import { today } from "./time";

export const RECEIVABLE = ["approved", "sent", "confirmed", "partially_delivered"];
/** Reasons a store keeper picks from when rejecting goods at the gate (they can still type their own). */
export const REJECT_REASONS = ["Wet bags", "Torn bags", "Damaged", "Broken / cracked", "Expired or near expiry", "Wrong item", "Wrong size / grade", "Short delivery", "No batch / expiry date"];

/** Stores this person receives for: managers all, store keepers their own (or all). */
export async function receivingSites(cid: number, w: Who) {
  return (await sites(cid, false)).filter((s) => keepsSite(w, s.id));
}

/** POs whose goods are still to come at these stores, oldest expected delivery first. */
export async function waitingPos(cid: number, siteIds: number[]) {
  if (!siteIds.length) return [];
  const pos = await all<any>(
    `SELECT p.*, s.name site_name, s.store_name, sp.name supplier_name, sp.phone supplier_phone
     FROM mr_pos p JOIN mr_sites s ON s.id=p.site_id JOIN co_suppliers sp ON sp.id=p.supplier_id
     WHERE p.company_id=? AND p.status IN (${RECEIVABLE.map(() => "?").join(",")}) AND p.site_id IN (${siteIds.map(() => "?").join(",")})
     ORDER BY CASE WHEN p.delivery_date IS NULL OR p.delivery_date='' THEN 1 ELSE 0 END, p.delivery_date, p.id`,
    cid, ...RECEIVABLE, ...siteIds,
  );
  return await withBalance(pos);
}

/** Adds to each PO: its lines still to come (`open`), what already arrived (`got`), its deliveries so far, and overdue / due today.
 *  A delivery that was rejected completely is not counted: nothing of it arrived in the store. */
async function withBalance(pos: any[]) {
  const ids = pos.map((p) => p.id);
  const marks = ids.map(() => "?").join(",");
  const lines = ids.length ? await all<any>(`SELECT po_id, description, unit, qty, received_qty FROM mr_po_lines WHERE po_id IN (${marks}) ORDER BY id`, ...ids) : [];
  const grns = ids.length ? await all<any>(`SELECT g.po_id, COUNT(*) n, MAX(g.created_at) last FROM mr_grns g WHERE g.po_id IN (${marks})
     AND EXISTS (SELECT 1 FROM mr_grn_lines gl WHERE gl.grn_id=g.id AND gl.qty_received > 0) GROUP BY g.po_id`, ...ids) : [];
  const t = today();
  return pos.map((p) => {
    const mine = lines.filter((l) => l.po_id === p.id);
    const open = mine.filter((l) => Number(l.received_qty) < Number(l.qty) - 1e-9).map((l) => ({ ...l, rest: Number(l.qty) - Number(l.received_qty) }));
    const got = mine.filter((l) => Number(l.received_qty) > 0);
    const g = grns.find((x) => x.po_id === p.id);
    return {
      ...p, open, got, deliveries: Number(g?.n || 0), lastDelivery: (g?.last as string | undefined) || null,
      overdue: !!p.delivery_date && p.delivery_date < t, dueToday: p.delivery_date === t,
    };
  });
}

/** Letters and digits only, lower case: "LPO No. 021" → "lpono021". */
const squash = (x: unknown) => String(x ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Truck at the gate: the LPOs of these stores that match what is on the delivery note (LPO number or supplier name).
 *  `open` = goods still expected (receive them), `done` = already fully delivered or closed (the truck is not expected). */
export async function gateCheck(cid: number, siteIds: number[], text: string) {
  const key = squash(text);
  if (!siteIds.length || key.length < 2) return { open: [], done: [] };
  const digits = key.replace(/\D/g, "").replace(/^0+/, "");
  const hit = (p: any) => squash(p.number).includes(key) || squash(p.supplier_name).includes(key)
    || (digits.length > 0 && /^\D*\d+$/.test(key) && squash(p.number).replace(/\D/g, "").replace(/^0+/, "").endsWith(digits));
  const done = (await all<any>(
    `SELECT p.*, s.name site_name, s.store_name, sp.name supplier_name, sp.phone supplier_phone
     FROM mr_pos p JOIN mr_sites s ON s.id=p.site_id JOIN co_suppliers sp ON sp.id=p.supplier_id
     WHERE p.company_id=? AND p.status IN ('fully_delivered','closed') AND p.site_id IN (${siteIds.map(() => "?").join(",")})
     ORDER BY p.id DESC LIMIT 500`, cid, ...siteIds,
  )).filter(hit).slice(0, 5);
  return { open: (await waitingPos(cid, siteIds)).filter(hit), done: await withBalance(done) };
}

/** Goods-received log for these stores: one row per GRN line, newest first. Rejected/damaged quantities are flagged. */
export async function grnLog(cid: number, siteIds: number[], o: { days?: number; rejectedOnly?: boolean } = {}) {
  if (!siteIds.length) return [];
  const since = new Date(Date.now() - (o.days ?? 60) * 86400000).toISOString().slice(0, 10);
  return await all<any>(
    `SELECT g.id grn_id, g.number, g.created_at, g.location, g.photo, g.dn_ref, g.gps_check, g.gps_distance_m, g.gps_accuracy, g.gps_reason, g.gps_lat, g.gps_lng, g.gps_at, p.id po_id, p.number po_number, sp.name supplier_name,
       s.store_name, u.name received_by_name, pl.description, pl.unit, gl.qty_received, gl.qty_rejected, gl.reject_reason, gl.batch_date, gl.expiry_date,
       (SELECT COUNT(*) FROM mr_po_docs d WHERE d.grn_id=g.id AND d.kind='tax_invoice') tax_n, p.status po_status, (SELECT COALESCE(SUM(x.qty_received),0) FROM mr_grn_lines x WHERE x.grn_id=g.id) accepted
     FROM mr_grn_lines gl JOIN mr_grns g ON g.id=gl.grn_id JOIN mr_po_lines pl ON pl.id=gl.po_line_id JOIN mr_pos p ON p.id=g.po_id
     JOIN co_suppliers sp ON sp.id=p.supplier_id JOIN mr_sites s ON s.id=g.site_id JOIN users u ON u.id=g.received_by
     WHERE g.company_id=? AND g.site_id IN (${siteIds.map(() => "?").join(",")}) AND substr(g.created_at,1,10) >= ? ${o.rejectedOnly ? "AND gl.qty_rejected > 0" : ""}
     ORDER BY g.id DESC, gl.id LIMIT 300`, cid, ...siteIds, since,
  );
}

/** Request lines ready to go to site at these stores, by request (oldest first): In Stock straight from the stock check
 *  (no approval, nothing bought), Delivered on an LPO, or the part of an LPO that has arrived. `ready` = how much can go now.
 *  Closed, cancelled and draft requests are left out. */
export async function issueQueue(cid: number, siteIds: number[]) {
  if (!siteIds.length) return [];
  const rows = await all<any>(
    `SELECT l.id, l.line_no, l.description, l.unit, l.qty, l.status, l.stock_qty, l.received_qty, l.issued_qty, l.is_tool,
       r.id request_id, r.number, r.required_by, r.submitted_at, s.name site_name, s.store_name, u.name requester_name
     FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id JOIN mr_sites s ON s.id=r.site_id JOIN users u ON u.id=r.requested_by
     WHERE r.company_id=? AND r.is_draft=0 AND r.closed_at IS NULL AND r.cancelled_at IS NULL AND l.status IN (${ISSUABLE_LINE.map(() => "?").join(",")})
       AND r.site_id IN (${siteIds.map(() => "?").join(",")})
     ORDER BY r.id, l.line_no, l.id`, cid, ...ISSUABLE_LINE, ...siteIds,
  );
  const out = new Map<number, any>();
  for (const r of rows) {
    const ready = readyQty(r);
    if (!(ready > 0)) continue; // a part delivery that already went to the site: nothing to issue until the rest comes
    const g = out.get(r.request_id) ?? out.set(r.request_id, {
      id: r.request_id, number: r.number, required_by: r.required_by, submitted_at: r.submitted_at,
      site_name: r.site_name, store_name: r.store_name, requester_name: r.requester_name, lines: [] as any[],
    }).get(r.request_id);
    g.lines.push({ ...r, ready });
  }
  return [...out.values()];
}

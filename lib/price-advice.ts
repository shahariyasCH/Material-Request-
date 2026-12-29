/**
 * The LPO agent's supplier advice: for each item to buy, what each supplier charged last time (from earlier LPOs that
 * went ahead), and which supplier is cheapest. With no price for the item yet, the suppliers who sold that kind of item
 * (same category on the stock list) are named instead. Advice only: the buyer still picks the supplier.
 */
import { all, one } from "./db";
import type { Advice, Quote } from "./price-pick";
export { recommend, type Advice, type Pick, type Quote } from "./price-pick";
export type LineKey = { key: string; item_id?: number | null; description: string; unit: string };

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
/** LPOs that went ahead: not drafts, not rejected or cancelled. */
const LIVE = "p.status NOT IN ('draft','rejected','cancelled')";

/** Every past price in the company, newest first (one read for the whole form). */
async function priceRows(cid: number) {
  return await all<any>(
    `SELECT pl.item_id, pl.description, pl.unit, pl.unit_price, p.id po_id, p.number po_number, p.supplier_id, sp.name supplier_name,
       COALESCE(p.sent_at, p.decided_at, p.created_at) dt, it.unit item_unit
     FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id JOIN co_suppliers sp ON sp.id=p.supplier_id LEFT JOIN mr_items it ON it.id=pl.item_id
     WHERE p.company_id=? AND ${LIVE} AND pl.unit_price > 0
     ORDER BY dt DESC, pl.id DESC`, cid,
  );
}

/** For each line: the latest price of each supplier for this item (same stock item, or same name and unit), cheapest first. */
export async function adviceFor(cid: number, lines: LineKey[]): Promise<Record<string, Advice>> {
  const out: Record<string, Advice> = {};
  if (!lines.length) return out;
  const rows = await priceRows(cid);
  const items = new Map<number, any>();
  for (const l of lines) {
    const itemId = Number(l.item_id) || 0;
    const name = norm(l.description), unit = norm(l.unit);
    const seen = new Set<number>();
    const quotes: Quote[] = [];
    for (const r of rows) {
      const same = norm(r.unit) === unit && ((itemId && Number(r.item_id) === itemId) || norm(r.description) === name); // a price per wheelbarrow is not a price per m³
      if (!same || seen.has(r.supplier_id)) continue; // newest first: the first row of a supplier is its latest price
      seen.add(r.supplier_id);
      quotes.push({ supplier_id: r.supplier_id, supplier_name: r.supplier_name, unit_price: Number(r.unit_price), po_id: r.po_id, po_number: r.po_number, date: String(r.dt || "").slice(0, 10) });
    }
    quotes.sort((a, b) => a.unit_price - b.unit_price || b.date.localeCompare(a.date));
    const a: Advice = { quotes };
    if (!quotes.length && itemId) {
      const item = items.get(itemId) ?? (await one<any>("SELECT category FROM mr_items WHERE id=? AND company_id=?", itemId, cid)) ?? {};
      items.set(itemId, item);
      const cat = String(item.category || "").trim();
      if (cat) {
        a.category = cat;
        a.sameKind = (await all<any>(
          `SELECT p.supplier_id, sp.name supplier_name, COUNT(DISTINCT p.id) lpos FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id
           JOIN co_suppliers sp ON sp.id=p.supplier_id JOIN mr_items it ON it.id=pl.item_id
           WHERE p.company_id=? AND ${LIVE} AND LOWER(TRIM(it.category))=LOWER(?) GROUP BY p.supplier_id, sp.name ORDER BY lpos DESC, sp.name LIMIT 3`, cid, cat,
        )).map((r) => ({ ...r, lpos: Number(r.lpos) }));
      }
    }
    out[l.key] = a;
  }
  return out;
}

/** Plain lines for an email or the request history: "Cement OPC 50kg: Al Noor AED 14.50 (LPO-…, 2026-11-12)". */
export function adviceLines(lines: { key: string; description: string }[], advice: Record<string, Advice>, money: (n: number) => string): string[] {
  return lines.map((l) => {
    const a = advice[l.key];
    const q = a?.quotes[0];
    if (q) return `${l.description}: ${q.supplier_name} AED ${money(q.unit_price)} (${q.po_number}, ${q.date})${a.quotes.length > 1 ? `; next ${a.quotes[1].supplier_name} AED ${money(a.quotes[1].unit_price)}` : ""}`;
    if (a?.sameKind?.length) return `${l.description}: no price yet; ${a.category} came from ${a.sameKind.map((s) => s.supplier_name).join(", ")}`;
    return `${l.description}: no earlier price; ask for quotations`;
  });
}

/** Each stock item's latest price per supplier, cheapest first (for items bought directly on the LPO form). */
export async function itemQuotes(cid: number): Promise<Record<number, Quote[]>> {
  const out: Record<number, Quote[]> = {};
  const seen = new Set<string>();
  for (const r of await priceRows(cid)) {
    const id = Number(r.item_id);
    if (!id || norm(r.unit) !== norm(r.item_unit || r.unit) || seen.has(`${id}:${r.supplier_id}`)) continue;
    seen.add(`${id}:${r.supplier_id}`);
    (out[id] ||= []).push({ supplier_id: r.supplier_id, supplier_name: r.supplier_name, unit_price: Number(r.unit_price), po_id: r.po_id, po_number: r.po_number, date: String(r.dt || "").slice(0, 10) });
  }
  for (const q of Object.values(out)) q.sort((a, b) => a.unit_price - b.unit_price || b.date.localeCompare(a.date));
  return out;
}

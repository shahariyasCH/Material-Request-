/** Supplier advice types and the pick itself, with no database: used on the server and in the LPO form. */
export type Quote = { supplier_id: number; supplier_name: string; unit_price: number; po_id: number; po_number: string; date: string };
export type Advice = { quotes: Quote[]; category?: string; sameKind?: { supplier_id: number; supplier_name: string; lpos: number }[] };

export type Pick = { supplier_id: number; supplier_name: string; cheapest: number; priced: number; of: number; total: number };

/**
 * The supplier to recommend for a set of lines: cheapest on the most lines; then the one with a price for more of
 * them; then the lower total for those lines. Null when no line has a price yet.
 */
export function recommend(advice: Advice[], qty: number[] = []): Pick | null {
  const by = new Map<number, Pick>();
  advice.forEach((a, i) => {
    const best = a.quotes[0]?.unit_price;
    for (const q of a.quotes) {
      const p = by.get(q.supplier_id) ?? { supplier_id: q.supplier_id, supplier_name: q.supplier_name, cheapest: 0, priced: 0, of: advice.length, total: 0 };
      p.priced++;
      p.total += q.unit_price * (qty[i] || 1);
      if (q.unit_price <= best + 1e-9) p.cheapest++;
      by.set(q.supplier_id, p);
    }
  });
  return [...by.values()].sort((a, b) => b.cheapest - a.cheapest || b.priced - a.priced || a.total - b.total)[0] ?? null;
}

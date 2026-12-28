import { all, one } from "./db";

/** Supplier list with what the spec asks for: contact, categories, POs, spend, last quote date, last delivery date. */
export async function supplierList(cid: number) {
  return await all<any>(
    `SELECT s.*,
       (SELECT COUNT(*) FROM mr_pos p WHERE p.supplier_id=s.id AND p.status<>'cancelled') pos,
       (SELECT COALESCE(SUM(pl.qty*pl.unit_price*(1+p.vat_rate/100.0)),0) FROM mr_pos p JOIN mr_po_lines pl ON pl.po_id=p.id
         WHERE p.supplier_id=s.id AND p.status NOT IN ('cancelled','rejected','pending_approval','draft')) spend,
       (SELECT MAX(COALESCE(NULLIF(p.quotation_date,''), substr(p.created_at,1,10))) FROM mr_pos p WHERE p.supplier_id=s.id) last_quote,
       (SELECT MAX(g.created_at) FROM mr_grns g JOIN mr_pos p ON p.id=g.po_id WHERE p.supplier_id=s.id) last_delivery
     FROM co_suppliers s WHERE s.company_id=? ORDER BY s.active DESC, s.name`, cid,
  );
}

export async function supplierDetail(cid: number, id: number) {
  const sup = await one<any>("SELECT * FROM co_suppliers WHERE id=? AND company_id=?", id, cid);
  if (!sup) return null;
  const pos = await all<any>(
    `SELECT p.*, s.name site_name, (SELECT SUM(qty*unit_price) FROM mr_po_lines WHERE po_id=p.id) total
     FROM mr_pos p JOIN mr_sites s ON s.id=p.site_id WHERE p.supplier_id=? ORDER BY p.id DESC`, id,
  );
  // Price history: every item bought from this supplier, newest first
  const prices = await all<any>(
    `SELECT pl.description, pl.unit, pl.qty, pl.unit_price, pl.received_qty, p.id po_id, p.number, p.status, p.created_at,
       COALESCE(NULLIF(p.quotation_date,''), substr(p.created_at,1,10)) quote_date, p.quotation_ref
     FROM mr_po_lines pl JOIN mr_pos p ON p.id=pl.po_id WHERE p.supplier_id=? AND p.status<>'cancelled' ORDER BY p.created_at DESC, pl.id`, id,
  );
  const grns = await all<any>(
    `SELECT g.*, p.number po_number, u.name received_by_name FROM mr_grns g JOIN mr_pos p ON p.id=g.po_id JOIN users u ON u.id=g.received_by
     WHERE p.supplier_id=? ORDER BY g.id DESC`, id,
  );
  // Timeline: changes to the supplier itself, plus everything that happened on its POs
  const history = await all<any>(
    `SELECT h.*, COALESCE(u.name, h.agent) user_name FROM mr_history h LEFT JOIN users u ON u.id=h.user_id
     WHERE h.company_id=? AND ((h.entity='supplier' AND h.entity_id=?) OR (h.entity='po' AND h.entity_id IN (SELECT id FROM mr_pos WHERE supplier_id=?)))
     ORDER BY h.id DESC LIMIT 300`, cid, id, id,
  );
  const spend = pos.filter((p) => !["cancelled", "rejected", "pending_approval", "draft"].includes(p.status))
    .reduce((s, p) => s + (p.total || 0) * (1 + p.vat_rate / 100), 0);
  const lastQuote = prices.reduce((m: string, p: any) => (p.quote_date > m ? p.quote_date : m), "");
  const lastDelivery = grns[0]?.created_at || "";
  return { sup, pos, prices, grns, history, spend, lastQuote, lastDelivery };
}

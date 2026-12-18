import { all } from "./db";
import { supplierOptions } from "./mr";
import { getPoLines, setting, sites } from "./queries";

/** Everything the PO form needs: to-buy lines of the site (plus lines already on this PO), suppliers, defaults. */
export function poFormData(cid: number, siteId: number, poId?: number) {
  const onPo = poId ? getPoLines(poId) : [];
  const ids = onPo.map((l: any) => l.request_line_id).filter(Boolean);
  const candidates = all<any>(
    `SELECT l.id, l.line_no, l.description, l.unit, l.approved_qty, l.est_price, r.id req_id, r.number req_number
     FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id
     WHERE r.company_id=? AND r.site_id=? AND (l.status='to_buy' ${ids.length ? `OR l.id IN (${ids.map(() => "?").join(",")})` : ""})
     ORDER BY r.submitted_at, l.line_no`, cid, siteId, ...ids,
  );
  const selected = Object.fromEntries(onPo.filter((l: any) => l.request_line_id).map((l: any) => [l.request_line_id, { qty: l.qty, unit_price: l.unit_price }]));
  // lines bought directly, with no request
  const direct = onPo.filter((l: any) => !l.request_line_id).map((l: any) => ({ description: l.description, unit: l.unit, qty: l.qty, unit_price: l.unit_price, item_id: l.item_id || null, has_expiry: !!l.has_expiry }));
  const items = all<any>("SELECT id, name, unit FROM mr_items WHERE company_id=? AND hidden=0 ORDER BY name", cid);
  const store = sites(cid).find((s) => s.id === siteId)?.store_name || "the store";
  return {
    sites: sites(cid).map((s) => ({ id: s.id, name: s.name })),
    candidates, selected, direct, items, store, suppliers: supplierOptions(cid),
    vatDefault: Number(setting(cid, "vat_rate", "5")), defaultContact: setting(cid, "default_contact"),
  };
}

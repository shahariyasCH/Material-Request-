import { all } from "./db";
import { supplierOptions } from "./mr";
import { getPoLines, setting, sites } from "./queries";
import { adviceFor, itemQuotes } from "./price-advice";
import { aiReady } from "./ai";

/** Everything the PO form needs: to-buy lines of the site (plus lines already on this PO), suppliers, defaults. */
export async function poFormData(cid: number, siteId: number, poId?: number) {
  const onPo = poId ? await getPoLines(poId) : [];
  const ids = onPo.map((l: any) => l.request_line_id).filter(Boolean);
  const candidates = await all<any>(
    `SELECT l.id, l.line_no, l.description, l.unit, l.approved_qty, l.item_id, r.id req_id, r.number req_number
     FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id
     WHERE r.company_id=? AND r.site_id=? AND (l.status='to_buy' ${ids.length ? `OR l.id IN (${ids.map(() => "?").join(",")})` : ""})
     ORDER BY r.submitted_at, l.line_no`, cid, siteId, ...ids,
  );
  const selected = Object.fromEntries(onPo.filter((l: any) => l.request_line_id).map((l: any) => [l.request_line_id, { qty: l.qty, unit_price: l.unit_price }]));
  // lines bought directly, with no request
  const direct = onPo.filter((l: any) => !l.request_line_id).map((l: any) => ({ description: l.description, unit: l.unit, qty: l.qty, unit_price: l.unit_price, item_id: l.item_id || null, has_expiry: !!l.has_expiry }));
  const items = await all<any>("SELECT id, name, unit FROM mr_items WHERE company_id=? AND hidden=0 ORDER BY name", cid);
  const store = (await sites(cid)).find((s) => s.id === siteId)?.store_name || "the store";
  return {
    sites: (await sites(cid)).map((s) => ({ id: s.id, name: s.name })),
    candidates, selected, direct, items, store, suppliers: await supplierOptions(cid),
    // The LPO agent's advice: what each supplier charged before for these items.
    advice: await adviceFor(cid, candidates.map((c: any) => ({ key: String(c.id), item_id: c.item_id, description: c.description, unit: c.unit }))),
    itemQuotes: await itemQuotes(cid),
    web: aiReady(),
    vatDefault: Number(await setting(cid, "vat_rate", "5")), defaultContact: await setting(cid, "default_contact"),
  };
}

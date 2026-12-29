import { all } from "./db";
import { freeStock, sites } from "./queries";
import { floorsBySite } from "./floors";

/** Options for the MRF form: active sites, delivery zones per site, known stock item names. */
export async function requestFormData(cid: number) {
  const siteList = await sites(cid);
  const zones: Record<number, string[]> = {};
  for (const z of await all<any>("SELECT z.site_id, z.name FROM mr_zones z JOIN mr_sites s ON s.id=z.site_id WHERE s.company_id=? ORDER BY z.name", cid)) (zones[z.site_id] ||= []).push(z.name);
  for (const [site, floors] of Object.entries(await floorsBySite(cid))) { const list = (zones[Number(site)] ||= []); for (const f of floors) if (!list.some((z) => z.toLowerCase() === f.name.toLowerCase())) list.push(f.name); }
  // Name and kind, so the form offers materials on a material line and tools on a tool line; and the unit the store counts it in
  const items = (await all<any>("SELECT name, is_tool, GROUP_CONCAT(DISTINCT unit ORDER BY id SEPARATOR '|') units FROM mr_items WHERE company_id=? AND hidden=0 GROUP BY name, is_tool ORDER BY name", cid)).map((r) => ({ name: r.name as string, tool: !!r.is_tool, units: String(r.units).split("|") }));
  // Live stock check while typing: free stock (balance minus what other open lines are holding) per item per store
  const stock: { name: string; unit: string; free: Record<number, number> }[] = [];
  const held = await all<any>(
    `SELECT i.id, i.name, i.unit, l.site_id FROM mr_items i JOIN mr_stock_ledger l ON l.item_id=i.id
     WHERE i.company_id=? AND i.hidden=0 GROUP BY i.id, l.site_id HAVING SUM(l.qty) > 0`, cid,
  );
  for (const h of held) {
    let e = stock.find((x) => x.name === h.name && x.unit === h.unit);
    if (!e) stock.push((e = { name: h.name, unit: h.unit, free: {} }));
    const f = await freeStock(h.id, h.site_id);
    if (f > 0) e.free[h.site_id] = f;
  }
  return { sites: siteList.map((s) => ({ id: s.id, name: s.name, code: s.code, store: s.store_name })), zones, items, stock };
}

export async function zonesFor(siteId: number): Promise<string[]> {
  return (await all<any>("SELECT name FROM mr_zones WHERE site_id=? ORDER BY name", siteId)).map((z) => z.name);
}

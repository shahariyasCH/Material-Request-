// Stock → Floors: what each floor of a site used, and which tools are there now. The stock itself stays counted per store.
import { all } from "./db";
import type { FloorName } from "./floor-names";
import { toolsOut } from "./tools";
import { fromAlt, hasAlt } from "./units";

export type Floor = FloorName & { site_id: number; pos: number; active: number };
type Range = { from: string; to: string };

/** Lowest first. */
export async function floorsOf(siteId: number, every = false): Promise<Floor[]> {
  return await all<Floor>(`SELECT id, site_id, name, pos, active FROM mr_floors WHERE site_id=?${every ? "" : " AND active=1"} ORDER BY pos, id`, siteId);
}
/** The floors of a company's sites, by site. every: also the ones that are switched off (they keep their history). */
export async function floorsBySite(cid: number, every = false): Promise<Record<number, Floor[]>> {
  const out: Record<number, Floor[]> = {};
  for (const f of await all<Floor>(`SELECT f.id, f.site_id, f.name, f.pos, f.active FROM mr_floors f JOIN mr_sites s ON s.id=f.site_id WHERE s.company_id=?${every ? "" : " AND f.active=1"} ORDER BY f.pos, f.id`, cid)) (out[f.site_id] ||= []).push(f);
  return out;
}

export type FloorMove = {
  source: "issue" | "gin"; id: number; number: string; at: string; floor_id: number | null; location: string; to: string; by: string; purpose: string; request_id: number | null;
  item_id: number | null; item: string; unit: string; alt_unit: string | null; alt_per: number | null; qty: number; tool: boolean;
};

/** Everything given out to a site, with or without a request, newest first; one row per item. */
export async function floorMoves(cid: number, siteId: number, r: Range = { from: "", to: "" }): Promise<FloorMove[]> {
  const when = (col: string) => `${r.from ? ` AND ${col} >= ?` : ""}${r.to ? ` AND ${col} <= ?` : ""}`;
  const args = [cid, siteId, ...(r.from ? [r.from] : []), ...(r.to ? [`${r.to} 23:59:59`] : [])];
  const [direct, gins] = await Promise.all([
    all<any>(
      `SELECT i.id, i.number, i.issued_at at, i.floor_id, i.location, i.purpose, b.name person, u.name who, l.id line, l.item_id, l.qty, l.is_tool, it.name item, it.unit, IF(l.alt_per IS NULL, it.alt_unit, l.alt_unit) alt_unit, COALESCE(l.alt_per, it.alt_per) alt_per
       FROM mr_issue_lines l JOIN mr_issues i ON i.id=l.issue_id JOIN mr_items it ON it.id=l.item_id LEFT JOIN mr_borrowers b ON b.id=i.borrower_id LEFT JOIN users u ON u.id=i.issued_by
       WHERE i.company_id=? AND i.site_id=?${when("i.issued_at")}`, ...args),
    all<any>(
      `SELECT g.id, g.number, g.created_at at, g.floor_id, g.location, g.received_by_name person, g.request_id, u.name who, l.id line, l.item_id, l.qty_issued qty, l.description item, l.unit,
              rl.is_tool, rl.purpose, it.unit item_unit, IF(l.alt_per IS NULL, it.alt_unit, l.alt_unit) alt_unit, COALESCE(l.alt_per, it.alt_per) alt_per
       FROM mr_gin_lines l JOIN mr_gins g ON g.id=l.gin_id JOIN mr_request_lines rl ON rl.id=l.request_line_id LEFT JOIN mr_items it ON it.id=l.item_id LEFT JOIN users u ON u.id=g.issued_by
       WHERE g.company_id=? AND g.site_id=?${when("g.created_at")}`, ...args),
  ]);
  const row = (source: "issue" | "gin", x: any): FloorMove => {
    // Issued before the item was counted in m³: in today's unit, so one item stays one line.
    const old = source === "gin" && x.unit !== x.item_unit && x.unit === x.alt_unit && hasAlt(x);
    const own = source === "issue" || old || x.unit === x.item_unit;
    return {
      source, id: x.id, number: x.number, at: String(x.at), floor_id: x.floor_id ?? null, location: x.location || "", to: x.person || "", by: x.who || "", purpose: x.purpose || "", request_id: x.request_id ?? null,
      item_id: own ? x.item_id : null, item: x.item, unit: old ? x.item_unit : x.unit, alt_unit: own ? x.alt_unit ?? null : null, alt_per: own ? x.alt_per ?? null : null,
      qty: old ? fromAlt({ unit: x.item_unit, alt_unit: x.alt_unit, alt_per: x.alt_per }, Number(x.qty)) : Number(x.qty), tool: !!x.is_tool,
    };
  };
  return [...direct.map((x) => row("issue", x)), ...gins.map((x) => row("gin", x))].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.id - a.id));
}

export type Used = { key: string; item: string; unit: string; alt_unit: string | null; alt_per: number | null; qty: number; last: string };
/** Materials added up per item, most recent first. */
export function usedOf(moves: FloorMove[]): Used[] {
  const out = new Map<string, Used>();
  for (const m of moves) {
    if (m.tool) continue;
    const key = m.item_id ? `i${m.item_id}` : `${m.item.toLowerCase()}|${m.unit}`;
    const u = out.get(key);
    if (u) {
      // Given out under two rules (15, later 18 to the m³): the wheelbarrows are added up, not worked out from the total.
      if (u.alt_unit !== m.alt_unit) u.alt_unit = u.alt_per = null;
      else if (u.alt_per !== m.alt_per && u.qty + m.qty > 0) u.alt_per = (u.qty * Number(u.alt_per) + m.qty * Number(m.alt_per)) / (u.qty + m.qty);
      u.qty = Math.round((u.qty + m.qty) * 1e6) / 1e6;
      if (m.at > u.last) u.last = m.at;
    }
    else out.set(key, { key, item: m.item, unit: m.unit, alt_unit: m.alt_unit, alt_per: m.alt_per, qty: m.qty, last: m.at });
  }
  return [...out.values()].sort((a, b) => (a.last < b.last ? 1 : -1));
}

/** The building: every floor with how many materials it used, the tools there now and when something last went there. id 0: another place, or no floor written. */
export async function building(cid: number, siteId: number) {
  const [floors, moves, tools] = await Promise.all([floorsOf(siteId, true), floorMoves(cid, siteId), toolsOut(cid, [siteId])]);
  const known = new Set(floors.map((f) => f.id));
  const card = (id: number, name: string, active: boolean) => {
    const mine = moves.filter((m) => (id ? m.floor_id === id : !m.floor_id || !known.has(m.floor_id)));
    const here = tools.filter((t) => (id ? t.floor_id === id : !t.floor_id || !known.has(t.floor_id)));
    return { id, name, active, materials: usedOf(mine).length, tools: here.length, late: here.filter((t) => t.late).length, last: mine[0]?.at || "" };
  };
  const list = floors.map((f) => card(f.id, f.name, !!f.active)).filter((c) => c.active || c.last || c.tools);
  const none = card(0, "Other place or no floor", true);
  return { floors: list.reverse(), none: none.last || none.tools ? none : null };
}

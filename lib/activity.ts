// The "Latest activity" list (History & Reports) and "Latest movements" list (Stock): today, this week (from Monday), this month, all, or chosen dates.
import { all, val } from "./db";
import { today } from "./time";

export const ACTIVITY_PERIODS = [
  { key: "today", label: "Today" }, { key: "week", label: "This week" }, { key: "month", label: "This month" }, { key: "all", label: "All" },
] as const;
export const ACTIVITY_PAGE = 50;

export type ActivityRange = { period: "today" | "week" | "month" | "all" | "dates"; from: string; to: string };

/** Works out the dates (inclusive, Dubai) from the page's address. Blank from/to = no limit on that side. */
export function activityRange(sp: Record<string, string | undefined>, t = today()): ActivityRange {
  const date = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : "");
  if (sp.act === "dates") {
    let from = date(sp.afrom), to = date(sp.ato);
    if (from && to && from > to) [from, to] = [to, from];
    return from || to ? { period: "dates", from, to } : { period: "all", from: "", to: "" };
  }
  if (sp.act === "today") return { period: "today", from: t, to: t };
  if (sp.act === "week") {
    const d = new Date(`${t}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // back to Monday
    return { period: "week", from: d.toISOString().slice(0, 10), to: t };
  }
  if (sp.act === "month") return { period: "month", from: `${t.slice(0, 8)}01`, to: t };
  return { period: "all", from: "", to: "" };
}

type Range = { from: string; to: string };

/** One page of `select … ${from}` (newest first), limited to the range. `t` is the alias of the dated table. */
async function pageOf(select: string, from: string, t: string, baseArgs: (string | number)[], r: Range, pageIn: number, size = ACTIVITY_PAGE) {
  let w = from; const args = [...baseArgs];
  if (r.from) { w += ` AND ${t}.created_at >= ?`; args.push(r.from); }
  if (r.to) { w += ` AND ${t}.created_at <= ?`; args.push(`${r.to} 23:59:59`); }
  const total = Number(await val(`SELECT COUNT(*) ${w}`, ...args));
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(pages, Math.max(1, Math.floor(pageIn) || 1));
  const rows = await all<any>(`SELECT ${select} ${w} ORDER BY ${t}.id DESC LIMIT ? OFFSET ?`, ...args, size, (page - 1) * size);
  return { rows, total, page, pages };
}

export async function activity(cid: number, r: Range, page = 1, size = ACTIVITY_PAGE) {
  return await pageOf("h.*, COALESCE(u.name, h.agent) user_name", "FROM mr_history h LEFT JOIN users u ON u.id=h.user_id WHERE h.company_id=?", "h", [cid], r, page, size);
}

/** Stock ledger movements of materials, or of tools & equipment. */
/** siteIds: only these stores (a store keeper tied to stores); leave out for every store. */
export async function movements(cid: number, tools: boolean, r: Range, page = 1, size = ACTIVITY_PAGE, siteIds?: number[]) {
  const only = siteIds ? ` AND l.site_id IN (${siteIds.map(() => "?").join(",") || "0"})` : "";
  return await pageOf("l.*, i.name item_name, i.unit, s.store_name, u.name user_name",
    `FROM mr_stock_ledger l JOIN mr_items i ON i.id=l.item_id JOIN mr_sites s ON s.id=l.site_id LEFT JOIN users u ON u.id=l.user_id
     WHERE l.company_id=? AND i.is_tool=? AND (l.ref_type IS NULL OR l.ref_type<>'start')${only}`, "l", [cid, tools ? 1 : 0, ...(siteIds ?? [])], r, page, size);
}

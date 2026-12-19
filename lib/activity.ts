// The "Latest activity" list on History & Reports: today, this week (from Monday), this month, all, or chosen dates.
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

export function activity(cid: number, r: { from: string; to: string }, pageIn = 1) {
  const where = ["h.company_id=?"]; const args: (string | number)[] = [cid];
  if (r.from) { where.push("h.created_at >= ?"); args.push(r.from); }
  if (r.to) { where.push("h.created_at <= ?"); args.push(`${r.to} 23:59:59`); }
  const w = where.join(" AND ");
  const total = Number(val(`SELECT COUNT(*) FROM mr_history h WHERE ${w}`, ...args));
  const pages = Math.max(1, Math.ceil(total / ACTIVITY_PAGE));
  const page = Math.min(pages, Math.max(1, Math.floor(pageIn) || 1));
  const rows = all<any>(`SELECT h.*, u.name user_name FROM mr_history h LEFT JOIN users u ON u.id=h.user_id WHERE ${w} ORDER BY h.id DESC LIMIT ? OFFSET ?`,
    ...args, ACTIVITY_PAGE, (page - 1) * ACTIVITY_PAGE);
  return { rows, total, page, pages };
}

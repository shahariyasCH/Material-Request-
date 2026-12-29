/** Tools: what is out (given out directly, or issued on a request), and the complaints. The steps are in lib/mr.ts. */
import { all, one } from "./db";
import { today } from "./time";

const marks = (a: unknown[]) => a.map(() => "?").join(",") || "0";

export type ToolOut = {
  /** "d5" (line of a direct issue) or "r5" (request line) */
  key: string; source: "issue" | "request";
  /** The issue's or the request's own page. */
  href: string;
  /** The page where the return is logged. */
  back: string;
  item_id: number | null; description: string; unit: string;
  /** Still out. */
  qty: number;
  number: string;
  /** Who has it; for a tool given to a site area (atSite), the area. */
  holder: string; atSite: boolean; place: string; emp_no: string; company_name: string; site_id: number; store_name: string; issued_at: string; expected_return: string | null; late: boolean;
  /** The floor it went to (Stock → Floors). */
  floor_id: number | null;
};

/** Every tool still out, the one due first on top. siteIds: only these stores (leave out for the whole company). */
export async function toolsOut(cid: number, siteIds?: number[]): Promise<ToolOut[]> {
  if (siteIds && !siteIds.length) return [];
  const only = (col: string) => (siteIds ? ` AND ${col} IN (${marks(siteIds)})` : "");
  const args = siteIds ?? [];
  const [direct, lines] = await Promise.all([
    all<any>(
      `SELECT l.id, l.item_id, it.name description, it.unit, (l.qty - l.returned_qty - l.lost_qty) qty, i.id ref_id, i.number, b.name person, b.emp_no, b.company_name, i.location, i.site_id, i.floor_id,
              s.store_name, i.issued_at, i.expected_return
       FROM mr_issue_lines l JOIN mr_issues i ON i.id=l.issue_id JOIN mr_items it ON it.id=l.item_id JOIN mr_sites s ON s.id=i.site_id LEFT JOIN mr_borrowers b ON b.id=i.borrower_id
       WHERE i.company_id=? AND l.is_tool=1 AND l.qty - l.returned_qty - l.lost_qty > 1e-9${only("i.site_id")}`, cid, ...args),
    all<any>(
      `SELECT l.id, l.item_id, l.description, l.unit, (l.issued_qty - l.back_qty) qty, r.id ref_id, r.number, u.name person, l.issue_location location, r.site_id,
              (SELECT g.floor_id FROM mr_gin_lines gl JOIN mr_gins g ON g.id=gl.gin_id WHERE gl.request_line_id=l.id ORDER BY g.id DESC LIMIT 1) floor_id,
              s.store_name, l.issued_at, l.expected_return
       FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id JOIN mr_sites s ON s.id=r.site_id LEFT JOIN users u ON u.id=r.requested_by
       WHERE r.company_id=? AND l.status='tools_out'${only("r.site_id")}`, cid, ...args),
  ]);
  const t = today();
  const row = (source: ToolOut["source"]) => (x: any): ToolOut => ({
    key: `${source === "issue" ? "d" : "r"}${x.id}`, source, href: source === "issue" ? `/tools/${x.ref_id}` : `/requests/${x.ref_id}`,
    back: source === "issue" ? `/tools/${x.ref_id}` : `/tools/r${x.id}`,
    item_id: x.item_id, description: x.description, unit: x.unit, qty: Number(x.qty), number: x.number, holder: x.person || x.location || "", atSite: !x.person, place: x.person ? x.location || "" : "",
    emp_no: x.emp_no || "", company_name: x.company_name || "", site_id: x.site_id, store_name: x.store_name, issued_at: x.issued_at, expected_return: x.expected_return || null, late: !!x.expected_return && x.expected_return < t, floor_id: x.floor_id ?? null,
  });
  return [...direct.map(row("issue")), ...lines.map(row("request"))]
    .sort((a, b) => (a.expected_return || "9999").localeCompare(b.expected_return || "9999") || String(a.issued_at).localeCompare(String(b.issued_at)));
}

/** For the menu and the tabs: tools out, how many of them are late, and open complaints, at these stores. */
export async function toolCounts(cid: number, siteIds: number[]): Promise<{ out: number; late: number; complaints: number }> {
  if (!siteIds.length) return { out: 0, late: 0, complaints: 0 };
  const m = marks(siteIds), t = today();
  const r = (await one<any>(
    `SELECT (SELECT COUNT(*) FROM mr_tool_complaints WHERE company_id=? AND status<>'closed' AND site_id IN (${m})) c,
       SUM(x.n) n, SUM(x.late) late FROM (
         SELECT COUNT(*) n, COALESCE(SUM(i.expected_return < ?),0) late FROM mr_issue_lines l JOIN mr_issues i ON i.id=l.issue_id
           WHERE i.company_id=? AND l.is_tool=1 AND l.qty - l.returned_qty - l.lost_qty > 1e-9 AND i.site_id IN (${m})
         UNION ALL
         SELECT COUNT(*) n, COALESCE(SUM(l.expected_return < ?),0) late FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id
           WHERE r.company_id=? AND l.status='tools_out' AND r.site_id IN (${m})
       ) x`, cid, ...siteIds, t, cid, ...siteIds, t, cid, ...siteIds))!;
  return { out: Number(r.n || 0), late: Number(r.late || 0), complaints: Number(r.c || 0) };
}

/** One tool line of a request that was issued (out, or back), with its returns. */
export async function getRequestTool(lineId: number, cid: number) {
  const l = await one<any>(
    `SELECT l.id, l.request_id, l.description, l.unit, l.issued_qty, l.back_qty, l.status, l.issue_location, l.issued_at, l.expected_return, l.return_condition,
            r.number, r.site_id, r.requested_by, s.store_name, u.name requester, iu.name issued_by_name
     FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id JOIN mr_sites s ON s.id=r.site_id LEFT JOIN users u ON u.id=r.requested_by LEFT JOIN users iu ON iu.id=l.issued_by
     WHERE l.id=? AND r.company_id=? AND l.status IN ('tools_out','returned')`, lineId, cid);
  if (!l) return null;
  const returns = await all<any>("SELECT r.*, u.name by_name FROM mr_line_returns r JOIN users u ON u.id=r.returned_by WHERE r.line_id=? ORDER BY r.id", lineId);
  return { ...l, out_qty: l.status === "tools_out" ? Number(l.issued_qty) - Number(l.back_qty) : 0, returns };
}

export const COMPLAINT_STATUS: Record<string, string> = { reported: "Reported", repair: "In repair", closed: "Finished" };

/** Complaints of these stores: the open ones oldest first, or the finished ones newest first. */
export async function complaints(cid: number, siteIds: number[], view: "open" | "closed", limit = 100) {
  if (!siteIds.length) return [];
  return (await all<any>(
    `SELECT c.*, i.name item_name, i.unit, s.store_name, u.name reported_by_name, cu.name closed_by_name
     FROM mr_tool_complaints c JOIN mr_items i ON i.id=c.item_id JOIN mr_sites s ON s.id=c.site_id JOIN users u ON u.id=c.reported_by LEFT JOIN users cu ON cu.id=c.closed_by
     WHERE c.company_id=? AND c.site_id IN (${marks(siteIds)}) AND c.status${view === "open" ? "<>" : "="}'closed'
     ORDER BY ${view === "open" ? "c.id" : "c.closed_at DESC, c.id DESC"} LIMIT ${Number(limit) || 100}`, cid, ...siteIds,
  )).map((c) => ({ ...c, qty: Number(c.qty), fixed_qty: Number(c.fixed_qty), scrap_qty: Number(c.scrap_qty), left: Number(c.qty) - Number(c.fixed_qty) - Number(c.scrap_qty) }));
}

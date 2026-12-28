/** Direct issue (Issue to Site, no request): the lists and one issue. The steps are in lib/mr.ts (directIssue, returnDirect). */
import { all, one } from "./db";

const OUT = "l.qty - l.returned_qty - l.lost_qty";

/** Direct issues from these stores, newest first. view: all, or only those with tools still out. */
export async function directIssues(cid: number, siteIds: number[], view: "all" | "out" = "all", limit = 200) {
  if (!siteIds.length) return [];
  const rows = await all<any>(
    `SELECT i.*, s.store_name, s.name site_name, b.name person, b.kind person_kind, b.emp_no, b.company_name, u.name issued_by_name
     FROM mr_issues i JOIN mr_sites s ON s.id=i.site_id LEFT JOIN mr_borrowers b ON b.id=i.borrower_id JOIN users u ON u.id=i.issued_by
     WHERE i.company_id=? AND i.site_id IN (${siteIds.map(() => "?").join(",")}) ${view === "out" ? "AND i.closed_at IS NULL" : ""}
     ORDER BY ${view === "out" ? "CASE WHEN i.expected_return IS NULL OR i.expected_return='' THEN 1 ELSE 0 END, i.expected_return," : ""} i.id DESC LIMIT ${Number(limit) || 200}`,
    cid, ...siteIds,
  );
  if (!rows.length) return [];
  const lines = await all<any>(
    `SELECT l.*, (${OUT}) out_qty, it.name item_name, it.unit FROM mr_issue_lines l JOIN mr_items it ON it.id=l.item_id
     WHERE l.issue_id IN (${rows.map(() => "?").join(",")}) ORDER BY l.id`, ...rows.map((r) => r.id),
  );
  return rows.map((r) => ({ ...r, lines: lines.filter((l) => l.issue_id === r.id).map((l) => ({ ...l, out_qty: Number(l.out_qty) })) }));
}

/** Count of direct issues with tools still out at these stores (for the tab). */
export async function toolsOutCount(cid: number, siteIds: number[]): Promise<number> {
  if (!siteIds.length) return 0;
  const r = await one<any>(`SELECT COUNT(*) c FROM mr_issues WHERE company_id=? AND closed_at IS NULL AND site_id IN (${siteIds.map(() => "?").join(",")})`, cid, ...siteIds);
  return Number(r?.c || 0);
}

export async function getDirectIssue(id: number, cid: number) {
  const i = await one<any>(
    `SELECT i.*, s.store_name, s.name site_name, s.code site_code, b.name person, b.kind person_kind, b.emp_no, b.eid_no, b.eid_file, b.phone, b.company_name,
       u.name issued_by_name
     FROM mr_issues i JOIN mr_sites s ON s.id=i.site_id LEFT JOIN mr_borrowers b ON b.id=i.borrower_id JOIN users u ON u.id=i.issued_by
     WHERE i.id=? AND i.company_id=?`, id, cid,
  );
  if (!i) return null;
  const lines = (await all<any>(
    `SELECT l.*, (${OUT}) out_qty, it.name item_name, it.unit FROM mr_issue_lines l JOIN mr_items it ON it.id=l.item_id WHERE l.issue_id=? ORDER BY l.id`, id,
  )).map((l) => ({ ...l, out_qty: Number(l.out_qty) }));
  const returns = await all<any>(
    `SELECT r.*, it.name item_name, it.unit, u.name by_name FROM mr_issue_returns r JOIN mr_issue_lines l ON l.id=r.line_id
     JOIN mr_items it ON it.id=l.item_id JOIN users u ON u.id=r.returned_by WHERE l.issue_id=? ORDER BY r.id`, id,
  );
  return { ...i, lines, returns };
}

/** People who took things before, to pick from (newest first). */
export async function borrowers(cid: number) {
  return await all<any>(
    "SELECT id, kind, name, emp_no, eid_no, phone, company_name, (eid_file IS NOT NULL) has_eid FROM mr_borrowers WHERE company_id=? ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 500", cid,
  );
}

/** What each of these stores holds now (items with stock), for the issue form. */
export async function storeStock(cid: number, siteIds: number[]) {
  if (!siteIds.length) return [];
  return (await all<any>(
    `SELECT it.id item_id, it.name, it.unit, it.is_tool, l.site_id, SUM(l.qty) qty FROM mr_stock_ledger l JOIN mr_items it ON it.id=l.item_id
     WHERE l.company_id=? AND it.hidden=0 AND it.is_tool=1 AND l.site_id IN (${siteIds.map(() => "?").join(",")})
     GROUP BY it.id, it.name, it.unit, it.is_tool, l.site_id HAVING SUM(l.qty) > 1e-9 ORDER BY it.name`, cid, ...siteIds,
  )).map((r) => ({ ...r, qty: Number(r.qty), is_tool: !!r.is_tool }));
}

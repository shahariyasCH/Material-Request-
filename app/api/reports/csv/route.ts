import { currentCtx } from "@/lib/auth";
import { canReports } from "@/lib/queries";
import { defaultFilter, filteredRequests } from "@/lib/report";
import { REQUEST_STATUS } from "@/lib/shared";

const cell = (v: unknown) => {
  const s = String(v ?? "");
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // stop spreadsheet formula injection
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** CSV export of the filtered requests. */
export async function GET(req: Request) {
  const ctx = await currentCtx();
  if (!ctx) return new Response("Sign in first.", { status: 401 });
  if (!canReports(ctx.who)) return new Response("Forbidden", { status: 403 });
  const u = new URL(req.url).searchParams;
  const d = defaultFilter();
  const rows = await filteredRequests(ctx.cid, { from: u.get("from") || d.from, to: u.get("to") || d.to, site: Number(u.get("site")) || undefined, status: u.get("status") || undefined });
  const head = ["MRF", "Project", "Type", "Raised by", "Submitted", "Required by", "Lines", "Estimated AED", "Status"];
  const body = rows.map((r) => [r.number, r.site_name, r.type, r.requester_name, r.submitted_at, r.required_by, r.lines, r.value.toFixed(2), REQUEST_STATUS[r.status] || r.status].map(cell).join(","));
  return new Response("\uFEFF" + [head.join(","), ...body].join("\r\n"), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="material-requests-${ctx.company.name.replace(/\W+/g, "-")}.csv"` },
  });
}

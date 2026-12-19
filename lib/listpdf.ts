// PDFs of the History & Reports sections and the Stock lists: the same rows as on screen, with the same filters.
import { activity, activityRange, movements } from "./activity";
import { autoSetting } from "./automation";
import { all, one } from "./db";
import { expiringBatches } from "./expiry";
import { esc } from "./mail";
import { sites } from "./queries";
import { countBy, defaultFilter, filteredRequests, spend, supplierHistory, tiles } from "./report";
import { PO_STATUS, REQUEST_STATUS, money, qtyFmt } from "./shared";
import { fmtDate, fmtDateTime, now, today } from "./time";

type Col = string | { h: string; right: true };
type Cell = string | number | null | undefined;
type Params = Record<string, string | undefined>;
type Part = { title: string; html: string; note?: string };
export type ListPdf = { name: string; html: string; footer: string };

/** A right-aligned (number) column. */
const R = (h: string): Col => ({ h, right: true });
/** Long lists stop here, and the PDF says so. */
export const PDF_ROWS = 1000;

function grid(cols: Col[], rows: Cell[][], total?: Cell[]) {
  if (!rows.length) return `<p style="font-size:12px;color:#555;margin:4px 0 0">Nothing to show.</p>`;
  const align = (i: number) => (typeof cols[i] === "string" ? "left" : "right");
  const tr = (r: Cell[], css = "") => `<tr style="break-inside:avoid">${r.map((c, i) =>
    `<td style="padding:5px 7px;border:1px solid #dbe1ea;text-align:${align(i)};vertical-align:top;${css}">${esc(String(c ?? ""))}</td>`).join("")}</tr>`;
  const head = cols.map((c, i) => `<th style="padding:6px 7px;border:1px solid #1f3864;background:#1f3864;color:#fff;text-align:${align(i)}">${esc(typeof c === "string" ? c : c.h)}</th>`).join("");
  return `<table style="border-collapse:collapse;width:100%;font-size:11.5px"><thead><tr>${head}</tr></thead>
    <tbody>${rows.map((r) => tr(r)).join("")}${total ? tr(total, "font-weight:bold;background:#eef3fa") : ""}</tbody></table>`;
}

function doc(cid: number, title: string, about: string, parts: Part[]): ListPdf {
  const company = one<any>("SELECT name FROM companies WHERE id=?", cid)?.name || "";
  const section = (p: Part) => `<section style="margin-top:16px">
    ${parts.length > 1 ? `<h2 style="font-size:14px;margin:0 0 6px;break-after:avoid">${esc(p.title)}</h2>` : ""}${p.html}
    ${p.note ? `<p style="font-size:11px;color:#555;margin:5px 0 0">${esc(p.note)}</p>` : ""}</section>`;
  return {
    name: `${title} ${today()}`,
    footer: `${company} · ${title}`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;color:#111">
      <div style="border-bottom:3px solid #1f3864;padding-bottom:8px">
        <div style="font-size:12px;color:#555">${esc(company)}</div>
        <div style="font-size:20px;font-weight:bold">${esc(title)}</div>
        <div style="font-size:11.5px;color:#555;margin-top:3px">${esc(about)} · Made ${esc(fmtDateTime(now()))}</div>
      </div>${parts.map(section).join("")}</div>`,
  };
}

const period = (from: string, to: string) =>
  !from && !to ? "All dates" : from === to ? fmtDate(from) : `${from ? fmtDate(from) : "Start"} – ${to ? fmtDate(to) : "now"}`;
const capped = (n: number) => (n > PDF_ROWS ? `The newest ${PDF_ROWS} of ${n} are shown. Choose shorter dates to see the others.` : undefined);
const sum = (rows: any[], k: string) => rows.reduce((s, r) => s + Number(r[k]), 0);

/** One section of History & Reports, or "all" for every section except the activity list. Null when there is no such section. */
export function reportPdf(cid: number, section: string, sp: Params): ListPdf | null {
  if (section === "activity") {
    const r = activityRange(sp);
    const a = activity(cid, r, 1, PDF_ROWS);
    const what = (h: any) => `${h.action}${h.field ? ` (${h.field}: ${h.old_value ?? "—"} → ${h.new_value ?? "—"})` : ""}`;
    return doc(cid, "Latest activity", period(r.from, r.to), [{
      title: "Latest activity", note: capped(a.total),
      html: grid(["When", "Who", "Record", "What", "Note"], a.rows.map((h) => [fmtDateTime(h.created_at), h.user_name || "System", h.ref, what(h), h.note])),
    }]);
  }
  const d = defaultFilter();
  const f = { from: sp.from || d.from, to: sp.to || d.to, site: Number(sp.site) || undefined, status: sp.status || undefined };
  const site = f.site ? one<any>("SELECT name FROM mr_sites WHERE id=? AND company_id=?", f.site, cid)?.name || "" : "All projects";
  const dated = `${period(f.from, f.to)} · ${site}`;
  const filtered = `${dated}${f.status ? ` · ${REQUEST_STATUS[f.status] ?? f.status}` : ""}`;
  const asOf = "As of today";
  const reqs = () => filteredRequests(cid, f);
  const spendPart = (title: string, what: string, rows: any[]): Part => ({
    title, note: "Counts POs from purchase approval onwards (not waiting, rejected or cancelled), including VAT.",
    html: grid([what, R("POs"), R("AED incl. VAT")], rows.map((r) => [r.k, r.pos, money(r.amount)]), ["Total", "", money(sum(rows, "amount"))]),
  });
  const sections: Record<string, [about: string, make: () => Part]> = {
    status: [filtered, () => {
      const rows = countBy(reqs(), (x) => x.status);
      return { title: "Requests by status", html: grid(["Status", R("Requests")], rows.map(([k, v]) => [REQUEST_STATUS[k] || k, v]), ["Total", rows.reduce((s, x) => s + x[1], 0)]) };
    }],
    project: [filtered, () => {
      const list = reqs();
      const names = new Map(list.map((x) => [String(x.site_id), x.site_name]));
      return { title: "Requests by project", html: grid(["Project", R("Requests")], countBy(list, (x) => String(x.site_id)).map(([k, v]) => [names.get(k), v]), ["Total", list.length]) };
    }],
    requests: [filtered, () => {
      const list = reqs();
      return { title: "Requests", html: grid(["MRF", "Project", "Raised by", "Submitted", "Required by", "Status", R("Est. AED")],
        list.map((x) => [x.number, x.site_name, x.requester_name, fmtDateTime(x.submitted_at), fmtDateTime(x.required_by), REQUEST_STATUS[x.status], money(x.value)]),
        ["Total", "", "", "", "", "", money(sum(list, "value"))]) };
    }],
    stale: [asOf, () => {
      const t = tiles(cid);
      return { title: `Requests open more than ${t.stale} days`, html: grid(["Request", "Project", "Status", "Submitted"],
        t.staleList.map((r) => [r.number, r.site_name, REQUEST_STATUS[r.status], fmtDateTime(r.submitted_at)])) };
    }],
    tools: [asOf, () => ({ title: "Overdue tools", html: grid(["Tool", "Request", "Who has it", "Where", "Due"],
      tiles(cid).overdue.map((l) => [l.description, l.req_number, l.requester_name, l.issue_location, fmtDate(l.expected_return)])) })],
    suppliers: [dated, () => spendPart("Spend by supplier", "Supplier", spend(cid, f).bySupplier)],
    projects: [dated, () => spendPart("Spend by project", "Project", spend(cid, f).byProject)],
    months: [dated, () => spendPart("Spend by month", "Month", spend(cid, f).byMonth)],
    history: [dated, () => ({ title: "Supplier history", html: grid(["Supplier", "LPO", "Date", "Project", "Status", R("AED incl. VAT")],
      supplierHistory(cid, f).map((p) => [p.supplier, p.number, fmtDate(p.created_at), p.site, PO_STATUS[p.status], money(p.amount)])) })],
    low: [asOf, () => ({ title: "Stock running low", html: grid(["Item", R("Balance"), R("Reorder level")],
      tiles(cid).low.map((i) => [i.name, `${qtyFmt(i.balance)} ${i.unit}`, qtyFmt(i.reorder_level)])) })],
  };
  if (section === "all") return doc(cid, "Material Requests report", filtered, Object.values(sections).map(([, make]) => make()));
  if (!Object.hasOwn(sections, section)) return null;
  const [about, make] = sections[section];
  const part = make();
  return doc(cid, part.title, about, [part]);
}

/** Stock page lists: balances, movements (of the open tab), tools-out, expiring. */
export function stockPdf(cid: number, section: string, sp: Params): ListPdf | null {
  const tools = sp.tab === "tools";
  const single = (title: string, about: string, html: string, note?: string) => doc(cid, title, about, [{ title, html, note }]);
  if (section === "balances") {
    const stores = sites(cid);
    const bal = new Map<string, number>();
    const total = new Map<number, number>();
    for (const b of all<any>("SELECT item_id, site_id, SUM(qty) q FROM mr_stock_ledger WHERE company_id=? GROUP BY item_id, site_id", cid)) {
      bal.set(`${b.item_id}:${b.site_id}`, Number(b.q));
      total.set(b.item_id, (total.get(b.item_id) || 0) + Number(b.q));
    }
    const items = all<any>("SELECT * FROM mr_items WHERE company_id=? AND hidden=0 AND is_tool=? ORDER BY name", cid, tools ? 1 : 0);
    return single(tools ? "Stock - Tools and equipment" : "Stock - Materials", "As of now",
      grid(["Item", "Category", "Unit", ...stores.map((s) => R(s.store_name)), R("Total"), R("Reorder level"), "Note"], items.map((i) => {
        const t = total.get(i.id) || 0;
        return [i.name, i.category, i.unit, ...stores.map((s) => qtyFmt(bal.get(`${i.id}:${s.id}`) || 0)), qtyFmt(t), qtyFmt(i.reorder_level), i.reorder_level > 0 && t <= i.reorder_level ? "Low" : ""];
      })));
  }
  if (section === "movements") {
    const r = activityRange(sp);
    const m = movements(cid, tools, r, 1, PDF_ROWS);
    return single(`${tools ? "Tool" : "Material"} movements`, period(r.from, r.to),
      grid(["When", "Store", "Item", "Movement", R("Qty"), "Reason", "By"],
        m.rows.map((x) => [fmtDateTime(x.created_at), x.store_name, x.item_name, x.movement, `${x.qty > 0 ? "+" : ""}${qtyFmt(x.qty)} ${x.unit}`, x.reason, x.user_name])), capped(m.total));
  }
  if (section === "tools-out") {
    const out = all<any>(
      `SELECT l.description, l.unit, l.issued_qty, l.issue_location, l.issued_at, l.expected_return, r.number, s.store_name, u.name requester
       FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id JOIN mr_sites s ON s.id=r.site_id LEFT JOIN users u ON u.id=r.requested_by
       WHERE r.company_id=? AND l.status='tools_out' ORDER BY l.expected_return, l.id`, cid);
    const due = (o: any) => `${fmtDate(o.expected_return)}${o.expected_return && o.expected_return < today() ? " (overdue)" : ""}`;
    return single("Tools out now", "As of now", grid(["Tool", R("Qty"), "Request", "Requester", "Store", "Issued to", "Issued", "Due back"],
      out.map((o) => [o.description, `${qtyFmt(o.issued_qty)} ${o.unit}`, o.number, o.requester, o.store_name, o.issue_location, fmtDate(o.issued_at), due(o)])));
  }
  if (section === "expiring") {
    const days = autoSetting(cid, "auto_expiry_days") || 30;
    return single(`Stock expiring within ${days} days`, "As of now", grid(["Item", "Store", R("Left (est.)"), "Expires", "Batch date", "GRN / PO"],
      expiringBatches(cid, days).filter((x) => !x.is_tool).map((x) => [x.item_name, x.store_name, `${qtyFmt(x.qty_left)} ${x.unit}`,
        `${fmtDate(x.expiry_date)}${x.expired ? " (expired)" : ""}`, fmtDate(x.batch_date), `${x.grn_number} / ${x.po_number}`])));
  }
  return null;
}

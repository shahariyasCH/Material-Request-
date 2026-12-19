// The Goods Issue Note (GIN) in the company's form layout: header, items issued, issue status, sign-off, notes.
// One HTML source for the print page and the PDF.
import { all, one } from "./db";
import { gpsText, mapLink } from "./geo";
import { esc } from "./mail";
import { requestRef } from "./queries";
import { qtyFmt } from "./shared";

const NAVY = "#1f3864";
const BLUE = "#4472c4";
const ZEBRA = "#eef3fa";
const RULE = "#b4c6e7";
const FONT = "Arial,Helvetica,sans-serif";

/** "19/12/2026" */
const ddmmyyyy = (s?: string | null) => (s ? s.slice(0, 10).split("-").reverse().join("/") : "");

export function getGin(id: number, cid: number) {
  return one<any>(
    `SELECT g.*, r.number req_number, r.submitted_at req_date, r.id req_id, r.type req_type, s.code site_code, s.name site_name, s.store_name,
            ss.store_name source_store, ss.code source_code, u.name requester_name, ib.name issued_by_name, vb.name verified_by_name, ab.name authorised_by_name
     FROM mr_gins g JOIN mr_requests r ON r.id=g.request_id JOIN mr_sites s ON s.id=g.site_id LEFT JOIN mr_sites ss ON ss.id=g.source_site_id
     JOIN users u ON u.id=r.requested_by JOIN users ib ON ib.id=g.issued_by LEFT JOIN users vb ON vb.id=g.verified_by LEFT JOIN users ab ON ab.id=g.authorised_by
     WHERE g.id=? AND g.company_id=?`, id, cid);
}
export const ginLines = (ginId: number) => all<any>("SELECT * FROM mr_gin_lines WHERE gin_id=? ORDER BY id", ginId);
export function ginsForRequest(requestId: number) {
  return all<any>(
    `SELECT g.*, ib.name issued_by_name, (SELECT COUNT(*) FROM mr_gin_lines WHERE gin_id=g.id) n_lines, ss.store_name source_store
     FROM mr_gins g JOIN users ib ON ib.id=g.issued_by LEFT JOIN mr_sites ss ON ss.id=g.source_site_id WHERE g.request_id=? ORDER BY g.id`, requestId);
}

const bar = (t: string) => `<div style="background:${NAVY};color:#fff;font:bold 13px ${FONT};padding:7px 8px;margin-top:16px">${t}</div>`;
const box = (on: boolean) => `<span style="display:inline-block;width:11px;height:11px;border:1px solid #333;margin-right:5px;vertical-align:-1px;text-align:center;font:bold 10px/11px ${FONT}">${on ? "✓" : "&nbsp;"}</span>`;

export function ginHtml(id: number, cid: number): string {
  const g = getGin(id, cid);
  if (!g) return "";
  const lines = ginLines(id);
  const field = (label: string, value: string) =>
    `<td style="padding:6px 8px;font:bold 12px ${FONT};width:17%;vertical-align:bottom;border-bottom:1px solid ${RULE}">${label}</td>
     <td style="padding:6px 8px;font:12px ${FONT};width:33%;vertical-align:bottom;border-bottom:1px solid ${RULE}"><span style="display:block;border-bottom:1px solid #333;min-height:15px">${value}</span></td>`;
  const head = `<table style="border-collapse:collapse;width:100%" cellpadding="0" cellspacing="0">
    <tr>${field("GIN No.:", `<b>${esc(g.number)}</b>`)}${field("Date (DD/MM/YYYY):", esc(ddmmyyyy(g.created_at)))}</tr>
    <tr>${field("Issuing Store:", esc(g.source_store || g.store_name))}${field("Store Code:", esc(g.source_code || g.site_code))}</tr>
    <tr>${field("MRF No.:", esc(requestRef({ number: g.req_number, id: g.req_id })))}${field("MRF Date:", esc(ddmmyyyy(g.req_date)))}</tr>
    <tr>${field("Project / Requester:", `${esc(g.site_name)} / ${esc(g.requester_name)}`)}${field("Cost Code / Location:", [g.cost_code, g.location].filter(Boolean).map(esc).join(" / "))}</tr>
    <tr>${field("Department / Trade:", esc(g.department || ""))}<td colspan="2" style="border-bottom:1px solid ${RULE}"></td></tr>
  </table>`;
  const th = (t: string, w = "") => `<th style="background:${BLUE};color:#fff;font:bold 11px ${FONT};padding:7px 5px;border:1px solid ${RULE};text-align:center${w ? `;width:${w}` : ""}">${t}</th>`;
  const td = (t: string, i: number, align = "left") => `<td style="font:12px ${FONT};padding:6px 5px;border:1px solid ${RULE};text-align:${align};background:${i % 2 ? "#fff" : ZEBRA};vertical-align:top">${t}</td>`;
  const rows = lines.map((l, i) =>
    `<tr>${td(String(i + 1), i, "right")}${td(esc(l.description), i)}${td(esc(l.spec || ""), i)}${td(esc(l.unit), i, "center")}${td(qtyFmt(l.qty_requested), i, "right")}${td(`<b>${qtyFmt(l.qty_issued)}</b>`, i, "right")}${td(l.balance > 0 ? qtyFmt(l.balance) : "", i, "right")}${td(esc([l.remarks, l.expected_return ? `return by ${ddmmyyyy(l.expected_return)}` : ""].filter(Boolean).join("; ")), i)}</tr>`);
  for (let i = lines.length; i < Math.max(8, lines.length); i++) rows.push(`<tr>${td(String(i + 1), i, "right")}${td("&nbsp;", i)}${td("", i)}${td("", i)}${td("", i)}${td("", i)}${td("", i)}${td("", i)}</tr>`);
  const items = `<table style="border-collapse:collapse;width:100%" cellpadding="0" cellspacing="0">
    <tr>${th("#", "4%")}${th("Item Description", "22%")}${th("Specification / Brand", "17%")}${th("Unit", "8%")}${th("Qty Requested", "10%")}${th("Qty Issued", "10%")}${th("Balance (if partial)", "11%")}${th("Remarks")}</tr>${rows.join("")}</table>`;
  const cell = (t: string, extra = "") => `<td style="font:12px ${FONT};padding:7px 6px;border:1px solid ${RULE};${extra}">${t}</td>`;
  const status = `<table style="border-collapse:collapse;width:100%" cellpadding="0" cellspacing="0">
    <tr>${cell(`${box(g.issue_status === "full")}Full Issue`, "width:42%")}${cell(`${box(g.issue_status === "partial")}Partial Issue (balance open against MRF)`, "width:30%")}${cell(`${box(!!g.source_site_id)}Transferred from other store`)}</tr>
    <tr>${cell(`Source Store (if transferred): <u>${esc(g.source_store || "")}${g.source_store ? "" : "&nbsp;".repeat(20)}</u>`)}${cell(`Transfer Note No.: <u>${esc(g.transfer_note || "")}${g.transfer_note ? "" : "&nbsp;".repeat(30)}</u>`, "")}${cell("")}</tr></table>`;
  const sigImg = g.signature && /^data:image\/png;base64,/.test(g.signature) ? `<img src="${g.signature}" alt="Signature of ${esc(g.received_by_name || "")}" style="height:38px;max-width:180px">` : "";
  const sign = (role: string, name: string, sig: string, date: string) => `<tr>${cell(role, "font-size:11px;height:30px")}${cell(esc(name))}${cell(sig)}${cell(esc(date))}</tr>`;
  const signoff = `<table style="border-collapse:collapse;width:100%" cellpadding="0" cellspacing="0">
    <tr>${th("Role", "25%")}${th("Name", "26%")}${th("Signature", "20%")}${th("Date")}</tr>
    ${sign("Issued By (Storekeeper)", g.issued_by_name, `<span style="font-size:10px;color:#555">Issued in the app</span>`, ddmmyyyy(g.created_at))}
    ${sign("Received By (Requester / Site Rep)", g.received_by_name || "", sigImg, sigImg ? ddmmyyyy(g.created_at) : "")}
    ${sign("Verified By (Site Supervisor, if delivered)", g.verified_by_name || "", g.verified_at ? `<span style="font-size:10px;color:#555">Verified in the app</span>` : "", ddmmyyyy(g.verified_at))}
    ${sign("Authorised By (Store Admin / Manager)", g.authorised_by_name || "", g.authorised_at ? `<span style="font-size:10px;color:#555">Authorised in the app</span>` : "", ddmmyyyy(g.authorised_at))}
  </table>`;
  const gps = gpsText(g);
  const notes = [
    g.notes ? `<div>${esc(g.notes)}</div>` : "",
    gps ? `<div>Location check: ${esc(gps)}${g.gps_lat != null ? ` · <a href="${mapLink(g.gps_lat, g.gps_lng)}">${Number(g.gps_lat).toFixed(5)}, ${Number(g.gps_lng).toFixed(5)}</a>` : ""}</div>` : "",
    `<div style="font-style:italic;margin-top:6px">File this GIN together with the originating MRF. The store ledger was updated on issue.</div>`,
  ].join("");
  return `<div style="font-family:${FONT};color:#111;max-width:900px">
    <div style="background:${NAVY};color:#fff;text-align:center;font:bold 20px ${FONT};padding:9px">GOODS ISSUE NOTE (GIN)</div>
    ${head}${bar("ITEMS ISSUED")}${items}${bar("ISSUE STATUS")}${status}${bar("SIGN-OFF")}${signoff}${bar("NOTES / REMARKS")}
    <div style="font:12px ${FONT};padding:8px 4px">${notes}</div></div>`;
}

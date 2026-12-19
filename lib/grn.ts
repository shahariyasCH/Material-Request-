// The Goods Received Note (GRN) as a document, in the same look as the GIN.
import { all, one } from "./db";
import { gpsPoint, gpsText, mapLink } from "./geo";
import { esc } from "./mail";
import { qtyFmt } from "./shared";

const NAVY = "#1f3864";
const RULE = "#b4c6e7";
const FONT = "Arial,Helvetica,sans-serif";
const dmy = (s?: string | null) => (s ? s.slice(0, 10).split("-").reverse().join("/") : "");

export function getGrn(id: number, cid: number) {
  return one<any>(
    `SELECT g.*, p.number po_number, sp.name supplier_name, s.name site_name, s.store_name, u.name received_by_name, c.name company
     FROM mr_grns g JOIN mr_pos p ON p.id=g.po_id JOIN co_suppliers sp ON sp.id=p.supplier_id JOIN mr_sites s ON s.id=g.site_id
     JOIN users u ON u.id=g.received_by JOIN companies c ON c.id=g.company_id WHERE g.id=? AND g.company_id=?`, id, cid);
}

export function grnHtml(id: number, cid: number): string {
  const g = getGrn(id, cid);
  if (!g) return "";
  const lines = all<any>(
    `SELECT gl.*, pl.description, pl.unit, pl.qty ordered, r.number req_number FROM mr_grn_lines gl JOIN mr_po_lines pl ON pl.id=gl.po_line_id
     LEFT JOIN mr_request_lines l ON l.id=pl.request_line_id LEFT JOIN mr_requests r ON r.id=l.request_id WHERE gl.grn_id=? ORDER BY gl.id`, id);
  const cell = `padding:7px 8px;border-bottom:1px solid ${RULE}`;
  const field = (label: string, value: string) =>
    `<td style="${cell};font:bold 12px ${FONT};width:17%">${label}</td><td style="${cell};font:12px ${FONT};width:33%">${value || "—"}</td>`;
  const bar = (t: string) => `<div style="background:${NAVY};color:#fff;font:bold 13px ${FONT};padding:7px 8px;margin-top:16px">${t}</div>`;
  const th = (t: string) => `<th style="background:#4472c4;color:#fff;font:bold 11px ${FONT};padding:7px 5px;border:1px solid ${RULE}">${t}</th>`;
  const td = (t: string, i: number, align = "left") =>
    `<td style="font:12px ${FONT};padding:6px 5px;border:1px solid ${RULE};text-align:${align};background:${i % 2 ? "#fff" : "#eef3fa"};vertical-align:top">${t}</td>`;
  const rows = lines.map((l, i) => `<tr style="break-inside:avoid">${[
    td(String(i + 1), i, "right"), td(esc(l.description), i), td(esc(l.req_number || "Direct purchase"), i), td(`${qtyFmt(l.ordered)} ${esc(l.unit)}`, i, "right"),
    td(`<b>${qtyFmt(l.qty_received)}</b>`, i, "right"), td(l.qty_rejected > 0 ? `<b style="color:#b91c1c">${qtyFmt(l.qty_rejected)}</b>` : "0", i, "right"),
    td(esc(l.reject_reason || ""), i), td(dmy(l.batch_date), i), td(dmy(l.expiry_date), i)].join("")}</tr>`).join("");
  const gps = gpsText(g);
  return `<div style="font-family:${FONT};color:#111;max-width:900px">
    <div style="background:${NAVY};color:#fff;text-align:center;font:bold 20px ${FONT};padding:9px">GOODS RECEIVED NOTE (GRN)</div>
    <div style="text-align:center;font:bold 13px ${FONT};padding:8px">${esc(g.company)}</div>
    <table style="border-collapse:collapse;width:100%" cellpadding="0" cellspacing="0">
      <tr>${field("GRN No.:", `<b>${esc(g.number)}</b>`)}${field("Received on:", `${dmy(g.created_at)} ${esc(g.created_at.slice(11, 16))}`)}</tr>
      <tr>${field("LPO No.:", esc(g.po_number))}${field("Delivery note:", esc(g.dn_ref || ""))}</tr>
      <tr>${field("Supplier:", esc(g.supplier_name))}${field("Project / Store:", `${esc(g.site_name)} / ${esc(g.store_name)}`)}</tr>
      <tr>${field("Placed at:", esc(g.location))}${field("Received by:", esc(g.received_by_name))}</tr>
    </table>
    ${bar("ITEMS RECEIVED")}
    <table style="border-collapse:collapse;width:100%" cellpadding="0" cellspacing="0">
      <thead><tr>${["#", "Item", "MRF", "Ordered", "Accepted", "Rejected", "Reason", "Batch date", "Expiry date"].map(th).join("")}</tr></thead><tbody>${rows}</tbody></table>
    ${bar("NOTES")}
    <div style="font:12px ${FONT};padding:8px 4px;line-height:1.6">
      ${gps ? `<div>Location check: ${esc(gps)}${g.gps_lat != null ? ` · <a href="${mapLink(g.gps_lat, g.gps_lng)}">${esc(gpsPoint(g))}</a>` : ""}</div>` : ""}
      <div>${g.photo ? "A photo of the delivery note is kept in the app." : "No photo of the delivery note."}</div>
    </div></div>`;
}

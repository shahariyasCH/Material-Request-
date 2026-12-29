import fs from "node:fs";
import path from "node:path";
import { UPLOAD_DIR, one } from "./db";
import { esc, lbl } from "./mail";
import { getPo, getPoLines, getSettings, poTotals } from "./queries";
import type { LpoDoc } from "./lpo-pdf";
import { amountInWords, money, qtyFmt } from "./shared";

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

/** Company images are stored per company and embedded as data, since the uploads folder is not public. */
export function imageData(rel?: string | null): string | null {
  if (!rel) return null;
  const file = path.join(UPLOAD_DIR, rel);
  if (!file.startsWith(UPLOAD_DIR) || !fs.existsSync(file)) return null;
  const mime = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
  return `data:${mime};base64,${fs.readFileSync(file).toString("base64")}`;
}

/** "December 18, 2026" */
function usDate(s?: string | null): string {
  if (!s) return "";
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}
/** "Friday, 18th December 2026" */
function deliveryDate(s?: string | null): string {
  if (!s) return "";
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const sfx = d % 10 === 1 && d !== 11 ? "st" : d % 10 === 2 && d !== 12 ? "nd" : d % 10 === 3 && d !== 13 ? "rd" : "th";
  const wd = dt.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  const mo = dt.toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
  return `${wd}, ${d}${sfx} ${mo} ${y}`;
}

/** Everything the LPO needs, read once. */
async function load(poId: number, cid: number) {
  const po = await getPo(poId, cid);
  if (!po) return null;
  const lines = await getPoLines(poId);
  const st = await getSettings(cid);
  const company: string = (await one<any>("SELECT name FROM companies WHERE id=?", cid))?.name || "";
  const t = poTotals(lines, Number(po.vat_rate));
  const approved = ["approved", "sent", "confirmed", "partially_delivered", "fully_delivered", "closed"].includes(po.status);
  const watermark = po.status === "cancelled" ? "CANCELLED" : po.status === "draft" ? "DRAFT" : !approved ? "NOT APPROVED" : "";
  return { po, lines, st, company, t, approved, watermark };
}

/** The LPO as plain facts for the PDF (lib/lpo-pdf.ts). Stored with the email, so a later try sends the LPO as it was. */
export async function lpoDoc(poId: number, cid: number): Promise<LpoDoc | null> {
  const d = await load(poId, cid);
  if (!d) return null;
  const { po, lines, st, company, t, approved, watermark } = d;
  return {
    number: String(po.number), date: usDate(po.created_at), company, watermark,
    supplier: po.supplier_name, supplierLine: [po.supplier_phone, po.supplier_address].filter(Boolean).join(" "), trn: po.supplier_trn || "",
    lines: lines.map((l: any) => ({ description: String(l.description), qty: qtyFmt(l.qty), unit: String(l.unit), price: money(l.unit_price), amount: money(l.qty * l.unit_price) })),
    total: money(t.total), vatRate: qtyFmt(po.vat_rate), vat: money(t.vat), grand: money(t.grand), words: amountInWords(t.grand),
    project: String(po.site_name).toUpperCase(), terms: po.payment_terms || "", delivery: deliveryDate(po.delivery_date),
    quotation: po.quotation_ref ? `${po.quotation_ref}${po.quotation_date ? ` dated ${usDate(po.quotation_date)}` : ""}` : "",
    contact: po.contact_person || "", signer: st.signer_title || "Purchase Officer",
    letterhead: st.lpo_letterhead || null, signature: approved ? st.lpo_signature || null : null, stamp: approved ? st.lpo_stamp || null : null,
  };
}

/** The LPO in the company's LPO layout (as LPO 022, Green Sand). Used by the PO page, the print page and the PO emails. */
export async function lpoHtml(poId: number, cid: number): Promise<string> {
  const d = await load(poId, cid);
  if (!d) return "";
  const { po, lines, st, company, t, approved, watermark } = d;
  const letter = imageData(st.lpo_letterhead);
  const sig = approved ? imageData(st.lpo_signature) : null;
  const stamp = approved ? imageData(st.lpo_stamp) : null;
  const F = "'Century Gothic',Arial,Helvetica,sans-serif";
  const b = "border:1px solid #000";
  const c = `${b};padding:2px 6px;font:bold 12px ${F};color:#000`;
  const rows = lines.map((l: any, i: number) => `<tr>
      <td style="${c};text-align:center">${lbl("No.")}${i + 1}</td><td style="${c};text-align:center">${esc(l.description)}</td>
      <td style="${c};text-align:center">${lbl("Qty")}${qtyFmt(l.qty)} ${'<span class="mr-lbl" style="display:none">'}${esc(l.unit)}</span></td><td class="mr-empty" style="${c};text-align:center">${esc(l.unit)}</td>
      <td style="${c};text-align:center">${lbl("Unit price (Dhs.)")}${money(l.unit_price)}</td><td style="${c};text-align:right">${lbl("Amount (Dhs.)")}${money(l.qty * l.unit_price)}</td></tr>`).join("");
  const blank = `<tr class="mr-empty">${`<td style="${c};height:16px"></td>`.repeat(6)}</tr>`;
  const filler = blank.repeat(Math.max(1, 3 - lines.length));
  const sumRow = (label: string, v: string) => `<tr><td class="mr-empty" style="${c}"></td><td style="${c}">${label} <span class="mr-lbl" style="display:none">${v}</span></td><td class="mr-empty" style="${c}"></td><td class="mr-empty" style="${c}"></td><td class="mr-empty" style="${c}"></td><td class="mr-empty" style="${c};text-align:right">${v}</td></tr>`;
  const head = letter
    ? `<img src="${letter}" alt="Letterhead" style="width:100%;display:block;max-height:150px;object-fit:contain">`
    : `<div style="background:#231f20;color:#fff;padding:14px 16px;font:bold 26px ${F};text-align:center;letter-spacing:.5px">${esc(company.toUpperCase())}</div>`;
  const supplierLine = [po.supplier_phone, po.supplier_address].filter(Boolean).map((x: string) => esc(x)).join(" ");
  const info = (k: string, v: string, big = false) => `<tr><td style="${b};width:45%;padding:12px 8px;text-align:center;font:bold 14px ${F}">${k}</td><td style="${b};padding:12px 8px;text-align:center;font:${big ? "bold 16px" : "14px"} ${F}">${v || "&nbsp;"}</td></tr>`;
  return `<div style="position:relative;font-family:${F};color:#000;max-width:780px;width:100%;margin:0 auto;background:#fff;padding:8px 0">
  ${watermark ? `<div class="mr-wm" style="position:absolute;top:38%;left:0;right:0;text-align:center;font-size:72px;font-weight:bold;color:rgba(220,38,38,.18);transform:rotate(-24deg);pointer-events:none">${watermark}</div>` : ""}
  ${head}
  <div style="text-align:center;font:bold 20px ${F};margin:14px 0 10px">LOCAL PURCHASE ORDER</div>
  <table class="mr-stack" style="width:100%;border-collapse:collapse;margin-bottom:22px" cellpadding="0" cellspacing="0"><tr>
    <td style="${b};width:34%;height:58px;text-align:center;font:bold 14px ${F}">LPO No. ${esc(String(po.number).replace(/^LPO-/, ""))}</td>
    <td class="mr-gap"></td>
    <td style="${b};width:28%;height:58px;text-align:center;font:bold 14px ${F}">${esc(usDate(po.created_at))}</td>
  </tr></table>
  <div style="text-align:center;font:bold 14px 'Times New Roman',Times,serif;text-transform:uppercase">${esc(po.supplier_name)}</div>
  ${supplierLine ? `<div style="text-align:center;font:bold 12px 'Times New Roman',Times,serif;margin-top:10px">${supplierLine}</div>` : ""}
  ${po.supplier_trn ? `<div style="text-align:center;font:12px 'Times New Roman',Times,serif;margin-top:4px">TRN: ${esc(po.supplier_trn)}</div>` : ""}
  <table class="mr-rt" style="width:100%;border-collapse:collapse;margin-top:26px" cellpadding="0" cellspacing="0">
    <tr class="mr-head"><th rowspan="2" style="${c};width:9%;font-size:14px">No.</th><th rowspan="2" style="${c};font-size:14px">Description</th><th rowspan="2" style="${c};width:7%;font-size:14px">Qty.</th><th rowspan="2" style="${c};width:7%;font-size:14px">Unit</th>
      <th style="${c};width:13%;font-size:14px">Unit Price</th><th style="${c};width:28%;font-size:16px">Amount</th></tr>
    <tr class="mr-head"><th style="${c};font-size:14px">Dhs.</th><th style="${c};font-size:14px">Dhs.</th></tr>
    ${rows}${filler}
    ${sumRow("TOTAL :", money(t.total))}
    ${sumRow(`VAT : ${qtyFmt(po.vat_rate)}%`, money(t.vat))}
    ${sumRow("GT :", money(t.grand))}
    <tr><td colspan="6" style="${c}">TOTAL : ${esc(amountInWords(t.grand))}</td></tr>
  </table>
  <table class="mr-rt" style="width:100%;border-collapse:collapse;margin-top:40px" cellpadding="0" cellspacing="0">
    ${info("Project Name", esc(String(po.site_name).toUpperCase()), true)}
    ${info("Payment Terms", esc(po.payment_terms || ""))}
    ${info("Delivery Date", esc(deliveryDate(po.delivery_date)))}
    ${po.quotation_ref ? info("Quotation Ref", `${esc(po.quotation_ref)}${po.quotation_date ? ` dated ${esc(usDate(po.quotation_date))}` : ""}`) : ""}
    ${info("Contact Person", esc(po.contact_person || "").replace(/\r?\n/g, "<br>"))}
  </table>
  <table style="width:100%;margin-top:4px" cellpadding="0" cellspacing="0"><tr>
    <td style="width:240px;vertical-align:bottom;padding-top:10px">
      <div style="height:70px">${sig ? `<img src="${sig}" alt="Signature" style="max-height:70px">` : ""}</div>
      <div style="font:italic 13px ${F}">${esc(st.signer_title || "Purchase Officer")}</div>
    </td>
    <td style="vertical-align:top;text-align:left">${stamp ? `<img src="${stamp}" alt="Stamp" style="max-height:130px;margin-top:-30px">` : ""}</td>
  </tr></table>
</div>`;
}

// The Material Request Form (MRF) in the company's form layout ("Material Request Form (MRF) — JVC School Site").
// One HTML source for the approval emails and the print page, so both always match the paper form.
import { esc, lbl } from "./mail";
import { getLines, getRequest, history, requestRef } from "./queries";
import { qtyFmt } from "./shared";
import { fmtDateTime } from "./time";

const ACCENT = "#5b47c8";
const INK = "#1f1d2b";
const MUTED = "#6b6880";
const HEAD_BG = "#f0eefa";
const RULE = "#e3e1ee";
const FONT = "Arial,Helvetica,sans-serif";

const th = `padding:8px;font:bold 12px ${FONT};color:${INK};background:${HEAD_BG};border-bottom:1px solid #3d3670;text-align:left`;
const td = `padding:8px;font:12px ${FONT};color:${INK};border-bottom:1px solid ${RULE};vertical-align:top`;
const h2 = (t: string) => `<div style="font:bold 17px ${FONT};color:${ACCENT};margin:22px 0 8px">${t}</div>`;
const tbl = (inner: string) => `<table class="mr-rt" style="border-collapse:collapse;width:100%" cellpadding="0" cellspacing="0">${inner}</table>`;

/** "19 November 2026" */
function longDate(s?: string | null): string {
  if (!s) return "";
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** Two-column "Field | Details" table. */
function fields(rows: [string, string][]): string {
  return tbl(`<tr class="mr-head"><th style="${th}">Field</th><th style="${th};width:30%">Details</th></tr>` +
    rows.map(([k, v]) => `<tr><td style="${td}">${k}</td><td class="${v ? "" : "mr-empty"}" style="${td}">${v}</td></tr>`).join(""));
}

const box = (on: boolean) => `<span style="font-family:Arial">${on ? "[x]" : "[ ]"}</span>`;
const yesNo = (v?: string | null) => `${box(v === "yes")} Yes ${box(v === "no")} No`;

/** Shelf-life reference from the site form (page 3). Shown on the printed MRF. */
const REFERENCE: [string, string, string][] = [
  ["OPC/cement bags", "~3 months from manufacture, if kept dry and off the ground", "Moisture exposure causes lumping/hydration — unusable even before 3 months if bags get damp"],
  ["Black sand / sand (fine aggregate)", "No fixed \"expiry\" but degrades with exposure", "Prolonged sun/weather exposure + fines compaction can harden it into unusable clumps; must be covered and turned over if stockpiled long"],
  ["Block filler / primer (drums)", "6–12 months unopened, per manufacturer datasheet", "Check TDS for exact date; store in shade, sealed, avoid freeze/extreme heat"],
  ["Anti-carbonation / Tex 230 paint", "12 months unopened typically", "Confirm on drum label/batch; do not thin or mix beyond pot life once opened"],
  ["Waterproofing membrane (liquid-applied)", "6–12 months, varies by product", "Check batch date on container; cold storage may be needed for some polyurethane types"],
  ["Ready-mix concrete", "No storage shelf life — must be placed within set/initial setting time (~90–120 mins typical, depends on admixture)", "This is a delivery-to-pour time limit, not a stock item"],
  ["Admixtures (plasticizers, retarders)", "6–12 months", "Can separate/settle — re-agitate before use, check TDS"],
  ["Tile adhesive / grout (bagged)", "6–12 months", "Sensitive to moisture same as cement"],
  ["Blocks (concrete/AAC)", "No expiry", "Degrades only if physically damaged/wet-cured improperly before delivery"],
  ["Rebar", "No expiry", "Surface rust from prolonged open storage is a quality issue, not expiry — needs wire-brushing before use if rusted"],
];

/** The line repeated at the foot of every printed page, as on the paper form. */
export function mrfFooter(req: { site_name: string; number?: string | null; id: number }): string {
  return `Material Request Form (MRF) — ${req.site_name}${req.number ? ` · ${req.number}` : ""}`;
}

/**
 * The MRF form. `onlyStatuses` lists only those lines (e.g. the lines waiting for approval);
 * `reference` adds the shelf-life reference table and practical notes (printed form).
 */
export async function mrfHtml(requestId: number, cid: number, opts: { onlyStatuses?: string[]; reference?: boolean } = {}): Promise<string> {
  const req = await getRequest(requestId, cid);
  if (!req) return "";
  const all = await getLines(requestId);
  const lines = opts.onlyStatuses ? all.filter((l) => opts.onlyStatuses!.includes(l.status)) : all;
  const hist = await history("request", requestId);
  const first = (re: RegExp) => hist.find((h: any) => re.test(h.action));
  const submitted = first(/^Submitted/);
  const checked = first(/stock checked/);
  const approved = first(/approved/i);
  const qtyCell = (l: any) => {
    const asked = `${qtyFmt(l.qty)}`;
    if (l.status === "rejected") return `${asked}<div style="color:#b42318;font-size:11px">rejected</div>`;
    if (l.approved_qty != null && Number(l.approved_qty) !== Number(l.qty)) return `${asked}<div style="color:${MUTED};font-size:11px">approved ${qtyFmt(l.approved_qty)}</div>`;
    return asked;
  };
  const material = (l: any) => `${esc(l.description)}${req.type === "mixed" && l.is_tool ? ` <b style="font-size:11px">(tool, on loan)</b>` : ""}${l.item_name && l.item_name !== l.description ? `<div style="color:${MUTED};font-size:11px">Stock item: ${esc(l.item_name)}</div>` : ""}`;

  return `<div style="font-family:${FONT};color:${INK};max-width:1100px;background:#fff">
  <div style="width:56px;height:4px;background:${ACCENT};margin-bottom:14px"></div>
  <div class="mr-title" style="font:bold 26px ${FONT};color:${INK};line-height:1.2">Material Request Form (MRF) — ${esc(req.site_name)}</div>
  <div style="font:13px ${FONT};color:${MUTED};margin:4px 0 12px">${esc(longDate(req.submitted_at || req.created_at))}</div>
  <div style="border-top:1px solid ${RULE};padding-top:12px;margin-bottom:10px;font:13px ${FONT};line-height:1.6">
    <b>Project:</b> ${esc(req.site_name)}${req.project_ref ? ` — ${esc(req.project_ref)}` : ""}
    &nbsp; <b>MRF No.:</b> ${esc(requestRef(req))} &nbsp; <b>Date raised:</b> ${esc(longDate(req.submitted_at || req.created_at))}
  </div>
  ${fields([
    ["Requested by (name &amp; role)", `${esc(req.requester_name)}${req.requester_role ? ` — ${esc(req.requester_role)}` : ""}`],
    ["Date &amp; time of request", esc(fmtDateTime(req.submitted_at || req.created_at))],
    ["Date &amp; time required for delivery", esc(fmtDateTime(req.required_by))],
    ["Delivery location at site (gate / store / floor / zone)", esc(req.delivery_location || "")],
  ])}

  ${h2("Material Details")}
  ${tbl(`<tr class="mr-head">${["No.", "Material (description, spec/grade)", "Unit", "Quantity", "Exact location of use (floor/zone/room)", "Purpose/for which activity"].map((h, i) => `<th style="${th}${i === 0 ? ";width:36px" : ""}">${h}</th>`).join("")}</tr>` +
    lines.map((l) => `<tr><td style="${td}">${lbl("No.")}${l.line_no}</td><td style="${td}">${material(l)}</td><td style="${td}">${lbl("Unit")}${esc(l.unit)}</td><td style="${td}">${lbl("Quantity")}${qtyCell(l)}</td><td style="${td}">${lbl("Location of use")}${esc(l.location_of_use || "")}</td><td style="${td}">${lbl("Purpose")}${esc(l.purpose || "")}</td></tr>`).join("") +
    Array.from({ length: Math.max(0, 5 - lines.length) }, (_, i) => `<tr class="mr-empty"><td style="${td}">${lines.length + i + 1}</td>${`<td style="${td}"></td>`.repeat(5)}</tr>`).join(""))}

  ${h2("Delivery &amp; Offloading")}
  ${fields([
    ["Vehicle type expected (flatbed, tanker, trailer, pickup)", esc(req.vehicle_type || "")],
    ["Offloading method (crane/mobile crane, forklift, chute, manual labour, concrete pump, pallet jack)", esc(req.offloading_method || "")],
    ["Offloading crew needed (no. of labourers / operator)", esc(req.offloading_crew || "")],
    ["Access/route checked clear (scaffolding, ramps, overhead)", yesNo(req.access_checked)],
    ["Storage location on arrival", esc(req.storage_location || "")],
  ])}

  ${h2("Shelf Life / Expiry Check (to be filled before ordering)")}
  ${tbl(`<tr class="mr-head">${["Material", "Has expiry / shelf life?", "Shelf life period", "Storage condition required", "Risk if exceeded"].map((h) => `<th style="${th}">${h}</th>`).join("")}</tr>` +
    lines.map((l) => `<tr><td style="${td}">${esc(l.description)}</td><td style="${td};white-space:nowrap">${lbl("Has expiry")}${box(!!l.has_expiry)} Yes ${box(!l.has_expiry)} No</td>
      <td class="${l.has_expiry ? "" : "mr-empty"}" style="${td}">${lbl("Shelf life")}${l.has_expiry ? esc(l.shelf_life || "") : ""}</td><td class="${l.has_expiry ? "" : "mr-empty"}" style="${td}">${lbl("Storage")}${l.has_expiry ? esc(l.storage_condition || "") : ""}</td><td class="${l.has_expiry ? "" : "mr-empty"}" style="${td}">${lbl("Risk if exceeded")}${l.has_expiry ? esc(l.expiry_risk || "") : ""}</td></tr>`).join(""))}

  ${h2("Approval")}
  ${tbl(`<tr class="mr-head"><th style="${th}">Role</th><th style="${th};width:14%">Name</th><th style="${th};width:12%">Signature</th><th style="${th};width:15%">Date/Time</th></tr>` +
    ([["Requested by (Site Engineer/Foreman)", submitted], ["Checked by (Store/Procurement)", checked], ["Approved by (Project Manager / Eng. Bayat for consultant-approved items)", approved]] as [string, any][])
      .map(([role, h]) => `<tr><td style="${td}">${role}</td><td class="${h ? "" : "mr-empty"}" style="${td}">${h ? `${lbl("Name")}${esc(h.user_name || "")}` : ""}</td><td class="mr-empty" style="${td};height:26px"></td><td class="${h ? "" : "mr-empty"}" style="${td}">${h ? `${lbl("Date/Time")}${esc(fmtDateTime(h.created_at))}` : ""}</td></tr>`).join("") +
      `<tr class="mr-empty">${`<td style="${td};height:18px"></td>`.repeat(4)}</tr>`)}

  ${opts.reference ? `${h2("Reference: Typical Shelf Life of Materials Used at JVC Site")}
  ${tbl(`<tr class="mr-head"><th style="${th};width:28%">Material</th><th style="${th};width:32%">Typical shelf life</th><th style="${th}">Notes</th></tr>` +
    REFERENCE.map(([m, s, n]) => `<tr><td style="${td}">${esc(m)}</td><td style="${td}">${lbl("Shelf life")}${esc(s)}</td><td style="${td}">${lbl("Notes")}${esc(n)}</td></tr>`).join(""))}
  <div style="font:13px ${FONT};margin:14px 0 6px">A few practical notes:</div>
  <ul style="font:13px ${FONT};line-height:1.6;margin:0;padding-left:20px;list-style:disc">
    <li style="margin-bottom:4px">Always get the <b>batch/manufacture date</b> off the drum or bag at delivery, not just trust the PO date — this is what protects you on anti-carbonation paint and waterproofing, where your basement scope is active.</li>
    <li style="margin-bottom:4px">For cement and bagged materials, <b>reject any delivery with torn/wet bags</b> at the offloading stage itself — don't accept and sort later.</li>
    <li style="margin-bottom:4px">Given your basement ceiling prep is pending polymer-modified repair mortar first, make sure that specific material's shelf life is checked before you place a bulk order, since it may sit in store a while before the honeycomb repair work starts.</li>
  </ul>` : ""}
  ${opts.reference ? "" : `<div style="border-top:1px solid ${RULE};margin-top:22px;padding-top:6px;font:11px ${FONT};color:${MUTED}">Material Request Form (MRF) — ${esc(req.site_name)} · ${esc(requestRef(req))}</div>`}
</div>`;
}

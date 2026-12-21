// The emails of the Material Requests flow. Numbers match the email list in the brief:
// 1 approval needed · 2 new-request copy · 3 decision to requester · 4 approved, check stock · 5 to buy
// 6 purchase approval needed · 7 purchase decided · 8 report (lib/report.ts) · 9 tool overdue · 11 stock running low · 12 part delivery.
// (10, transfers, belongs to a stock-transfer feature this app does not have.)
import { APP_URL, button, createLink, esc, layout, replaceLinks, sendToMany, table, type PdfFile, type Sender } from "./mail";
import { lpoHtml } from "./lpo";
import { mrfFooter, mrfHtml } from "./mrf";
import { getLines, getPo, getPoLines, getRequest, requestRef, setting, toolLimit, usersWithRole, userById, companyHasPurchaseApprover } from "./queries";
import { REQUEST_TYPE, LINE_STATUS, money, qtyFmt } from "./shared";
import { all, run } from "./db";
import { fmtDateTime, now } from "./time";

/** Short summary (used where the full form is not needed). */
function requestSummary(req: any, lines: any[], onlyStatuses?: string[]): string {
  const shown = onlyStatuses ? lines.filter((l) => onlyStatuses.includes(l.status)) : lines;
  return `<p style="margin:0 0 8px"><b>${esc(requestRef(req))}</b> · ${esc(req.site_name)} · ${REQUEST_TYPE[req.type]}<br>
    Raised by ${esc(req.requester_name)} · required by ${esc(fmtDateTime(req.required_by))}</p>
    ${table(
      ["#", "Item", "Qty", "Unit", "Use / purpose", "Status"],
      shown.map((l) => [l.line_no, esc(l.description), qtyFmt(l.approved_qty ?? l.qty), esc(l.unit), esc([l.location_of_use, l.purpose].filter(Boolean).join(" · ")), esc(LINE_STATUS[l.status] || l.status)]),
    )}`;
}

const fileName = (s: string) => `${s.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "")}.pdf`;
/** The request as a PDF (the printed MRF, with the shelf-life reference). */
const mrfPdf = (cid: number, req: any): PdfFile[] => [{ filename: fileName(requestRef(req)), html: mrfHtml(req.id, cid, { reference: true }), landscape: true, footer: mrfFooter(req) }];
/** The LPO as a PDF. */
const lpoPdf = (cid: number, po: any): PdfFile[] => [{ filename: fileName(po.number), html: lpoHtml(po.id, cid) }];

/** Addresses typed in a Settings email box (comma-separated). */
function addressBox(cid: number, key: string) {
  return setting(cid, key).split(",").map((x) => x.trim()).filter(Boolean).map((email) => ({ email, name: email }));
}

/** 1 + 2. Request submitted or amended back to approval. */
export function notifyRequestForApproval(cid: number, requestId: number, amended = false, by?: Sender | null, reminder = false): string {
  const req = getRequest(requestId, cid);
  // The approval clock (automatic reminders) starts again with every new approval email, not with a reminder.
  if (!reminder) run("UPDATE mr_requests SET approval_sent_at=?, approval_reminded_at=NULL, approval_escalated_at=NULL WHERE id=?", now(), requestId);
  const lines = getLines(requestId);
  replaceLinks("request", requestId);
  // Tool/equipment over the AED limit goes to the purchase approver instead
  const overLimit = toolLimit(cid, req, lines).needs;
  const approvers = overLimit && companyHasPurchaseApprover(cid) ? usersWithRole(cid, "purchase_approver") : usersWithRole(cid, "request_approver");
  // The person who raised it is left out, unless Settings allows approving your own requests (then they get the buttons too).
  const selfOk = setting(cid, "allow_self_approve") === "1";
  const others = approvers.filter((a) => (selfOk || a.id !== req.requested_by) && a.email);
  const ref = requestRef(req);
  const subject = `${reminder ? "Reminder — approval still needed" : amended ? "Amended — approval needed" : "Approval needed"}: ${ref} (${req.site_name})`;
  const nobody = !approvers.some((a) => a.email)
    ? "no request approver with an email is set in Settings"
    : !others.length ? "the only request approver is the person who raised it, so nobody else can approve it. Add another request approver in Settings → Access & roles, or switch on “Allow approving your own requests”" : undefined;
  const one = sendToMany(cid, approvers, subject, (p) => {
    const t = createLink("request", requestId, p.id!);
    const link = `${APP_URL}/email/request?t=${t}`;
    const own = p.id === req.requested_by ? " You raised this request yourself; Settings allows you to approve it." : "";
    return layout(subject, `<p>Dear ${esc(p.name)},</p><p>${reminder ? `This material request has been waiting for your approval since <b>${esc(fmtDateTime(req.approval_sent_at || req.submitted_at))}</b>. Your earlier buttons no longer work; use these.` : amended ? "A line was amended and needs your decision again." : "A material request needs your approval."}${own}</p>
      ${button(`${link}&a=approve`, "Approve all", "#047857")}${button(`${link}&a=reject`, "Reject", "#b91c1c")}${button(`${APP_URL}/requests/${requestId}`, "Open in app", "#374151")}
      <div style="margin-top:14px">${mrfHtml(requestId, cid, { onlyStatuses: ["pending_approval"] })}</div>
      <p style="color:#6b7280;font-size:12px">These buttons are yours alone, work once and expire in 7 days. To approve less than asked, use the app.</p>`);
  }, { skip: selfOk ? [] : [req.requested_by], by, nobody, what: "approval", files: mrfPdf(cid, req) });

  if (reminder) return one;
  // 2. Information copy to the "New requests also go to" box: no buttons.
  const cc = addressBox(cid, "new_request_cc");
  const two = cc.length
    ? sendToMany(cid, cc, `${amended ? "Amended request" : "New request"} (for information): ${ref} (${req.site_name})`, () =>
        layout(`${amended ? "Amended" : "New"} material request`, `<p>For your information: ${esc(req.requester_name)} ${amended ? "amended" : "raised"} this material request. It is waiting for the approver.</p>${mrfHtml(requestId, cid)}`),
      { by, what: "information copy", files: mrfPdf(cid, req) })
    : "";
  return [one, two].filter(Boolean).join(" ");
}

/** 3 + 4. The approver decided (in the app or by email button). */
export function notifyRequestDecided(cid: number, requestId: number, decisions: string[], by?: Sender | null): string {
  const req = getRequest(requestId, cid);
  const lines = getLines(requestId);
  const ref = requestRef(req);
  const approved = lines.filter((l) => l.status === "approved_stock_check");
  const rejected = decisions.some((d) => /reject/i.test(d));
  const outcome = !approved.length ? "Rejected" : rejected || approved.some((l) => Number(l.approved_qty) < Number(l.qty)) ? "Partly approved" : "Approved";

  // 3. The person who raised it: each line's decision, with comments.
  const three = sendToMany(cid, [userById(req.requested_by)!], `${outcome}: ${ref} (${req.site_name})`, (p) =>
    layout(`${outcome}: ${ref}`, `<p>Dear ${esc(p.name)},</p><p>The approver decided on your request:</p><ul>${decisions.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>
      ${requestSummary(req, lines)}${button(`${APP_URL}/requests/${requestId}`, "Open request")}`),
    { by, nobody: "the person who raised it has no email", what: "decision", files: mrfPdf(cid, req) });

  // 4. Something was approved: the site's store keepers and the coordinators check stock.
  let four = "";
  if (approved.length) {
    const people = [...usersWithRole(cid, "store_keeper", req.site_id), ...usersWithRole(cid, "coordinator")];
    four = sendToMany(cid, people, `Approved — check stock: ${ref} (${req.site_name})`, (p) =>
      layout(`Approved — check stock: ${ref}`, `<p>Dear ${esc(p.name)},</p><p>These lines are approved. Please check stock at ${esc(req.store_name)}.</p>
        ${requestSummary(req, lines, ["approved_stock_check"])}${button(`${APP_URL}/requests/${requestId}#stock-check`, "Check stock")}`),
      { by, nobody: "no store keeper for this site or coordinator with an email is set", what: "check-stock" });
  }
  return [three, four].filter(Boolean).join(" ");
}

/** 5. Stock check found lines to buy: coordinators (or the approvers if there is no coordinator). */
export function notifyToBuy(cid: number, requestId: number, by?: Sender | null): string {
  const req = getRequest(requestId, cid);
  const lines = getLines(requestId);
  let people = usersWithRole(cid, "coordinator");
  if (!people.some((p) => p.email)) people = usersWithRole(cid, "request_approver");
  const subject = `Not in stock — to buy: ${requestRef(req)} (${req.site_name})`;
  return sendToMany(cid, people, subject, (p) =>
    layout(subject, `<p>Dear ${esc(p.name)},</p><p>The store checked stock. These lines need a purchase order:</p>
      ${requestSummary(req, lines, ["to_buy"])}${button(`${APP_URL}/pos/new?site=${req.site_id}`, "Raise PO")}`),
    { by, nobody: "no coordinator or approver with an email is set", what: "to-buy" });
}

/** 6. PO raised, edited, or sent again: each purchase approver (or request approvers if the company has none). */
export function notifyPoForApproval(cid: number, poId: number, kind: "raised" | "edited" | "again" = "raised", by?: Sender | null): string {
  const po = getPo(poId, cid);
  replaceLinks("po", poId);
  const deciders = companyHasPurchaseApprover(cid) ? usersWithRole(cid, "purchase_approver") : usersWithRole(cid, "request_approver");
  const subject = `${kind === "edited" ? "PO edited — " : kind === "again" ? "Reminder — " : ""}Purchase approval needed: ${po.number} · ${po.supplier_name}`;
  const lpo = lpoHtml(poId, cid);
  return sendToMany(cid, deciders, subject, (p) => {
    const t = createLink("po", poId, p.id!);
    const link = `${APP_URL}/email/po?t=${t}`;
    return layout(subject, `<p>Dear ${esc(p.name)},</p><p>${esc(po.created_by_name)} ${kind === "edited" ? "edited" : "raised"} a purchase order for ${esc(po.site_name)}. It is <b>not approved yet</b>.</p>
      ${button(`${link}&a=approve`, "Approve purchase", "#047857")}${button(`${link}&a=reject`, "Reject purchase", "#b91c1c")}${button(`${APP_URL}/pos/${poId}/edit`, "Edit PO", "#374151")}
      <div style="margin-top:14px;border:1px solid #e5e7eb;padding:12px">${lpo}</div>
      <p style="color:#6b7280;font-size:12px">These buttons are yours alone, work once and expire in 7 days. An older email for this PO no longer works.</p>`);
  }, { by, files: lpoPdf(cid, po), nobody: companyHasPurchaseApprover(cid) ? "no purchase approver with an email is set" : "no purchase approver is set, and no request approver has an email", what: "purchase approval" });
}

/** 7. Purchase decided: whoever raised the PO, and coordinators. With signature and stamp once approved. */
export function notifyPoDecided(cid: number, poId: number, by?: Sender | null): string {
  const po = getPo(poId, cid);
  const people = [userById(po.created_by)!, ...usersWithRole(cid, "coordinator")];
  const ok = po.status === "approved";
  const subject = `${ok ? "Purchase approved — send to supplier" : "Purchase rejected"}: ${po.number}`;
  const lpo = lpoHtml(poId, cid);
  return sendToMany(cid, people, subject, (p) =>
    layout(subject, `<p>Dear ${esc(p.name)},</p><p>${esc(po.decided_by_name || "")} ${ok ? "approved" : "rejected"} ${esc(po.number)}.${!ok && po.reject_reason ? ` Reason: ${esc(po.reject_reason)}` : ""}</p>
      ${ok ? "<p>The LPO below is signed and stamped, ready for the supplier.</p>" : ""}${button(`${APP_URL}/pos/${poId}`, "Open PO")}
      ${ok ? `<div style="margin-top:14px;border:1px solid #e5e7eb;padding:12px">${lpo}</div>` : ""}`),
    { by, nobody: "nobody who raised the PO or coordinates has an email", what: "purchase decision", files: ok ? lpoPdf(cid, po) : [] });
}

/** 11. Stock running low: the request approvers, the moment a change takes an item to or below its reorder level. */
export function notifyLowStock(cid: number, item: { id: number; name: string; unit: string; reorder_level: number; is_tool?: number },
  stores: { store_name: string; qty: number }[], cause: string, by?: Sender | null): string {
  const total = stores.reduce((t, s) => t + s.qty, 0);
  const subject = `Stock running low: ${item.name} (${qtyFmt(total)} ${item.unit} left)`;
  return sendToMany(cid, usersWithRole(cid, "request_approver"), subject, (p) =>
    layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p><b>${esc(item.name)}</b> is at or below its reorder level: <b>${qtyFmt(total)} ${esc(item.unit)}</b> left in all stores, reorder level ${qtyFmt(item.reorder_level)} ${esc(item.unit)}.</p>
      ${table(["Store", "In stock"], [...stores.map((s) => [esc(s.store_name), `${qtyFmt(s.qty)} ${esc(item.unit)}`]), ["<b>Total</b>", `<b>${qtyFmt(total)} ${esc(item.unit)}</b>`]])}
      <p style="color:#4b5563">What changed it: ${esc(cause)}</p>
      ${button(`${APP_URL}/pos/new`, "Raise PO")}${button(`${APP_URL}/stock${item.is_tool ? "?tab=tools" : ""}`, "Open stock", "#374151")}
      <p style="color:#6b7280;font-size:12px">You get this once each time the item drops to its reorder level. It resets when stock goes back above it.</p>`),
    { by, nobody: "no request approver with an email is set", what: "low-stock" });
}

/** 9. Tool overdue (daily cron): coordinators and approvers. */
export function notifyToolOverdue(cid: number, line: any): string {
  // Spec §5: overdue tools escalate to the coordinator (Rona) and the approvers (Mr. Amran)
  const people = [...usersWithRole(cid, "coordinator"), ...usersWithRole(cid, "request_approver"), ...usersWithRole(cid, "purchase_approver")]
    .filter((p, i, a) => a.findIndex((x) => x.id === p.id) === i);
  const subject = `Tool overdue: ${line.description} (${line.req_number})`;
  return sendToMany(cid, people, subject, (p) =>
    layout(subject, `<p>Dear ${esc(p.name)},</p><p>This tool was due back on <b>${esc(line.expected_return)}</b> and is not returned yet.</p>
      ${table(["Tool", "Qty", "Request", "Site", "Who has it", "Issued to", "Due"], [[esc(line.description), qtyFmt(line.issued_qty), esc(line.req_number), esc(line.site_name), esc(line.requester_name), esc(line.issue_location), esc(line.expected_return)]])}
      ${button(`${APP_URL}/requests/${line.request_id}`, "Open request")}`),
    { nobody: "no coordinator or approver with an email is set", what: "overdue-tool" });
}

/** 12. Part delivery: a GRN left goods still to come on the LPO. Whoever raised the LPO, the coordinators, the store keepers
 *  of the site and the people whose requests are on it are told what arrived and what is still expected, so the next truck
 *  is not a surprise. `arrived` = what this GRN accepted, by PO line id. */
export function notifyPartDelivery(cid: number, poId: number, grnNumber: string, arrived: Map<number, number>, by?: Sender | null): string {
  const po = getPo(poId, cid);
  const lines = getPoLines(poId);
  const rest = lines.filter((l: any) => Number(l.received_qty) < Number(l.qty) - 1e-9);
  const requesters = all<any>(
    `SELECT DISTINCT r.requested_by id FROM mr_po_lines pl JOIN mr_request_lines l ON l.id=pl.request_line_id JOIN mr_requests r ON r.id=l.request_id
     WHERE pl.po_id=?`, poId).map((r) => userById(r.id)!);
  const people = [userById(po.created_by)!, ...usersWithRole(cid, "coordinator"), ...usersWithRole(cid, "store_keeper", po.site_id), ...requesters]
    .filter((p, i, a) => p && a.findIndex((x) => x && x.id === p.id) === i);
  const restText = rest.map((l: any) => `${qtyFmt(Number(l.qty) - Number(l.received_qty))} ${l.unit} ${l.description}`).join(", ");
  const subject = `Part delivery — more to come: ${po.number} · ${po.supplier_name}`;
  return sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
    <p><b>${esc(po.supplier_name)}</b> delivered only <b>part</b> of ${esc(po.number)} to ${esc(po.store_name)} (${esc(grnNumber)}).
    <b>Another delivery is still expected:</b> ${esc(restText)}.</p>
    ${table(["Item", "Ordered", "Arrived now", "Received so far", "Still to come"], lines.map((l: any) => {
      const left = Math.max(0, Number(l.qty) - Number(l.received_qty));
      return [esc(l.description), `${qtyFmt(l.qty)} ${esc(l.unit)}`, arrived.get(l.id) ? `${qtyFmt(arrived.get(l.id)!)} ${esc(l.unit)}` : "—",
        `${qtyFmt(l.received_qty)} ${esc(l.unit)}`, left > 0 ? `<b style="color:#b45309">${qtyFmt(left)} ${esc(l.unit)}</b>` : "Complete"];
    }))}
    <p style="color:#4b5563">When the next truck for ${esc(po.number)} arrives, it is expected: receive it against this LPO. Purchasing: please confirm with the supplier when the rest will come.</p>
    ${button(`${APP_URL}/receiving?gate=${encodeURIComponent(po.number)}`, "What is still expected")}${button(`${APP_URL}/pos/${poId}`, "Open LPO", "#374151")}`),
    { by, nobody: "nobody who raised the LPO, coordinates or keeps this store has an email", what: "part-delivery" });
}

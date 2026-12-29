// The emails of the Procurement flow, in the order of the flow:
// 4 new request, check stock (+ 2 information copy) · 1 low stock, approval to buy needed · 3 decision to requester ·
// 5 approved to buy, raise LPO · 6 purchase approval needed (direct purchases only) · 7 purchase decided ·
// 13 LPO to supplier · 14 LPO copy to Accounts · 15 proforma invoice to Accounts · 16 paid, supplier can deliver ·
// 8 report (lib/report.ts) · 9 tool overdue · 11 stock running low · 12 part delivery.
// (10, transfers, belongs to a stock-transfer feature this app does not have.)
import { APP_URL, button, createLink, emailOffReason, esc, layout, replaceLinks, sendToMany, table, undeliverable, type PdfFile, type Sender } from "./mail";
import { lpoDoc, lpoHtml } from "./lpo";
import { mrfFooter, mrfHtml } from "./mrf";
import { getLines, getPo, getPoLines, getRequest, poTotals, requestRef, setting, toolLimit, usersWithRole, userById, companyHasPurchaseApprover } from "./queries";
import { AGENT_NAME, REQUEST_TYPE, LINE_STATUS, money, qtyFmt } from "./shared";
import { all, run } from "./db";
import { supplierLink } from "./agents";
import { adviceFor, recommend } from "./price-advice";
import { fmtDateTime, now } from "./time";
import { grnValue, poInvoiceSums } from "./invoices";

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
const mrfPdf = async (cid: number, req: any): Promise<PdfFile[]> => [{ filename: fileName(requestRef(req)), html: await mrfHtml(req.id, cid, { reference: true }), landscape: true, footer: mrfFooter(req) }];
/** The LPO as a PDF. */
const lpoPdf = async (cid: number, po: any): Promise<PdfFile[]> => [{ filename: fileName(po.number), html: await lpoHtml(po.id, cid), lpo: (await lpoDoc(po.id, cid)) ?? undefined }];

/** The LPO itself in the text of an email. */
const lpoBox = (html: string) => `<div style="margin-top:14px;border:1px solid #e5e7eb;padding:12px">${html}</div>`;

/** Addresses typed in a Settings email box (comma-separated). */
async function addressBox(cid: number, key: string) {
  return (await setting(cid, key)).split(",").map((x) => x.trim()).filter(Boolean).map((email) => ({ email, name: email }));
}

/** The Accounts team: everyone with the Accounts role, plus the addresses in Settings → "Accounts team emails". */
export async function accountsTeam(cid: number) {
  return [...await usersWithRole(cid, "accounts"), ...await addressBox(cid, "accounts_emails")];
}

/**
 * 4 + 2. Request submitted (or a line amended back to the start): the site's store keepers and the coordinators check stock first.
 * `agentChecked`: the Stock agent already checked it, so they are told the result: what is ready to issue, and anything left to check.
 */
export async function notifyStockCheck(cid: number, requestId: number, amended = false, by?: Sender | null, agentChecked = false): Promise<string> {
  const req = await getRequest(requestId, cid);
  const lines = await getLines(requestId);
  const ref = requestRef(req);
  const left = lines.filter((l) => l.status === "approved_stock_check").length;
  const ready = lines.filter((l) => l.status === "in_stock").length;
  const keepers = await usersWithRole(cid, "store_keeper", req.site_id);
  // After the agent's check the store is told only when it has something to do: items to issue, or lines left to check.
  // Nothing in stock: the approver's "approval to buy" email is the only email (sent by the stock check).
  const storeHasWork = !agentChecked || left > 0 || ready > 0;
  const people = agentChecked && !left && keepers.length ? keepers : [...keepers, ...await usersWithRole(cid, "coordinator")];
  const subject = agentChecked
    ? `${amended ? "Amended request" : "New request"} — ${left ? "check stock" : ready ? "ready to issue" : "stock checked"}: ${ref} (${req.site_name})`
    : `${amended ? "Amended — check stock again" : "New request — check stock"}: ${ref} (${req.site_name})`;
  const intro = amended ? "A line of this request was amended." : `${esc(req.requester_name)} raised a material request.`;
  const body = agentChecked
    ? `<p>${intro} <b>${AGENT_NAME}</b> (the AI agent) checked stock at <b>${esc(req.store_name)}</b>:
      ${ready ? `<b>${ready} line${ready === 1 ? " is" : "s are"} in stock</b> and ready to issue to site` : "nothing is in stock"}${lines.some((l) => l.status === "pending_approval") ? "; what is not in stock went to the approver, to buy" : ""}.
      ${left ? `<b>${left} line${left === 1 ? "" : "s"} could not be checked automatically</b>: please check ${left === 1 ? "it" : "them"}.` : ""}</p>
      ${requestSummary(req, lines)}${button(`${APP_URL}/requests/${requestId}${left ? "#stock-check" : ""}`, left ? "Check stock" : ready ? "Open request to issue" : "Open request")}`
    : `<p>${intro} Please check stock at <b>${esc(req.store_name)}</b>.
      What is in stock is ready to issue straight away; only what is not in stock goes to the approver, to buy.</p>
      ${requestSummary(req, lines, ["approved_stock_check"])}${button(`${APP_URL}/requests/${requestId}#stock-check`, "Check stock")}`;
  const four = !storeHasWork ? "" : await sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>${body}`),
    { by, nobody: "no store keeper for this site or coordinator with an email is set", what: agentChecked ? "stock-checked" : "check-stock", files: await mrfPdf(cid, req) });
  // 2. Information copy to the "New requests also go to" box: no buttons.
  const cc = await addressBox(cid, "new_request_cc");
  const two = cc.length
    ? await sendToMany(cid, cc, `${amended ? "Amended request" : "New request"} (for information): ${ref} (${req.site_name})`, async () =>
        layout(`${amended ? "Amended" : "New"} material request`, `<p>For your information: ${esc(req.requester_name)} ${amended ? "amended" : "raised"} this material request. The store is checking stock.</p>${await mrfHtml(requestId, cid)}`),
      { by, what: "information copy", files: await mrfPdf(cid, req) })
    : "";
  return [four, two].filter(Boolean).join(" ");
}

/** 1. The stock check is done and some lines are not (fully) in stock: the one approval, to buy them. */
export async function notifyRequestForApproval(cid: number, requestId: number, amended = false, by?: Sender | null, reminder = false): Promise<string> {
  const req = await getRequest(requestId, cid);
  // The approval clock (automatic reminders) starts again with every new approval email, not with a reminder.
  if (!reminder) await run("UPDATE mr_requests SET approval_sent_at=?, approval_reminded_at=NULL, approval_escalated_at=NULL WHERE id=?", now(), requestId);
  const lines = await getLines(requestId);
  await replaceLinks("request", requestId);
  // Tool/equipment over the AED limit goes to the purchase approver instead
  const overLimit = (await toolLimit(cid, req, lines)).needs;
  const approvers = overLimit && await companyHasPurchaseApprover(cid) ? await usersWithRole(cid, "purchase_approver") : await usersWithRole(cid, "request_approver");
  // The person who raised it is left out, unless Settings allows approving your own requests (then they get the buttons too).
  const selfOk = await setting(cid, "allow_self_approve") === "1";
  const others = approvers.filter((a) => (selfOk || a.id !== req.requested_by) && a.email);
  const ref = requestRef(req);
  const subject = `${reminder ? "Reminder — approval to buy still needed" : amended ? "Amended — approval to buy needed" : "Low stock — approval to buy needed"}: ${ref} (${req.site_name})`;
  const nobody = !approvers.some((a) => a.email)
    ? "no request approver with an email is set in Settings"
    : !others.length ? "the only request approver is the person who raised it, so nobody else can approve it. Add another request approver in Settings → Access & roles, or switch on “Allow approving your own requests”" : undefined;
  const one = await sendToMany(cid, approvers, subject, async (p) => {
    const t = await createLink("request", requestId, p.id!);
    const link = `${APP_URL}/email/request?t=${t}`;
    const own = p.id === req.requested_by ? " You raised this request yourself; Settings allows you to approve it." : "";
    return layout(subject, `<p>Dear ${esc(p.name)},</p><p>${reminder ? `These items have been waiting for your approval to buy since <b>${esc(fmtDateTime(req.approval_sent_at || req.submitted_at))}</b>. Your earlier buttons no longer work; use these.` : amended ? "A line was amended and needs your decision again." : `The store checked stock at ${esc(req.store_name)}. The items below are <b>not (enough) in stock</b>.`}${own}</p>
      <p>Approve them and the coordinator raises the LPO, which goes straight to the supplier: this is the only approval for these items.</p>
      ${button(`${link}&a=approve`, "Approve all to buy", "#047857")}${button(`${link}&a=reject`, "Reject", "#b91c1c")}${button(`${APP_URL}/requests/${requestId}`, "Open in app", "#374151")}
      <div style="margin-top:14px">${await mrfHtml(requestId, cid, { onlyStatuses: ["pending_approval"] })}</div>
      <p style="color:#6b7280;font-size:12px">These buttons are yours alone, work once and expire in 7 days. To approve less than asked, use the app.</p>`);
  }, { skip: selfOk ? [] : [req.requested_by], by, nobody, what: "approval", files: await mrfPdf(cid, req) });
  return one;
}

/** The LPO agent's advice in the raise-LPO email: the cheapest supplier so far for each item, and the one to pick. */
async function supplierAdviceHtml(cid: number, lines: any[]): Promise<string> {
  const keys = lines.map((l) => ({ key: String(l.id), item_id: l.item_id, description: l.description, unit: l.unit }));
  const advice = await adviceFor(cid, keys);
  if (!keys.some((k) => advice[k.key]?.quotes.length || advice[k.key]?.sameKind?.length)) return "";
  const pick = recommend(keys.map((k) => advice[k.key]), lines.map((l) => Number(l.approved_qty ?? l.qty)));
  const rows = lines.map((l) => {
    const a = advice[String(l.id)], q = a?.quotes[0];
    return [esc(l.description), q ? `<b>${esc(q.supplier_name)}</b>` : a?.sameKind?.length ? esc(`${a.category}: ${a.sameKind.map((s) => s.supplier_name).join(", ")}`) : "No earlier price",
      q ? `AED ${money(q.unit_price)}` : "—", q ? esc(`${q.po_number} · ${q.date}`) : "—", a?.quotes[1] ? esc(`${a.quotes[1].supplier_name} AED ${money(a.quotes[1].unit_price)}`) : "—"];
  });
  return `<h3 style="margin:18px 0 6px">${esc(AGENT_NAME)} checked supplier prices</h3>
    ${pick ? `<p>Recommended supplier: <b>${esc(pick.supplier_name)}</b>, cheapest for ${pick.cheapest} of ${pick.of} item(s) on earlier LPOs.</p>` : ""}
    ${table(["Item", "Cheapest supplier", "Last price", "On", "Next cheapest"], rows)}
    <p style="color:#64748b;font-size:12px">From prices on earlier LPOs. Check today's price with the supplier before sending.</p>`;
}

/** 3 + 5. The approver decided (in the app or by email button). */
export async function notifyRequestDecided(cid: number, requestId: number, decisions: string[], by?: Sender | null): Promise<string> {
  const req = await getRequest(requestId, cid);
  const lines = await getLines(requestId);
  const ref = requestRef(req);
  const decided = lines.filter((l) => ["to_buy", "rejected"].includes(l.status) || l.approved_at);
  const approved = lines.filter((l) => l.status === "to_buy");
  const rejected = decisions.some((d) => /reject/i.test(d));
  const outcome = !approved.length ? "Rejected" : rejected || approved.some((l) => Number(l.approved_qty) < Number(l.qty)) ? "Partly approved" : "Approved";

  // 3. The person who raised it: each line's decision, with comments.
  const three = await sendToMany(cid, [(await userById(req.requested_by))!], `${outcome}: ${ref} (${req.site_name})`, (p) =>
    layout(`${outcome}: ${ref}`, `<p>Dear ${esc(p.name)},</p><p>The approver decided on the items that were not in stock:</p><ul>${decisions.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>
      ${requestSummary(req, decided.length ? decided : lines)}${button(`${APP_URL}/requests/${requestId}`, "Open request")}`),
    { by, nobody: "the person who raised it has no email", what: "decision", files: await mrfPdf(cid, req) });

  // 5. Approved to buy: the coordinators raise the LPO (the approvers themselves if the company has no coordinator).
  let five = "";
  if (approved.length) {
    let people = await usersWithRole(cid, "coordinator");
    if (!people.some((p) => p.email)) people = await usersWithRole(cid, "request_approver");
    const subject = `Approved to buy — raise LPO: ${ref} (${req.site_name})`;
    const advice = await supplierAdviceHtml(cid, approved);
    five = await sendToMany(cid, people, subject, (p) =>
      layout(subject, `<p>Dear ${esc(p.name)},</p><p>These items are approved to buy. Raise the LPO: it is emailed to the supplier straight away, with a copy to Accounts. No further approval is needed.</p>
        ${requestSummary(req, lines, ["to_buy"])}${advice}${button(`${APP_URL}/pos/new?site=${req.site_id}`, "Raise LPO")}`),
      { by, nobody: "no coordinator or approver with an email is set", what: "raise-LPO" });
  }
  return [three, five].filter(Boolean).join(" ");
}

/** 6. PO raised, edited, or sent again: each purchase approver (or request approvers if the company has none). */
export async function notifyPoForApproval(cid: number, poId: number, kind: "raised" | "edited" | "again" = "raised", by?: Sender | null): Promise<string> {
  const po = await getPo(poId, cid);
  await replaceLinks("po", poId);
  const deciders = await companyHasPurchaseApprover(cid) ? await usersWithRole(cid, "purchase_approver") : await usersWithRole(cid, "request_approver");
  const subject = `${kind === "edited" ? "PO edited — " : kind === "again" ? "Reminder — " : ""}Purchase approval needed: ${po.number} · ${po.supplier_name}`;
  const lpo = await lpoHtml(poId, cid);
  return await sendToMany(cid, deciders, subject, async (p) => {
    const t = await createLink("po", poId, p.id!);
    const link = `${APP_URL}/email/po?t=${t}`;
    return layout(subject, `<p>Dear ${esc(p.name)},</p><p>${esc(po.created_by_name)} ${kind === "edited" ? "edited" : "raised"} a purchase order for ${esc(po.site_name)}. It is <b>not approved yet</b>.</p>
      ${button(`${link}&a=approve`, "Approve purchase", "#047857")}${button(`${link}&a=reject`, "Reject purchase", "#b91c1c")}${button(`${APP_URL}/pos/${poId}/edit`, "Edit PO", "#374151")}
      <div style="margin-top:14px;border:1px solid #e5e7eb;padding:12px">${lpo}</div>
      <p style="color:#6b7280;font-size:12px">These buttons are yours alone, work once and expire in 7 days. An older email for this PO no longer works.</p>`);
  }, { by, files: await lpoPdf(cid, po), nobody: await companyHasPurchaseApprover(cid) ? "no purchase approver with an email is set" : "no purchase approver is set, and no request approver has an email", what: "purchase approval" });
}

/** 7. Purchase decided: whoever raised the PO, and coordinators. With signature and stamp once approved. */
export async function notifyPoDecided(cid: number, poId: number, by?: Sender | null): Promise<string> {
  const po = await getPo(poId, cid);
  const people = [(await userById(po.created_by))!, ...await usersWithRole(cid, "coordinator")];
  const ok = po.status === "approved";
  const subject = `${ok ? "Purchase approved — LPO goes to the supplier" : "Purchase rejected"}: ${po.number}`;
  const lpo = await lpoHtml(poId, cid);
  return await sendToMany(cid, people, subject, (p) =>
    layout(subject, `<p>Dear ${esc(p.name)},</p><p>${esc(po.decided_by_name || "")} ${ok ? "approved" : "rejected"} ${esc(po.number)}.${!ok && po.reject_reason ? ` Reason: ${esc(po.reject_reason)}` : ""}</p>
      ${ok ? "<p>The LPO below is signed and stamped. It is emailed to the supplier now (when the supplier has an email address), with a copy to Accounts.</p>" : ""}${button(`${APP_URL}/pos/${poId}`, "Open PO")}
      ${ok ? `<div style="margin-top:14px;border:1px solid #e5e7eb;padding:12px">${lpo}</div>` : ""}`),
    { by, nobody: "nobody who raised the PO or coordinates has an email", what: "purchase decision", files: ok ? await lpoPdf(cid, po) : [] });
}

/** A short LPO summary for the purchase emails: number, supplier, site, total with VAT. */
async function poSummary(po: any, extra: [string, string][] = []): Promise<string> {
  const t = poTotals(await getPoLines(po.id), Number(po.vat_rate));
  return table(["LPO", "Supplier", "Deliver to", "Total incl. VAT", ...extra.map((e) => e[0])],
    [[`<b>${esc(po.number)}</b>`, esc(po.supplier_name), esc(`${po.site_name} (${po.store_name})`), `AED ${money(t.grand)}`, ...extra.map((e) => e[1])]]);
}

/**
 * 13. The LPO to the supplier, with the LPO PDF attached (and the LPO in the text too). Replies go to whoever sent it, so the proforma invoice comes back to them.
 * `delivered`: the email really goes out (email on, a real address), so the PO can be marked Sent.
 */
export async function notifyPoToSupplier(cid: number, poId: number, by?: Sender | null, again = false): Promise<{ notice: string; delivered: boolean }> {
  const po = await getPo(poId, cid);
  const email = String(po.supplier_email || "").trim();
  const contact = po.contact_person || po.supplier_name;
  const subject = `${again ? "Copy — " : ""}Local Purchase Order ${po.number}${po.delivery_date ? ` (deliver by ${po.delivery_date})` : ""}`;
  const link = await supplierLink(cid, poId);
  const upload = link
    ? `<p><b>Please upload your proforma invoice against this LPO</b> on the page below (no sign-in needed), or reply to this email with it. Upload your tax invoice on the same page after delivery.</p>
      ${button(`${APP_URL}${link}`, "Upload proforma / tax invoice")}`
    : "<p><b>Please send your proforma invoice against this LPO by replying to this email.</b></p>";
  const notice = await sendToMany(cid, [{ email, name: contact }], subject, async () =>
    layout(`Local Purchase Order ${po.number}`, `<p>Dear ${esc(contact)},</p>
      <p>Please find ${again ? "again " : ""}our Local Purchase Order <b>${esc(po.number)}</b> attached${po.delivery_date ? `, for delivery by <b>${esc(po.delivery_date)}</b>` : ""} to ${esc(po.site_name)} (${esc(po.store_name)}).</p>
      ${upload}<p>Payment is made against the proforma invoice; deliver once you have our confirmation of payment${po.payment_terms ? ` (payment terms: ${esc(po.payment_terms)})` : ""}.</p>
      ${lpoBox(await lpoHtml(poId, cid))}`),
    { by, nobody: "the supplier has no email address", what: "LPO", files: await lpoPdf(cid, po), poId });
  return { notice, delivered: !!email && !await emailOffReason() && !undeliverable(email) };
}

/** 14. Copy of the LPO to the Accounts team when it goes to the supplier, so they expect the proforma invoice. */
export async function notifyPoToAccounts(cid: number, poId: number, by?: Sender | null): Promise<string> {
  const po = await getPo(poId, cid);
  const subject = `LPO sent to supplier (for Accounts): ${po.number} · ${po.supplier_name}`;
  return await sendToMany(cid, await accountsTeam(cid), subject, async (p) =>
    layout(subject, `<p>Dear ${esc(p.name)},</p><p>${esc(po.number)} was sent to <b>${esc(po.supplier_name)}</b>. The supplier's proforma invoice will be uploaded on the LPO when it comes, and you will get it by email for payment. The LPO is attached.</p>
      ${await poSummary(po, [["Payment terms", esc(po.payment_terms || "—")]])}${button(`${APP_URL}/accounts`, "Open Accounts")}${button(`${APP_URL}/pos/${poId}`, "Open LPO", "#374151")}`),
    { by, nobody: "no Accounts user or Accounts team email is set (Settings)", what: "Accounts copy", files: await lpoPdf(cid, po) });
}

/**
 * 14b. The LPO's CC list (typed by whoever raised it): a copy of the LPO, with the PDF, when it goes to the supplier.
 * Separate emails, so the supplier never sees the internal addresses. Anyone already in the Accounts copy is left out.
 * Returns "" when the LPO has no CC.
 */
export async function notifyPoCc(cid: number, poId: number, by?: Sender | null): Promise<string> {
  const po = await getPo(poId, cid);
  const list = String(po.cc_emails || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!list.length) return "";
  const acc = new Set((await accountsTeam(cid)).map((p) => String(p.email).toLowerCase()));
  const people = list.filter((e) => !acc.has(e.toLowerCase())).map((email) => ({ email, name: email }));
  if (!people.length) return "";
  const subject = `Copy — LPO sent to supplier: ${po.number} · ${po.supplier_name}`;
  return await sendToMany(cid, people, subject, async () =>
    layout(subject, `<p>Hello,</p><p>You are copied on <b>${esc(po.number)}</b>, sent to <b>${esc(po.supplier_name)}</b> for delivery to ${esc(po.site_name)} (${esc(po.store_name)}). The LPO is attached.</p>
      ${await poSummary(po, [["Delivery date", esc(po.delivery_date || "—")]])}`),
    { by, nobody: "no CC address", what: "CC copy", files: await lpoPdf(cid, po) });
}

/** 15. Proforma invoice uploaded on the LPO: to the Accounts team with the file attached, to pay. */
export async function notifyProforma(cid: number, poId: number, docId: number, by?: Sender | null): Promise<string> {
  const po = await getPo(poId, cid);
  const doc = (await all<any>("SELECT * FROM mr_po_docs WHERE id=?", docId))[0];
  const t = poTotals(await getPoLines(poId), Number(po.vat_rate));
  const ext = (String(doc.file).match(/\.\w+$/) || [".pdf"])[0];
  const filename = doc.original_name || `${po.number}-proforma${ext}`;
  const diff = doc.amount != null && Math.abs(Number(doc.amount) - t.grand) > 0.009;
  const subject = `Proforma invoice to pay: ${po.number} · ${po.supplier_name}${doc.amount != null ? ` · AED ${money(doc.amount)}` : ""}`;
  return await sendToMany(cid, await accountsTeam(cid), subject, async (p) =>
    layout(subject, `<p>Dear ${esc(p.name)},</p><p>${esc(po.supplier_name)} sent a proforma invoice against <b>${esc(po.number)}</b>. It is attached. Please pay it and log the payment in the app, so the supplier can be told to deliver.</p>
      ${await poSummary(po, [["Proforma no.", esc(doc.doc_ref || "—")], ["Proforma amount", doc.amount != null ? `AED ${money(doc.amount)}` : "—"]])}
      ${diff ? `<p style="color:#b45309"><b>Check:</b> the proforma amount (AED ${money(doc.amount)}) is not the LPO total (AED ${money(t.grand)}).</p>` : ""}
      ${doc.notes ? `<p>Note: ${esc(doc.notes)}</p>` : ""}
      ${button(`${APP_URL}/accounts`, "Open Accounts to pay")}${button(`${APP_URL}/pos/${poId}`, "Open LPO", "#374151")}`),
    { by, nobody: "no Accounts user or Accounts team email is set (Settings)", what: "proforma invoice", files: [{ filename, html: "", upload: doc.file }] });
}

/** 15b. Tax invoice uploaded on the LPO (by the supplier's link or by staff): to Accounts and whoever raised the LPO, with the file. */
export async function notifyTaxInvoice(cid: number, poId: number, docId: number, by?: Sender | null): Promise<string> {
  const po = await getPo(poId, cid);
  const doc = (await all<any>("SELECT * FROM mr_po_docs WHERE id=?", docId))[0];
  const vat = Number(po.vat_rate), sums = await poInvoiceSums(poId, vat);
  const came = doc.grn_id ? await grnValue(doc.grn_id, vat) : null;
  const ext = (String(doc.file).match(/\.\w+$/) || [".pdf"])[0];
  const filename = doc.original_name || `${po.number}-tax-invoice${ext}`;
  const amount = doc.amount == null ? null : Number(doc.amount), more = (a: number, b: number) => a - b > 0.05;
  const worth = amount ?? came?.value ?? null; // no amount written: what the delivery is worth
  const part = more(sums.total, sums.invoiced) && worth != null && more(sums.total, worth);
  const rest = part && po.status !== "closed" && more(sums.total, sums.delivered);
  // Something for Accounts to look at before paying: too much for this delivery, or for the whole LPO.
  const check = more(sums.invoiced, sums.total) ? `the tax invoices on this LPO now add up to AED ${money(sums.invoiced)}, more than the LPO total (AED ${money(sums.total)}).`
    : po.status === "closed" && more(sums.invoiced, sums.delivered) ? `the LPO is closed and goods for AED ${money(sums.delivered)} came, but AED ${money(sums.invoiced)} is invoiced.`
    : came && amount != null && Math.abs(amount - came.value) > 0.05 ? `the tax invoice amount (AED ${money(amount)}) is not the value of this delivery at the LPO prices (AED ${money(came.value)}).`
    : amount == null ? "no amount was written. Read it from the invoice before paying." : "";
  const people = [...await accountsTeam(cid), (await userById(po.created_by))!].filter(Boolean);
  const subject = `${part ? "Part tax invoice" : "Tax invoice"} received: ${po.number} · ${po.supplier_name}${doc.doc_ref ? ` · No. ${doc.doc_ref}` : ""}`;
  const from = !doc.uploaded_by ? `${esc(po.supplier_name)} sent the tax invoice for <b>${esc(po.number)}</b> through the LPO's upload link.`
    : came ? `A tax invoice from ${esc(po.supplier_name)} for delivery ${esc(came.number)} on <b>${esc(po.number)}</b> was added${by?.name ? ` by ${esc(by.name)}` : ""}.` : `${esc(po.supplier_name)} sent the tax invoice for <b>${esc(po.number)}</b>.`;
  return await sendToMany(cid, people, subject, async (p) =>
    layout(subject, `<p>Dear ${esc(p.name)},</p><p>${from} It is attached and saved on the LPO.</p>
      ${await poSummary(po, [["Tax invoice no.", esc(doc.doc_ref || "—")], ["Invoice date", esc(doc.doc_date || "—")], ["Amount", amount != null ? `AED ${money(amount)}` : "—"],
        ...(came ? [["For delivery", `${esc(came.number)}: ${esc(came.items)}`], ["Value of this delivery", `AED ${money(came.value)}`]] as [string, string][] : []),
        ...(part || sums.count > 1 ? [["Invoiced so far", `AED ${money(sums.invoiced)} of AED ${money(sums.total)}`], ["Delivered so far", `AED ${money(sums.delivered)}`]] as [string, string][] : [])])}
      ${check ? `<p style="color:#b45309"><b>Check:</b> ${check}</p>` : ""}
      ${part ? `<p>This is a part invoice.${rest ? " The rest comes with the next delivery." : ""}</p>` : ""}
      ${doc.notes ? `<p>Note${doc.uploaded_by ? "" : " from the supplier"}: ${esc(doc.notes)}</p>` : ""}
      ${button(`${APP_URL}/pos/${poId}#invoices`, "Open LPO")}`),
    { by, nobody: "no Accounts user or Accounts team email is set (Settings)", what: "tax invoice", files: [{ filename, html: "", upload: doc.file }] });
}

/** 16. Accounts paid: whoever raised the LPO, the coordinators and the site's store keepers, so the delivery is expected. */
export async function notifyPaid(cid: number, poId: number, by?: Sender | null): Promise<string> {
  const po = await getPo(poId, cid);
  const people = [(await userById(po.created_by))!, ...await usersWithRole(cid, "coordinator"), ...await usersWithRole(cid, "store_keeper", po.site_id)];
  const subject = `Paid — supplier can deliver: ${po.number} · ${po.supplier_name}`;
  return await sendToMany(cid, people, subject, async (p) =>
    layout(subject, `<p>Dear ${esc(p.name)},</p><p>Accounts paid <b>${esc(po.number)}</b> (reference ${esc(po.payment_ref || "")}). Purchasing: tell ${esc(po.supplier_name)} to deliver. Store: receive the goods against this LPO when the truck arrives.</p>
      ${await poSummary(po, [["Payment ref.", esc(po.payment_ref || "")]])}${button(`${APP_URL}/pos/${poId}`, "Open LPO")}`),
    { by, nobody: "nobody who raised the LPO, coordinates or keeps this store has an email", what: "paid" });
}

/** 11. Stock running low: the request approvers, the moment a change takes an item to or below its reorder level. */
export async function notifyLowStock(cid: number, item: { id: number; name: string; unit: string; reorder_level: number; is_tool?: number },
  stores: { store_name: string; qty: number }[], cause: string, by?: Sender | null): Promise<string> {
  const total = stores.reduce((t, s) => t + s.qty, 0);
  const subject = `Stock running low: ${item.name} (${qtyFmt(total)} ${item.unit} left)`;
  return await sendToMany(cid, await usersWithRole(cid, "request_approver"), subject, (p) =>
    layout(subject, `<p>Dear ${esc(p.name)},</p>
      <p><b>${esc(item.name)}</b> is at or below its reorder level: <b>${qtyFmt(total)} ${esc(item.unit)}</b> left in all stores, reorder level ${qtyFmt(item.reorder_level)} ${esc(item.unit)}.</p>
      ${table(["Store", "In stock"], [...stores.map((s) => [esc(s.store_name), `${qtyFmt(s.qty)} ${esc(item.unit)}`]), ["<b>Total</b>", `<b>${qtyFmt(total)} ${esc(item.unit)}</b>`]])}
      <p style="color:#4b5563">What changed it: ${esc(cause)}</p>
      ${button(`${APP_URL}/pos/new`, "Raise PO")}${button(`${APP_URL}/stock${item.is_tool ? "?tab=tools" : ""}`, "Open stock", "#374151")}
      <p style="color:#6b7280;font-size:12px">You get this once each time the item drops to its reorder level. It resets when stock goes back above it.</p>`),
    { by, nobody: "no request approver with an email is set", what: "low-stock" });
}

/** 9. Tool overdue (daily cron): coordinators and approvers. */
export async function notifyToolOverdue(cid: number, line: any): Promise<string> {
  // Spec §5: overdue tools escalate to the coordinator (Rona) and the approvers (Mr. Amran)
  const people = [...await usersWithRole(cid, "coordinator"), ...await usersWithRole(cid, "request_approver"), ...await usersWithRole(cid, "purchase_approver")]
    .filter((p, i, a) => a.findIndex((x) => x.id === p.id) === i);
  const subject = `Tool overdue: ${line.description} (${line.req_number})`;
  return await sendToMany(cid, people, subject, (p) =>
    layout(subject, `<p>Dear ${esc(p.name)},</p><p>This tool was due back on <b>${esc(line.expected_return)}</b> and is not returned yet.</p>
      ${table(["Tool", "Qty", "Request", "Site", "Who has it", "Issued to", "Due"], [[esc(line.description), qtyFmt(line.issued_qty), esc(line.req_number), esc(line.site_name), esc(line.requester_name), esc(line.issue_location), esc(line.expected_return)]])}
      ${button(`${APP_URL}/requests/${line.request_id}`, "Open request")}`),
    { nobody: "no coordinator or approver with an email is set", what: "overdue-tool" });
}

/** 12. Part delivery: a GRN left goods still to come on the LPO. Whoever raised the LPO, the coordinators, the store keepers
 *  of the site and the people whose requests are on it are told what arrived and what is still expected, so the next truck
 *  is not a surprise. `arrived` = what this GRN accepted, by PO line id. */
export async function notifyPartDelivery(cid: number, poId: number, grnNumber: string, arrived: Map<number, number>, by?: Sender | null): Promise<string> {
  const po = await getPo(poId, cid);
  const lines = await getPoLines(poId);
  const rest = lines.filter((l: any) => Number(l.received_qty) < Number(l.qty) - 1e-9);
  const requesterIds = (await all<any>(
    `SELECT DISTINCT r.requested_by id FROM mr_po_lines pl JOIN mr_request_lines l ON l.id=pl.request_line_id JOIN mr_requests r ON r.id=l.request_id
     WHERE pl.po_id=?`, poId));
  const requesters: NonNullable<Awaited<ReturnType<typeof userById>>>[] = [];
  for (const r of requesterIds) requesters.push((await userById(r.id))!);
  const people = [(await userById(po.created_by))!, ...await usersWithRole(cid, "coordinator"), ...await usersWithRole(cid, "store_keeper", po.site_id), ...requesters]
    .filter((p, i, a) => p && a.findIndex((x) => x && x.id === p.id) === i);
  const restText = rest.map((l: any) => `${qtyFmt(Number(l.qty) - Number(l.received_qty))} ${l.unit} ${l.description}`).join(", ");
  const subject = `Part delivery — more to come: ${po.number} · ${po.supplier_name}`;
  return await sendToMany(cid, people, subject, (p) => layout(subject, `<p>Dear ${esc(p.name)},</p>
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

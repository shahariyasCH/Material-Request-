import { all, one, val } from "./db";
import { ROLES } from "./shared";

export class MrError extends Error {}
export function fail(msg: string): never {
  throw new MrError(msg);
}

export type Role = { role: string; site_id: number | null };
/** `agent`: set when one of the agents (lib/agents.ts) does the step instead of a person; id is then 0. */
export type Who = { id: number; name: string; email: string; isAdmin: boolean; roles: Role[]; pages: string[]; agent?: string };
export type Ctx = { cid: number; who: Who };

export async function loadWho(userId: number, cid: number): Promise<Who | null> {
  const u = await one<any>("SELECT * FROM users WHERE id=? AND active=1", userId);
  if (!u) return null;
  const roles = await all<Role>("SELECT role, site_id FROM mr_roles WHERE company_id=? AND user_id=?", cid, userId);
  const pages = (await all<{ page: string }>("SELECT page FROM user_pages WHERE user_id=?", userId)).map((p) => p.page);
  return { id: u.id, name: u.name, email: u.email, isAdmin: !!u.is_admin, roles, pages };
}

export async function getSettings(cid: number): Promise<Record<string, string>> {
  const rows = await all<{ name: string; value: string }>("SELECT name, value FROM mr_settings WHERE company_id=?", cid);
  return Object.fromEntries(rows.map((r) => [r.name, r.value ?? ""]));
}
export async function setting(cid: number, key: string, def = ""): Promise<string> {
  return await val<string>("SELECT value FROM mr_settings WHERE company_id=? AND name=?", cid, key) ?? def;
}

// ---------- permission checks (the brief's mr_* checks) ----------
export const has = (w: Who, role: string) => w.roles.some((r) => r.role === role);
export const hasAnyRole = (w: Who) => w.roles.length > 0;
/** Owner/Admin, coordinator, request approver. */
export const seesAll = (w: Who) => w.isAdmin || has(w, "coordinator") || has(w, "request_approver");
/** Coordinator powers: Owner/Admin, coordinator. */
export const canManage = (w: Who) => w.isAdmin || has(w, "coordinator");
/** Receiving or Issue to Site ticked on the Users page: store work, even without the Store Keeper role. */
const storePages = (w: Who) => (w.pages ?? []).includes("receiving") || (w.pages ?? []).includes("issue");
/**
 * Store work at a site: managers; a store keeper of that site or of all sites; or anyone given the Receiving or
 * Issue to Site page who is not a store keeper limited to other stores.
 */
export const keepsSite = (w: Who, siteId: number) =>
  canManage(w) || w.roles.some((r) => r.role === "store_keeper" && (r.site_id === null || r.site_id === siteId)) ||
  (storePages(w) && !w.roles.some((r) => r.role === "store_keeper"));
export const isStoreKeeper = (w: Who) => has(w, "store_keeper") || storePages(w);
export const poCanEdit = (w: Who) => canManage(w) || has(w, "request_approver") || has(w, "purchase_approver");
export const canSeePos = (w: Who) => w.isAdmin || hasAnyRole(w) || canPage(w, "ai");
/** The priced LPO itself (PDF, print): buyers, approvers, Accounts and Owner/Admin; not store keepers, who see the goods only. */
export const canSeeLpo = (w: Who) => canPage(w, "pos") || canPage(w, "approvals") || canAccounts(w) || poCanEdit(w) || canPage(w, "ai");
/** A store keeper tied to certain stores, with no wider job: sees only those stores, everywhere. */
export const storeLimited = (w: Who) =>
  !seesAll(w) && !has(w, "purchase_approver") && !has(w, "accounts") && !canPage(w, "reports") &&
  w.roles.some((r) => r.role === "store_keeper") && !w.roles.some((r) => r.role === "store_keeper" && r.site_id === null);
/** Only the Accounts job (role or page) and nothing else: the menu is just Accounts, and they start there. */
export const accountsOnly = (w: Who) =>
  !w.isAdmin && (has(w, "accounts") || canPage(w, "accounts")) && w.roles.every((r) => r.role === "accounts") &&
  (w.pages ?? []).every((p) => p === "accounts");
/** Raising a new request: Owner/Admin, and only the people ticked "Raise requests" on the Users page. */
export const canRaise = (w: Who) => w.isAdmin || canPage(w, "new_request");
/** Where someone goes when they open a page they have no access to. */
export const NO_PAGE = "/requests?err=You do not have access to that page. Ask the Owner/Admin to tick it for you on the Users page.";
/** Page access (Users page tick boxes): Owner/Admin opens every page; anyone else only the pages ticked for them. */
export const canPage = (w: Who, page: string) => w.isAdmin || (w.pages ?? []).includes(page);
export const canReports = (w: Who) => seesAll(w) || has(w, "reports") || canPage(w, "reports");
export const canSettings = (w: Who) => w.isAdmin || has(w, "settings") || canPage(w, "settings");
export const canApproveRequests = (w: Who) => has(w, "request_approver");
export const canLogPayment = (w: Who) => w.isAdmin || has(w, "accounts");
/** The Accounts page: Accounts people, Owner/Admin, or anyone given the page on the Users page. */
export const canAccounts = (w: Who) => canLogPayment(w) || canPage(w, "accounts");
/** Whoever buys (raises LPOs) or pays can upload the supplier's proforma invoice. */
export const canUploadProforma = (w: Who) => poCanEdit(w) || canLogPayment(w);
/** The tax invoice often comes with the truck: the store keeper of that store can add it too. */
export const canUploadTaxInvoice = (w: Who, siteId: number) => canUploadProforma(w) || (canPage(w, "receiving") && keepsSite(w, siteId));
/** Supplier bank details: purchasing, settings and Accounts only (never store keepers). */
export const canSeeBank = (w: Who) => poCanEdit(w) || canSettings(w) || canPage(w, "accounts");
export const canSeeSuppliers = (w: Who) => poCanEdit(w) || canReports(w) || canSettings(w);

export async function companyHasPurchaseApprover(cid: number): Promise<boolean> {
  return Number(await val("SELECT COUNT(*) FROM mr_roles WHERE company_id=? AND role='purchase_approver'", cid)) > 0;
}
/** Only a purchase approver decides; if the company has none, its request approvers do. */
/** May open the LPO page: Purchase Orders page, Accounts, the purchase approver, or whoever receives for its store. */
export const canOpenPo = async (cid: number, w: Who, siteId: number) =>
  canPage(w, "pos") || canAccounts(w) || (canPage(w, "receiving") && keepsSite(w, siteId)) || (canPage(w, "approvals") && await canDecidePo(cid, w));
export async function canDecidePo(cid: number, w: Who): Promise<boolean> {
  if (has(w, "purchase_approver")) return true;
  return !await companyHasPurchaseApprover(cid) && has(w, "request_approver");
}

/** Spec §7 (only tool lines count on a Material + Tools request): tool/equipment above an AED limit (Settings → Rules) always needs the purchase approver (Mr. Amran),
 *  same as a not-in-stock purchase. 0 = off. */
export async function toolLimit(cid: number, req: { type: string }, lines: { qty: number; est_price: number; status?: string; is_tool?: number; approved_at?: string | null }[]) {
  const threshold = Number(await setting(cid, "tool_approval_threshold", "0")) || 0;
  // Only what is bought counts: lines served from stock (no approval, never approved to buy) are left out.
  const fromStock = (l: { status?: string; approved_at?: string | null }) => !l.approved_at && ["in_stock", "issued", "tools_out", "returned", "kept_in_store"].includes(l.status || "");
  const value = lines.filter((l) => l.status !== "rejected" && !fromStock(l) && (req.type === "tool" || !!l.is_tool)).reduce((s, l) => s + Number(l.qty) * Number(l.est_price), 0);
  return { needs: req.type !== "material" && threshold > 0 && value >= threshold, threshold, value };
}
/** Who may decide this request's lines: the request approver, or for tool/equipment over the limit the purchase approver. */
export async function mayApproveRequest(cid: number, w: Who, req: { type: string }, lines: { qty: number; est_price: number; status?: string; is_tool?: number }[]): Promise<boolean> {
  return (await toolLimit(cid, req, lines)).needs ? await canDecidePo(cid, w) : canApproveRequests(w);
}
/** Submitted requests with lines waiting for approval that this person may decide, oldest first. */
export async function approvableRequests(cid: number, w: Who) {
  if (!canApproveRequests(w) && !await canDecidePo(cid, w)) return [];
  const reqs = await all<any>(
    `SELECT r.*, s.name site_name, u.name requester_name FROM mr_requests r JOIN mr_sites s ON s.id=r.site_id JOIN users u ON u.id=r.requested_by
     WHERE r.company_id=? AND r.is_draft=0 AND EXISTS (SELECT 1 FROM mr_request_lines l WHERE l.request_id=r.id AND l.status='pending_approval')
     ORDER BY r.submitted_at`, cid,
  );
  const out: any[] = [];
  for (const r of reqs) if (await mayApproveRequest(cid, w, r, await getLines(r.id))) out.push(r);
  return out;
}

export function canSeeRequest(w: Who, req: { requested_by: number; site_id: number; is_draft: number }): boolean {
  if (w.isAdmin || req.requested_by === w.id) return true;
  if (req.is_draft) return false;
  // Others' requests open only for people whose work involves them (approving, buying, store work) or with History & Reports.
  if (has(w, "coordinator") || has(w, "request_approver") || has(w, "purchase_approver") || canPage(w, "reports") || canPage(w, "ai")) return true;
  // Store work at its site (Store Keeper role, or the Receiving / Issue to Site page): checks stock, receives and issues for it.
  if (keepsSite(w, req.site_id)) return true;
  return false;
}

// ---------- request status ----------
// Order of the flow: stock check first, then (only for what is not in stock) the one approval to buy.
const RANK: Record<string, number> = {
  draft: 0, approved_stock_check: 1, pending_approval: 2, to_buy: 3, po_raised: 4, partially_delivered: 5,
  delivered: 6, in_stock: 6, tools_out: 7, issued: 8, returned: 8, kept_in_store: 8,
};
export const FINAL_LINE = ["issued", "returned", "kept_in_store", "rejected", "cancelled"];
/** Statuses after which a line counts as bought, delivered or issued. */
export const COMMITTED_LINE = ["po_raised", "partially_delivered", "delivered", "issued", "tools_out", "returned", "kept_in_store"];
/** Issuing to site is optional: a request can be closed while these lines are still in the store (they become "Kept in store"). */
export const CLOSE_IN_STORE = ["in_stock", "delivered"];

/** Lines with goods in the store that can go to the site: in stock, delivered, or the part of an order that has arrived. */
export const ISSUABLE_LINE = ["in_stock", "delivered", "partially_delivered"];
/**
 * How much of a line can be issued now. From a part delivery: what was accepted minus what already went to the site.
 * Tools wait until all of them are in, because a tool line is given out, and comes back, in one go.
 */
export function readyQty(l: { status: string; is_tool?: number; stock_qty?: number | null; received_qty?: number | null; issued_qty?: number | null }): number {
  if (l.status === "in_stock") return Number(l.stock_qty) || 0;
  if (l.status !== "delivered" && (l.status !== "partially_delivered" || l.is_tool)) return 0;
  // Rounded, so 0.3 - 0.1 is 0.2 and not 0.19999999999999998.
  return Math.max(0, Math.round(((Number(l.received_qty) || 0) - (Number(l.issued_qty) || 0)) * 1e6) / 1e6);
}

/** Can the request be closed now? Every line is final, or waits in the store (in stock / delivered) to be issued later or never. */
export function closable(req: any, lines: { status: string }[]): boolean {
  if (req.is_draft || req.closed_at || req.cancelled_at || !lines.length) return false;
  if (lines.every((l) => ["rejected", "cancelled"].includes(l.status))) return false;
  return lines.every((l) => FINAL_LINE.includes(l.status) || CLOSE_IN_STORE.includes(l.status));
}

/** The request status is worked out from its lines: the least advanced open line sets it (mr_request_status). */
export function requestStatus(req: any, lines: { status: string }[]): string {
  if (req.is_draft) return "draft";
  if (req.closed_at) return "closed";
  if (lines.length && lines.every((l) => l.status === "rejected" || l.status === "cancelled")) {
    if (lines.every((l) => l.status === "rejected")) return "rejected";
    return "cancelled";
  }
  const open = lines.filter((l) => !FINAL_LINE.includes(l.status));
  if (!open.length) return "ready_to_close";
  return open.reduce((a, b) => ((RANK[b.status] ?? 99) < (RANK[a.status] ?? 99) ? b : a)).status;
}

export type Step = { key: string; label: string; next: string };
const STEPS: Step[] = [
  { key: "submit", label: "Submitted", next: "Submit for stock check" },
  { key: "stock", label: "Stock checked", next: "Stock check" },
  { key: "approve", label: "Approved to buy", next: "Approval to buy" },
  { key: "buy", label: "LPO sent to supplier", next: "Raise LPO" },
  { key: "pay", label: "Paid", next: "Proforma invoice & payment" },
  { key: "receive", label: "Received", next: "Delivery" },
  { key: "issue", label: "Issued to site (stock out)", next: "Issue to site (takes it out of stock)" },
  { key: "close", label: "Closed", next: "Close request" },
];
/** Steps that exist only when something has to be bought. */
const BUY_STEPS = ["approve", "buy", "pay", "receive"];
/**
 * How far a request has come, for the request page and the small progress in the list. It follows the request status,
 * so a step counts as done only when no line is still waiting for it. `at` is the current step (steps.length = all done).
 * Buying steps appear only when something has to be bought. Null when the request was rejected or cancelled.
 * `unpaid`: an LPO of this request was sent but Accounts has not logged its payment yet.
 */
export function requestProgress(status: string, o: { bought: boolean; poWaiting: boolean; unpaid?: boolean }): { steps: Step[]; at: number; next: string } | null {
  if (["rejected", "cancelled"].includes(status)) return null;
  // A status on a buying step means something is being bought, whatever the caller worked out.
  const buying = o.bought || ["pending_approval", "to_buy", "po_raised", "partially_delivered"].includes(status);
  const steps = STEPS.filter((s) => buying || !BUY_STEPS.includes(s.key));
  if (status === "closed") return { steps, at: steps.length, next: "" };
  const key = ({
    draft: "submit", approved_stock_check: "stock", pending_approval: "approve", to_buy: "buy", po_raised: o.poWaiting ? "buy" : o.unpaid ? "pay" : "receive",
    partially_delivered: "receive", delivered: "issue", in_stock: "issue", tools_out: "close", ready_to_close: "close",
  } as Record<string, string>)[status] ?? "submit";
  const at = Math.max(0, steps.findIndex((s) => s.key === key));
  return { steps, at, next: status === "tools_out" ? "Tool return" : steps[at].next };
}

export async function getRequest(id: number, cid: number) {
  return await one<any>(
    `SELECT r.*, s.code site_code, s.name site_name, s.store_name, s.project_ref, u.name requester_name, u.email requester_email
     FROM mr_requests r JOIN mr_sites s ON s.id=r.site_id JOIN users u ON u.id=r.requested_by
     WHERE r.id=? AND r.company_id=?`, id, cid);
}
export async function getLines(requestId: number) {
  return await all<any>(
    `SELECT l.*, i.name item_name, i.unit item_unit FROM mr_request_lines l LEFT JOIN mr_items i ON i.id=l.item_id
     WHERE l.request_id=? ORDER BY l.line_no, l.id`, requestId);
}
export async function getLine(lineId: number, cid: number) {
  return await one<any>(
    `SELECT l.*, r.site_id, r.company_id, r.requested_by, r.type req_type, r.number req_number, r.is_draft, r.closed_at
     FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id WHERE l.id=? AND r.company_id=?`, lineId, cid);
}

export function requestRef(req: { number?: string | null; id: number }) {
  return req.number || `Draft #${req.id}`;
}

// ---------- stock ----------
export async function balance(itemId: number, siteId: number): Promise<number> {
  return Number(await val("SELECT COALESCE(SUM(qty),0) FROM mr_stock_ledger WHERE item_id=? AND site_id=?", itemId, siteId) || 0);
}

/**
 * Stock promised to open lines at a store: In Stock lines (their stock qty), Pending Approval lines that still
 * carry a stock qty, and goods received for a line (all or a part of them) but not yet issued.
 */
export async function promised(itemId: number, siteId: number, exceptLineId = 0): Promise<number> {
  return Number(
    await val(
      `SELECT COALESCE(SUM(CASE
          WHEN l.status IN ('in_stock','pending_approval') THEN COALESCE(l.stock_qty,0)
          WHEN l.status IN ('delivered','partially_delivered') THEN GREATEST(0, l.received_qty - COALESCE(l.issued_qty,0))
          ELSE 0 END),0)
       FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id
       WHERE l.item_id=? AND r.site_id=? AND l.id<>? AND r.closed_at IS NULL`, itemId, siteId, exceptLineId) || 0,
  );
}

/** The same for every item at these stores at once: { item: { store: qty } }. */
export async function promisedAll(cid: number, siteIds: number[]): Promise<Map<number, Record<number, number>>> {
  const out = new Map<number, Record<number, number>>();
  if (!siteIds.length) return out;
  for (const r of await all<any>(
    `SELECT l.item_id, r.site_id, SUM(CASE
        WHEN l.status IN ('in_stock','pending_approval') THEN COALESCE(l.stock_qty,0)
        WHEN l.status IN ('delivered','partially_delivered') THEN GREATEST(0, l.received_qty - COALESCE(l.issued_qty,0))
        ELSE 0 END) q
     FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id
     WHERE r.company_id=? AND l.item_id IS NOT NULL AND r.closed_at IS NULL AND r.site_id IN (${siteIds.map(() => "?").join(",")}) GROUP BY l.item_id, r.site_id HAVING q > 1e-9`, cid, ...siteIds,
  )) out.set(r.item_id, { ...out.get(r.item_id), [r.site_id]: Number(r.q) });
  return out;
}

/** Free stock = balance − stock promised to other open lines at that store. */
export async function freeStock(itemId: number, siteId: number, exceptLineId = 0): Promise<number> {
  return await balance(itemId, siteId) - await promised(itemId, siteId, exceptLineId);
}

// ---------- people ----------
/** The requester's position on a request: the Position set on the Users page, else their roles in this company. */
export async function positionOf(cid: number, userId: number): Promise<string> {
  const title = String(await val("SELECT job_title FROM users WHERE id=?", userId) ?? "").trim();
  if (title) return title;
  const roles = await all<any>("SELECT DISTINCT role FROM mr_roles WHERE company_id=? AND user_id=? AND role NOT IN ('settings','reports') ORDER BY role", cid, userId);
  return roles.map((r) => ROLES[r.role] ?? r.role).join(", ");
}

export async function usersWithRole(cid: number, role: string, siteId?: number) {
  const rows = await all<any>(
    `SELECT DISTINCT u.id, u.name, u.email FROM mr_roles r JOIN users u ON u.id=r.user_id
     WHERE r.company_id=? AND r.role=? AND u.active=1 ${siteId ? "AND (r.site_id IS NULL OR r.site_id=?)" : ""}`,
    ...(siteId ? [cid, role, siteId] : [cid, role]),
  );
  return rows as { id: number; name: string; email: string }[];
}
export async function userById(id: number) {
  return await one<{ id: number; name: string; email: string }>("SELECT id, name, email FROM users WHERE id=?", id);
}

// ---------- POs ----------
export async function getPo(id: number, cid: number) {
  return await one<any>(
    `SELECT p.*, s.code site_code, s.name site_name, s.store_name, sp.name supplier_name, sp.phone supplier_phone,
       sp.address supplier_address, sp.email supplier_email, sp.trn supplier_trn, sp.bank_account supplier_bank, u.name created_by_name, d.name decided_by_name
     FROM mr_pos p JOIN mr_sites s ON s.id=p.site_id JOIN co_suppliers sp ON sp.id=p.supplier_id
     JOIN users u ON u.id=p.created_by LEFT JOIN users d ON d.id=p.decided_by
     WHERE p.id=? AND p.company_id=?`, id, cid);
}
export async function getPoLines(poId: number) {
  return await all<any>(
    `SELECT pl.*, l.request_id, l.status line_status, l.qty asked_qty, l.approved_qty, COALESCE(l.has_expiry, pl.has_expiry) has_expiry, r.number req_number
     FROM mr_po_lines pl LEFT JOIN mr_request_lines l ON l.id=pl.request_line_id LEFT JOIN mr_requests r ON r.id=l.request_id
     WHERE pl.po_id=? ORDER BY pl.id`, poId);
}
/** Proforma invoices (and later other papers) uploaded on a PO, newest first. */
export async function poDocs(poId: number) {
  return await all<any>(
    `SELECT d.*, COALESCE(u.name, d.uploaded_via) uploaded_by_name, g.number grn_number FROM mr_po_docs d LEFT JOIN users u ON u.id=d.uploaded_by LEFT JOIN mr_grns g ON g.id=d.grn_id WHERE d.po_id=? ORDER BY d.id DESC`, poId);
}
/** A PO that went out to the supplier (or is past that), so a proforma invoice and payment make sense. */
export const PO_OUT = ["sent", "confirmed", "partially_delivered", "fully_delivered", "closed"];

/**
 * The emails that take an LPO to the supplier (only they carry its po_id). `failed`: the newest one did not go out, and the
 * supplier has not confirmed or delivered since. `reached`: the supplier has the LPO, by email or in another way.
 */
export async function supplierMail(po: { id: number; sent_at?: string | null; confirmed_at?: string | null }): Promise<{ failed: boolean; reached: boolean }> {
  const last = await one<any>("SELECT status, created_at FROM mr_mail_log WHERE po_id=? ORDER BY id DESC LIMIT 1", po.id);
  const acted = [po.confirmed_at, await val<string>("SELECT MAX(created_at) FROM mr_grns WHERE po_id=?", po.id)].filter(Boolean) as string[];
  const failed = last?.status === "failed" && !acted.some((t) => t >= last.created_at);
  const before = failed && (acted.length > 0 || !!await val("SELECT 1 FROM mr_pos WHERE id=? AND supplier_emailed_at IS NOT NULL", po.id) || !!await val("SELECT 1 FROM mr_mail_log WHERE po_id=? AND status='sent' LIMIT 1", po.id));
  return { failed, reached: !!po.sent_at && (!failed || before) };
}

/**
 * LPOs the supplier does not have yet: drafts, approved ones that were not emailed or marked sent, and sent ones whose last
 * email failed (mail_failed) without any earlier one arriving and with nothing delivered. `since` = last touched.
 */
export async function unsentPos(cid: number) {
  return await all<any>(
    `SELECT p.id, p.number, p.status, p.created_by, s.name site_name, sp.name supplier_name, sp.email supplier_email, u.name created_by_name,
       COALESCE((SELECT MAX(h.created_at) FROM mr_history h WHERE h.entity='po' AND h.entity_id=p.id), p.created_at) since, (p.status='sent') mail_failed
     FROM mr_pos p JOIN mr_sites s ON s.id=p.site_id JOIN co_suppliers sp ON sp.id=p.supplier_id JOIN users u ON u.id=p.created_by
     LEFT JOIN (SELECT po_id, MAX(id) id, SUM(status='sent') arrived FROM mr_mail_log WHERE po_id IS NOT NULL GROUP BY po_id) lm ON lm.po_id=p.id LEFT JOIN mr_mail_log m ON m.id=lm.id
     WHERE p.company_id=? AND ((p.status IN ('draft','approved') AND p.sent_at IS NULL)
       OR (p.status='sent' AND m.status='failed' AND lm.arrived=0 AND p.supplier_emailed_at IS NULL AND NOT EXISTS (SELECT 1 FROM mr_grns g WHERE g.po_id=p.id))) ORDER BY p.id`, cid);
}
/** "1 LPO not sent yet" / "2 LPOs not sent yet" (without the number). */
export const unsentText = (n: number) => `${n === 1 ? "LPO" : "LPOs"} not sent yet`;

export function poTotals(lines: { qty: number; unit_price: number }[], vatRate: number) {
  // Round the subtotal to fils first, so the printed TOTAL + VAT always adds up to the printed GRAND TOTAL.
  const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const total = r2(lines.reduce((s, l) => s + Number(l.qty) * Number(l.unit_price), 0));
  const vat = Math.round(total * vatRate) / 100;
  return { total, vat, grand: r2(total + vat) };
}

export async function history(entity: string, entityId: number) {
  return await all<any>(
    `SELECT h.*, COALESCE(u.name, h.agent) user_name FROM mr_history h LEFT JOIN users u ON u.id=h.user_id
     WHERE h.entity=? AND h.entity_id=? ORDER BY h.id`, entity, entityId);
}

export async function companies() {
  return await all<{ id: number; name: string }>("SELECT id, name FROM companies WHERE active=1 AND is_construction=1 ORDER BY id");
}
export async function sites(cid: number, activeOnly = true) {
  return await all<any>(`SELECT * FROM mr_sites WHERE company_id=? ${activeOnly ? "AND active=1" : ""} ORDER BY id`, cid);
}
/** The stores whose stock this person sees: all, or only their own when they are a store keeper tied to stores. */
export async function stockSites(cid: number, w: Who) {
  const list = await sites(cid);
  return storeLimited(w) ? list.filter((s) => keepsSite(w, s.id)) : list;
}
